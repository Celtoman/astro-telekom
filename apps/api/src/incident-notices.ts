import type { Prisma } from '../generated';
import type { NotificationsService } from './notifications.service';

type DB=Prisma.TransactionClient;
const minute=60_000;
const prefix='technical:';
export type Notice={
  id:string; direction:string; opened:number; immediate:boolean; sent?:number;
  ended?:number; sequence:number; lease?:number; retry?:number; reason?:string;
  payload?:{minutes:number;reason?:string};
};
export function due(n:Notice,now:number) {
  if ((n.lease??0)>now || (n.retry??0)>now) return false;
  if (n.ended) return !!n.sent;
  if (n.sent) return now-n.sent>=240*minute;
  const delay=n.immediate?0:n.direction.startsWith('telegram')?10:60;
  return now-n.opened>=delay*minute;
}

export async function noticeEvent(db:DB,id:string,event:string,at=Date.now()) {
  await db.integrationState.upsert({where:{key:'incident:'+id+':'+event+':'+at},
    create:{key:'incident:'+id+':'+event+':'+at,data:{event,at}},update:{}});
}

// Delivery is claimed with a revision, outside network I/O. A retry reuses the same provider key.
export async function syncNotice(db:DB,incident:{id:string;direction:string;openedAt:Date},reason?:string) {
  const {id,direction}=incident;
  if(!['telegram','telegram-process','telegram-card','tarifnik','delivery','coverage'].includes(direction))return;
  const key=prefix+id;
  const existing=await db.integrationState.findUnique({where:{key}});
  const immediate=['owner','token','config','stopped','exhausted','partial'].includes(reason??'');
  if(existing){
    const value=existing.data as unknown as Notice;
    if(immediate&&!value.immediate)await db.integrationState.updateMany({where:{key,revision:existing.revision},
      data:{data:{...value,immediate,reason},revision:{increment:1}}});
    return;
  }
  await db.integrationState.create({data:{key,data:{id,direction,opened:+incident.openedAt,reason,immediate,sequence:0}}});
}

export async function flushNotices(db:DB,mail:NotificationsService,now=Date.now()) {
  if(process.env.TELEGRAM_TECHNICAL_EMAIL_ENABLED!=='true')return;
  const records=await db.integrationState.findMany({where:{key:{startsWith:prefix}}});
  await Promise.allSettled(records.map(async record=>{
    const {key,revision}=record;
    const value=record.data as unknown as Notice;
    if((value.lease??0)>now)return;
    const incident=await db.integrationIncident.findUnique({where:{id:value.id}});
    if(!incident || (incident.closedAt && !value.immediate && !value.sent && !value.lease && !value.retry)){
      await db.integrationState.deleteMany({where:{key,revision}});
      return;
    }
    // A prior interrupted send must be resolved using the very same idempotency key.
    if(incident.closedAt && value.sent && !value.lease && !value.retry)value.ended=+incident.closedAt;
    if(!due(value,now))return;
    // Keep the content stable under one idempotency key even across process restarts.
    value.payload??={minutes:Math.floor(((value.ended||now)-value.opened)/minute),reason:value.reason};
    const claim=await db.integrationState.updateMany({where:{key,revision},
      data:{revision:{increment:1},data:{...value,lease:now+60_000}}});
    if(!claim.count)return;
    const where={key,revision:revision+1};
    try {
      await mail.notifyBotIncident(value.id+'-'+value.sequence,value.direction,!!value.ended,value.payload.minutes,value.payload.reason);
    } catch {
      await db.integrationState.updateMany({where,data:{revision:{increment:1},data:{...value,lease:0,retry:now+minute}}});
      return;
    }
    delete value.payload;
    await noticeEvent(db,value.id,value.ended?'mail-recovery':'mail',now);
    if(value.ended)await db.integrationState.deleteMany({where});
    else await db.integrationState.updateMany({where,data:{revision:{increment:1},
      data:{...value,lease:0,retry:0,sent:now,sequence:value.sequence+1}}});
  }));
}
