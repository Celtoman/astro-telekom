import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '../generated';
import { leadReference } from './lead-reference';
import { leadCutoff } from './lead-retention';
import { leadWindow } from './lead-launch';
import { range } from './telegram-search';

const systems:Record<string,string[]>={
  telegram:['telegram','telegram-process','telegram-card'],
  tarifnik:['tarifnik','delivery','coverage','receipt-conflict','phone-unverified'],
  dadata:['funds','statistics','balance','phone','suggest'],
  domru:['contract'],
};

export async function incidents(db:Prisma.TransactionClient, input:{period?:unknown;filter?:string;offset?:number;incident?:string}){
  const filter=input.filter||'all';
  const id=input.incident;
  if((filter!=='all'&&!Object.hasOwn(systems,filter))||
    (id!==undefined && (typeof id!=='string'||!/^[a-z0-9-]{1,40}$/.test(id))))throw new BadRequestException();
  const offset=Number.isSafeInteger(input.offset)&&input.offset!>=0?Math.min(input.offset!,100000):0;
  const {start,end}=range(input.period??30,new Date());
  const where:Prisma.IntegrationIncidentWhereInput=id?{id}:{
    openedAt:{lt:end},OR:[{closedAt:null},{closedAt:{gte:start}}],
    ...(filter==='all'?{}:{direction:{in:systems[filter]}}),
  };
  const [total,active,items]=await Promise.all([
    db.integrationIncident.count({where}),
    db.integrationIncident.count({where:{...where,closedAt:null}}),
    db.integrationIncident.findMany({where,orderBy:[{closedAt:{sort:'desc',nulls:'first'}},{openedAt:'desc'},{id:'desc'}],
      skip:id?0:offset,take:id?1:5}),
  ]);
  if(!id)return {total,active,items,offset};
  if(!items.length)throw new BadRequestException();
  const prefix='incident:'+id+':';
  const events=await db.integrationState.findMany({where:{key:{startsWith:prefix}},select:{data:true}});
  const facts=events.map(x=>x.data as {at:number;event:string;number?:number});
  const numbers=[...new Set(facts.flatMap(x=>x.number?[x.number]:[]))];
  const leads=numbers.length?await db.lead.findMany({where:{site:{slug:'domru-site'},intakeVersion:2,
    launchWindow:leadWindow(),createdAt:{gt:leadCutoff(new Date())},number:{in:numbers}},select:{number:true}}):[];
  const valid=new Set(leads.map(l=>l.number));
  const history=facts.sort((a,b)=>a.at-b.at).map(e=>({event:e.event,at:e.at,
    reference:e.number&&valid.has(e.number)?leadReference(e.number):undefined}));
  return {item:items[0],offset,events:history.slice(offset,offset+5),more:offset+5<history.length,
    affected:valid.size};
}
