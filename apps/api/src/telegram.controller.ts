import { BadRequestException, Body, ConflictException, Controller,
  ForbiddenException, Get, Header, Injectable, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AdminTokenGuard, MachineOnly, TelegramOnly } from './admin-token.guard';
import { IntegrationMonitor } from './integration-monitor.service';
import { defaults, validSettings } from './integration-policy';
import { bindingTransition, deliveryDelay, type Binding } from './telegram-policy';
import { leadReference, numberFromQuery } from './lead-reference';
import { LeadReviewService } from './lead-review.service';
import { commands, type LeadReviewDto } from './lead-review.dto';
import { typeLabels } from './lead-journal-labels';
import { PrismaService } from './prisma.service';
import { Prisma } from '../generated';
import { leadCutoff } from './lead-retention';

const bindingKey='telegram:owner';
type Actor={owner:string;bot:string;generation?:string};
type Input=Actor & { created?:number; blocked?:boolean;failures?:number;received?:number;restart?:string;number?:number;offset?:number;query?:string;days?:number;filter?:string;review?:LeadReviewDto;
  messageId?:number;lease?:string;version?:string;failure?:boolean;preference?:string;value?:unknown;revision?:number;confirmed?:boolean };
const scope={intakeVersion:2,site:{slug:'domru-site'},launchWindow:'PRELAUNCH'};
const pending={groupEndedAt:null,groupOutcome:{in:['review','reconcile']},NOT:{allowedCommands:{isEmpty:true}}};
const today=()=>new Date(Math.floor((Date.now()+10800000)/86400000)*86400000-10800000);
const numeric=(v:unknown)=>typeof v==='string' && /^[1-9]\d{0,15}$/.test(v);

@Injectable()
export class TelegramService {
  constructor(private readonly db:PrismaService, private readonly review:LeadReviewService, private readonly monitor:IntegrationMonitor){}
  async watch(restart=false,revision?:number) {
    const key='telegram:watch';
    if(restart){
      const changed=await this.db.integrationState.updateMany({where:{key,revision,data:{path:['blocked'],equals:true}},
        data:{data:{blocked:true,restart:randomUUID()},revision:{increment:1}}});
      if(!changed.count)throw new ConflictException('Состояние изменилось');
    }
    const row=await this.db.integrationState.findUnique({where:{key}});
    const state=row?.data as {blocked?:boolean;failures?:number;checked?:number;restart?:string}|null;
    return {revision:row?.revision,blocked:state?.blocked===true,failures:state?.failures,checked:state?.checked,restarting:!!state?.restart};
  }
  async binding() {
    const row=await this.db.integrationState.findUnique({where:{key:bindingKey}});
    return row?.data as unknown as Binding|null;
  }
  async change(action:string,actor:Actor,admin=false) {
    return this.db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('domru-bot-owner'))`;
      const current=await tx.integrationState.findUnique({where:{key:bindingKey}});
      const before=current?.data as unknown as Binding|null;
      if(action!=='start' && (!before || actor?.generation!==before.generation)) throw new ConflictException('Запрос устарел');
      const identity=admin?before:actor;
      if(!identity || !numeric(identity.owner) || !numeric(identity.bot)) throw new ForbiddenException();
      const next=bindingTransition(before,action,{owner:identity.owner,bot:identity.bot},Date.now());
      const data={...next};
      await tx.integrationState.upsert({where:{key:bindingKey},create:{key:bindingKey,data},update:{data,revision:{increment:1}}});
      if(next.generation!==before?.generation && ['reset','blocked','pending'].includes(next.mode)){
        const prefs=await tx.integrationState.findUnique({where:{key:'settings'}});
        if(prefs && validSettings(prefs.data)) await tx.integrationState.update({where:{key:'settings'},
          data:{data:{...prefs.data,pauseUntil:0},revision:{increment:1}}});
      }
      return next;
    });
  }
  async access(input:Actor) {
    const binding=await this.binding();
    if(!binding || !numeric(input?.owner) || binding.owner!==input.owner || binding.bot!==input.bot) throw new ForbiddenException();
    return binding;
  }
  async handle(action:string,input:Input) {
    if(action==='heartbeat'){
      if(!Number.isSafeInteger(input.failures)||input.failures!<0||input.failures!>3||
        (input.received!=null&&(!Number.isSafeInteger(input.received)||input.received>Date.now()+60000)))
        throw new BadRequestException();
      const blocked=input.blocked===true;
      const result=await this.db.$transaction(async tx=>{
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('domru-watch'))`;
        const key='telegram:watch';
        const prev=await tx.integrationState.findUnique({where:{key}});
        const retry=(prev?.data as {restart?:string}|null)?.restart;
        const restart=blocked && retry ? retry : null;
        const data={blocked,failures:input.failures!,checked:Date.now(),restart};
        await tx.integrationState.upsert({where:{key},create:{key,data},update:{data,revision:{increment:(prev?.data as {blocked?:boolean}|null)?.blocked===blocked?0:1}}});
        return {restart};
      });
      await this.monitor.heartbeat(blocked,input.failures!,input.received??null);
      return result;
    }
    if(action==='start') return this.change('start',input);
    const binding=await this.access(input);
    if(action==='status') return binding;
    if(input.generation!==binding.generation) throw new ConflictException();
    if(action==='confirm') return this.change('confirm',input);
    if(binding.mode!=='verified') throw new ForbiddenException();
    const site=await this.db.site.findUniqueOrThrow({where:{slug:'domru-site'},select:{id:true}});
    const cutoff=leadCutoff(new Date());
    const live={...scope,createdAt:{gt:cutoff}};
    if(action==='expiry'){
      const windows=[];
      for(const days of [7,3,1]) {
        const start=new Date(+today()-(366-days)*86400000);
        const groups=await this.db.lead.groupBy({by:['groupOutcome'],where:{
          ...scope,groupEndedAt:null,createdAt:{gte:start,lt:new Date(+start+86400000)},
        },_count:true});
        const count=groups.reduce((n,g)=>n+g._count,0);
        if(count) windows.push({days,count,groups});
      }
      return {windows,enabled:process.env.TELEGRAM_CARDS_ENABLED==='true'};
    }
    if(action==='home') {
      const [count,first,overview,reasons]=await Promise.all([
        this.db.lead.count({where:{...live,...pending}}),
        this.db.lead.findFirst({where:{...live,...pending},orderBy:{createdAt:'asc'},select:{createdAt:true}}),
        this.monitor.snapshot(site.id),
        this.db.lead.groupBy({by:['groupOutcome'],where:{...live,...pending},_count:true}),
      ]);
      return {count,oldest:first?.createdAt,reasons,settings:overview.settings,revision:overview.revision,enabled:process.env.TELEGRAM_CARDS_ENABLED==='true',
        status:overview.signals.tarifnik?.level,incidents:overview.incidents.filter(x=>!x.closedAt).length,
        waiting:overview.groups.filter(g=>['waiting','pending','ready'].includes(g.groupOutcome??'')).reduce((n,g)=>n+g._count,0)};
    }
    if(action==='settings') {
      if(!['sound','night','first','repeat','pauseUntil'].includes(input.preference??'')) throw new BadRequestException();
      const record=await this.db.integrationState.findUnique({where:{key:'settings'}});
      const prefs=validSettings(record?.data)?record.data:defaults;
      return this.monitor.settings(site.id,{revision:input.revision,settings:{...prefs,[input.preference!]:input.value},confirmed:input.confirmed});
    }
    if(action==='queue'||action==='list'){
      const queue=action==='queue';
      const text=typeof input.query==='string'?input.query.trim().slice(0,120):'';
      const number=numberFromQuery(text.replace(/^[№#]\s*/,''));
      const digits=text.replace(/\D/g,'');
      const days=[1,7,30,366].includes(input.days??0)?input.days!:queue||text?366:7;
      const from=new Date(Math.max(+cutoff,+today()-(days-1)*86400000));
      const expiry=input.filter==='expiry' && [1,3,7].includes(input.days??0)
        ? new Date(+today()-(366-input.days!)*86400000) : null;
      const where:Prisma.LeadWhereInput={...scope,createdAt:expiry?{gte:expiry,lt:new Date(+expiry+86400000)}:{gt:cutoff,gte:from},
        ...(expiry?{groupEndedAt:null}:{}),
        ...(queue?pending:input.filter && ['delivered','duplicate','review','reconcile','pending'].includes(input.filter)?{groupOutcome:input.filter}:{}),
        ...(!text?{}:number!==null?{number}:/^\d{10,11}$/.test(digits)?{phone:{endsWith:digits.slice(-10)}}:
        {address:{contains:text,mode:'insensitive' as const}})};
      const offset=Number.isSafeInteger(input.offset)&&input.offset!>0?Math.min(input.offset!,100000):0;
      const [count,rows]=await Promise.all([this.db.lead.count({where}),this.db.lead.findMany({
        where,orderBy:[{createdAt:queue?'asc':'desc'},{id:'asc'}],skip:offset,take:5,
        select:{number:true,createdAt:true,groupOutcome:true,routingReasons:true},
      })]);
      return {count,offset,items:rows.map(r=>({number:r.number,reference:leadReference(r.number),createdAt:r.createdAt,outcome:r.groupOutcome,reasons:r.routingReasons}))};
    }
    if(action==='next') {
      if(process.env.TELEGRAM_CARDS_ENABLED!=='true') return {};
      return this.claim(binding);
    }
    if(!Number.isSafeInteger(input.number)||input.number!<1) throw new BadRequestException();
    const row=await this.db.lead.findFirst({where:{...live,number:input.number},select:{
      id:true,number:true,createdAt:true,updatedAt:true,phone:true,address:true,comment:true,interestSnapshot:true,reasonLabel:true,
      intakeType:true,placement:true,deviceType:true,referrer:true,source:true,pageUrl:true,viewedPages:true,attributionSnapshot:true,
      externalLeadId:true,externalStatus:true,deliveryConfirmedAt:true,phoneCheckStatus:true,groupOutcome:true,
    }});
    if(!row && action==='card' && input.created && Number.isSafeInteger(input.created)) {
      const state=await this.db.leadRetentionState.findUnique({where:{siteId:site.id}});
      if(state && input.created<+state.clearedBefore) return {expired:true};
    }
    if(!row) throw new NotFoundException('Заявка недоступна');
    if(action==='ack') {
      if(!input.lease||!input.version || !Number.isFinite(Date.parse(input.version)) ||
         (!input.failure && (!Number.isSafeInteger(input.messageId)||input.messageId!<=0))) throw new BadRequestException();
      const current=await this.db.telegramCard.findFirst({where:{leadId:row.id,generation:binding.generation,lease:input.lease}});
      if(!current) throw new ConflictException();
      const attempt=current.attempt+1,delay=deliveryDelay(attempt);
      const result=await this.db.telegramCard.updateMany({where:{leadId:row.id,generation:binding.generation,lease:input.lease},
        data:{lease:null,leaseUntil:null,...(input.failure?{attempt,nextAt:delay?new Date(Date.now()+delay):null}:
          {messageId:input.messageId,appliedAt:new Date(input.version),attempt:0,nextAt:null})}});
      if(!result.count) throw new ConflictException();
      await this.monitor.record('telegram',row.id,!input.failure);
      return {ok:true};
    }
    if(action==='decision') {
      const dto=input.review;
      if(!dto || dto.confirmed!==true||!commands.includes(dto.command)||!/^[a-f0-9]{64}$/.test(dto.version)||
         !/^[a-f0-9-]{36}$/.test(dto.key)) throw new BadRequestException();
      await this.review.execute(row.id,{command:dto.command,version:dto.version,key:dto.key,confirmed:true,
        acknowledgeDuplicate:dto.acknowledgeDuplicate===true},{id:'telegram:'+binding.owner,channel:'TELEGRAM',generation:binding.generation});
      return {ok:true};
    }
    if(action!=='card') throw new BadRequestException();
    const [info,attempts]=await Promise.all([
      this.review.card(row.id),
      this.db.leadDeliveryAttempt.findMany({where:{leadId:row.id,channel:'API'},orderBy:{attemptNumber:'asc'},
        select:{attemptNumber:true,createdAt:true,status:true}}),
    ]);
    if(+info.updatedAt!==+row.updatedAt) throw new ConflictException();
    const interest=row.interestSnapshot as {modelName?:string;tariffName?:string}|null;
    const entry=(row.attributionSnapshot as {firstTouch?:{url?:string;utm?:unknown}}|null)?.firstTouch;
    return {number:row.number,reference:info.reference,createdAt:row.createdAt,phone:row.phone,address:row.address,
      updatedAt:row.updatedAt,interest:interest?.modelName||interest?.tariffName||row.reasonLabel,
      comment:row.comment,form:typeLabels[row.intakeType??''],placement:row.placement==='inline'?'На странице':'В окне',
      device:row.deviceType,source:row.referrer||row.source,first:entry?.url,utm:entry?.utm,page:row.pageUrl,pages:row.viewedPages,
      externalLeadId:row.externalLeadId,externalStatus:row.externalStatus,outcome:info.outcome,commands:info.commands,
      reasons:info.reasons,version:info.version,attempts:info.attempts,nextAt:info.nextAt,primaryReference:info.primaryReference,
      previousComment:info.previousComment,changed:info.changed,omitted:info.omitted,laterReference:info.laterReference,
      previousTime:info.primaryTime,previousAddress:info.previousAddress,previousExternalId:info.primaryExternalId,
      previousAccepted:info.primaryAccepted,sourceOutcome:info.sourceOutcome,previousInterest:info.previousInterest,
      phoneCheck:row.phoneCheckStatus,changes:info.changes,attemptHistory:attempts};
  }
  private async claim(binding:Binding) {
    return this.db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('domru-bot-owner'))`;
      const row=await tx.integrationState.findUnique({where:{key:bindingKey}});
      if((row?.data as unknown as Binding)?.generation!==binding.generation) throw new ForbiddenException();
      const config=await tx.integrationState.findUnique({where:{key:'settings'}});
      const prefs=validSettings(config?.data)?config.data:defaults;
      const start=new Date(Math.max(binding.at,Date.now()-365*86400000));
      const [lead]=await tx.$queryRaw<{id:string;number:number;messageId:number|null;updatedAt:Date}[]>`
        SELECT l.id,l.number,l."updatedAt",c."messageId" FROM "Lead" l JOIN "Site" s ON s.id=l."siteId"
        LEFT JOIN "TelegramCard" c ON l.id=c."leadId" AND c.generation=${binding.generation}
        WHERE s.slug='domru-site' AND l."intakeVersion"=2 AND l."launchWindow"='PRELAUNCH' AND l."createdAt">=${start}
          AND l."groupOutcome" NOT IN ('pending','waiting','ready','sending')
          AND (c."appliedAt" IS NULL OR c."appliedAt" < l."updatedAt")
          AND (c."leaseUntil" IS NULL OR c."leaseUntil"<=now()) AND (c."nextAt" IS NULL OR c."nextAt"<=now())
          AND coalesce(c.attempt,0)<4
          AND (${prefs.pauseUntil}::bigint<=${Date.now()}::bigint OR l."groupOutcome" IN ('review','reconcile'))
        ORDER BY (l."groupOutcome" IN ('review','reconcile')) DESC,l."createdAt" LIMIT 1`;
      if(!lead) return {};
      const work={leadId:lead.id,generation:binding.generation};
      const lease=randomUUID(),leaseUntil=new Date(Date.now()+60000);
      await tx.telegramCard.upsert({where:{leadId_generation:work},create:{...work,lease,leaseUntil},update:{lease,leaseUntil}});
      return {number:lead.number,version:lead.updatedAt,messageId:lead.messageId,lease,settings:prefs};
    });
  }
}

@Controller('internal/bot')
@MachineOnly()
@TelegramOnly()
@UseGuards(AdminTokenGuard)
export class TelegramController {
  constructor(private readonly service:TelegramService){}
  @Header('Cache-Control','private, no-store')
  @Post(':action') run(@Param('action') action:string,@Body() input:Input) {
    if(!input || typeof input!=='object') throw new BadRequestException();
    return this.service.handle(action,input);
  }
}
@Controller('admin/telegram')
@UseGuards(AdminTokenGuard)
export class TelegramAccessController {
  constructor(private readonly service:TelegramService){}
  @Get()
  @Header('Cache-Control','private, no-store')
  async status(){ return {binding:await this.service.binding(),watch:await this.service.watch()}; }
  @Post(':action') async change(@Param('action') action:string,@Body() body:{generation?:string;confirmed?:boolean;revision?:number}){
    if(action==='restart' && body?.confirmed===true && Number.isSafeInteger(body.revision)) return this.service.watch(true,body.revision);
    if(!['block','unblock','reset','approve','test'].includes(action)||body?.confirmed!==true) throw new BadRequestException();
    return this.service.change(action,{owner:'',bot:'',generation:body.generation},true);
  }
}
