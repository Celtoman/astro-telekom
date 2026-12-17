import { leadWindow } from './lead-launch';
import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../generated';
import { leadReference, numberFromQuery } from './lead-reference';
import { journalPeriod } from './lead-journal';
import { leadCutoff } from './lead-retention';

const day=86400000;
export function range(period:unknown,now:Date){
  const first=new Date(+now+3*3600000);
  const midnight=Date.UTC(first.getUTCFullYear(),first.getUTCMonth(),first.getUTCDate())-3*3600000;
  const month=(shift:number)=>new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+shift,1)-3*3600000);
  if(Array.isArray(period)&&period.length===2&&period.every(p=>typeof p==='string'))return journalPeriod(period[0],period[1]);
  if(period==='month')return {start:month(0),end:month(1)};
  if(period==='last')return {start:month(-1),end:month(0)};
  if(period==='yesterday')return {start:new Date(midnight-day),end:new Date(midnight)};
  if(period==='all'||period==null)return {start:leadCutoff(now),end:new Date(midnight+day)};
  if(period!==1&&period!==7&&period!==30)throw new BadRequestException('Проверьте период');
  return {start:new Date(midnight-(period-1)*day),end:new Date(midnight+day)};
}
export function lookup(value:string){
  const text=value.trim().replace(/^[№#]\s*/,'');
  const number=numberFromQuery(text);
  if(number!==null)return {number};
  if(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(text))return {external:text.toLowerCase()};
  const phone=text.replace(/[\s()+-]/g,'');
  if(/^(?:[78])?\d{10}$/.test(phone))return {phone:'7'+phone.slice(-10)};
  return {address:text};
}
const dimensions=['status','city','type','category','origin','tariff','device','reason','block','method'] as const;
type Axis=typeof dimensions[number];
export type BrowserInput = {filters?:Partial<Record<Axis,string>>;facet?:Axis;query?:string;period?:unknown;offset?:number;cityQuery?:string};
type Result={count:number;items:{number:number;createdAt:Date;outcome:string;reasons:string[]}[];options:{value:string;count:number}[]};
export async function searchTelegram(db:Pick<Prisma.TransactionClient,'$queryRaw'>,input:BrowserInput,now=new Date()){
  const {start,end}=range(input.period,now);
  const filters=input.filters??{};
  const axis=input.facet;
  if((axis&&!dimensions.includes(axis))||typeof filters!=='object'||Array.isArray(filters)||
     Object.keys(filters).some(k=>!dimensions.includes(k as Axis))||
     Object.values(filters).some(v=>typeof v!=='string'||v.length>300)||
     (input.query!=null && (typeof input.query!=='string'||input.query.length>200))||
     (input.cityQuery!=null && (typeof input.cityQuery!=='string'||input.cityQuery.length>80)))throw new BadRequestException();
  const offset=Number.isSafeInteger(input.offset)&&input.offset!>0?Math.min(input.offset!,100000):0;
  const q=lookup(input.query??'');
  const clauses=[Prisma.sql`s.slug='domru-site' AND l."intakeVersion"=2 AND l."launchWindow"=${leadWindow()}
    AND l."createdAt">${leadCutoff(now)} AND l."createdAt">=${start} AND l."createdAt"<${end}`];
  if(q.number!=null)clauses.push(Prisma.sql`l.number=${q.number}`);
  if(q.phone)clauses.push(Prisma.sql`l.phone=${q.phone}`);
  if(q.external)clauses.push(Prisma.sql`lower(l."externalLeadId")=${q.external}`);
  if(q.address)clauses.push(Prisma.sql`strpos(replace(lower(l.address),'ё','е'),replace(lower(${q.address}),'ё','е'))>0`);
  if(axis==='city'&&input.cityQuery)clauses.push(Prisma.sql`strpos(replace(lower(c.name),'ё','е'),replace(lower(${input.cityQuery}),'ё','е'))>0`);
  const filtersSql=dimensions.flatMap(key=>{
    if(!filters[key]||axis===key||(['category','type'].includes(axis??'')&&['category','type'].includes(key)))return [];
    return [Prisma.sql`${filters[key]}=ANY(${Prisma.raw('f."'+key+'"')})`];
  });
  const facets=axis?Prisma.sql`SELECT x.value,count(*)::int AS count FROM result CROSS JOIN LATERAL
    (SELECT DISTINCT unnest(${Prisma.raw('"'+axis+'"')}) AS value) x WHERE x.value IS NOT NULL AND x.value<>''
    GROUP BY x.value ORDER BY count(*) DESC,x.value LIMIT 11 OFFSET ${offset}`:Prisma.sql`SELECT NULL::text AS value,0 AS count WHERE false`;
  const [data]=await db.$queryRaw<Result[]>`
    WITH facts AS (
      SELECT l.number,l."createdAt",l."groupOutcome" AS outcome,l."routingReasons" AS reasons,
        ARRAY[c.name] AS city,ARRAY[l."intakeType"] AS type,ARRAY[l."intakeCategory"] AS category,
        ARRAY[coalesce(l."deviceType",'unknown')] AS device,
        ARRAY[coalesce(l."interestSnapshot"->>'tariffName',l."configurationSnapshot"#>>'{tariff,name}','none')] AS tariff,
        ARRAY[CASE WHEN l."groupOutcome" IN ('review','reconcile') THEN 'review'
          WHEN l."groupOutcome" IN ('waiting','pending','sending','ready') THEN 'processing'
          WHEN l."groupOutcome" IN ('closed','unconfirmed','delivered','duplicate') THEN l."groupOutcome" ELSE 'blocked' END,
          CASE WHEN l."groupOutcome"='reconcile' THEN 'reconcile' END] AS status,
        ARRAY[CASE WHEN l."groupOutcome" IN ('invalid_phone','no_coverage','active_contract','customer_refusal','inherited')
          THEN CASE WHEN l."groupOutcome"='inherited' THEN l."routingReasons"[1] ELSE l."groupOutcome" END END] AS block,
        ARRAY(SELECT DISTINCT x FROM unnest(l."routingReasons"||ARRAY(
          SELECT jsonb_array_elements_text(e.evidence->'reasons') FROM "LeadDecisionEvent" e
          WHERE e."leadId"=l.id AND jsonb_typeof(e.evidence->'reasons')='array'
        )) x WHERE x NOT IN ('first','refresh')) AS reason,
        ARRAY[CASE WHEN l."groupOutcome"='delivered' AND NOT EXISTS(
          SELECT FROM "LeadDecisionEvent" e WHERE e."leadId"=l.id AND e.type='OWNER_DECISION') THEN 'automatic' END]
          ||ARRAY(SELECT DISTINCT CASE WHEN e.outcome IN ('approve','approve_exception') THEN 'approved'
            WHEN e.outcome='confirm_delivery' THEN 'confirmed' WHEN e.outcome='retry_delivery' THEN 'retry' END
            FROM "LeadDecisionEvent" e WHERE e."leadId"=l.id AND e.type='OWNER_DECISION' AND l."groupOutcome"='delivered') AS method,
        ARRAY[CASE WHEN src ~ '(^|[./])(ya|yandex)([./]|$)' THEN 'Яндекс'
          WHEN src ~ '(^|[./])google([./]|$)' THEN 'Google'
          WHEN src ~ '(^|[./])(t[.]me|telegram|whatsapp)([./]|$)' THEN 'Мессенджеры'
          WHEN src ~ '(^|[./])(vk|ok)([./]|$)' THEN 'Социальные сети'
          WHEN src='' THEN 'Прямой' ELSE 'Другой переход' END] AS origin
      FROM "Lead" l JOIN "Site" s ON l."siteId"=s.id LEFT JOIN "City" c ON c.id=l."cityId"
      CROSS JOIN LATERAL (SELECT lower(coalesce(l."attributionSnapshot"#>>'{firstTouch,utm,utm_source}',
        l."attributionSnapshot"#>>'{firstTouch,referrer}','')) AS src) source
      WHERE ${Prisma.join(clauses,' AND ')}
    ),result AS (SELECT * FROM facts f WHERE ${filtersSql.length?Prisma.join(filtersSql,' AND '):Prisma.sql`true`}),
    options AS (${facets}),page AS (
      SELECT number,"createdAt" AT TIME ZONE 'UTC' AS "createdAt",outcome,reasons
      FROM result ORDER BY "createdAt" DESC,number DESC LIMIT 5 OFFSET ${offset})
    SELECT (SELECT count(*)::int FROM result) AS count,
      coalesce((SELECT jsonb_agg(page ORDER BY "createdAt" DESC,number DESC) FROM page),'[]'::jsonb) AS items,
      coalesce((SELECT jsonb_agg(options) FROM options),'[]'::jsonb) AS options`;
  return {...data,offset,items:data.items.map(row=>({...row,reference:leadReference(row.number)}))};
}
