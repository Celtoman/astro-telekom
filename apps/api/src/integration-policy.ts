const hour=3600000, day=24*hour, moscow=3*hour;
export const defaults = {
  money:[500,200,100], reserve:[14,7,3], usage:[80,90,95],
  sounds:{accepted:true,decision:true,blocked:false,duplicate:false,reminder:true,technical:true,recovery:true,report:true},
  sound:true, night:true, nightStart:'23:00',nightEnd:'08:00',
  nightCritical:true, nightBalance:false, first:15, repeat:60, pauseUntil:0,
};
export type Settings = typeof defaults;
export function validSettings(raw:unknown): raw is Settings {
  if(!raw || typeof raw!=='object' || Array.isArray(raw)) return false;
  const s=raw as Settings;
  const scale=(list:number[])=>Array.isArray(list) && list.length===3 &&
    list.every(n=>Number.isSafeInteger(n) && n>0 && n<=1000000) && list[0]>list[1] && list[1]>list[2];
  const clock=(time:string)=>typeof time==='string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
  return Object.keys(s).length===Object.keys(defaults).length && Object.keys(defaults).every(k=>Object.hasOwn(s,k))
    && scale(s.money) && scale(s.reserve) && Array.isArray(s.usage) && scale([...s.usage].reverse()) && s.usage[2]<100
    && [s.sound,s.night,s.nightCritical,s.nightBalance].every(b=>typeof b==='boolean')
    && !!s.sounds && typeof s.sounds==='object' && Object.keys(s.sounds).length===8
    && Object.keys(defaults.sounds).every(k=>typeof s.sounds[k as keyof typeof s.sounds]==='boolean')
    && clock(s.nightStart) && clock(s.nightEnd) && s.nightStart!==s.nightEnd
    && [0,5,10,15,30,45,60].includes(s.first) && [0,15,30,60,120,180,360].includes(s.repeat)
    && Number.isSafeInteger(s.pauseUntil) && s.pauseUntil>=0 && s.pauseUntil<=8640000000000000;
}
export type FundsNotice = { reason: string; title: string; detail: string };
export interface Signal {
  notice?:FundsNotice|null;
  level:string; failures:number; lastSuccess?:number; checked?:number; actual?:number;
  errorClass?:string; limitedUntil?:number;
  sessions?:Record<string,number>; until?:number; recovery?:number; probes?:number;
}
export function nextProbe(checked=0,actual=0) {return Math.max(checked,actual)+hour;}
export function connectionState(previous:Signal|null, success:boolean, real=false):Signal {
  if(real && success) return {level:'ok',failures:0};
  if(success) return {level:previous && ['critical','warning','restored'].includes(previous.level)?'restored':'connected',failures:0};
  const failures=(previous?.failures??0)+1;
  return {level:failures>=2?'critical':'warning',failures};
}
export function advanceMethod(old:Signal|null,key:string,ok:boolean,now:number,immediate=false,errorClass?:string):Signal {
  if(ok) return {level:'ok',failures:0,lastSuccess:now,checked:now};
  const previous=errorClass && old?.errorClass!==errorClass ? {} : old?.sessions??{};
  const sessions=Object.fromEntries(Object.entries(previous).filter(([,at])=>now-at<300000));
  sessions[key]=now;
  const failures=Object.keys(sessions).length;
  return {errorClass,level:immediate||failures>=3||old?.level==='critical'||old?.recovery?'critical':'warning',
    failures,lastSuccess:old?.lastSuccess,checked:now,sessions:Object.fromEntries(Object.entries(sessions).slice(-5))};
}
type Sample={at:Date;balance:number|null;used:number|null;remaining:number|null};
export function usageSummary(input:Sample[],now:number,settings:Settings) {
  const rows=[...input].sort((a,b)=>+a.at-+b.at);
  const recent=[...rows].reverse();
  const money=recent.find(r=>r.balance!=null), stats=recent.find(r=>r.used!=null);
  const balance=money?.balance??null,used=stats?.used??null,remaining=stats?.remaining??null;
  const today=Math.floor((now+moscow)/day)*day-moscow;
  const totals=new Map<number,{spent:number;hours:number}>();
  for(let i=1;i<rows.length;i++){
    const a=rows[i-1],b=rows[i],dt=+b.at-+a.at;
    if(a.balance==null||b.balance==null||dt!==hour) continue;
    const start=Math.floor((+a.at+moscow)/day)*day-moscow;
    if(start>=today) continue;
    const entry=totals.get(start)??{spent:0,hours:0};
    entry.hours++;
    entry.spent+=Math.max(0,a.balance-b.balance);
    totals.set(start,entry);
  }
  const estimate=(length:number)=>{
    const data=[...totals].filter(([start,v])=>start>=today-length*day && v.hours===24);
    const spent=data.reduce((sum,[,v])=>sum+v.spent,0);
    return {count:data.length,days:balance==null||data.length<3||!spent?null:Math.floor(balance*data.length/spent),
      noSpend:data.length>=3&&!spent};
  };
  const week=estimate(7),month=estimate(30);
  const forecasts=[week.days,month.days].filter((n):n is number=>n!==null);
  const days=forecasts.length?Math.min(...forecasts):null;
  const pct=used!=null && remaining!=null && used+remaining>0 ? used/(used+remaining)*100 : null;
  const recentUsage=recent.filter(r=>r.used!=null && +r.at>=today && stats && +stats.at-+r.at<=3*hour);
  const base=recentUsage.at(-1);
  const speed=stats && base && +stats.at>+base.at ? (used!-base.used!)*hour/(+stats.at-+base.at) : 0;
  const hours=speed>0 && remaining!==null?remaining/speed:null;
  const severity=(match:(index:number)=>boolean)=>[2,1,0].find(i=>match(i))??-1;
  const cash=severity(i=>balance!==null && balance<=settings.money[i]);
  const reserve=severity(i=>days!==null && days<=settings.reserve[i]);
  const quota=severity(i=>pct!==null && pct>=settings.usage[i]);
  const risk=hours!==null && now+hours*hour<today+day ? (hours<1?2:1):-1;
  const highest=Math.max(cash,reserve,quota,risk);
  const number=(n:number,digits=0)=>n.toLocaleString('ru-RU',{minimumFractionDigits:digits,maximumFractionDigits:digits});
  const reasons:FundsNotice[]=[];
  if(balance!==null && balance<=0) reasons.push({reason:'money',title:'Баланс DaData исчерпан',detail:number(balance,2)+' ₽'});
  if(remaining===0) reasons.push({reason:'quota',title:'Лимит подсказок DaData исчерпан',detail:'Осталось 0 подсказок'});
  const empty=reasons.length>0;
  if(!empty && highest>=0){
    if(cash===highest && balance!==null) reasons.push({reason:'money',title:'Низкий баланс DaData',
      detail:number(balance,2)+' ₽ · порог '+number(settings.money[cash])+' ₽'});
    if(reserve===highest && days!==null) reasons.push({reason:'reserve',title:'Малый запас средств DaData',
      detail:'По прогнозу '+number(days)+' дн. · порог '+number(settings.reserve[reserve])+' дн.'});
    if(quota===highest && pct!==null) reasons.push({reason:'quota',title:'Мало подсказок DaData',
      detail:'Использовано '+number(pct,1)+' % · порог '+number(settings.usage[quota])+' %'});
    if(risk===highest && hours!==null) reasons.push({reason:'speed',title:'Подсказки DaData могут закончиться до полуночи',
      detail:'По прогнозу осталось '+number(Math.ceil(hours*60))+' мин · '+(risk===2?'менее часа':'до конца дня')});
  }
  const notice=reasons.length ? { ...reasons[0], detail:reasons.map((r,i)=>i?r.title+' · '+r.detail:r.detail).join('. ') } : null;
  return {balance,used,remaining,days,week,month,hours,pct,notice,
    balanceAt:money?.at??null,statisticsAt:stats?.at??null,spentYesterday:totals.get(today-day)??null,
    level:empty?'empty':['ok','warning','low','critical'][highest+1]};
}

// Statistics polls are sequential measurements, not lead sessions in a five-minute window.
export function advanceStatistics(old:Signal|null,ok:boolean,now:number,denied=false):Signal {
  if(ok) return {level:'ok',failures:0,lastSuccess:now,checked:now};
  const failures=(old?.failures??0)+1;
  return {failures,checked:now,lastSuccess:old?.lastSuccess,
    level:denied?'critical':failures>=3?'warning':'stale',
    errorClass:denied?'dadata-access':undefined};
}

type Incident={id:string;direction:string;level:string;openedAt:Date;closedAt:Date|null};
export function groupIncidents(rows:Incident[],causes:Record<string,string|undefined>){
  const groups=new Map<string,{id:string;directions:string[];level:string;openedAt:Date}>();
  for(const row of rows){
    if(row.closedAt)continue;
    const shared=['statistics','balance','suggest','phone'].includes(row.direction)
      && causes[row.direction]==='dadata-access';
    const key=shared?'access':row.id;
    const current=groups.get(key);
    if(!current) groups.set(key,{id:row.id,directions:[row.direction],level:row.level,openedAt:row.openedAt});
    else {
      current.directions.push(row.direction);
      current.id=[current.id,row.id].sort().join('.');
      if(current.openedAt>row.openedAt) current.openedAt=row.openedAt;
      if(['critical','empty'].includes(row.level))current.level=row.level;
    }
  }
  return [...groups.values()];
}

export function applyPreference(current:Settings,patch:unknown):Settings|null{
  if(!patch||typeof patch!=='object'||Array.isArray(patch))return null;
  const keys=Object.keys(patch);
  if(keys.length!==1 && keys.sort().join(',')!=='nightEnd,nightStart')return null;
  if(!keys.every(key=>Object.hasOwn(defaults,key)))return null;
  const next={...current,...patch};
  if('sounds' in patch){
    const sounds=patch.sounds;
    if(!sounds||typeof sounds!=='object'||Array.isArray(sounds)||Object.keys(sounds).length!==1)return null;
    next.sounds={...current.sounds,...sounds};
  }
  return validSettings(next)?next:null;
}
