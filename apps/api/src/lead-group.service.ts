import { createHash, randomUUID } from 'node:crypto';
import type { LeadProcessingStatus, Prisma } from '../generated';
import { lockLeadDuplicateKeys } from './lead-duplicates';
import { normalizePhone } from './lead-utils';
import type { RoutingFacts } from './lead-routing-policy';

export interface Variant {
  siteId: string;
  phone: string;
  launchWindow: string;
  houseKey: string;
  tariff?: string | null;
  equipment?: readonly string[];
  services?: readonly string[];
  comment?: string | null;
  commentCategory?: string | null;
}
export interface GroupMember extends Variant {
  id: string;
  outcome:
    | 'pending'
    | 'waiting'
    | 'review'
    | 'ready'
    | 'inherited'
    | 'sending'
    | 'reconcile'
    | 'delivered'
    | 'closed'
    | 'unconfirmed'
    | 'invalid_phone'
    | 'active_contract'
    | 'no_coverage'
    | 'duplicate'
    | 'customer_refusal';
  acceptedAt?: Date | null;
  confirmedAt?: Date | null;
  endedAt?: Date | null;
}

const day = 86_400_000;
const sorted = (values?: readonly string[]) => (values?.length ? JSON.stringify([...values].sort()) : '');
function substantiveFields(v: Variant) {
  const comment =
    v.commentCategory === 'formal'
      ? ''
      : (v.comment || '')
          .normalize('NFC')
          .toLowerCase()
          .replace(/ё/g, 'е')
          .trim()
          .replace(/[.!?…]+$/u, '')
          .replace(/\s+/gu, ' ')
          .trim();
  return {
    houseKey: v.houseKey,
    tariff: v.tariff || '',
    equipment: sorted(v.equipment),
    services: sorted(v.services),
    comment,
  };
}

export function variantKey(v: Variant) {
  return createHash('sha256')
    .update(JSON.stringify(['variant-v1', v.siteId, normalizePhone(v.phone), v.launchWindow, substantiveFields(v)]))
    .digest('hex');
}

export function compareVariants(current: Variant, previous: Variant) {
  const a = substantiveFields(current),
    b = substantiveFields(previous);
  const changed: string[] = [],
    omitted: string[] = [];
  for (const key of Object.keys(a) as Array<keyof typeof a>) {
    if (a[key] !== b[key]) (a[key] ? changed : omitted).push(key);
  }
  return { changed, omitted };
}

export function windowStart(row: GroupMember) {
  return row.outcome === 'delivered' ? (row.acceptedAt ?? row.confirmedAt ?? null) : (row.endedAt ?? null);
}

interface Selection {
  history: RoutingFacts['history'];
  joinId: string | null;
  primaryId: string | null;
  block: 'invalid_phone' | 'active_contract' | 'no_coverage' | null;
}

// Each match must come from a single row. Never merge fields from different
// submissions or use an ordinary repeat to restart the 24-hour clock.
const unresolved = new Set(['pending', 'waiting', 'review', 'ready', 'sending', 'reconcile']);
export function selectGroup(current: Variant, members: GroupMember[], now: Date): Selection {
  const key = variantKey(current);
  const active = members.filter((row) => {
    if (
      row.siteId !== current.siteId ||
      row.launchWindow !== current.launchWindow ||
      normalizePhone(row.phone) !== normalizePhone(current.phone) ||
      row.outcome === 'inherited' ||
      row.outcome === 'duplicate' ||
      row.outcome === 'customer_refusal'
    )
      return false;
    if (unresolved.has(row.outcome)) return true;
    const start = windowStart(row);
    return !start || now.getTime() - start.getTime() < day;
  });
  const result: Selection = { history: 'first', joinId: null, primaryId: null, block: null };
  if (!active.length) return result;
  const waiting = active.filter((row) => unresolved.has(row.outcome));
  const join = waiting.find((row) => variantKey(row) === key);
  result.joinId = join?.id ?? null;
  const blocked =
    active.find((row) => row.outcome === 'invalid_phone') ??
    active.find(
      (row) =>
        (row.outcome === 'active_contract' || row.outcome === 'no_coverage') && row.houseKey === current.houseKey,
    );
  if (blocked) {
    return {
      ...result,
      history: 'same',
      primaryId: blocked.id,
      block:
        blocked.outcome === 'invalid_phone'
          ? 'invalid_phone'
          : blocked.outcome === 'active_contract'
            ? 'active_contract'
            : 'no_coverage',
    };
  }

  const resolved = active
    .filter((row) => !unresolved.has(row.outcome))
    .sort((a, b) => (windowStart(b)?.getTime() ?? 0) - (windowStart(a)?.getTime() ?? 0));
  const pending = waiting.find((row) => row.outcome !== 'review' && row.outcome !== 'waiting');
  if (pending || !resolved.length) {
    return { ...result, history: 'pending', primaryId: (pending ?? waiting[0]).id };
  }
  const last = resolved[0];
  if (!windowStart(last)) return { ...result, history: 'pending', primaryId: last.id };
  if (last.outcome === 'closed' || last.outcome === 'unconfirmed') {
    return { ...result, history: waiting.length ? 'pending' : last.outcome, primaryId: last.id };
  }
  const delivered = resolved.filter((row) => row.outcome === 'delivered');
  const match = delivered.find((row) => compareVariants(current, row).changed.length === 0);
  if (match) return { ...result, history: 'same', primaryId: match.id };
  if (waiting.length) return { ...result, history: 'pending', primaryId: delivered[0]?.id ?? waiting[0].id };
  const primary = delivered[0];
  return { ...result, history: primary ? 'changed' : 'first', primaryId: primary?.id ?? null };
}

// Resolve only the material part of the server snapshots. Price changes,
// placements and advertising campaigns have no effect on a variant.
interface Snapshot {
  siteId: string;
  phone: string;
  cityId: string | null;
  city: { slug: string } | null;
  launchWindow: string | null;
  comment: string | null;
  commentAnalysisCategory: string | null;
  configurationSnapshot: unknown;
  interestSnapshot: unknown;
  addressCheck: { houseKey: string | null } | null;
}

export function readVariant(row: Snapshot): Variant {
  const interest = row.interestSnapshot as {
    type?: string;
    modelKey?: string;
    offerCitySlug?: string;
    offerTariffSlug?: string;
  } | null;
  const config = row.configurationSnapshot as {
    tariff?: { slug: string };
    components?: Array<{ kind: string; code: string; method?: string; methodTitle?: string; quantity?: number }>;
  } | null;
  const components = config?.components || [];
  const equipment = components
    .filter((item) => item.kind === 'equipment')
    .map((item) => JSON.stringify([item.code, item.method, item.methodTitle, item.quantity ?? 1]));
  if (interest?.modelKey) equipment.push(JSON.stringify([interest.type, interest.modelKey]));
  return {
    siteId: row.siteId,
    phone: row.phone,
    launchWindow: row.launchWindow!,
    houseKey: row.addressCheck?.houseKey || '',
    tariff: config?.tariff?.slug
      ? row.city?.slug + '/' + config.tariff.slug
      : interest?.offerTariffSlug
        ? (interest.offerCitySlug || '') + '/' + interest.offerTariffSlug
        : null,
    equipment,
    services: components.filter((item) => item.kind === 'service').map((item) => item.code),
    comment: row.comment,
    commentCategory: row.commentAnalysisCategory,
  };
}

function asMember(
  row: Snapshot & {
    id: string;
    groupOutcome: string | null;
    partnerAcceptedAt: Date | null;
    deliveryConfirmedAt: Date | null;
    groupEndedAt: Date | null;
  },
): GroupMember {
  return {
    ...readVariant(row),
    id: row.id,
    outcome: row.groupOutcome as GroupMember['outcome'],
    acceptedAt: row.partnerAcceptedAt,
    confirmedAt: row.deliveryConfirmedAt,
    endedAt: row.groupEndedAt,
  };
}

export async function registerGroup(tx: Prisma.TransactionClient, snapshot: Snapshot) {
  const current = readVariant(snapshot);
  const { siteId, phone, launchWindow } = current;
  await lockLeadDuplicateKeys(tx, { siteId, phone });
  const now = new Date();
  const recent = await tx.lead.findMany({
    where: {
      siteId,
      phone,
      launchWindow,
      intakeVersion: 2,
      intakeGroupId: { not: null },
      OR: [{ groupEndedAt: null }, { groupEndedAt: { gt: new Date(+now - day) } }],
    },
    select: {
      id: true,
      siteId: true,
      phone: true,
      cityId: true,
      city: { select: { slug: true } },
      launchWindow: true,
      comment: true,
      commentAnalysisCategory: true,
      configurationSnapshot: true,
      interestSnapshot: true,
      addressCheck: { select: { houseKey: true } },
      groupOutcome: true,
      groupEndedAt: true,
      partnerAcceptedAt: true,
      deliveryConfirmedAt: true,
      intakeGroupId: true,
      groupVersion: true,
    },
    orderBy: [{ createdAt: 'asc' }, { groupVersion: 'asc' }, { id: 'asc' }],
  });
  const members: GroupMember[] = recent.map(asMember);
  const selection = selectGroup(current, members, now);
  const source = recent.find((row) => row.id === (selection.joinId ?? selection.primaryId));
  const intakeGroupId = source?.intakeGroupId ?? randomUUID();
  const last = source
    ? await tx.lead.findFirst({
        where: { intakeGroupId },
        orderBy: { groupVersion: 'desc' },
        select: { groupVersion: true },
      })
    : null;
  const groupVersion = (last?.groupVersion ?? 0) + 1;
  const variant = variantKey(current);
  const denied = current.commentCategory === 'customer_refusal';
  const joinId = denied ? null : selection.joinId;
  const duplicate =
    !denied &&
    (joinId !== null || (selection.history === 'same' && !selection.block && current.commentCategory !== 'follow_up'));
  const groupOutcome = denied
    ? 'customer_refusal'
    : duplicate
      ? 'duplicate'
      : selection.block
        ? 'inherited'
        : selection.history === 'pending'
          ? 'waiting'
          : 'pending';
  const processingStatus: LeadProcessingStatus = denied
    ? 'NON_SALES_NOT_SENT'
    : duplicate
      ? 'DUPLICATE_SUPPRESSED'
      : selection.block === 'invalid_phone'
        ? 'PHONE_INVALID_NOT_SENT'
        : selection.block === 'active_contract'
          ? 'ACTIVE_SUBSCRIBER_NOT_SENT'
          : selection.block === 'no_coverage'
            ? 'PROVIDER_NOT_AVAILABLE_NOT_SENT'
            : 'DECISION_PENDING';
  const final = processingStatus !== 'DECISION_PENDING';
  if (joinId) {
    await tx.lead.update({ where: { id: joinId }, data: { repeatCount: { increment: 1 }, lastRepeatAt: now } });
  }
  return {
    intakeGroupId,
    groupVersion,
    groupOutcome,
    variantKey: variant,
    activeVariantKey: final ? null : variant,
    checkRevision: 1,
    checkDueAt: groupOutcome === 'pending' ? now : null,
    routingReasons: [denied ? 'customer_refusal' : duplicate ? 'duplicate' : selection.block || selection.history],
    repeatCount: 1,
    lastRepeatAt: now,
    groupEndedAt: final ? now : null,
    duplicateOfId: denied ? null : (joinId ?? selection.primaryId),
    duplicateReason: duplicate ? 'phone_24h' : null,
    processingStatus,
  };
}

// The phone lock is shared with intake. Retiring one owner and releasing the
// next waiter must be atomic, including when several waiters become duplicates.
export async function lockedLead(tx: Prisma.TransactionClient, id: string) {
  const identity = await tx.lead.findUniqueOrThrow({ where: { id }, select: { siteId: true, phone: true } });
  await lockLeadDuplicateKeys(tx, identity);
  return tx.lead.findFirstOrThrow({
    where: { id, ...identity, intakeVersion: 2, site: { slug: 'domru-site' } },
    include: { city: { select: { slug: true } }, addressCheck: true },
  });
}

type End = 'invalid_phone' | 'active_contract' | 'no_coverage' | 'unconfirmed' | 'closed' | 'delivered';
const endStatus: Record<End, LeadProcessingStatus> = {
  invalid_phone: 'PHONE_INVALID_NOT_SENT',
  active_contract: 'ACTIVE_SUBSCRIBER_NOT_SENT',
  no_coverage: 'PROVIDER_NOT_AVAILABLE_NOT_SENT',
  unconfirmed: 'DELIVERY_API_OUTCOME_UNKNOWN',
  closed: 'NON_SALES_NOT_SENT',
  delivered: 'DELIVERED',
};

export async function finishGroup(
  tx: Prisma.TransactionClient,
  id: string,
  outcome: End,
  now: Date,
  data: Prisma.LeadUncheckedUpdateInput = {},
) {
  const owner = await lockedLead(tx, id);
  if (
    !owner.intakeGroupId ||
    (owner.groupEndedAt && !(owner.groupOutcome === 'unconfirmed' && outcome === 'delivered'))
  )
    return;
  if (outcome === 'delivered' && (!data.deliveryConfirmedAt ||
      (!data.externalLeadId && data.externalStatus !== 'operator_verified')))
    throw new Error('Missing receipt');
  await tx.lead.update({
    where: { id },
    data: {
      ...data,
      groupOutcome: outcome,
      groupEndedAt: now,
      activeVariantKey: null,
      processingStatus: endStatus[outcome],
      decisionLeaseUntil: null,
      checkLeaseKey: null,
      checkDueAt: null,
      manualCheckStage: null,
      profileIssue: null,
      allowedCommands: [],
      deliveryRetryBasis: null,
      deliveryNextAttempt: null,
      deliveryDueAt: null,
      deliveryNextRetryNumber: null,
    },
  });
  await tx.leadDecisionEvent.create({
    data: {
      leadId: id,
      type: 'GROUP_RESULT',
      outcome,
      fromStatus: owner.processingStatus,
      toStatus: endStatus[outcome],
      ruleVersion: 2,
    },
  });
  const rows = await tx.lead.findMany({
    where: { intakeGroupId: owner.intakeGroupId },
    orderBy: { groupVersion: 'asc' },
    include: { city: { select: { slug: true } }, addressCheck: { select: { houseKey: true } } },
  });
  // A receipt found after an unconfirmed close can supersede an identical
  // follow-up. Never withdraw an in-flight call or erase an unknown result.
  if (owner.groupOutcome === 'unconfirmed' && outcome === 'delivered') {
    for (const row of rows) {
      if (
        row.groupEndedAt ||
        !['review', 'pending', 'ready', 'waiting'].includes(row.groupOutcome ?? '') ||
        row.variantKey !== owner.variantKey ||
        row.commentAnalysisCategory === 'follow_up'
      )
        continue;
      if (await tx.leadDeliveryAttempt.count({ where: { leadId: row.id, channel: 'API' } })) continue;
      await tx.lead.update({
        where: { id: row.id },
        data: {
          groupEndedAt: now,
          activeVariantKey: null,
          groupOutcome: 'duplicate',
          processingStatus: 'DUPLICATE_SUPPRESSED',
          duplicateOfId: id,
          duplicateReason: 'phone_24h',
          allowedCommands: [],
          decisionLeaseUntil: null,
          checkLeaseKey: null,
          checkDueAt: null,
          profileIssue: null,
          deliveryDueAt: null,
          deliveryNextAttempt: null,
          deliveryNextRetryNumber: null,
          deliveryRetryBasis: null,
        },
      });
      row.groupOutcome = 'duplicate';
      await tx.leadDecisionEvent.create({
        data: { leadId: row.id, type: 'GROUP_RELEASE', outcome: 'duplicate', ruleVersion: 2 },
      });
    }
  }
  const history = rows.filter((row) => row.groupOutcome !== 'waiting').map(asMember);
  for (const row of rows.filter((r) => r.groupOutcome === 'waiting')) {
    const selection = selectGroup(readVariant(row), history, now);
    if (selection.history === 'pending') break;
    const duplicate = selection.history === 'same' && !selection.block && row.commentAnalysisCategory !== 'follow_up';
    const terminal = !!selection.block || duplicate;
    const status = selection.block
      ? endStatus[selection.block]
      : duplicate
        ? 'DUPLICATE_SUPPRESSED'
        : 'DECISION_PENDING';
    await tx.lead.update({
      where: { id: row.id },
      data: {
        groupOutcome: selection.block ? 'inherited' : duplicate ? 'duplicate' : 'pending',
        processingStatus: status,
        duplicateOfId: selection.primaryId,
        duplicateReason: duplicate ? 'phone_24h' : null,
        routingReasons: [selection.block || selection.history],
        ...(terminal
          ? { groupEndedAt: now, activeVariantKey: null, phoneCheckStatus: 'SKIPPED' }
          : { checkDueAt: now, checkRevision: 1 }),
      },
    });
    await tx.leadDecisionEvent.create({
      data: {
        leadId: row.id,
        type: 'GROUP_RELEASE',
        outcome: selection.block || selection.history,
        fromStatus: row.processingStatus,
        toStatus: status,
        ruleVersion: 2,
      },
    });
    if (!terminal) break;
  }
}
