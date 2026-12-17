import { partnerFlow } from './lead-launch';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import IORedis from 'ioredis';
import { Prisma } from '../generated';
import { PrismaService } from './prisma.service';
import { DadataService, type DadataPhoneCheck } from './dadata.service';
import { DomruContractService } from './domru-contract.service';
import { LeadRecheckService } from './lead-recheck.service';
import { LeadDeliveryService } from './lead-delivery.service';
import { readTarifnikCoverageSnapshot } from './coverage.service';

const PHONE_RETRY_DELAYS = [0, 5 * 60_000, 30 * 60_000] as const;
const DECISION_LEASE_MS = 2 * 60_000;
const PHONE_CACHE_MS = 24 * 60 * 60_000;

const RECONCILE_PAGE_SIZE = 100;
type RecoveryCount = 'created' | 'reactivated' | 'existing';
type DecisionState = { processingStatus: string; phoneCheckAttempt: number | null; decisionAttemptNumber: number | null };
type DecisionLease = { id: string; processingStatus: 'DECISION_RUNNING'; decisionAttemptNumber: number; decisionLeaseUntil: Date };

function expectedAttempt(row: DecisionState) {
  return row.processingStatus === 'DECISION_RUNNING'
    ? row.decisionAttemptNumber ?? Math.max(row.phoneCheckAttempt ?? 1, 1)
    : (row.phoneCheckAttempt ?? 0) + 1;
}

function jobOptions(leadId: string, attemptNumber: number, delay: number) {
  return { delay, jobId: `lead-decision-${leadId}-attempt-${attemptNumber}`, attempts: 3,
    backoff: { type: 'fixed', delay: 60_000 }, removeOnComplete: true, removeOnFail: 100 };
}

@Injectable()
export class LeadDecisionService implements OnModuleDestroy {
  private readonly logger = new Logger(LeadDecisionService.name);
  private readonly queue: Queue | null;
  private readonly redis: IORedis | null;
  private recoveryCursor: { createdAt: Date; id: string } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly dadata: DadataService,
    private readonly contract: DomruContractService,
    private readonly delivery: LeadDeliveryService,
    private readonly verified: LeadRecheckService,
  ) {
    const redisUrl = process.env.REDIS_URL;
    if (redisUrl) {
      this.redis = new IORedis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
      this.queue = new Queue('lead-decisions', { connection: this.redis });
    } else {
      this.redis = null;
      this.queue = null;
    }
  }

  async onModuleDestroy() {
    await this.queue?.close();
    await this.redis?.quit();
  }

  async enqueue(leadId: string, attemptNumber = 1, delay = 0) {
    if (this.queue) {
      await this.queue.add('decide', { leadId, attemptNumber }, jobOptions(leadId, attemptNumber, delay));
      return;
    }
    const run = () => this.process(leadId, attemptNumber).catch((error) => this.logger.error(error));
    if (delay) setTimeout(run, delay);
    else queueMicrotask(run);
  }

  async enqueueTracked(leadId: string, attemptNumber = 1, delay = 0) {
    try {
      await this.enqueue(leadId, attemptNumber, delay);
      return { queued: true as const };
    } catch (error) {
      this.logger.error(`Lead decision job could not be queued for ${leadId}: ${error instanceof Error ? error.message : 'unknown error'}`);
      // The persisted state stays pending; the minute reconciler will retry.
      return { queued: false as const };
    }
  }

  private async saveDecision(lease: DecisionLease, data: Prisma.LeadUpdateManyMutationInput, type: string, outcome: string,
    evidence: Record<string, string | number | boolean>, attemptNumber?: number) {
    return this.prisma.$transaction(async tx => {
      const updated = await tx.lead.updateMany({ where: lease, data });
      if (!updated.count) return false;
      await tx.leadDecisionEvent.create({ data: {
        leadId: lease.id, type, outcome, attemptNumber, evidence: evidence as Prisma.InputJsonObject,
      } });
      return true;
    });
  }

  private async restoreDecision(leadId: string, attemptNumber: number): Promise<RecoveryCount> {
    const queue = this.queue;
    if (!queue) {
      await this.enqueue(leadId, attemptNumber, 0);
      return 'created';
    }
    const options = jobOptions(leadId, attemptNumber, 0);
    const job = await queue.getJob(options.jobId);
    const state = job ? await job.getState() : 'unknown';
    if (job && (state === 'failed' || state === 'completed')) {
      try {
        if (job.data?.leadId !== leadId || job.data?.attemptNumber !== attemptNumber) {
          await job.updateData({ leadId, attemptNumber });
        }
        await job.retry(state, { resetAttemptsMade: true, resetAttemptsStarted: true });
        return 'reactivated';
      } catch (error) {
        const observed = await job.getState();
        if (observed === 'waiting' || observed === 'active' || observed === 'delayed' || observed === 'prioritized') return 'existing';
        throw error;
      }
    }
    if (state !== 'unknown') return 'existing';
    // BullMQ returns the same id for a new job and a duplicate. Measure existence and insert in one Redis MULTI.
    const client = await queue.getBackend().client;
    const transaction = client.multi();
    transaction.runCommand('exists', [queue.toKey(options.jobId)]);
    const candidate = new Job(queue, 'decide', { leadId, attemptNumber }, options, options.jobId);
    await candidate.addJob(transaction);
    const result = await transaction.exec();
    if (!result || result.length !== 2 || result.some(([error]) => error) || result[1][1] !== options.jobId) {
      throw new Error('Decision queue insertion was not confirmed');
    }
    return result[0][1] === 0 ? 'created' : 'existing';
  }

  async reconcilePending(now = new Date()) {
    const cursor = this.recoveryCursor;
    const rows = partnerFlow() ? [] : await this.prisma.lead.findMany({
      where: {
        intakeVersion: null,
        OR: [
          { processingStatus: 'DECISION_PENDING' },
          { processingStatus: 'PHONE_CHECK_RETRY', phoneCheckNextAttemptAt: { lte: now } },
          { processingStatus: 'DECISION_RUNNING', decisionLeaseUntil: { lt: now } },
        ],
        ...(cursor ? { AND: [{ OR: [
          { createdAt: { gt: cursor.createdAt } },
          { createdAt: cursor.createdAt, id: { gt: cursor.id } },
        ] }] } : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: RECONCILE_PAGE_SIZE,
      select: { id: true, createdAt: true, processingStatus: true, phoneCheckAttempt: true, decisionAttemptNumber: true },
    });
    if (this.recoveryCursor === cursor) {
      const last = rows.at(-1);
      this.recoveryCursor = rows.length === RECONCILE_PAGE_SIZE && last ? { createdAt: last.createdAt, id: last.id } : null;
    }
    const counts = { scanned: rows.length, queued: 0, created: 0, reactivated: 0, existing: 0, errors: 0 };
    for (const row of rows) {
      try {
        counts[await this.restoreDecision(row.id, expectedAttempt(row))]++;
      } catch {
        counts.errors++;
        this.logger.error(`Could not reconcile decision for lead ${row.id}`);
      }
    }
    if (process.env.LEAD_PROCESSING_V2 === 'true') {
      await this.verified.resumeProfiles();
      for (const row of await this.verified.due(now)) {
        counts.scanned++;
        try { counts[await this.restoreDecision(row.id, row.checkRevision ?? 1)]++; }
        catch { counts.errors++; }
      }
    }
    counts.queued = counts.created + counts.reactivated;
    return counts;
  }

  async process(leadId: string, attemptNumber = 1) {
    const lead = await this.prisma.lead.findUnique({
      where: { id: leadId },
      include: { city: { select: { id: true } }, addressCheck: true },
    });
    if (!lead) return { skipped: true, reason: 'lead_not_found' };
    if (lead.intakeVersion === 2 && process.env.LEAD_PROCESSING_V2 === 'true') {
      const result = await this.verified.run(lead.id,attemptNumber);
      if ('action' in result && result.action === 'deliver' && process.env.LEAD_TRANSFER_V2 === 'true') {
        await this.delivery.wakeVerified();
      }
      return result;
    }
    if (partnerFlow() || lead.intakeVersion != null) return { skipped: true, reason: 'intake_pending_policy' };
    const now = new Date();
    const canRecoverLease = lead.processingStatus === 'DECISION_RUNNING' && Boolean(lead.decisionLeaseUntil && lead.decisionLeaseUntil < now);
    if (!['DECISION_PENDING', 'PHONE_CHECK_RETRY'].includes(lead.processingStatus) && !canRecoverLease) {
      return { skipped: true, reason: lead.processingStatus };
    }
    if (lead.phoneCheckNextAttemptAt && lead.phoneCheckNextAttemptAt > now) return { skipped: true, reason: 'retry_not_due' };
    if (attemptNumber !== expectedAttempt(lead)) return { skipped: true, reason: 'stale_attempt' };
    const lease: DecisionLease = { id: leadId, processingStatus: 'DECISION_RUNNING',
      decisionAttemptNumber: attemptNumber, decisionLeaseUntil: new Date(now.getTime() + DECISION_LEASE_MS) };
    const claim = await this.prisma.lead.updateMany({
      where: { id: leadId, processingStatus: lead.processingStatus, phoneCheckAttempt: lead.phoneCheckAttempt,
        phoneCheckNextAttemptAt: lead.phoneCheckNextAttemptAt, decisionLeaseUntil: lead.decisionLeaseUntil,
        decisionAttemptNumber: lead.decisionAttemptNumber },
      data: { processingStatus: lease.processingStatus, phoneCheckStatus: 'RUNNING',
        decisionLeaseUntil: lease.decisionLeaseUntil, decisionAttemptNumber: attemptNumber },
    });
    if (!claim.count) return { skipped: true, reason: 'already_claimed' };

    if (lead.reasonRoute && lead.reasonRoute !== 'SALES' || lead.commentAnalysisOutcome === 'MANUAL_REVIEW') {
      const processingStatus = lead.commentAnalysisOutcome === 'MANUAL_REVIEW' || lead.reasonRoute === 'MANUAL' ? 'MANUAL_CHECK' : 'NON_SALES_NOT_SENT';
      await this.saveDecision(lease, { processingStatus, phoneCheckStatus: 'SKIPPED', decisionLeaseUntil: null, decisionAttemptNumber: null },
        'ROUTE_DECISION', processingStatus, {
          reasonRoute: lead.reasonRoute || 'UNSPECIFIED', commentOutcome: lead.commentAnalysisOutcome || 'NONE',
        });
      return { skipped: true, reason: 'non_sales_route' };
    }

    const coverage = readTarifnikCoverageSnapshot(lead.addressCheck?.response);
    if (!coverage?.hasTargetProvider || !lead.city) {
      await this.saveDecision(lease, { processingStatus: 'MANUAL_CHECK_API', phoneCheckStatus: 'SKIPPED', decisionLeaseUntil: null, decisionAttemptNumber: null },
        'ROUTE_DECISION', 'MANUAL_CHECK_API', { coverageVerified: false });
      return { skipped: true, reason: 'coverage_not_verified' };
    }

    let phoneResult: DadataPhoneCheck;
    let source = 'API';
    let checkedAt = now;
    if (lead.phoneCheckQc !== null && lead.phoneCheckQc !== undefined && lead.phoneCheckCheckedAt && ['PASSED', 'REJECTED'].includes(lead.phoneCheckStatus || '')) {
      phoneResult = { kind: 'FINAL', qc: lead.phoneCheckQc, normalizedPhone: lead.phoneCheckNormalized };
      source = lead.phoneCheckSource || 'API';
      checkedAt = lead.phoneCheckCheckedAt;
    } else {
      const cached = await this.prisma.lead.findFirst({
        where: {
          phone: lead.phone,
          id: { not: leadId },
          phoneCheckStatus: { in: ['PASSED', 'REJECTED'] },
          phoneCheckQc: { not: null },
          phoneCheckCheckedAt: { gte: new Date(now.getTime() - PHONE_CACHE_MS) },
        },
        orderBy: { phoneCheckCheckedAt: 'desc' },
        select: { phoneCheckQc: true, phoneCheckNormalized: true, phoneCheckCheckedAt: true },
      });
      if (cached?.phoneCheckQc !== null && cached?.phoneCheckQc !== undefined) {
        phoneResult = { kind: 'FINAL', qc: cached.phoneCheckQc, normalizedPhone: cached.phoneCheckNormalized };
        source = 'CACHE';
        checkedAt = cached.phoneCheckCheckedAt || now;
      } else {
        phoneResult = await this.dadata.cleanPhone(lead.phone);
      }
    }

    if (phoneResult.kind === 'TECHNICAL_ERROR') {
      const nextAttempt = attemptNumber + 1;
      const retryDelay = PHONE_RETRY_DELAYS[attemptNumber] ?? 0;
      const final = attemptNumber >= 3;
      const nextAttemptAt = final ? null : new Date(now.getTime() + retryDelay);
      const recorded = await this.saveDecision(lease, {
        processingStatus: final ? 'PHONE_CHECK_FAILED' : 'PHONE_CHECK_RETRY',
        phoneCheckStatus: final ? 'FAILED' : 'RETRYING',
        phoneCheckAttempt: attemptNumber,
        phoneCheckErrorCode: phoneResult.errorCode,
        phoneCheckNextAttemptAt: nextAttemptAt,
        decisionLeaseUntil: null, decisionAttemptNumber: null,
      }, 'PHONE_CHECK', final ? 'FAILED' : 'RETRYING', {
        errorCode: phoneResult.errorCode,
        ...(nextAttemptAt ? { nextAttemptAt: nextAttemptAt.toISOString() } : {}),
      }, attemptNumber);
      if (!recorded) return { skipped: true, reason: 'lease_lost' };
      if (!final) await this.enqueueTracked(leadId, nextAttempt, retryDelay);
      return { status: final ? 'PHONE_CHECK_FAILED' : 'PHONE_CHECK_RETRY', attemptNumber };
    }

    const passed = phoneResult.qc === 0 && phoneResult.normalizedPhone === lead.phone;
    const recorded = await this.saveDecision(lease, {
      phoneCheckStatus: passed ? 'PASSED' : 'REJECTED',
      phoneCheckQc: phoneResult.qc,
      phoneCheckNormalized: phoneResult.normalizedPhone,
      phoneCheckCheckedAt: checkedAt,
      phoneCheckAttempt: attemptNumber,
      phoneCheckSource: source,
      phoneCheckErrorCode: passed || phoneResult.qc !== 0 ? null : 'NORMALIZED_MISMATCH',
      phoneCheckNextAttemptAt: null,
      ...(passed ? {} : { processingStatus: 'PHONE_INVALID_NOT_SENT', decisionLeaseUntil: null, decisionAttemptNumber: null }),
    }, 'PHONE_CHECK', passed ? 'PASSED' : 'REJECTED', {
      qc: phoneResult.qc, source, checkedAt: checkedAt.toISOString(), normalizedMatch: phoneResult.normalizedPhone === lead.phone,
    }, attemptNumber);
    if (!recorded) return { skipped: true, reason: 'lease_lost' };
    if (!passed) return { status: 'PHONE_INVALID_NOT_SENT', qc: phoneResult.qc };

    const contractResult = await this.contract.check(lead.phone, coverage.suggestion.data);
    const processingStatus = contractResult.status === 'ACTIVE'
      ? 'ACTIVE_SUBSCRIBER_NOT_SENT'
      : contractResult.status === 'NOT_FOUND' && contractResult.active === false
        ? (lead.duplicateReviewStartedAt ? 'AWAITING_MANUAL_SEND' : 'PENDING')
        : 'MANUAL_CHECK_API';
    const routed = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.lead.updateMany({ where: lease, data: {
      processingStatus,
      decisionLeaseUntil: null, decisionAttemptNumber: null,
      contractResult: {
        status: contractResult.status,
        active: contractResult.active,
        message: contractResult.message,
        response: contractResult.response,
      } as Prisma.InputJsonObject,
      } });
      if (!updated.count) return false;
      await tx.leadDecisionEvent.create({ data: {
        leadId, type: 'SUBSCRIBER_CHECK', outcome: contractResult.status,
        evidence: { active: contractResult.active === true },
      } });
      await tx.leadDecisionEvent.create({ data: {
        leadId, type: 'ROUTE_DECISION', outcome: processingStatus,
        evidence: { subscriberStatus: contractResult.status, phoneQc: phoneResult.qc },
      } });
      return true;
    });
    if (!routed) return { skipped: true, reason: 'lease_lost' };
    if (processingStatus === 'PENDING') {
      const delivery = await this.delivery.enqueueTracked(leadId);
      return { status: delivery.processingStatus || 'PENDING' };
    }
    return { status: processingStatus };
  }
}
