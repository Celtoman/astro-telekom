import { partnerFlow } from './lead-launch';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { Prisma, type LeadProcessingStatus } from '../generated';
import { LeadTransferService } from './lead-transfer.service';
import { PrismaService } from './prisma.service';
import { NotificationsService } from './notifications.service';
import { makeDeliveryKey, normalizePhone } from './lead-utils';
import { readTarifnikCoverageSnapshot } from './coverage.service';

import { submitAppeal } from './tarifnik-appeal-result';

const RECONCILE_PAGE_SIZE = 100;
type RecoveryCount = 'submitted' | 'reactivated' | 'existing';
type RecoveryCursor = { deliveryDueAt: Date; id: string };

function deliveryJobId(leadId: string, attemptNumber: number) {
  return `lead-delivery-${leadId}-attempt-${attemptNumber}`;
}

const RETRY_DELAYS = [0, 5 * 60 * 1000, 30 * 60 * 1000];
const emptyIntent = {
  deliveryNextAttempt: null, deliveryNextRetryNumber: null, deliveryDueAt: null, deliveryRetryBasis: null,
};
const externalChannels: Prisma.LeadDeliveryAttemptWhereInput = { channel: { in: ['API', 'EMAIL'] } };

function hasVerifiedNegativeSubscriberResult(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record.status === 'NOT_FOUND' && record.active === false;
}

@Injectable()
export class LeadDeliveryService implements OnModuleDestroy {
  private readonly logger = new Logger(LeadDeliveryService.name);
  private readonly queue: Queue | null;
  private readonly redis: IORedis | null;
  private wakeTimer?:ReturnType<typeof setTimeout>;
  private stopping=false;
  private recoveryCursor: RecoveryCursor | null = null;

  constructor(private readonly prisma: PrismaService, private readonly notifications: NotificationsService,
    private readonly verified: LeadTransferService) {
    const redisUrl = process.env.REDIS_URL;
    if (redisUrl) {
      this.redis = new IORedis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
      this.queue = new Queue('lead-deliveries', { connection: this.redis });
    } else {
      this.redis = null;
      this.queue = null;
    }
  }

  async onModuleDestroy() {
    this.stopping=true;
    clearTimeout(this.wakeTimer);
    await this.queue?.close();
    await this.redis?.quit();
  }

  async enqueue(leadId: string, attemptNumber = 1, delay = 0, retryNumber = 1) {
    if (this.queue) {
      await this.queue.add('deliver', { leadId, attemptNumber, retryNumber }, {
        delay,
        jobId: deliveryJobId(leadId, attemptNumber),
        removeOnComplete: 100,
        removeOnFail: 100,
      });
      return;
    }
    const run = () => this.process(leadId, attemptNumber, retryNumber).catch((error) => this.logger.error(error));
    if (delay > 0) setTimeout(run, delay);
    else queueMicrotask(run);
  }

  async enqueueTracked(leadId: string, attemptNumber = 1, delay = 0, retryNumber = 1) {
    try {
      await this.enqueue(leadId, attemptNumber, delay, retryNumber);
      return { queued: true as const, processingStatus: 'PENDING' as const };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Lead ${leadId} could not be queued: ${message}`);
      // Later attempts already have a durable intent. Redis can recover without changing that authorization.
      if (attemptNumber === 1 && retryNumber === 1) {
        await this.prisma.$transaction(async tx => {
          const marked = await tx.lead.updateMany({
            where: { id: leadId, processingStatus: 'PENDING', ...emptyIntent, deliveryAttempts: { none: externalChannels } },
            data: { processingStatus: 'DELIVERY_QUEUE_ERROR' },
          });
          if (!marked.count) return;
          const previous = await tx.leadDeliveryAttempt.count({ where: { leadId, channel: 'QUEUE' } });
          await tx.leadDeliveryAttempt.create({ data: {
            leadId, attemptNumber: previous + 1, channel: 'QUEUE', status: 'FAILED',
            idempotencyKey: makeDeliveryKey(leadId), error: 'DELIVERY_QUEUE_UNAVAILABLE',
          } });
        });
      }
      const current = await this.prisma.lead.findUnique({ where: { id: leadId }, select: { processingStatus: true } });
      return { queued: false as const, processingStatus: current?.processingStatus ?? 'DELIVERY_QUEUE_ERROR' };
    }
  }

  private async restoreDueJob(leadId: string, attemptNumber: number, retryNumber: number): Promise<RecoveryCount> {
    const queue = this.queue;
    const jobId = deliveryJobId(leadId, attemptNumber);
    const job = queue ? await queue.getJob(jobId) : null;
    if (!job || !queue) {
      // Concurrent adds share one BullMQ id. No SQL permission is consumed by scheduling.
      await this.enqueue(leadId, attemptNumber, 0, retryNumber);
      return 'submitted';
    }
    const state = await job.getState();
    if (state === 'unknown') {
      // Retention can remove the hash after getJob. A surviving unindexed hash needs inspection.
      if (await queue.getJob(jobId)) throw new Error('Delivery job exists without a queue state');
      await this.enqueue(leadId, attemptNumber, 0, retryNumber);
      return 'submitted';
    }
    if (state === 'active') return 'existing';
    const data = job.data;
    const correctPayload = data?.leadId === leadId && data?.attemptNumber === attemptNumber && data?.retryNumber === retryNumber;
    if (!correctPayload) await job.updateData({ leadId, attemptNumber, retryNumber });
    if (state !== 'completed' && state !== 'failed') return 'existing';
    try {
      // BullMQ atomically removes this id from the expected finished set before returning it to wait.
      await job.retry(state, { resetAttemptsMade: true, resetAttemptsStarted: true });
      return 'reactivated';
    } catch (error) {
      const current = await job.getState();
      if (current === 'waiting' || current === 'prioritized' || current === 'active' || current === 'delayed') return 'existing';
      throw error;
    }
  }

  // Timers only accelerate recovery. SQL retains the right to send.
  async wakeVerified() {
    if(this.stopping || process.env.LEAD_TRANSFER_V2!=='true')return;
    try{
      const [row]=await this.verified.due(new Date());
      if(row?.deliveryNextAttempt && row.deliveryNextRetryNumber){
        await this.restoreDueJob(row.id,row.deliveryNextAttempt,row.deliveryNextRetryNumber);
      }
    }catch{this.logger.error('Could not wake verified delivery');}
  }

  async reconcileDue(now = new Date()) {
    const cursor = this.recoveryCursor;
    const rows = partnerFlow() ? [] : await this.prisma.lead.findMany({
      where: {
        intakeVersion: null, processingStatus: 'PENDING', deliveryDueAt: { lte: now }, deliveryNextAttempt: { gt: 0 },
        OR: [
          { deliveryRetryBasis: 'OPERATOR_VERIFIED_ABSENT', deliveryNextRetryNumber: 1 },
          { deliveryRetryBasis: 'MANUAL_FIRST_SEND', deliveryNextAttempt: 1, deliveryNextRetryNumber: 1 },
          { deliveryRetryBasis: 'PRE_CONNECT_FAILURE', deliveryNextRetryNumber: { in: [2, 3] } },
        ],
        ...(cursor ? { AND: [{ OR: [
          { deliveryDueAt: { gt: cursor.deliveryDueAt } },
          { deliveryDueAt: cursor.deliveryDueAt, id: { gt: cursor.id } },
        ] }] } : {}),
      },
      orderBy: [{ deliveryDueAt: 'asc' }, { id: 'asc' }], take: RECONCILE_PAGE_SIZE,
      select: { id: true, deliveryDueAt: true, deliveryNextAttempt: true, deliveryNextRetryNumber: true },
    });
    if (this.recoveryCursor === cursor) {
      const last = rows.at(-1);
      this.recoveryCursor = rows.length === RECONCILE_PAGE_SIZE && last?.deliveryDueAt
        ? { id: last.id, deliveryDueAt: last.deliveryDueAt } : null;
    }
    const counts = { scanned: rows.length, submitted: 0, reactivated: 0, existing: 0, errors: 0 };
    for (const row of rows) {
      try {
        if (row.deliveryNextAttempt === null || row.deliveryNextRetryNumber === null) throw new Error('Incomplete delivery intent');
        const result = await this.restoreDueJob(row.id, row.deliveryNextAttempt, row.deliveryNextRetryNumber);
        counts[result]++;
      } catch {
        counts.errors++;
        this.logger.error(`Could not reconcile delivery for lead ${row.id}, attempt ${row.deliveryNextAttempt}`);
      }
    }
    if(process.env.LEAD_TRANSFER_V2==='true'){
      for(const row of await this.verified.due(now)){
        counts.scanned++;
        try{
          if(!row.deliveryNextAttempt || !row.deliveryNextRetryNumber) throw new Error('Missing attempt');
          counts[await this.restoreDueJob(row.id,row.deliveryNextAttempt,row.deliveryNextRetryNumber)]++;
        }catch{counts.errors++;}
      }
    }
    return counts;
  }

  async process(leadId: string, attemptNumber: number, retryNumber = 1) {
    const lead = await this.prisma.lead.findUnique({
      where: { id: leadId },
      include: {
        city: true, tariff: true, addressCheck: true,
        deliveryAttempts: {
          where: externalChannels, orderBy: [{ attemptNumber: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], take: 1,
          select: { channel: true, attemptNumber: true, status: true, error: true, nextAttemptAt: true },
        },
      },
    });
    if (!lead) return { skipped: true, reason: 'lead_not_found' };
    if(lead.intakeVersion===2 && process.env.LEAD_TRANSFER_V2==='true'){
      const result=await this.verified.run(leadId,attemptNumber);
      const delay=await this.verified.wakeDelay(lead.siteId,new Date());
      if(delay!==null && !this.stopping){
        clearTimeout(this.wakeTimer);
        this.wakeTimer=setTimeout(()=>void this.wakeVerified(),delay).unref();
      }
      return result;
    }
    if (partnerFlow() || lead.intakeVersion != null) return { skipped: true, reason: 'intake_pending_policy' };
    if (lead.processingStatus !== 'PENDING') return { skipped: true, reason: lead.processingStatus };
    const previous = lead.deliveryAttempts[0];
    const intent = {
      deliveryNextAttempt: lead.deliveryNextAttempt, deliveryNextRetryNumber: lead.deliveryNextRetryNumber,
      deliveryDueAt: lead.deliveryDueAt, deliveryRetryBasis: lead.deliveryRetryBasis,
    };
    const pending: Prisma.LeadWhereInput = { id: leadId, processingStatus: 'PENDING', ...intent };
    const noIntent = Object.values(intent).every(value => value === null);
    if (!previous && noIntent) {
      if (attemptNumber !== 1 || retryNumber !== 1) return { skipped: true, reason: 'unauthorized_attempt' };
      pending.deliveryAttempts = { none: externalChannels };
    } else {
      const due = lead.deliveryDueAt;
      const manualFirst = !previous && !!lead.duplicateReviewStartedAt && lead.deliveryRetryBasis === 'MANUAL_FIRST_SEND' && lead.deliveryNextRetryNumber === 1;
      const verified = lead.deliveryRetryBasis === 'OPERATOR_VERIFIED_ABSENT' && lead.deliveryNextRetryNumber === 1;
      const recoverable = lead.deliveryRetryBasis === 'PRE_CONNECT_FAILURE' && previous?.channel === 'API'
        && previous.status === 'FAILED' && previous.error === 'TARIFNIK_CONNECT_REFUSED'
        && previous.nextAttemptAt?.getTime() === due?.getTime()
        && (lead.deliveryNextRetryNumber === 2 || lead.deliveryNextRetryNumber === 3);
      if (!due || lead.deliveryNextAttempt !== (previous?.attemptNumber ?? 0) + 1 || !(manualFirst || verified || recoverable)) {
        const status = previous?.channel === 'EMAIL' ? 'DELIVERY_EMAIL_OUTCOME_UNKNOWN' : 'DELIVERY_API_OUTCOME_UNKNOWN';
        await this.prisma.lead.updateMany({ where: pending, data: { processingStatus: status, ...emptyIntent } });
        return { skipped: true, reason: 'delivery_requires_verification' };
      }
      if (lead.deliveryNextAttempt !== attemptNumber || lead.deliveryNextRetryNumber !== retryNumber) {
        return { skipped: true, reason: 'stale_attempt' };
      }
      if (due > new Date()) return { skipped: true, reason: 'retry_not_due' };
      pending.deliveryDueAt = { equals: due, lte: new Date() };
      pending.deliveryAttempts = { none: { ...externalChannels, attemptNumber: { gte: attemptNumber } } };
    }
    const route = async (processingStatus: LeadProcessingStatus) =>
      this.prisma.lead.updateMany({ where: pending, data: { processingStatus, ...emptyIntent } });
    if (lead.phoneCheckStatus != null && (lead.phoneCheckStatus !== 'PASSED' || lead.phoneCheckQc !== 0 || lead.phoneCheckNormalized !== lead.phone)) {
      await route('MANUAL_CHECK_API');
      return { skipped: true, reason: 'phone_not_verified' };
    }
    if (lead.commentAnalysisOutcome === 'MANUAL_REVIEW') {
      await route('MANUAL_CHECK');
      return { skipped: true, reason: 'comment_manual_review' };
    }
    if (lead.reasonRoute && lead.reasonRoute !== 'SALES') {
      await route(lead.reasonRoute === 'NON_SALES' ? 'NON_SALES_NOT_SENT' : 'MANUAL_CHECK');
      return { skipped: true, reason: 'non_sales_reason' };
    }

    const coverage = readTarifnikCoverageSnapshot(lead.addressCheck?.response);
    const targetProviderId = process.env.TARIFNIK_TARGET_PROVIDER_ID?.trim();
    if (!coverage || !coverage.hasTargetProvider || !targetProviderId || coverage.targetProviderId !== targetProviderId) {
      await route('MANUAL_CHECK_API');
      return { skipped: true, reason: 'coverage_not_verified' };
    }
    if (!hasVerifiedNegativeSubscriberResult(lead.contractResult)) {
      await route('MANUAL_CHECK_API');
      return { skipped: true, reason: 'subscriber_not_verified' };
    }

    const endpoint = process.env.TARIFNIK_API_URL?.trim();
    const apiKey = process.env.TARIFNIK_API_KEY?.trim();
    const campaign = process.env.TARIFNIK_UTM_CAMPAIGN?.trim();
    if (!endpoint || !apiKey || !campaign) {
      this.logger.warn(`Tarifnik delivery is not configured; lead ${lead.id} remains pending`);
      return { skipped: true, reason: 'integration_not_configured' };
    }

    const deliveryKey = lead.deliveryKey || makeDeliveryKey(`${lead.id}:${lead.createdAt.toISOString()}`);
    const payload = {
      utm_campaign: campaign,
      phone: normalizePhone(lead.phone),
      belong_type: lead.objectType === 'house' ? 'house' : 'apartments',
      suggestion: coverage.suggestion,
      ...(lead.name?.trim() ? { name: lead.name.trim() } : {}),
    };
    const claimed = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.lead.updateMany({
        where: pending,
        data: { processingStatus: 'DELIVERY_API_OUTCOME_UNKNOWN', deliveryKey, ...emptyIntent },
      });
      if (updated.count !== 1) return updated;
      await tx.leadDeliveryAttempt.create({
        data: { leadId, attemptNumber, channel: 'API', status: 'OUTCOME_UNKNOWN', idempotencyKey: deliveryKey, requestPayload: payload as unknown as Prisma.InputJsonValue },
      });
      return updated;
    });
    if (claimed.count !== 1) return { skipped: true, reason: 'delivery_state_changed' };

    const outcome = await submitAppeal(endpoint, apiKey, payload);
    const retryDelay = outcome.kind === 'pre_connect_failure' ? RETRY_DELAYS[retryNumber] : undefined;
    const due = retryDelay === undefined ? null : new Date(Date.now() + retryDelay);
    const active: Prisma.LeadWhereInput = {
      id: leadId, processingStatus: 'DELIVERY_API_OUTCOME_UNKNOWN',
      deliveryAttempts: {
        some: { channel: 'API', attemptNumber, status: 'OUTCOME_UNKNOWN' },
        none: { ...externalChannels, attemptNumber: { gt: attemptNumber } },
      },
    };
    const key = { leadId, attemptNumber, channel: 'API' as const };
    try {
      const recorded = await this.prisma.$transaction(async tx => {
        let leadData: Prisma.LeadUpdateManyMutationInput;
        let attemptData: Prisma.LeadDeliveryAttemptUpdateInput;
        switch (outcome.kind) {
          case 'accepted':
            leadData = { processingStatus: 'DELIVERED', externalLeadId: outcome.id, externalStatus: outcome.status, deliveryConfirmedAt: new Date() };
            attemptData = { status: 'SUCCEEDED', response: outcome.response };
            break;
          case 'unknown':
            leadData = { processingStatus: 'DELIVERY_API_OUTCOME_UNKNOWN' };
            attemptData = { status: 'OUTCOME_UNKNOWN', error: outcome.code };
            break;
          case 'phone_rejected':
            leadData = { processingStatus: 'MANUAL_CHECK' };
            attemptData = { status: 'FAILED', error: outcome.code };
            break;
          case 'pre_connect_failure':
            leadData = due ? {
              processingStatus: 'PENDING', deliveryNextAttempt: attemptNumber + 1, deliveryNextRetryNumber: retryNumber + 1,
              deliveryDueAt: due, deliveryRetryBasis: 'PRE_CONNECT_FAILURE',
            } : { processingStatus: 'DELIVERY_EMAIL_OUTCOME_UNKNOWN' };
            attemptData = { status: 'FAILED', error: outcome.code, nextAttemptAt: due };
            break;
        }
        const updated = await tx.lead.updateMany({ where: active, data: leadData });
        if (!updated.count) return false;
        await tx.leadDeliveryAttempt.update({ where: { leadId_attemptNumber_channel: key }, data: attemptData });
        return true;
      });
      if (!recorded) return { skipped: true, reason: 'stale_result' };
    } catch (error) {
      this.logger.error(`Delivery result for lead ${leadId} could not be persisted: ${error instanceof Error ? error.message : 'database error'}`);
      return { delivered: false, outcomeUnknown: true };
    }

    if (outcome.kind === 'accepted') return { delivered: true, externalId: outcome.id };
    if (outcome.kind === 'unknown') return { delivered: false, outcomeUnknown: true };
    if (outcome.kind === 'phone_rejected') return { delivered: false, correctionRequired: true };
    if (due && retryDelay !== undefined) {
      await this.enqueueTracked(leadId, attemptNumber + 1, retryDelay, retryNumber + 1);
      return { delivered: false, retryAt: due.toISOString() };
    }

    // Only three proved connection refusals reach the existing manual delivery fallback.
    let emailSent = true;
    try {
      await this.notifications.notifyDeliveryFallback({ id: lead.id, phone: lead.phone, name: lead.name,
        city: lead.city?.name || 'Город не выбран', address: lead.address, tariff: lead.tariff?.name });
    } catch {
      emailSent = false;
    }
    await this.prisma.$transaction(async tx => {
      const updated = await tx.lead.updateMany({
        where: { id: leadId, processingStatus: 'DELIVERY_EMAIL_OUTCOME_UNKNOWN',
          deliveryAttempts: { none: { ...externalChannels, attemptNumber: { gt: attemptNumber } } } },
        data: { processingStatus: emailSent ? 'DELIVERY_ERROR_EMAIL_SENT' : 'DELIVERY_EMAIL_OUTCOME_UNKNOWN' },
      });
      if (!updated.count) return;
      await tx.leadDeliveryAttempt.create({ data: {
        leadId, attemptNumber, channel: 'EMAIL', idempotencyKey: deliveryKey,
        status: emailSent ? 'SUCCEEDED' : 'OUTCOME_UNKNOWN',
        ...(emailSent ? { response: { fallback: true } } : { error: 'FALLBACK_OUTCOME_UNKNOWN' }),
      } });
    });
    return emailSent ? { delivered: false, fallback: true } : { delivered: false, outcomeUnknown: true };
  }
}
