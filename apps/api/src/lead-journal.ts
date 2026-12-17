import { transferLabels } from './lead-journal-labels';
import { leadWindow, partnerFlow } from './lead-launch';
import { leadReference, numberFromQuery } from './lead-reference';
import { BadRequestException } from '@nestjs/common';
import { IsIn, IsOptional, Matches } from 'class-validator';
import { Prisma, type LeadStatus } from '../generated';
import { CursorPageQueryDto, decodeCursor, encodeCursor, pageSize, searchQuery } from './admin-pagination';
import { LEAD_REASON_CODES } from './lead-reasons';

const reasons = {
  accepted: ['created', 'created_duplicate', 'operator_verified'],
  blocked: [
    'duplicate_phone',
    'duplicate_address',
    'duplicate_unknown',
    'invalid_phone',
    'subscriber',
    'no_coverage',
    'non_sales',
    'customer_refusal',
  ],
  review: [
    'awaiting_send',
    'unknown_delivery',
    'missing_delivery',
    'address',
    'phone_error',
    'subscriber_error',
    'manual',
  ],
  processing: ['checking', 'delivery_pending'],
  resolved: ['manual_resolution','unconfirmed'],
};
export class LeadJournalQuery extends CursorPageQueryDto {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) to?: string;
  @IsOptional() @IsIn(Object.keys(transferLabels)) transfer?: keyof typeof transferLabels;
  @IsOptional() @IsIn(Object.keys(reasons)) outcome?: string;
  @IsOptional() @IsIn(Object.values(reasons).flat()) outcomeReason?: string;
  @IsOptional() @IsIn(['phone', 'address', 'subscriber', 'duplicate', 'delivery', 'routing']) stage?: string;
  @IsOptional() @IsIn(['accepted', 'queued', 'unknown', 'not_sent']) delivery?: string;
  @IsOptional() @IsIn(['true', 'false']) notificationFailed?: string;
  @IsOptional() @IsIn(['asc', 'desc']) sort?: string;
  @IsOptional() @IsIn(['true', 'false']) needsAttention?: string;
  @IsOptional() @IsIn(['NEW', 'IN_PROGRESS', 'CALL_LATER', 'CONNECTED', 'REJECTED']) status?: LeadStatus;
  @IsOptional() @IsIn([...LEAD_REASON_CODES, 'NONE']) reasonCode?: string;
}

export function journalPeriod(from?: string, to?: string) {
  function midnight(day?: string) {
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new BadRequestException('Укажите обе даты периода');
    const utc = new Date(day + 'T00:00:00Z');
    if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== day)
      throw new BadRequestException('Некорректная дата');
    return new Date(day + 'T00:00:00+03:00');
  }
  const start = midnight(from),
    last = midnight(to);
  if (start > last) throw new BadRequestException('Проверьте границы периода');
  return { start, end: new Date(last.getTime() + 86400000) };
}

type JournalRow = {
  recipient: 'simulator' | 'tarifnik';
  number: number;
  primaryNumber: number | null;
  checkResult:string;
  intakeType:string|null;
  placement:string|null;
  interest:string|null;
  cityName:string|null;
  groupOutcome:string|null;
  decisionSource:string|null;
  ownerCommand:string|null;
  ownerAt:string|null;
  firstPage:string|null;
  firstUtm:string|null;
  partnerAcceptedAt:string|null;
  changedFields:string|null;
  omittedFields:string|null;
  primaryId:string|null;
  repeatCount:number|null;
  nextAt:string|null;
  id: string;
  createdAt: string;
  phone: string;
  address: string | null;
  outcome: string;
  outcomeReason: string;
  stage: string;
  delivery: string;
  externalStatus: string | null;
  externalLeadId: string | null;
  deliveryConfirmedAt: string | null;
  reviewResolution: string | null;
  reviewResolvedAt: string | null;
  formName: string | null;
  pageUrl: string | null;
  source: string | null;
  notificationFailed: boolean;
  notificationStatus: string | null;
  processingStatus: string;
};
type Bucket = { outcome: string; reason: string; count: number; failed: number };
type JournalResult = { buckets: Bucket[]; items: JournalRow[]; total: number };
// Same predicate for the overview, paginated journal and its export. A late
// receipt belongs to the day of confirmation, regardless of lead creation.
function transferPredicate(key:keyof typeof transferLabels,start:Date,end:Date) {
  const active=Prisma.sql`l."intakeVersion"=2 AND l."launchWindow"=${leadWindow()}`;
  if(key==='sent')return Prisma.sql`${active} AND l."deliveryConfirmedAt">=${start} AND l."deliveryConfirmedAt"<${end}`;
  const queue=key==='reconcile'?Prisma.sql`l."groupOutcome"='reconcile'`:
    Prisma.sql`l."groupOutcome"='ready' AND (coalesce(l."deliveryNextAttempt",1)>1)=${key==='retry'}`;
  return Prisma.sql`${active} AND l."groupEndedAt" IS NULL AND ${queue}
    AND l."createdAt">=${start} AND l."createdAt"<${end}`;
}

export async function transferSummary(db:Pick<Prisma.TransactionClient,'$queryRaw'>,siteId:string,now:number) {
  const day=86400000;
  const start=new Date(Math.floor((now+10800000)/day)*day-10800000);
  const end=new Date(+start+day);
  const since=new Date(+start-365*day);
  const waiting=transferPredicate('wait',since,end), retry=transferPredicate('retry',since,end);
  const reconcile=transferPredicate('reconcile',since,end);
  const [row]=await db.$queryRaw<{sent:number;wait:number;retry:number;reconcile:number;waitingAt:Date|null;reconcileAt:Date|null}[]>`
    SELECT count(*) FILTER(WHERE ${transferPredicate('sent',start,end)})::int AS sent,
      count(*) FILTER(WHERE ${waiting})::int AS wait,
      count(*) FILTER(WHERE ${retry})::int AS retry,
      count(*) FILTER(WHERE ${reconcile})::int AS reconcile,
      min(coalesce(l."deliveryReadyAt",l."createdAt")) FILTER(WHERE (${waiting}) OR (${retry})) AS "waitingAt",
      min(l."updatedAt") FILTER(WHERE ${reconcile}) AS "reconcileAt"
    FROM "Lead" l WHERE l."siteId"=${siteId} AND (l."deliveryConfirmedAt">=${start} OR l."groupOutcome" IN ('ready','reconcile'))`;
  return row;
}

function journalSql(query: LeadJournalQuery, now: Date) {
  const { start, end } = journalPeriod(query.from, query.to);
  const limit = pageSize(query.limit),
    cursor = decodeCursor(query.cursor);
  const filters: Prisma.Sql[] = [];
  for (const [column, value] of [
    ['outcome', query.outcome],
    ['"outcomeReason"', query.outcomeReason],
    ['stage', query.stage],
    ['delivery', query.delivery],
    ['status', query.status],
  ] as const)
    if (value) filters.push(Prisma.sql`${Prisma.raw(column)}::text = ${value}`);
  if (query.notificationFailed) filters.push(Prisma.sql`"notificationFailed" = ${query.notificationFailed === 'true'}`);
  if (query.needsAttention === 'true') filters.push(Prisma.sql`"legacyAttention"`);
  if (query.reasonCode)
    filters.push(
      query.reasonCode === 'NONE' ? Prisma.sql`"reasonCode" IS NULL` : Prisma.sql`"reasonCode" = ${query.reasonCode}`,
    );
  const term = searchQuery(query.q);
  const reference = term ? numberFromQuery(term) : null;
  if (reference !== null) {
    filters.push(Prisma.sql`"number" = ${reference}`);
  } else if (term) {
    const digits = /^[+\d\s()-]+$/.test(term) ? term.replace(/\D/g, '') : '';
    const contains = (column: Prisma.Sql) => Prisma.sql`strpos(lower(${column}), lower(${term}::text)) > 0`;
    const search = ['phone', 'address', 'id', '"externalLeadId"'].map((c) => contains(Prisma.raw(c)));
    if (digits.length >= 3)
      search.push(
        Prisma.sql`strpos(regexp_replace(phone,'[^0-9]','','g'), ${digits.replace(/^8(?=\d{10}$)/, '7')}) > 0`,
      );
    filters.push(Prisma.sql`(${Prisma.join(search, ' OR ')})`);
  }
  const asc = query.sort === 'asc',
    order = asc ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  const boundary = cursor
    ? Prisma.sql`WHERE ("createdAt",id) ${asc ? Prisma.sql`>` : Prisma.sql`<`} (${cursor.sortValue},${cursor.id})`
    : Prisma.empty;
  const groupClauses = Object.entries(reasons).map(
    ([outcome, keys]) => Prisma.sql`WHEN "outcomeReason" IN (${Prisma.join(keys)}) THEN ${outcome}::text`,
  );

  const scope = Prisma.sql`
    WITH inputs AS (
      SELECT l.id,l."number",CASE WHEN l."intakeVersion"=2 AND l."launchWindow"='PRELAUNCH' THEN 'simulator' ELSE 'tarifnik' END AS recipient,original."number" AS "primaryNumber",l."createdAt",l."updatedAt",l.phone,l.address,l."formName",l."pageUrl",l.source,n.status AS "notificationStatus",l.status,l."reasonCode",l."duplicateReason",
        l."processingStatus" AS ps,l."phoneCheckStatus",l."deliveryNextAttempt",l."externalStatus",l."externalLeadId",
        l."deliveryConfirmedAt",l."reviewResolution",l."reviewResolvedAt",
        l."partnerAcceptedAt",e.evidence->>'changed' AS "changedFields",e.evidence->>'omitted' AS "omittedFields",
        l."groupOutcome",l."intakeType",l.placement,l."repeatCount",l."duplicateOfId" AS "primaryId",
        l."attributionSnapshot"->'firstTouch'->>'url' AS "firstPage",
        nullif(l."attributionSnapshot"->'firstTouch'->>'utm','{}') AS "firstUtm",
        c.name AS "cityName", e."decisionSource",e.outcome AS "ownerCommand",e."createdAt" AS "ownerAt",
        CASE WHEN l."groupOutcome"='pending' THEN l."checkDueAt"
          WHEN l."groupOutcome"='ready' AND ch.state->>'mode'='config' THEN NULL
          WHEN l."groupOutcome"='ready' THEN greatest(l."deliveryDueAt",to_timestamp((ch.state->>'next')::double precision / 1000) AT TIME ZONE 'UTC')
          WHEN l."groupOutcome" IS NULL THEN l."deliveryDueAt" END AS "nextAt",
        coalesce(l."interestSnapshot"->>'modelName',l."interestSnapshot"->>'tariffName',
          l."configurationSnapshot"->'tariff'->>'name') AS interest,
        CASE WHEN l."processingStatus" IN ('ADDRESS_CLARIFICATION','NO_PROVIDERS_NOT_SENT','PROVIDER_NOT_AVAILABLE_NOT_SENT')
            OR l."routingReasons" && ARRAY['house_failed','address_refused','coverage']::text[] THEN 'address'
          WHEN l."processingStatus"='AWAITING_MANUAL_SEND' OR (l."phoneCheckStatus"='PASSED'
            AND l."contractResult"->>'status'='NOT_FOUND' AND l."contractResult"->>'active'='false') THEN 'passed'
          WHEN l."processingStatus"='ACTIVE_SUBSCRIBER_NOT_SENT' THEN 'subscriber'
          WHEN l."processingStatus"='PHONE_INVALID_NOT_SENT' OR l."phoneCheckStatus"='REJECTED' THEN 'invalid_phone'
          WHEN l."phoneCheckStatus"='FAILED' THEN 'phone_error'
          WHEN l."contractResult"->>'status'='ACTIVE' THEN 'subscriber'
          WHEN l."contractResult"->>'status' IN ('ERROR','NOT_CONFIGURED','REGIONAL_NOT_FOUND') THEN 'subscriber_error'
          ELSE 'missing' END AS "checkResult",
        coalesce(n.status='FAILED' OR n."errorCode" IS NOT NULL,false) AS "notificationFailed",
        a.channel AS "lastChannel",a.error AS "lastAttemptError",
        greatest(l."updatedAt",a."createdAt") < ${new Date(now.getTime() - 120000)} AS stale
      FROM "Lead" l JOIN "Site" site ON site.id=l."siteId" AND site.slug='domru-site'
      LEFT JOIN "Lead" original ON original.id=l."duplicateOfId" AND original."siteId"=l."siteId"
      LEFT JOIN "LeadChannel" ch ON ch."siteId"=l."siteId"
      LEFT JOIN "City" c ON c.id=l."cityId"
      LEFT JOIN LATERAL (SELECT "decisionSource",outcome,evidence,"createdAt" FROM "LeadDecisionEvent"
        WHERE "leadId"=l.id AND type='OWNER_DECISION' ORDER BY "createdAt" DESC,id DESC LIMIT 1) e ON true
      LEFT JOIN "LeadNotification" n ON n."leadId"=l.id
      LEFT JOIN LATERAL (SELECT channel,error,"createdAt" FROM "LeadDeliveryAttempt"
        WHERE "leadId"=l.id AND channel IN ('API','EMAIL') ORDER BY "attemptNumber" DESC,"createdAt" DESC,id DESC LIMIT 1) a ON true
      WHERE ${query.transfer ? transferPredicate(query.transfer,start,end) : Prisma.sql`
        ${partnerFlow() ? Prisma.sql`l."launchWindow"=${leadWindow()} AND l."intakeVersion"=2 AND` : Prisma.empty}
        l."createdAt">=${start} AND l."createdAt"<${end}`}
    ), classified AS (
      SELECT *, CASE
        WHEN ps='DELIVERED' AND "externalStatus"='operator_verified'
          AND ("deliveryConfirmedAt" IS NOT NULL OR nullif(trim("externalLeadId"),'') IS NOT NULL) THEN 'operator_verified'
        WHEN ps='DELIVERED' AND nullif(trim("externalLeadId"),'') IS NOT NULL AND "externalStatus" IN ('created','created_duplicate') THEN "externalStatus"
        WHEN ps='DELIVERED' THEN 'unknown_delivery'
        WHEN "groupOutcome"='customer_refusal' THEN 'customer_refusal'
        WHEN "groupOutcome"='unconfirmed' THEN 'unconfirmed'
        WHEN "groupOutcome"='reconcile' THEN 'unknown_delivery'
        WHEN "groupOutcome" IN ('ready','sending') THEN 'delivery_pending'
        WHEN "groupOutcome"='review' THEN 'manual'
        WHEN "groupOutcome"='closed' OR "reviewResolvedAt" IS NOT NULL THEN 'manual_resolution'
        WHEN ps='AWAITING_MANUAL_SEND' THEN 'awaiting_send'
        WHEN ps='DUPLICATE_SUPPRESSED' THEN CASE "duplicateReason" WHEN 'phone_24h' THEN 'duplicate_phone' WHEN 'address_24h' THEN 'duplicate_address' ELSE 'duplicate_unknown' END
        WHEN ps='PHONE_INVALID_NOT_SENT' THEN 'invalid_phone'
        WHEN ps='ACTIVE_SUBSCRIBER_NOT_SENT' THEN 'subscriber'
        WHEN ps IN ('PROVIDER_NOT_AVAILABLE_NOT_SENT','NO_PROVIDERS_NOT_SENT') THEN 'no_coverage'
        WHEN ps='NON_SALES_NOT_SENT' THEN 'non_sales'
        WHEN ps='ADDRESS_CLARIFICATION' THEN 'address'
        WHEN ps='PHONE_CHECK_FAILED' THEN 'phone_error'
        WHEN ps='MANUAL_CHECK_API' THEN 'subscriber_error'
        WHEN ps='MANUAL_CHECK' AND ("lastAttemptError"='TARIFNIK_PHONE_REJECTED_422' OR "lastAttemptError" LIKE '%Tarifnik responded 422%') THEN 'unknown_delivery'
        WHEN ps IN ('DECISION_RUNNING','DECISION_PENDING','PHONE_CHECK_RETRY') THEN 'checking'
        WHEN ps IN ('PENDING','DELIVERY_QUEUE_ERROR') AND "deliveryNextAttempt" IS NOT NULL THEN 'delivery_pending'
        WHEN ps='PENDING' AND NOT stale THEN 'delivery_pending'
        WHEN ps IN ('PENDING','DELIVERY_QUEUE_ERROR') AND "lastChannel" IS NULL THEN 'missing_delivery'
        WHEN ps IN ('DELIVERY_API_OUTCOME_UNKNOWN','DELIVERY_EMAIL_OUTCOME_UNKNOWN') AND NOT stale THEN 'delivery_pending'
        WHEN ps IN ('PENDING','DELIVERY_QUEUE_ERROR','DELIVERY_API_OUTCOME_UNKNOWN','DELIVERY_EMAIL_OUTCOME_UNKNOWN','DELIVERY_ERROR_EMAIL_SENT','DELIVERY_ERROR_EMAIL_FAILED') THEN 'unknown_delivery'
        ELSE 'manual' END AS "outcomeReason",
        (ps IN ('MANUAL_CHECK','NON_SALES_NOT_SENT','ADDRESS_CLARIFICATION','MANUAL_CHECK_API','PHONE_CHECK_FAILED','PHONE_INVALID_NOT_SENT','DELIVERY_QUEUE_ERROR','DELIVERY_ERROR_EMAIL_SENT','DELIVERY_ERROR_EMAIL_FAILED','DELIVERY_API_OUTCOME_UNKNOWN','DELIVERY_EMAIL_OUTCOME_UNKNOWN')
         OR (ps='PENDING' AND "deliveryNextAttempt" IS NULL AND stale) OR "notificationFailed") AS "legacyAttention"
      FROM inputs
    ), journal AS (
      SELECT *,CASE ${Prisma.join(groupClauses, ' ')} END AS outcome,
        CASE WHEN "outcomeReason" IN ('manual_resolution','manual') AND "checkResult"='address' THEN 'address'
          WHEN "outcomeReason" IN ('manual_resolution','manual') AND "checkResult" IN ('phone_error','invalid_phone') THEN 'phone'
          WHEN "outcomeReason" IN ('manual_resolution','manual') AND "checkResult" IN ('subscriber_error','subscriber') THEN 'subscriber'
          WHEN "outcomeReason"='manual_resolution' AND "checkResult"='passed' THEN 'delivery'
          WHEN "outcomeReason" LIKE 'duplicate_%' THEN 'duplicate'
          WHEN "outcomeReason" IN ('invalid_phone','phone_error') OR ps='PHONE_CHECK_RETRY' THEN 'phone'
          WHEN "outcomeReason" IN ('no_coverage','address') THEN 'address'
          WHEN "outcomeReason" IN ('subscriber','subscriber_error') THEN 'subscriber'
          WHEN "outcomeReason" IN ('created','created_duplicate','operator_verified','awaiting_send','unknown_delivery','missing_delivery','delivery_pending') THEN 'delivery'
          ELSE 'routing' END AS stage,
        CASE WHEN ps='DELIVERED' AND "outcomeReason"<>'unknown_delivery' THEN 'accepted'
          WHEN "outcomeReason"='delivery_pending' THEN 'queued'
          WHEN "outcomeReason" IN ('unknown_delivery','unconfirmed') OR ps IN ('DELIVERY_EMAIL_OUTCOME_UNKNOWN','DELIVERY_API_OUTCOME_UNKNOWN') THEN 'unknown'
          ELSE 'not_sent' END AS delivery
      FROM classified
    ), filtered AS (SELECT * FROM journal ${filters.length ? Prisma.sql`WHERE ${Prisma.join(filters, ' AND ')}` : Prisma.empty})`;
  const rows = Prisma.sql`SELECT id,recipient,"number","primaryNumber","createdAt" AT TIME ZONE 'UTC' AS "createdAt",phone,address,"formName","pageUrl",source,"notificationStatus","reasonCode",ps AS "processingStatus",
      "checkResult","groupOutcome","intakeType",placement,"repeatCount","cityName","decisionSource","ownerCommand",interest,
      "partnerAcceptedAt" AT TIME ZONE 'UTC' AS "partnerAcceptedAt","changedFields","omittedFields",
      "primaryId","firstPage","firstUtm","ownerAt" AT TIME ZONE 'UTC' AS "ownerAt","nextAt" AT TIME ZONE 'UTC' AS "nextAt",
      outcome,"outcomeReason",stage,delivery,"phoneCheckStatus","notificationFailed","externalLeadId","externalStatus",
      "deliveryConfirmedAt" AT TIME ZONE 'UTC' AS "deliveryConfirmedAt","reviewResolvedAt" AT TIME ZONE 'UTC' AS "reviewResolvedAt","reviewResolution"
      FROM filtered ${boundary} ORDER BY filtered."createdAt" ${order}, id ${order}`;
  const buckets = Prisma.sql`SELECT outcome,"outcomeReason" AS reason,count(*)::int AS count,
      count(*) FILTER(WHERE "notificationFailed")::int AS failed FROM journal GROUP BY outcome,"outcomeReason"`;
  return { scope, rows, buckets, limit, order };
}

export async function readLeadJournal(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  query: LeadJournalQuery,
  now = new Date(),
) {
  const { scope, rows, buckets, limit, order } = journalSql(query, now);
  const [result] = await db.$queryRaw<
    JournalResult[]
  >`${scope}, page AS (${rows} LIMIT ${limit + 1}), buckets AS (${buckets})
    SELECT coalesce((SELECT jsonb_agg(buckets) FROM buckets),'[]'::jsonb) AS buckets,
      coalesce((SELECT jsonb_agg(page ORDER BY "createdAt" ${order},id ${order}) FROM page),'[]'::jsonb) AS items,
      (SELECT count(*)::int FROM filtered) AS total`;
  const items = result.items.slice(0, limit),
    last = items.at(-1),
    hasNextPage = result.items.length > limit;
  return {
    items: items.map(item => ({
      ...item,
      reference: leadReference(item.number),
      primaryReference: item.primaryNumber ? leadReference(item.primaryNumber) : null,
    })),
    pageInfo: {
      total: result.total,
      limit,
      hasNextPage,
      nextCursor: hasNextPage && last ? encodeCursor(new Date(last.createdAt), last.id) : null,
    },
    periodSummary: buildSummary(query, now, result.buckets),
  };
}

function buildSummary(query: LeadJournalQuery, now: Date, buckets: Bucket[]) {
  const counts: Record<string, number> = Object.fromEntries(Object.keys(reasons).map((k) => [k, 0]));
  const byReason: Record<string, number> = Object.fromEntries(
    Object.values(reasons)
      .flat()
      .map((k) => [k, 0]),
  );
  let received = 0,
    notificationFailed = 0;
  for (const b of buckets) {
    counts[b.outcome] += b.count;
    byReason[b.reason] = b.count;
    received += b.count;
    notificationFailed += b.failed;
  }
  return {
    from: query.from,
    to: query.to,
    timeZone: 'Europe/Moscow',
    asOf: now,
    received,
    counts,
    byReason,
    notificationFailed,
  };
}

export async function visitExportRows(
  tx: Prisma.TransactionClient,
  query: LeadJournalQuery,
  now: Date,
  visit: (row: JournalRow) => void,
) {
  const { scope, rows, buckets } = journalSql({ ...query, cursor: undefined }, now);
  const counts = await tx.$queryRaw<Bucket[]>`${scope} ${buckets}`;
  await tx.$executeRaw`DECLARE journal_export NO SCROLL CURSOR FOR ${scope} SELECT to_jsonb(p) AS item FROM (${rows}) p`;
  for (;;) {
    const batch = await tx.$queryRaw<Array<{ item: JournalRow }>>`FETCH FORWARD 500 FROM journal_export`;
    for (const entry of batch) visit(entry.item);
    if (batch.length < 500) break;
  }
  await tx.$executeRaw`CLOSE journal_export`;
  return buildSummary(query, now, counts);
}
