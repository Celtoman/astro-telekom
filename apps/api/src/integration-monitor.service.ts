import { flushNotices, syncNotice, noticeEvent } from './incident-notices';
import { activeDelivery, readDeliveryBoundary, telegramDeliveryKey } from './telegram-delivery';
import { transferSummary } from './lead-journal';
import { leadReference } from './lead-reference';
import { leadWindow } from './lead-launch';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { connect } from 'node:tls';
import { Prisma } from '../generated';
import { NotificationsService } from './notifications.service';
import { PrismaService } from './prisma.service';
import { advanceStatistics, applyPreference, groupIncidents, advanceMethod, connectionState, defaults, nextProbe, usageSummary, validSettings, type Signal } from './integration-policy';
import { retrySeconds } from './address-throttle';

type Tx = Prisma.TransactionClient;
const hour=3600000, day=24*hour;
const json=(value:unknown):Prisma.InputJsonObject=>JSON.parse(JSON.stringify(value));
const lock=async(tx:Tx,key:string)=>{
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'domru-integration:'+key}))`;
};
const read=async(tx:Tx,key:string)=>(await tx.integrationState.findUnique({where:{key}}))?.data as unknown as Signal|null;
const put=(tx:Tx,key:string,value:unknown)=>tx.integrationState.upsert({
  where:{key},create:{key,data:json(value)},update:{data:json(value),revision:{increment:1}},
});
async function updateSignal(tx:Tx,key:string,next:Signal) {
  const critical=['critical','empty'].includes(next.level);
  if(critical||next.level==='warning'||next.level==='low') {
    const current=await tx.integrationIncident.findFirst({where:{direction:key,closedAt:null}});
    const incident=current??await tx.integrationIncident.create({data:{direction:key,level:next.level}});
    if(current && current.level!==next.level){
      await tx.integrationIncident.update({where:{id:current.id},data:{level:next.level}});
      await noticeEvent(tx,current.id,next.level);
    }
    if(critical)await syncNotice(tx,incident,next.errorClass);
  } else if(next.level==='restored'){
    await tx.integrationIncident.updateMany({where:{direction:key,closedAt:null},data:{level:'warning'}});
  } else {
    await tx.integrationIncident.updateMany({where:{direction:key,closedAt:null},data:{closedAt:new Date()}});
  }
  await put(tx,key,next);
}
export function connectionHost() {
  try {
    const url=new URL(process.env.TARIFNIK_ADDRESS_CHECK_API_URL||'');
    if(url.protocol==='https:' && !url.port && (url.hostname==='tarifnik.ru'||url.hostname.endsWith('.tarifnik.ru'))) return url.hostname;
  } catch {}
  return null;
}
async function probe(host:string) {
  return new Promise<boolean>(resolve=>{
    const stream=connect({host,port:443,servername:host,rejectUnauthorized:true});
    const done=(ok:boolean)=>{clearTimeout(timer);stream.destroy();resolve(ok)};
    const timer=setTimeout(()=>done(false),8000);
    stream.once('secureConnect',()=>done(stream.authorized));
    stream.once('error',()=>done(false));
  });
}
function capabilities(){
  const enabled=process.env.INTEGRATION_MONITOR_ENABLED==='true';
  return {tarifnik:enabled && !!connectionHost(),dadata:enabled && !!(process.env.DADATA_TOKEN && process.env.DADATA_SECRET)};
}

@Injectable()
export class IntegrationMonitor {
  constructor(private readonly db:PrismaService, private readonly mail:NotificationsService){}
  async site(id:string) {
    const site=await this.db.site.findFirst({where:{id,slug:'domru-site'},select:{id:true}});
    if(!site) throw new NotFoundException('Сайт не найден');
    return site;
  }
  async record(direction:string,session:string,ok:boolean,immediate=false,until=0,errorClass?:string) {
    if(!this.db?.integrationState) return;
    const key=createHash('sha256').update(session||randomUUID()).digest('hex').slice(0,20);
    const now=Date.now();
    await this.db.$transaction(async tx=>{
      await lock(tx,direction);
      const old=await read(tx,direction);
      const poll=direction==='statistics'||direction==='balance';
      const next=poll?advanceStatistics(old,ok,now,immediate):advanceMethod(old,key,ok,now,immediate,errorClass);
      const limitedUntil=Math.max(until,old?.limitedUntil??0);
      if(limitedUntil>now) next.limitedUntil=next.until=limitedUntil;
      if(!ok && direction==='telegram' && next.level==='critical'){
        next.until=now+30000;
        if(!next.errorClass)next.errorClass='partial';
      }
      if(!ok && (['coverage','contract','phone'].includes(direction)||direction.startsWith('profile:')) && next.level==='critical') {
        const n=old?.probes??0;
        next.probes=n+1;
        next.until=Math.max(until,old?.until??0,now+[1,5,10,15][Math.min(n,3)]*60000);
      }
      if(ok && !poll && direction!=='telegram' && (old?.level==='critical' || old?.recovery)) {
        next.recovery=(old.recovery??0)+1;
        if(next.recovery<=30) next.until=Math.max(limitedUntil,now+(next.recovery<=5?5000:2000));
        else next.recovery=0;
      }
      await updateSignal(tx,direction,next);
      if(!ok&&['delivery','telegram','phone','contract','coverage'].includes(direction)){
        const incident=await tx.integrationIncident.findFirst({where:{direction,closedAt:null}});
        const lead=await tx.lead.findUnique({where:{id:session},select:{number:true}});
        if(incident && lead){
          const key='incident:'+incident.id+':lead:'+lead.number;
          await tx.integrationState.upsert({where:{key},create:{key,data:{at:now,number:lead.number,event:'affected'}},update:{}});
        }
      }
      if(ok && ['coverage','delivery'].includes(direction)) {
        await lock(tx,'tarifnik');
        const prev=await read(tx,'tarifnik');
        await updateSignal(tx,'tarifnik',{...connectionState(prev,true,true),actual:now,lastSuccess:now,checked:prev?.checked});
      }
    });
    if(!ok && (immediate||direction==="telegram"))void this.dispatchMail();
  }
  async coverageLimit() {
    const until=(await read(this.db,'coverage'))?.limitedUntil;
    return until && until>Date.now() ? Math.ceil((until-Date.now())/1000) : null;
  }
  async waitUntil(direction:string) {
    if(!this.db?.integrationState) return null;
    return this.db.$transaction(async tx=>{
      await lock(tx,direction);
      const s=await read(tx,direction);
      if(!s) return null;
      const now=Date.now();
      if(s.until && s.until>now) return new Date(s.until);
      if(s.level==='critical'||s.recovery) await put(tx,direction,{...s,until:now+60000});
      return null;
    });
  }
  private async updateFunds(tx:Tx,now:number,refresh=true) {
    await lock(tx,'funds');
    const config=await tx.integrationState.findUnique({where:{key:'settings'}});
    const samples=await tx.integrationUsage.findMany({where:{at:{gte:new Date(now-32*day)}},orderBy:{at:'asc'}});
    const summary=usageSummary(samples,now,validSettings(config?.data)?config.data:defaults);
    if(refresh && (summary.balanceAt||summary.statisticsAt)) await updateSignal(tx,'funds',{
      level:summary.level,checked:now,notice:summary.notice,failures:0,
    });
    return {samples,summary};
  }
  async settings(siteId:string,body:{revision?:number;settings?:unknown;patch?:unknown;confirmed?:boolean}) {
    await this.site(siteId);
    if(!body || (body.patch===undefined?!validSettings(body.settings):body.settings!==undefined) || !Number.isSafeInteger(body.revision)) throw new BadRequestException('Проверьте значения настроек');
    return this.db.$transaction(async tx=>{
      await lock(tx,'settings');
      const current=await tx.integrationState.findUnique({where:{key:'settings'}});
      const before=validSettings(current?.data)?current.data:defaults;
      const config=body.patch===undefined?body.settings:applyPreference(before,body.patch);
      if(!validSettings(config))throw new BadRequestException('Проверьте значения настроек');
      const critical=body.patch===undefined||Object.keys(body.patch??{}).some(k=>['first','sound','pauseUntil'].includes(k));
      if(critical&&(current?.revision??0)!==body.revision) throw new ConflictException('Настройки изменились. Обновите данные.');
      if(((!config.first && before.first)||(!config.sound && before.sound)||config.pauseUntil!==before.pauseUntil) && body.confirmed!==true) {
        throw new BadRequestException('Подтвердите отключение');
      }
      if(config.pauseUntil!==before.pauseUntil && await activeDelivery(tx)){
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('domru-bot-owner'))`;
        const binding=await tx.integrationState.findUnique({where:{key:'telegram:owner'}});
        const owner=binding?.data as {mode?:string;generation?:string}|null;
        if(owner?.mode==='verified' && owner.generation) await put(tx,'telegram:pause',{generation:owner.generation,until:config.pauseUntil});
      }
      const result=await put(tx,'settings',config);
      if((['money','reserve','usage'] as const).some(key=>config[key].some((n,i)=>n!==before[key][i])))
        await this.updateFunds(tx,Date.now());
      return {revision:result.revision,settings:config};
    });
  }
  async alerts() {
    const [active,states]=await Promise.all([
      this.db.integrationIncident.findMany({where:{closedAt:null},orderBy:[{openedAt:'desc'},{id:'asc'}]}),
      this.db.integrationState.findMany({where:{key:{in:['statistics','balance','suggest','phone','funds']}}}),
    ]);
    const state=states.find(s=>s.key==='funds')?.data as unknown as Signal|undefined;
    let notice=state?.notice;
    if(notice===undefined && active.some(i=>i.direction==='funds')){
      // Older observations predate the stored explanation. Only read until the next regular poll.
      const now=Date.now();
      const [samples,config]=await Promise.all([
        this.db.integrationUsage.findMany({where:{at:{gte:new Date(now-32*day)}}}),
        this.db.integrationState.findUnique({where:{key:'settings'}}),
      ]);
      notice=usageSummary(samples,now,validSettings(config?.data)?config.data:defaults).notice;
    }
    const items=groupIncidents(active,Object.fromEntries(states.map(s=>[s.key,(s.data as unknown as Signal).errorClass])))
      .map(item=>item.directions.includes('funds')?{...item,notice}:item);
    return {items,count:items.length,critical:items.filter(i=>['critical','empty'].includes(i.level)).map(i=>i.id)};
  }
  async snapshot(siteId:string) {
    await this.site(siteId);
    const now=Date.now();
    const flow={intakeVersion:2,launchWindow:leadWindow()};
    const [records,incidents,usage,channel,groups,transfers,latest,profiles,boundary,events,tasks]=await Promise.all([
      this.db.integrationState.findMany({where:{key:{in:['tarifnik','coverage','contract','delivery','phone','suggest','balance','statistics','funds','telegram','telegram-process','settings','telegram:owner',telegramDeliveryKey]}}}),
      this.db.integrationIncident.findMany({orderBy:[{closedAt:{sort:'desc',nulls:'first'}},{openedAt:'desc'}],take:100}),
      this.db.integrationUsage.findMany({where:{at:{gte:new Date(now-32*day)}},orderBy:{at:'asc'}}),
      this.db.leadChannel.findUnique({where:{siteId}}),
      this.db.lead.groupBy({by:['groupOutcome'],where:{siteId,...flow,groupEndedAt:null},_count:true,_min:{createdAt:true}}),
      transferSummary(this.db,siteId,now),
      this.db.lead.findFirst({where:{siteId,...flow,deliveryConfirmedAt:{not:null}},orderBy:{deliveryConfirmedAt:'desc'},select:{deliveryConfirmedAt:true}}),
      this.db.lead.groupBy({by:['profileIssue','cityId'],where:{siteId,...flow,profileIssue:{not:null},groupEndedAt:null},_count:true}),
      this.db.leadRetentionState.findUnique({where:{siteId}}),
      this.db.leadDecisionEvent.findMany({
        where:{lead:{siteId,...flow},type:{in:['RECEIPT_CONFLICT','CHANNEL','TRANSFER','LATE_API_RECEIPT','DELIVERY_RECONCILIATION','QUEUE_AGE']}},
        select:{lead:{select:{number:true}},type:true,outcome:true,createdAt:true},
        orderBy:[{createdAt:'desc'},{id:'desc'}],take:5,
      }),
      this.db.lead.findMany({where:{siteId,...flow,groupEndedAt:null,groupOutcome:{in:['review','reconcile']}},
        select:{number:true,groupOutcome:true,createdAt:true},orderBy:[{createdAt:'asc'},{id:'asc'}],take:4}),
    ]);
    const cities=await this.db.city.findMany({where:{id:{in:profiles.flatMap(p=>p.cityId?[p.cityId]:[])}},select:{id:true,name:true}});
    const config=records.find(r=>r.key==='settings');
    const settings=validSettings(config?.data)?config.data:defaults;
    const owner=records.find(r=>r.key==='telegram:owner')?.data as {mode?:string}|undefined;
    const channelStart=readDeliveryBoundary(records.find(r=>r.key===telegramDeliveryKey)?.data);
    const telegramDelivery={binding:owner?.mode??'none',enabled:!!channelStart && process.env.TELEGRAM_CARDS_ENABLED==='true'};
    const signals=Object.fromEntries(records.filter(r=>r.key!=='settings' && !r.key.startsWith('telegram:')).map(r=>{
      const s=r.data as unknown as Signal;
      return [r.key,{level:s.lastSuccess && now-s.lastSuccess>day && s.level==='ok'?'stale':s.level,
        checked:s.checked,lastSuccess:s.lastSuccess,until:s.until,failures:s.failures}];
    }));
    const state=channel?.state as {mode?:string;next?:number}|null;
    const summary=usageSummary(usage,now,settings);
    return {checkedAt:now,telegramDelivery,signals,incidents,settings,revision:config?.revision??0,usage:summary,
      alerts:groupIncidents(incidents,Object.fromEntries(records.map(s=>[s.key,(s.data as unknown as Signal).errorClass])))
        .map(item=>item.directions.includes('funds')?{...item,notice:summary.notice}:item),
      events:events.map(({lead,...event})=>({...event,reference:leadReference(lead.number)})),
      tasks:tasks.map(({number,...task})=>({...task,reference:leadReference(number)})),
      capabilities:capabilities(),groups,transfers,latest:latest?.deliveryConfirmedAt,mode:state?.mode,next:state?.next,
      processing:process.env.LEAD_PROCESSING_V2==='true',transfer:process.env.LEAD_TRANSFER_V2==='true',
      profiles:profiles.map(p=>({city:cities.find(c=>c.id===p.cityId)?.name,count:p._count})),boundary};
  }
  async run(direction:'tarifnik'|'dadata',manual:boolean) {
    if(!capabilities()[direction]) {
      if(manual) throw new BadRequestException('Внешняя проверка не настроена');
      return {skipped:true};
    }
    const now=Date.now();
    const reserved=await this.db.$transaction(async tx=>{
      await lock(tx,direction);
      const state=await read(tx,direction);
      const slot='schedule:'+direction;
      const last=await read(tx,slot);
      const due=manual?(last?.checked??0)+60000:nextProbe(last?.checked,state?.actual);
      if(now<Math.max(due,last?.until??0)) return false;
      await put(tx,slot,{checked:now,until:now+60000});
      return true;
    });
    if(!reserved) {
      if(manual) throw new ConflictException('Проверка уже выполнялась. Повторите позже.');
      return {skipped:true};
    }
    if(direction==='tarifnik') {
      const ok=await probe(connectionHost()!);
      await this.db.$transaction(async tx=>{
        await lock(tx,direction);
        const old=await read(tx,direction);
        if((old?.actual??0)>=now) return;
        await updateSignal(tx,direction,{...old,...connectionState(old,ok),checked:now,lastSuccess:ok?now:old?.lastSuccess});
      });
    } else await this.usage(now);
    return {skipped:false};
  }
  private async usage(now:number){
    let until=0;
    const fetchStats=async(path:string,key:string)=>{
      let immediate=false;
      try {
        const response=await fetch('https://dadata.ru/api/v2/'+path,{
          headers:{Authorization:'Token '+process.env.DADATA_TOKEN,'X-Secret':process.env.DADATA_SECRET!,Accept:'application/json'},
          signal:AbortSignal.timeout(10000),redirect:'error',
        });
        immediate=[401,403].includes(response.status);
        if(response.status===429) until=Math.max(until,now+(retrySeconds(response)??60)*1000);
        if(!response.ok) throw new Error();
        const raw=await response.json() as {balance?:number;services?:{suggestions:number};remaining?:{suggestions:number}};
        if(key==='balance'? !Number.isFinite(raw.balance) :
          ![raw.services?.suggestions,raw.remaining?.suggestions].every(v=>Number.isSafeInteger(v)&&v!>=0)) throw new Error();
        await this.record(key,String(now),true);
        return raw;
      } catch {
        await this.record(key,String(now),false,immediate,until);
        return null;
      }
    };
    const [money,stats]=await Promise.all([fetchStats('profile/balance','balance'),fetchStats('stat/daily','statistics')]);
    if(until>now) await put(this.db,'schedule:dadata',{checked:now,until});
    const at=new Date(Math.floor(now/hour)*hour);
    const update={balance:money?.balance,used:stats?.services?.suggestions,remaining:stats?.remaining?.suggestions};
    await this.db.integrationUsage.upsert({where:{at},create:{at,...update},update});
    const {samples,summary}=await this.db.$transaction(tx=>this.updateFunds(tx,now,!!(money||stats)));
    const yesterday=new Date(Math.floor((now+3*hour)/day)*day-day);
    const last=samples.filter(r=>+r.at>=+yesterday-3*hour && +r.at<+yesterday+21*hour).at(-1);
    if(last) {
      const complete=summary.spentYesterday?.hours===24;
      const data={spent:complete?summary.spentYesterday!.spent:null,balance:last.balance,used:last.used,remaining:last.remaining,complete};
      await this.db.integrationDaily.upsert({where:{day:yesterday},create:{day:yesterday,...data},update:data});
    }
  }
  async heartbeat(blocked:boolean,failures:number,received:number|null,invalidToken=false){
    const checked=Date.now();
    await this.db.$transaction(async tx=>{
      await lock(tx,'telegram-process');
      const old=await read(tx,'telegram-process');
      const lastSuccess=received??old?.lastSuccess;
      const since=lastSuccess??old?.until??checked;
      const age=checked-since;
      const level=blocked||invalidToken||age>300000?'critical':age>120000?'warning':lastSuccess?'ok':'starting';
      await updateSignal(tx,'telegram-process',{level,failures,checked,lastSuccess,until:lastSuccess?undefined:since,errorClass:blocked?'stopped':invalidToken?'token':undefined});
    });
  }
  async cardFailures(generation:string){
    await this.db.$transaction(async tx=>{
      await lock(tx,'telegram-card');
      const failures=await tx.telegramCard.count({where:{generation,attempt:{gte:4}}});
      await updateSignal(tx,'telegram-card',{level:failures?'critical':'ok',failures,checked:Date.now(),errorClass:'exhausted'});
    });
    if(this.mail)void this.dispatchMail();
  }
  async dispatchMail(){
    await flushNotices(this.db,this.mail).catch(()=>undefined);
  }
  async mailFallback(){
    await this.db.$transaction(async tx=>{
      await lock(tx,'telegram-process');
      const state=await read(tx,'telegram-process');
      if(state?.checked && state.checked<Date.now()-300000 && state.level!=='critical')
        await updateSignal(tx,'telegram-process',{...state,level:'critical'});
    });
    await this.dispatchMail();
  }
  async scheduled(){
    const notices=this.mailFallback().catch(()=>undefined);
    const results=await Promise.all([this.run('tarifnik',false),this.run('dadata',false)]);
    await notices;
    const cutoff=new Date(Date.now()-365*day);
    await Promise.all([this.db.telegramCard.deleteMany({where:{updatedAt:{lt:cutoff}}}),this.db.integrationUsage.deleteMany({where:{at:{lt:cutoff}}}),
      this.db.integrationIncident.deleteMany({where:{closedAt:{lt:cutoff}}})]);
    await this.db.integrationState.deleteMany({where:{key:{startsWith:'incident:'},updatedAt:{lt:cutoff}}});
    return results;
  }
}
