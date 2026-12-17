import { intakeBoundary, leadWindow, transferEndpoint } from './lead-launch';
import { leadCutoff } from './lead-retention';
import { IntegrationMonitor } from './integration-monitor.service';
import { Injectable, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { Lead, Prisma } from '../generated';
import { PrismaService } from './prisma.service';
import { finishGroup, lockedLead } from './lead-group.service';
import { classifyContract, verifiedCoverage } from './lead-recheck.service';
import type { ContractCheckResult } from './domru-contract.service';
import { buildAppealPayload, type AppealSubject } from './tarifnik-appeal-payload';
import { validAppealId, sendVerifiedAppeal, type VerifiedResult } from './tarifnik-appeal-result';
import { advanceChannel, maySend, type Channel } from './lead-integration-state';
import { LEAD_CONSENT_VERSION } from './lead-consent';

const minute = 60000;
const initial: Channel = { mode: 'open', failures: 0, probes: 0, completed: 0, next: 0 };
type Tx = Prisma.TransactionClient;
const commandSet = ['confirm_delivery', 'retry_delivery', 'close_unknown'];

export function verifiedSubject(lead: Lead): AppealSubject | null {
  const interest = lead.interestSnapshot as Record<string, unknown> | null;
  switch (lead.intakeType) {
    case 'callback':
    case 'help':
    case 'connect_open':
      return { type: lead.intakeType };
    case 'connect_tariff':
      return { type: 'connect_tariff', configuration: lead.configurationSnapshot } as unknown as AppealSubject;
    case 'router':
    case 'movix':
    case 'callback_tariff':
      return interest?.type === lead.intakeType ? (interest as unknown as AppealSubject) : null;
    default:
      return null;
  }
}

function configRevision() {
  const key = process.env.TARIFNIK_API_KEY?.trim(),
    campaign = process.env.TARIFNIK_UTM_CAMPAIGN?.trim();
  if (!key || !campaign || Array.from(campaign).length > 255) return null;
  return createHash('sha256')
    .update(JSON.stringify([key, campaign]))
    .digest('hex');
}

async function channelLock(tx: Tx, siteId: string) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${'lead-channel:' + siteId},0))`;
  return tx.leadChannel.upsert({ where: { siteId }, create: { siteId, state: { ...initial } }, update: {} });
}

function permitted(lead: Lead) {
  const result = lead.contractResult && classifyContract(lead.contractResult as unknown as ContractCheckResult);
  const approved = lead.reviewResolvedAt && ['approve', 'approve_exception'].includes(lead.reviewResolution ?? '');
  return (
    lead.intakeVersion === 2 &&
    lead.launchWindow === leadWindow() &&
    lead.activeVariantKey &&
    !lead.groupEndedAt &&
    lead.consentVersion === LEAD_CONSENT_VERSION &&
    lead.consentAcceptedAt &&
    lead.phoneCheckStatus === 'PASSED' &&
    lead.phoneCheckQc === 0 &&
    lead.phoneCheckNormalized === lead.phone &&
    !lead.recheckHouse &&
    lead.commentAnalysisCategory !== 'customer_refusal' &&
    (approved ||
      (lead.commentAnalysisOutcome !== 'MANUAL_REVIEW' &&
        lead.routingReasons[0] === 'first' &&
        (lead.routingReasons.length === 1 ||
          (lead.deliveryRetryBasis === 'V2_MANUAL' && lead.manualAttemptAt &&
            lead.routingReasons.slice(1).every(reason =>
              ['unknown','offline','transient','limited','config'].includes(reason)))))) &&
    (result === 'not_found' ||
      (approved &&
        lead.reviewResolution === 'approve_exception' &&
        (result === 'regional_not_found' || result === 'missing_profile')))
  );
}

@Injectable()
export class LeadTransferService {
  constructor(private readonly db: PrismaService, @Optional() private readonly monitor?: IntegrationMonitor) {}

  async due(now: Date) {
    if (!transferEndpoint() || !configRevision()) return [];
    const stale = await this.db.lead.findMany({
      where: { groupOutcome: 'sending', intakeVersion: 2, launchWindow: leadWindow(), decisionLeaseUntil: { lte: now } },
      take: 100,
      select: { id: true, deliveryNextAttempt: true, checkLeaseKey: true },
    });
    for (const lead of stale) {
      if (lead.deliveryNextAttempt && lead.checkLeaseKey) {
        await this.record(
          lead.id,
          lead.deliveryNextAttempt,
          lead.checkLeaseKey,
          { kind: 'unknown', code: 'LEASE_EXPIRED' },
          now,
        );
      }
    }
    const rows = await this.db.lead.findMany({
      where: {
        intakeVersion: 2, launchWindow: leadWindow(),
        groupOutcome: 'ready',
        createdAt: { gt: leadCutoff(now) },
        deliveryDueAt: { lte: now },
        site: { slug: 'domru-site' },
        groupEndedAt: null,
      },
      select: { id: true, siteId: true, deliveryNextAttempt: true, deliveryNextRetryNumber: true },
      orderBy: [{ deliveryDueAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: 100,
    });
    if (!rows.length) return rows;
    const channel = await this.db.leadChannel.findUnique({ where: { siteId: rows[0].siteId } });
    const state = channel?.state as unknown as Channel | null;
    if (state?.mode === 'config') {
      const revision = configRevision();
      if (!revision || revision === state.configRevision) return [];
      // A settings change permits one real probe, never a bulk release.
      await this.db.leadChannel.updateMany({
        where: { siteId: rows[0].siteId, revision: channel!.revision },
        data: { state: { ...initial, mode: 'paused', next: state.next }, revision: { increment: 1 } },
      });
      if (+now < state.next) return [];
      return rows.slice(0, 1);
    }
    if (!maySend(state, now) || (channel?.leaseUntil && channel.leaseUntil > now)) return [];
    return state?.mode === 'open' || !state ? rows : rows.slice(0, 1);
  }

  async wakeDelay(siteId: string, now: Date) {
    const channel = await this.db.leadChannel.findUnique({ where: { siteId } });
    const state = channel?.state as unknown as Channel | null;
    if (state?.mode !== 'recovering') return null;
    return Math.max(1, state.next - now.getTime());
  }

  async run(id: string, attempt: number, time: () => Date = () => new Date()) {
    const endpoint = transferEndpoint(),
      key = process.env.TARIFNIK_API_KEY?.trim();
    if (!endpoint || !key || !configRevision()) return { skipped: true };
    const token = randomUUID();
    const claim = await this.db.$transaction(async (tx) => {
      const lead = await lockedLead(tx, id);
      const now = time();
      if (
        lead.createdAt <= leadCutoff(now) ||
        lead.groupOutcome !== 'ready' ||
        lead.deliveryNextAttempt !== attempt ||
        !lead.deliveryDueAt ||
        lead.deliveryDueAt > now ||
        !lead.deliveryReadyAt ||
        !permitted(lead)
      )
        return null;
      await intakeBoundary(tx);
      const channel = await channelLock(tx, lead.siteId);
      const state = channel.state as unknown as Channel;
      if (!maySend(state, now) || (channel.leaseUntil && channel.leaseUntil > now)) return null;
      const age = +now - +lead.deliveryReadyAt;
      if (age >= 60 * minute) {
        await tx.lead.update({
          where: { id },
          data: {
            groupOutcome: 'pending',
            processingStatus: 'DECISION_PENDING',
            checkDueAt: now,
            checkRevision: { increment: 1 },
            recheckHouse: true,
            bypassPhoneCache: age > 1440 * minute,
            contractAttempt: 0,
            phoneCheckAttempt: age > 1440 * minute ? 0 : lead.phoneCheckAttempt,
            reviewResolution: null,
            reviewResolvedAt: null,
          },
        });
        await tx.leadDecisionEvent.create({
          data: { leadId: id, type: 'QUEUE_AGE', outcome: age > 1440 * minute ? 'FULL_RECHECK' : 'HOUSE_CONTRACT' },
        });
        return null;
      }
      const subject = verifiedSubject(lead);
      const message =
        subject &&
        buildAppealPayload({
          subject,
          phone: lead.phone,
          objectType: lead.objectType,
          campaign: process.env.TARIFNIK_UTM_CAMPAIGN || '',
          coverage: verifiedCoverage(lead),
          targetProviderId: process.env.TARIFNIK_TARGET_PROVIDER_ID?.trim() || '',
          question: lead.comment,
        });
      if (!message?.ok) {
        const reason = message?.reason ?? 'missing_context';
        await tx.lead.update({
          where: { id },
          data: {
            groupOutcome: 'review',
            processingStatus: 'MANUAL_CHECK',
            routingReasons: { push: reason },
            allowedCommands: reason === 'coverage' ? ['recheck_house', 'finish'] : ['finish'],
          },
        });
        await tx.leadDecisionEvent.create({ data: { leadId: id, type: 'PREFLIGHT', outcome: reason } });
        return null;
      }
      const leaseUntil = new Date(+now + 2 * minute);
      if (state.mode !== 'open') {
        await tx.leadChannel.update({ where: { siteId: lead.siteId }, data: { lease: token, leaseUntil } });
      }
      await tx.lead.update({
        where: { id },
        data: { groupOutcome: 'sending', checkLeaseKey: token, decisionLeaseUntil: leaseUntil },
      });
      await tx.leadDeliveryAttempt.create({
        data: {
          leadId: id,
          attemptNumber: attempt,
          channel: 'API',
          idempotencyKey: token,
          status: 'OUTCOME_UNKNOWN',
          createdAt: now,
          requestPayload: { method: lead.deliveryRetryBasis, version: 2 },
        },
      });
      return message.payload;
    });
    if (!claim) return { skipped: true };
    const result = await sendVerifiedAppeal(endpoint, key, claim);
    const outcome=await this.record(id, attempt, token, result, time());
    await this.monitor?.record('delivery',id,result.kind==='accepted',result.kind==='limited'||result.kind==='config',
      result.kind==='limited' && result.until ? +result.until : 0,result.kind==='config'?'config':undefined).catch(()=>undefined);
    return outcome;
  }

  async record(id: string, attempt: number, token: string, result: VerifiedResult, now: Date) {
    return this.db.$transaction(async (tx) => {
      const lead = await lockedLead(tx, id);
      const key = { leadId: id, attemptNumber: attempt, channel: 'API' as const };
      const saved = await tx.leadDeliveryAttempt.findUnique({ where: { leadId_attemptNumber_channel: key } });
      if (!saved || saved.idempotencyKey !== token) return { skipped: true };
      if (result.kind === 'accepted' && !validAppealId(result.id)) return { skipped: true };
      // Serialize API and older manual receipts on the same partner reference.
      if (result.kind === 'accepted') {
        const receiptId = result.id.toLowerCase();
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${'appeal:' + receiptId},0))`;
        const different = lead.externalLeadId && lead.externalLeadId.toLowerCase() !== receiptId;
        const other = await tx.lead.findFirst({
          where: { externalLeadId: { equals: receiptId, mode: 'insensitive' }, phone: { not: lead.phone } },
          select: { number: true },
        });
        if (different || other) {
          const seen = await tx.leadDecisionEvent.findFirst({
            where: { leadId: id, type: 'RECEIPT_CONFLICT', evidence: { path: ['receivedId'], equals: receiptId } },
          });
          if (!seen) {
            await tx.leadDecisionEvent.create({ data: {
              leadId: id, type: 'RECEIPT_CONFLICT', attemptNumber: attempt, outcome: 'REVIEW',
              evidence: { previousId: lead.externalLeadId, receivedId: receiptId, otherNumber: other?.number ?? null },
            } });
            await tx.integrationIncident.create({data:{direction:'receipt-conflict',level:'warning'}});
          }
          if (!lead.deliveryConfirmedAt && !lead.groupEndedAt && !seen) {
            await tx.leadDeliveryAttempt.update({where:{id:saved.id},data:{
              status:'OUTCOME_UNKNOWN',error:'RECEIPT_CONFLICT',nextAttemptAt:null,
            }});
            await tx.lead.update({where:{id},data:{
              groupOutcome:'reconcile',processingStatus:'DELIVERY_API_OUTCOME_UNKNOWN',
              allowedCommands:['confirm_delivery','close_unknown'], routingReasons:{push:'receipt_conflict'},
              deliveryDueAt:null,deliveryNextAttempt:null,deliveryNextRetryNumber:null,deliveryRetryBasis:null,
              decisionLeaseUntil:null,checkLeaseKey:null,
            }});
            await tx.leadChannel.updateMany({where:{siteId:lead.siteId,lease:token},data:{lease:null,leaseUntil:null}});
          }
          return { conflict: true };
        }
        if (lead.externalLeadId && lead.deliveryConfirmedAt) return { skipped: true };
      }
      if (saved.status === 'SUCCEEDED') return { skipped: true };
      const current =
        lead.groupOutcome === 'sending' && lead.checkLeaseKey === token && lead.deliveryNextAttempt === attempt;
      const accepted = result.kind === 'accepted';
      if (!current && !accepted) return { skipped: true };
      const channel = await channelLock(tx, lead.siteId);
      const previous = channel.state as unknown as Channel;
      const retry = lead.deliveryNextRetryNumber ?? 1;
      const automatic = lead.deliveryRetryBasis !== 'V2_MANUAL' && retry < 3;
      const uncertain = ['unknown', 'offline', 'transient'].includes(result.kind);
      const channelFailure = result.kind === 'limited' || result.kind === 'config';
      const due = (uncertain || channelFailure) && automatic ? new Date(+now + (retry === 1 ? 5 : 30) * minute) : null;
      await tx.leadDeliveryAttempt.update({
        where: { id: saved.id },
        data: {
          status: accepted
            ? 'SUCCEEDED'
            : result.kind === 'unknown' || result.kind === 'transient'
              ? 'OUTCOME_UNKNOWN'
              : 'FAILED',
          response: accepted ? { appeal_id: result.id, result: result.status } : undefined,
          error: accepted ? null : result.kind === 'limited' ? 'HTTP_429' : result.code,
          nextAttemptAt: due,
        },
      });
      if (current && (!channel.lease || channel.lease === token || (channel.leaseUntil && channel.leaseUntil <= now))) {
        const state = advanceChannel(previous, result, now);
        if (state.mode === 'config' && previous.mode !== 'config') state.configRevision = configRevision() ?? '';
        const paused = state.mode === 'paused' || state.mode === 'config';
        const incidentId = paused ? (channel.incidentId ?? randomUUID()) : null;
        await tx.leadChannel.update({
          where: { siteId: lead.siteId },
          data: {
            state: { ...state },
            revision: { increment: 1 },
            lease: null,
            leaseUntil: null,
            incidentId,
            incidentAt: paused ? (channel.incidentAt ?? now) : null,
          },
        });
        if (channel.incidentId !== incidentId)
          await tx.leadDecisionEvent.create({
            data: {
              leadId: id,
              type: 'CHANNEL',
              outcome: paused ? 'PAUSED' : 'RESUMED',
              evidence: { incidentId: incidentId ?? channel.incidentId },
            },
          });
      }
      await tx.leadDecisionEvent.create({
        data: {
          leadId: id,
          type: 'TRANSFER',
          attemptNumber: attempt,
          decisionSource: lead.deliveryRetryBasis,
          outcome: result.kind,
          createdAt: now,
          ruleVersion: 2,
        },
      });
      if (accepted) {
        // A late API receipt adds evidence only. Keep the original confirmation and duplicate window.
        if (lead.groupOutcome === 'delivered' && lead.externalStatus === 'operator_verified') {
          if (!lead.externalLeadId) await tx.lead.update({ where: { id }, data: { externalLeadId: result.id } });
          await tx.leadDecisionEvent.create({
            data: {
              leadId: id, type: 'LATE_API_RECEIPT', outcome: result.status, decisionSource: 'API',
              attemptNumber: attempt, createdAt: now, evidence: { externalId: result.id },
            },
          });
          return { delivered: true, enriched: true };
        }
        await finishGroup(tx, id, 'delivered', now, {
          deliveryConfirmedAt: now,
          externalLeadId: result.id,
          externalStatus: result.status,
        });
        return { delivered: true };
      }
      const clear = {
        checkLeaseKey: null,
        decisionLeaseUntil: null,
        deliveryDueAt: null,
        deliveryNextAttempt: null,
        deliveryNextRetryNumber: null,
        deliveryRetryBasis: null,
      };
      if (result.kind === 'review' && result.code === 'PHONE_UNVERIFIED') {
        await tx.integrationIncident.create({data:{direction:'phone-unverified',level:'warning'}});
      }
      if (due) {
        await tx.lead.update({
          where: { id },
          data: {
            ...clear,
            groupOutcome: 'ready',
            deliveryDueAt: due,
            deliveryNextAttempt: attempt + 1,
            deliveryNextRetryNumber: retry + 1,
            deliveryRetryBasis: 'V2_RETRY',
          },
        });
      } else if (result.kind === 'address' && !lead.addressRefusedAt) {
        await tx.lead.update({
          where: { id },
          data: {
            ...clear,
            groupOutcome: 'pending',
            processingStatus: 'DECISION_PENDING',
            checkRevision: { increment: 1 },
            checkDueAt: now,
            recheckHouse: true,
            addressRefusedAt: now,
            routingReasons: { push: 'address_refused' },
            contractAttempt: 0,
          },
        });
      } else {
        await tx.lead.update({
          where: { id },
          data: {
            ...clear,
            groupOutcome: uncertain ? 'reconcile' : 'review',
            processingStatus: uncertain ? 'DELIVERY_API_OUTCOME_UNKNOWN' : 'MANUAL_CHECK',
            allowedCommands: uncertain ? commandSet : channelFailure ? ['retry_delivery', 'finish'] : ['finish'],
            routingReasons: { push: result.kind },
          },
        });
      }
      return { delivered: false };
    });
  }
}
