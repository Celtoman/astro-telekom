import { activeDelivery, emailQueue, readDeliveryBoundary, telegramDeliveryKey } from './telegram-delivery';
import { incidents } from './telegram-incidents';
import { noticeEvent } from './incident-notices';
import { leadWindow, partnerFlow } from './lead-launch';
import { BadRequestException, Body, ConflictException, Controller,
  ForbiddenException, Get, Header, Injectable, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AdminTokenGuard, MachineOnly, TelegramOnly } from './admin-token.guard';
import { IntegrationMonitor } from './integration-monitor.service';
import { defaults, validSettings } from './integration-policy';
import { bindingTransition, deliveryDelay, type Binding } from './telegram-policy';
import { searchTelegram, range, type BrowserInput } from './telegram-search';
import { leadReference, numberFromQuery } from './lead-reference';
import { LeadReviewService } from './lead-review.service';
import { commands, type LeadReviewDto } from './lead-review.dto';
import { typeLabels, placementLabels } from './lead-journal-labels';
import { PrismaService } from './prisma.service';
import { Prisma } from '../generated';
import { leadCutoff } from './lead-retention';

function contextOf(r:{configurationSnapshot:Prisma.JsonValue;intakeType:string|null;placement:string|null;
    pageUrl:string|null;deviceType:string|null;source:string|null;attributionSnapshot:Prisma.JsonValue}){
  const cfg=r.configurationSnapshot as {components?:{title:string;methodTitle?:string}[]}|null;
  const entry=(r.attributionSnapshot as {firstTouch?:{utm?:Record<string,string>}}|null)?.firstTouch;
  const utm=Object.entries(entry?.utm??{}).filter(([k,v])=>k.startsWith('utm_')&&typeof v==='string'&&v).map(([k,v])=>k+'='+v).join(', ');
  return {form:typeLabels[r.intakeType??''],placement:placementLabels[r.placement??''],source:r.source,
    page:r.pageUrl?.split(/[?#]/)[0],device:r.deviceType,utm,
    equipment:Array.isArray(cfg?.components)?cfg.components.map(c=>[c.title,c.methodTitle].filter(Boolean).join(' · ')).join(', '):undefined};
}

const bindingKey='telegram:owner';
const catchupKey='telegram:catchup';
type Backlog={generation:string;choice:'offline'|'pending'|'all'|'skip'|'day';ownerBlocked?:boolean;manual?:boolean;before:number;floor:number;total:number;oldest?:string};
type Actor={owner:string;bot:string;generation?:string};
type Input=Actor & BrowserInput & {incident?:string; created?:number; blocked?:boolean;failures?:number;received?:number;restart?:string;number?:number;offset?:number;query?:string;days?:number;filter?:string;review?:LeadReviewDto;
  events?:{at:number;failures:number}[];invalidToken?:boolean;defer?:number;messageId?:number;lease?:string;version?:string;failure?:boolean;format?:boolean;preference?:string;value?:unknown;revision?:number;confirmed?:boolean };
const scope=()=>({intakeVersion:2,site:{slug:'domru-site'},launchWindow:leadWindow()});
const pending={groupEndedAt:null,groupOutcome:{in:['review','reconcile']},NOT:{allowedCommands:{isEmpty:true}}};
const today=()=>new Date(Math.floor((Date.now()+10800000)/86400000)*86400000-10800000);
const numeric=(v:unknown)=>typeof v==='string' && /^[1-9]\d{0,15}$/.test(v);

@Injectable()
export class TelegramService {
  constructor(private readonly db:PrismaService, private readonly review:LeadReviewService, private readonly monitor:IntegrationMonitor){}
  async watch(restart=false,revision?:number) {
    const key='telegram:watch';
    if(restart){
      const prev=await this.db.integrationState.findUnique({where:{key}});
      const changed=await this.db.integrationState.updateMany({where:{key,revision,data:{path:['blocked'],equals:true}},
        data:{data:{...(prev?.data as Prisma.JsonObject),blocked:true,restart:randomUUID()},revision:{increment:1}}});
      if(!changed.count)throw new ConflictException('Состояние изменилось');
    }
    const row=await this.db.integrationState.findUnique({where:{key}});
    const state=row?.data as {history?:{at:number;failures:number}[];blocked?:boolean;failures?:number;checked?:number;restart?:string}|null;
    return {revision:row?.revision,history:state?.history??[],blocked:state?.blocked===true,failures:state?.failures,checked:state?.checked,restarting:!!state?.restart};
  }
  async deliveryStatus() {
    const [row,mail]=await Promise.all([
      this.db.integrationState.findUnique({where:{key:telegramDeliveryKey}}), emailQueue(this.db),
    ]);
    const boundary=readDeliveryBoundary(row?.data);
    return {configured:process.env.TELEGRAM_CARDS_ENABLED==='true',enabledAt:boundary?.enabledAt??null,mail};
  }

  async enableDelivery(generation?:string) {
    if (!generation || process.env.TELEGRAM_CARDS_ENABLED!=='true' || (process.env.NODE_ENV==='production' && !partnerFlow())) throw new ConflictException('Доставка недоступна');
    return this.db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('domru-bot-owner'))`;
      const owner=await tx.integrationState.findUnique({where:{key:bindingKey}});
      const binding=owner?.data as unknown as Binding|null;
      if (binding?.mode!=='verified' || binding.generation!==generation) throw new ConflictException('Подтвердите личный чат');
      const current=await tx.integrationState.findUnique({where:{key:telegramDeliveryKey}});
      if (current) {
        const boundary=readDeliveryBoundary(current.data);
        if (!boundary) throw new ConflictException('Нужно проверить настройки доставки');
        return {enabledAt:boundary.enabledAt};
      }
      // V2 intake holds the shared counterpart until its lead number has committed.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('domru:leads:live'))`;
      const mail=await emailQueue(tx);
      if (mail.waiting || mail.retries || mail.running) throw new ConflictException('Проверьте очередь писем перед включением');
      const last=await tx.lead.findFirst({orderBy:{number:'desc'},select:{number:true}});
      const enabledAt=Date.now();
      await tx.integrationState.create({data:{key:telegramDeliveryKey,
        data:{enabledAt,afterNumber:last?.number??0,mail}}});
      return {enabledAt};
    });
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
        await tx.integrationState.deleteMany({where:{key:{in:['telegram:pass',catchupKey,'telegram:pause']}}});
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
  // Keep the queue itself untouched. Only references and progress survive a bot restart.
  private async reviewPass(action:string,input:Input) {
    return this.db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('domru-bot-owner'))`;
      const key='telegram:pass';
      const owner=await tx.integrationState.findUnique({where:{key:bindingKey}});
      const binding=owner?.data as unknown as Binding;
      if(binding?.mode!=='verified'||binding.generation!==input.generation) throw new ForbiddenException();
      const last=await tx.integrationState.findUnique({where:{key}});
      type Pass={generation:string;initial:number[];skipped:number[];until:number};
      const saved=last?.data as Pass|undefined;
      const now=Date.now();
      const resume=saved && saved.until>now && saved.generation===binding.generation;
      if(!resume && action!=='passStart'){
        if(last) await tx.integrationState.delete({where:{key}});
        return {expired:true};
      }
      const rows=await tx.lead.findMany({where:{...scope(),...pending,createdAt:{gt:leadCutoff(new Date(now))}},
        orderBy:[{createdAt:'asc'},{id:'asc'}],select:{number:true}});
      const live=new Set(rows.map(r=>r.number));
      const data:Pass=resume && action!=='passStart'? saved :
        {initial:[...live],skipped:[],generation:binding.generation,until:now+86400000};
      const open=data.initial.filter(n=>live.has(n));
      if(['passSkip','passReturn'].includes(action) && input.revision!==last?.revision)
        throw new ConflictException('Проход изменился');
      const skipped=new Set(action==='passReturn'?[]:data.skipped.filter(n=>live.has(n)));
      if(action==='passSkip'){
        if(!input.number||input.number!==open.find(n=>!skipped.has(n))) throw new ConflictException();
        skipped.add(input.number);
      }
      const remaining=open.filter(n=>!skipped.has(n));
      let revision=last?.revision;
      if(action!=='passStatus'){
        data.skipped=[...skipped];
        data.until=now+86400000;
        const updated=await tx.integrationState.upsert({where:{key},create:{key,data},update:{data,revision:{increment:1}}});
        revision=updated.revision;
      }
      return {total:data.initial.length,completed:data.initial.length-open.length,skipped:skipped.size,
        remaining:remaining.length,next:remaining[0],queued:live.size,added:live.size-open.length,revision};
    });
  }
  private async recovery(action:string,input:Input,binding:Binding){
    return this.db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('domru-bot-owner'))`;
      const owner=await tx.integrationState.findUnique({where:{key:bindingKey}});
      if((owner?.data as unknown as Binding)?.generation!==binding.generation) throw new ForbiddenException();
      const last=await tx.integrationState.findUnique({where:{key:catchupKey}});
      const saved=last?.data as Backlog|undefined;
      const previous=saved?.generation===binding.generation?saved:undefined;
      const data:Backlog=previous??{generation:binding.generation,choice:'all',before:0,floor:0,total:0};
      if(action==='transportDown'){
        data.choice='offline';
        data.ownerBlocked=input.filter==='owner'||!!data.ownerBlocked;
      }else if(action==='connected'){
        const pause=await tx.integrationState.findUnique({where:{key:'telegram:pause'}});
        const info=pause?.data as {generation?:string;until:number}|null;
        const ended=!!info && info.generation===binding.generation && info.until<=Date.now();
        if(!ended && data.choice!=='offline') return data.choice==='pending'?{...data,revision:last?.revision}:{};
        if(ended) await tx.integrationState.delete({where:{key:'telegram:pause'}});
        data.manual=ended||data.ownerBlocked===true;
        data.ownerBlocked=false;
        data.before=Date.now();
        const channel=await activeDelivery(tx);
        if (!channel) return {};
        const from=new Date(Math.max(binding.at,data.floor,+leadCutoff(new Date())));
        const [stats]=await tx.$queryRaw<{total:number;oldest:Date|null}[]>`
          SELECT count(*)::int AS total,min(l."createdAt") AS oldest FROM "Lead" l
          JOIN "Site" s ON s.id=l."siteId"
          LEFT JOIN "TelegramCard" c ON l.id=c."leadId" AND c.generation=${binding.generation}
          WHERE s.slug='domru-site' AND l."intakeVersion"=2 AND l."launchWindow"=${leadWindow()}
            AND l.number>${channel.afterNumber} AND l."createdAt">=${from} AND l."createdAt"<=${new Date(data.before)}
            AND l."groupOutcome" NOT IN ('pending','waiting','ready','sending')
            AND (c."appliedAt" IS NULL OR c."appliedAt"<l."updatedAt")`;
        data.total=stats.total;
        data.oldest=stats.oldest?.toISOString();
        data.choice=stats.total>100 || (data.manual && stats.total>0)?'pending':'all';
      }else{
        if(!last||last.revision!==input.revision||data.choice!=='pending') throw new ConflictException();
        if(input.filter!=='skip'&&input.filter!=='day'&&input.filter!=='all')throw new BadRequestException();
        data.choice=input.filter;
        if(data.choice!=='all') data.floor=Math.max(data.floor,data.before-(data.choice==='day'?86400000:0));
      }
      const updated=await tx.integrationState.upsert({where:{key:catchupKey},create:{key:catchupKey,data},
        update:{data,revision:{increment:1}}});
      return {...data,revision:updated.revision};
    });
  }
  async handle(action:string,input:Input) {
    if(action==='heartbeat'){
      if(!Number.isSafeInteger(input.failures)||input.failures!<0||input.failures!>3||
        (input.received!=null&&(!Number.isSafeInteger(input.received)||input.received>Date.now()+60000)))
        throw new BadRequestException();
      const blocked=input.blocked===true;
      const events=input.events??[];
      if(!Array.isArray(events)||events.length>50||events.some(e=>!e||!Number.isSafeInteger(e.at)||e.at<1||
        e.at>Date.now()/1000+60||![1,2,3].includes(e.failures)))throw new BadRequestException();
      const result=await this.db.$transaction(async tx=>{
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('domru-watch'))`;
        const key='telegram:watch';
        const prev=await tx.integrationState.findUnique({where:{key}});
        const retry=(prev?.data as {restart?:string}|null)?.restart;
        const restart=blocked && retry ? retry : null;
        const history=(prev?.data as {history?:{at:number;failures:number}[]}|null)?.history??[];
        for(const {at,failures} of events){
          if(!history.some(e=>e.at===at&&e.failures===failures))history.push({at,failures});
          const eventKey='incident:watch:'+at+':'+failures;
          await tx.integrationState.upsert({where:{key:eventKey},create:{key:eventKey,data:{at:at*1000,failures}},update:{}});
        }
        const data={blocked,failures:input.failures!,checked:Date.now(),restart,history: history.slice(-15)};
        await tx.integrationState.upsert({where:{key},create:{key,data},update:{data,revision:{increment:(prev?.data as {blocked?:boolean}|null)?.blocked===blocked?0:1}}});
        return {restart,recorded:events.length};
      });
      await this.db.integrationState.deleteMany({where:{key:'telegram:pass',data:{path:['until'],lte:Date.now()}}});
      await this.monitor.heartbeat(blocked,input.failures!,input.received??null,input.invalidToken===true);
      void this.monitor.dispatchMail();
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
    const live={...scope(),createdAt:{gt:cutoff}};
    if(['passStart','passStatus','passContinue','passSkip','passReturn'].includes(action)) return this.reviewPass(action,input);
    if(action==='expiry'){
      const windows=[];
      for(const days of [7,3,1]) {
        const start=new Date(+today()-(366-days)*86400000);
        const groups=await this.db.lead.groupBy({by:['groupOutcome'],where:{
          ...scope(),groupEndedAt:null,createdAt:{gte:start,lt:new Date(+start+86400000)},
        },_count:true});
        const count=groups.reduce((n,g)=>n+g._count,0);
        if(count) windows.push({days,count,groups});
      }
      return {windows,enabled:!!(await activeDelivery(this.db))};
    }
    if(action==='home') {
      const [count,first,overview,reasons]=await Promise.all([
        this.db.lead.count({where:{...live,...pending}}),
        this.db.lead.findFirst({where:{...live,...pending},orderBy:{createdAt:'asc'},select:{createdAt:true}}),
        this.monitor.snapshot(site.id),
        this.db.lead.groupBy({by:['groupOutcome'],where:{...live,...pending},_count:true}),
      ]);
      return {count,oldest:first?.createdAt,reasons,settings:overview.settings,revision:overview.revision,enabled:overview.telegramDelivery.enabled,
        resolved:overview.incidents.filter(x=>!!x.closedAt).map(x=>x.id),
        active:overview.incidents.filter(x=>!x.closedAt).map(({id,direction,level,openedAt})=>({
          id,direction,level,openedAt,...(direction==='funds'?{notice:overview.usage.notice}:{}),
        })),
        signals:overview.signals,checkedAt:overview.checkedAt,latest:overview.latest,transfer:overview.transfer,
        processing:overview.processing,capabilities:overview.capabilities,
        status:overview.signals.tarifnik?.level,incidents:overview.incidents.filter(x=>!x.closedAt).length,
        waiting:overview.groups.filter(g=>['waiting','pending','ready'].includes(g.groupOutcome??'')).reduce((n,g)=>n+g._count,0)};
    }
    if(action==='incidents')return incidents(this.db,input);
    if(action==='alertReceipt'){
      const id=input.incident;
      if(!id||!['telegram','reminder','recovered'].includes(input.filter??'')||
        !await this.db.integrationIncident.findUnique({where:{id}}))throw new BadRequestException();
      await noticeEvent(this.db,id,input.filter!);
      return {ok:true};
    }
    if(action==='probe'){
      if(input.confirmed!==true||!['tarifnik','dadata'].includes(input.filter??'')) throw new BadRequestException();
      return this.monitor.run(input.filter as 'tarifnik'|'dadata',true);
    }
    if(action==='settings') {
      if(!['sound','sounds','night','nightStart','nightEnd','nightCritical','nightBalance','first','repeat','pauseUntil'].includes(input.preference??'')) throw new BadRequestException();
      const record=await this.db.integrationState.findUnique({where:{key:'settings'}});
      const prefs=validSettings(record?.data)?record.data:defaults;
      return this.monitor.settings(site.id,{revision:input.revision,settings:{...prefs,[input.preference!]:input.value},confirmed:input.confirmed});
    }
    if(action==='browse'){
      const [result,global,retention]=await Promise.all([
        searchTelegram(this.db,input),
        input.query && (Object.keys(input.filters??{}).length || input.period!=='all')
          ? searchTelegram(this.db,{query:input.query,period:'all'}) : null,
        this.db.leadRetentionState.findUnique({where:{siteId:site.id},select:{clearedBefore:true}}),
      ]);
      const cleared=retention?.clearedBefore;
      const {start,end}=range(input.period,new Date());
      return {...result,globalCount:global?.count??result.count,
        clearedBefore:cleared && +start<+cleared ? cleared : null,fullyCleared:!!cleared && +end<=+cleared};
    }
    if(action==='waiting'){
      const offset=Number.isSafeInteger(input.offset) && input.offset!>0 ? Math.min(input.offset!,100000) : 0;
      const where={...live,groupOutcome:{in:['waiting','pending','ready']}};
      const [count,items]=await this.db.$transaction([this.db.lead.count({where}),
        this.db.lead.findMany({where,orderBy:[{createdAt:'asc'},{id:'asc'}],skip:offset,take:5,
          select:{number:true,createdAt:true,groupOutcome:true}})]);
      const now=Date.now();
      return {count,offset,items:items.map(r=>{
        const age=now-+r.createdAt;
        return {number:r.number,reference:leadReference(r.number),createdAt:r.createdAt,outcome:r.groupOutcome,
          checks:age>86400000?'full':age>=3600000?'address':'none'};
      })};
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
      const where:Prisma.LeadWhereInput={...scope(),createdAt:expiry?{gte:expiry,lt:new Date(+expiry+86400000)}:{gt:cutoff,gte:from},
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
    if(action==='connected'||action==='catchup'){
      if(!await activeDelivery(this.db)) return {};
      return this.recovery(action,input,binding);
    }
    if(action==='transportDown'){
      if(await activeDelivery(this.db)) await this.recovery(action,input,binding);
      await this.monitor.record('telegram','connection',false,true,0,
        input.filter==='owner'?'owner':input.filter==='token'?'token':'connection');
      return {ok:true};
    }
    if(action==='next') {
      if(process.env.TELEGRAM_CARDS_ENABLED!=='true') return {};
      if(await this.monitor.waitUntil('telegram')) return {};
      return this.claim(binding);
    }
    if(!Number.isSafeInteger(input.number)||input.number!<1) throw new BadRequestException();
    const row=await this.db.lead.findFirst({where:{...live,number:input.number},select:{
      id:true,number:true,createdAt:true,updatedAt:true,phone:true,address:true,comment:true,interestSnapshot:true,reasonLabel:true,configurationSnapshot:true,timeOnSiteSeconds:true,
      intakeType:true,placement:true,deviceType:true,referrer:true,source:true,pageUrl:true,viewedPages:true,attributionSnapshot:true,
      notification:{select:{status:true,errorCode:true}},
      externalLeadId:true,externalStatus:true,deliveryConfirmedAt:true,phoneCheckStatus:true,groupOutcome:true,
    }});
    if(!row && action==='card' && input.created && Number.isSafeInteger(input.created)) {
      const state=await this.db.leadRetentionState.findUnique({where:{siteId:site.id}});
      if(state && input.created<+state.clearedBefore) return {expired:true};
    }
    if(!row) throw new NotFoundException('Заявка недоступна');
    if(action==='ack') {
      if(input.defer!==undefined && (!Number.isSafeInteger(input.defer)||input.defer<1||input.defer>86400)) throw new BadRequestException();
      if(!input.lease||!input.version || !Number.isFinite(Date.parse(input.version)) ||
         (!input.failure && !input.defer && (!Number.isSafeInteger(input.messageId)||input.messageId!<=0))) throw new BadRequestException();
      const current=await this.db.telegramCard.findFirst({where:{leadId:row.id,generation:binding.generation,lease:input.lease}});
      if(!current) throw new ConflictException();
      const attempt=Math.min(4,current.attempt+1);
      const delay=deliveryDelay(attempt)??300000;
      const result=await this.db.telegramCard.updateMany({where:{leadId:row.id,generation:binding.generation,lease:input.lease},
        data:{lease:null,leaseUntil:null,...(input.defer?{nextAt:new Date(Date.now()+input.defer*1000)}:input.failure?{attempt,nextAt:new Date(Date.now()+delay)}:
          {messageId:input.messageId,appliedAt:new Date(input.version),attempt:0,nextAt:null})}});
      if(!result.count) throw new ConflictException();
      if(input.defer)return {ok:true};
      // A stalled card is tracked independently of other, successful sends.
      if((input.failure && attempt===4) || (!input.failure && current.attempt>=4))
        await this.monitor.cardFailures(binding.generation);
      if(!input.format)await this.monitor.record('telegram',row.id,!input.failure);
      return {ok:true,exhausted:!!input.failure && current.attempt===3};
    }
    if(action==='decision') {
      const dto=input.review;
      if(!dto || dto.confirmed!==true||!commands.includes(dto.command)||!/^[a-f0-9]{64}$/.test(dto.version)||
         !/^[a-f0-9-]{36}$/.test(dto.key)) throw new BadRequestException();
      await this.review.execute(row.id,{command:dto.command,version:dto.version,key:dto.key,confirmed:true,
        acknowledgeDuplicate:dto.acknowledgeDuplicate===true},{id:'telegram:'+binding.owner,channel:'TELEGRAM',generation:binding.generation});
      return {ok:true};
    }
    if(action==='history'){
      const offset=Number.isSafeInteger(input.offset)&&input.offset!>=0?Math.min(input.offset!,10000):0;
      const events=await this.db.leadDecisionEvent.findMany({where:{leadId:row.id},orderBy:[{createdAt:'asc'},{id:'asc'}],
        select:{createdAt:true,type:true,outcome:true,decisionSource:true,attemptNumber:true},skip:offset,take:11});
      return {events:events.slice(0,10),more:events.length>10,reference:leadReference(row.number),createdAt:row.createdAt};
    }
    if(action!=='card') throw new BadRequestException();
    const [info,attempts,repeats,receipts,transmissions]=await Promise.all([
      this.review.card(row.id),
      this.db.leadDeliveryAttempt.findMany({where:{leadId:row.id,channel:'API'},orderBy:{attemptNumber:'asc'},
        select:{attemptNumber:true,createdAt:true,status:true}}),
      this.db.lead.findMany({where:{...live,duplicateOfId:row.id,groupOutcome:'duplicate'},
        select:{number:true,createdAt:true},orderBy:[{createdAt:'asc'},{number:'asc'}]}),
      this.db.leadDecisionEvent.findMany({where:{leadId:row.id,type:{in:['RECEIPT_CONFLICT','LATE_API_RECEIPT']}},
        select:{type:true,evidence:true},orderBy:{createdAt:'desc'}}),
      this.db.leadDecisionEvent.findMany({where:{leadId:row.id,type:'TRANSFER'},select:{attemptNumber:true,decisionSource:true,outcome:true}}),
    ]);
    if(+info.updatedAt!==+row.updatedAt) throw new ConflictException();
    const source=info.primaryId?await this.db.lead.findFirst({where:{...live,id:info.primaryId},
      select:{configurationSnapshot:true,intakeType:true,placement:true,pageUrl:true,deviceType:true,source:true,attributionSnapshot:true}}):null;
    const config=(row.configurationSnapshot as {tariff?:{name?:string}}|null);
    const previous=(info.previousConfiguration as {tariff?:{name?:string}}|null);
    const interest=row.interestSnapshot as {modelName?:string;tariffName?:string;otherCity?:boolean;offerCity?:string;connectionCity?:string}|null;
    const conflict=receipts.find(r=>r.type==='RECEIPT_CONFLICT')?.evidence as {receivedId?:string}|undefined;
    const entry=(row.attributionSnapshot as {firstTouch?:{url?:string;utm?:unknown}}|null)?.firstTouch;
    return {number:row.number,reference:info.reference,createdAt:row.createdAt,phone:row.phone,address:row.address,
      updatedAt:row.updatedAt,interest:interest?.modelName||interest?.tariffName||config?.tariff?.name||row.reasonLabel,
      comment:row.comment,form:typeLabels[row.intakeType??''],placement:placementLabels[row.placement??''],
      seconds:row.timeOnSiteSeconds,remainingChanges:info.remainingChanges,
      context:contextOf(row),previousContext:source?contextOf(source):undefined,
      previousTariff:previous?.tariff?.name,device:row.deviceType,source:row.referrer||row.source,first:entry?.url,utm:entry?.utm,page:row.pageUrl,pages:row.viewedPages,
      offerCity:interest?.otherCity?interest.offerCity:undefined,connectionCity:interest?.otherCity?interest.connectionCity:undefined,
      lateReceipt:receipts.some(r=>r.type==='LATE_API_RECEIPT'),receiptConflict:conflict?.receivedId,
      notificationFailed:row.notification?.status==='FAILED'||!!row.notification?.errorCode,
      recipient:leadWindow()==='PRELAUNCH'?'simulator':'tarifnik',externalLeadId:row.externalLeadId,externalStatus:row.externalStatus,outcome:info.outcome,commands:info.commands,
      reasons:info.reasons,version:info.version,attempts:info.attempts,nextAt:info.nextAt,primaryReference:info.primaryReference,
      previousComment:info.previousComment,changed:info.changed,omitted:info.omitted,laterReference:info.laterReference,
      previousTime:info.primaryTime,previousAddress:info.previousAddress,previousExternalId:info.primaryExternalId,
      previousAccepted:info.primaryAccepted,sourceOutcome:info.sourceOutcome,previousInterest:info.previousInterest,
      phoneCheck:row.phoneCheckStatus,changes:info.changes,attemptHistory:attempts.map(attempt=>{
        const event=transmissions.find(e=>e.attemptNumber===attempt.attemptNumber);
        return {...attempt,manual:event?.decisionSource==='V2_MANUAL',result:event?.outcome};
      }),profileCount:info.profileCount,
      repeats:repeats.map(x=>({reference:leadReference(x.number),createdAt:x.createdAt}))};
  }
  private async claim(binding:Binding) {
    return this.db.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('domru-bot-owner'))`;
      const row=await tx.integrationState.findUnique({where:{key:bindingKey}});
      if((row?.data as unknown as Binding)?.generation!==binding.generation) throw new ForbiddenException();
      const channel=await activeDelivery(tx);
      if (!channel) return {};
      const config=await tx.integrationState.findUnique({where:{key:'settings'}});
      const prefs=validSettings(config?.data)?config.data:defaults;
      // A year-old technical link can expire before the lead. Never repost a purged notification.
      const start=new Date(Math.max(binding.at,+leadCutoff(new Date())));
      const paused=await tx.integrationState.findUnique({where:{key:'telegram:pause'}});
      const pause=paused?.data as {generation?:string;until:number}|null;
      if(pause?.generation===binding.generation && pause.until<=Date.now()) return {resumed:true};
      const catchup=await tx.integrationState.findUnique({where:{key:catchupKey}});
      const saved=catchup?.data as Backlog|undefined;
      const backlog=saved?.generation===binding.generation?saved:undefined;
      if(backlog?.choice==='offline')return {};
      const floor=new Date(backlog?.choice==='pending'?backlog.before:backlog?.floor??0);
      const before=new Date(backlog?.before??0);
      const [lead]=await tx.$queryRaw<{id:string;number:number;messageId:number|null;updatedAt:Date;silent:boolean;hold:string|null}[]>`
        SELECT l.id,l.number,l."updatedAt",c."messageId",l."createdAt"<=${before} AS silent,
          hold.direction AS hold FROM "Lead" l JOIN "Site" s ON s.id=l."siteId"
        LEFT JOIN LATERAL (
          SELECT i.direction FROM "IntegrationIncident" i WHERE i."closedAt" IS NULL AND i.level='critical'
          AND l."createdAt"<now()-interval '5 minutes'
          AND ((i.direction IN ('delivery','tarifnik') AND l."groupOutcome"='ready')
            OR (i.direction IN ('phone','coverage','contract') AND l."groupOutcome"='pending'
              AND (CASE WHEN i.direction='coverage' THEN 'house' ELSE i.direction END||'_pending')=ANY(l."routingReasons")))
          ORDER BY i."openedAt" LIMIT 1
        ) hold ON TRUE
        LEFT JOIN "TelegramCard" c ON l.id=c."leadId" AND c.generation=${binding.generation}
        WHERE s.slug='domru-site' AND l."intakeVersion"=2 AND l."launchWindow"=${leadWindow()} AND l.number>${channel.afterNumber} AND l."createdAt">=${start}
          AND (l."groupOutcome" NOT IN ('pending','waiting','ready','sending')
            OR hold.direction IS NOT NULL)
          AND (c."appliedAt" IS NULL OR c."appliedAt" < l."updatedAt")
          AND (c."leaseUntil" IS NULL OR c."leaseUntil"<=now()) AND (c."nextAt" IS NULL OR c."nextAt"<=now())
          AND (l."createdAt">${floor} OR c."messageId" IS NOT NULL OR l."groupOutcome" IN ('review','reconcile'))
          AND (${prefs.pauseUntil}::bigint<=${Date.now()}::bigint OR l."groupOutcome" IN ('review','reconcile'))
        ORDER BY (l."groupOutcome" IN ('review','reconcile')) DESC,(l."createdAt">${before}) DESC,l."createdAt" LIMIT 1`;
      if(!lead) return {};
      const work={leadId:lead.id,generation:binding.generation};
      const lease=randomUUID(),leaseUntil=new Date(Date.now()+60000);
      await tx.telegramCard.upsert({where:{leadId_generation:work},create:{...work,lease,leaseUntil},update:{lease,leaseUntil}});
      return {number:lead.number,version:lead.updatedAt,messageId:lead.messageId,lease,settings:prefs,silent:lead.silent||!!lead.hold,
        waitingIncident:lead.hold?({phone:'проверка телефона',contract:'проверка договора',coverage:'проверка адреса'} as Record<string,string>)[lead.hold]??'передача в Тарифник':undefined};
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
  async status(){ return {binding:await this.service.binding(),watch:await this.service.watch(),delivery:await this.service.deliveryStatus()}; }
  @Post(':action') async change(@Param('action') action:string,@Body() body:{generation?:string;confirmed?:boolean;revision?:number}){
    if(action==='enable' && body?.confirmed===true) return this.service.enableDelivery(body.generation);
    if(action==='restart' && body?.confirmed===true && Number.isSafeInteger(body.revision)) return this.service.watch(true,body.revision);
    if(!['block','unblock','reset','approve','test'].includes(action)||body?.confirmed!==true) throw new BadRequestException();
    return this.service.change(action,{owner:'',bot:'',generation:body.generation},true);
  }
}
