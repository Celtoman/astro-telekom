import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { IsDateString, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { Prisma } from '../generated';
import { CursorPageQueryDto, decodeCursor, encodeCursor, pageSize, searchQuery } from './admin-pagination';
import { AdminTokenGuard } from './admin-token.guard';
import { PrismaService } from './prisma.service';
import { LeadDeliveryService } from './lead-delivery.service';
import { LeadAccessService } from './lead-access.service';
import { LeadNotificationOutboxService } from './lead-notification-outbox.service';
import { LEAD_REASONS, LEAD_REASON_CODES } from './lead-reasons';
import { analyzeLeadComment, LEAD_COMMENT_RULES_VERSION } from './lead-comment-analyzer';
import { LeadDecisionService } from './lead-decision.service';

type LeadStatus = 'NEW' | 'IN_PROGRESS' | 'CALL_LATER' | 'CONNECTED' | 'REJECTED';

interface StatusBody {
  status: LeadStatus;
  comment?: string;
}

export class LeadListQueryDto extends CursorPageQueryDto {
  @IsOptional()
  @IsIn(['true', 'false'])
  needsAttention?: string;

  @IsOptional()
  @IsIn(['NEW', 'IN_PROGRESS', 'CALL_LATER', 'CONNECTED', 'REJECTED'])
  status?: LeadStatus;

  @IsOptional()
  @IsIn([...LEAD_REASON_CODES, 'NONE'])
  reasonCode?: string;
}

export class RetryDeliveryBodyDto {
  @IsDateString()
  expectedUpdatedAt!: string;
}

export class ReconcileDeliveryBodyDto extends RetryDeliveryBodyDto {
  @IsIn(['FOUND', 'ABSENT', 'UNRESOLVED'])
  outcome!: 'FOUND' | 'ABSENT' | 'UNRESOLVED';

  @IsString()
  @MaxLength(1000)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  externalId?: string;
}

const reviewAttemptFields = { channel: true, attemptNumber: true, status: true, error: true, createdAt: true } as const;
const reviewAgeMs = 2 * 60_000;
const emailStates = ['DELIVERY_EMAIL_OUTCOME_UNKNOWN', 'DELIVERY_ERROR_EMAIL_SENT', 'DELIVERY_ERROR_EMAIL_FAILED'];
const emptySchedule = { deliveryDueAt: null, deliveryNextAttempt: null, deliveryNextRetryNumber: null, deliveryRetryBasis: null };

function deliveryReview(lead: {
  processingStatus: string; updatedAt: Date; deliveryNextAttempt: number | null;
  phoneCheckStatus: string | null; phoneCheckQc: number | null; phoneCheckNormalized: string | null; phone: string;
  deliveryAttempts: { channel: string; attemptNumber: number; status: string; error: string | null; createdAt: Date }[];
}) {
  const attempts = lead.deliveryAttempts;
  const last = (channel: string) => attempts.filter(a => a.channel === channel).sort((a, b) => b.attemptNumber - a.attemptNumber)[0];
  const api = last('API');
  const email = last('EMAIL');
  const phoneOk = lead.phoneCheckStatus == null || (lead.phoneCheckStatus === 'PASSED' && lead.phoneCheckQc === 0 && lead.phoneCheckNormalized === lead.phone);
  const invalidPayload = !!api?.error && (api.error === 'TARIFNIK_PHONE_REJECTED_422' || /Tarifnik responded 422\b/.test(api.error));
  const allowResend = phoneOk && !invalidPayload && api?.status !== 'SUCCEEDED';
  const emailReview = emailStates.includes(lead.processingStatus) || (email != null && (!api || email.attemptNumber >= api.attemptNumber));
  const channel = emailReview ? 'EMAIL' : 'API';
  const attemptNumber = (emailReview ? email?.attemptNumber : null) ?? api?.attemptNumber ?? null;
  let mode: 'NONE' | 'ORPHAN' | 'WAIT' | 'RECONCILE' = 'NONE';
  const pending = lead.processingStatus === 'PENDING';
  const queueError = lead.processingStatus === 'DELIVERY_QUEUE_ERROR';
  const unknown = lead.processingStatus === 'DELIVERY_API_OUTCOME_UNKNOWN' || lead.processingStatus === 'DELIVERY_EMAIL_OUTCOME_UNKNOWN';
  const fresh = Date.now() - Math.max(lead.updatedAt.getTime(), api?.createdAt.getTime() ?? 0, email?.createdAt.getTime() ?? 0) < reviewAgeMs;
  if (lead.deliveryNextAttempt != null && (pending || queueError)) {
    // A durable retry already owns this attempt.
    mode = 'NONE';
  } else if ((pending || queueError) && !api && !email) {
    mode = pending && fresh ? 'WAIT' : allowResend ? 'ORPHAN' : 'NONE';
  } else if (pending || queueError || unknown || emailStates.includes(lead.processingStatus) || (lead.processingStatus === 'MANUAL_CHECK' && invalidPayload)) {
    mode = (pending || unknown) && fresh ? 'WAIT' : 'RECONCILE';
  }
  return { mode, allowResend, invalidPayload, channel, attemptNumber, nextApiAttempt: Math.max(api?.attemptNumber ?? 0, email?.attemptNumber ?? 0) + 1 };
}

@Controller('crm/leads')
@UseGuards(AdminTokenGuard)
export class CrmLeadsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly delivery: LeadDeliveryService,
    private readonly leadAccess: LeadAccessService,
    private readonly notifications: LeadNotificationOutboxService,
    private readonly decisions: LeadDecisionService,
  ) {}

  @Get()
  async list(@Query() query: LeadListQueryDto = {}) {
    const limit = pageSize(query.limit);
    const q = searchQuery(query.q);
    const cursor = decodeCursor(query.cursor);
    const filters: Prisma.LeadWhereInput[] = [];
    if (query.status) filters.push({ status: query.status });
    if (query.reasonCode) filters.push({ reasonCode: query.reasonCode === 'NONE' ? null : query.reasonCode });
    if (q) {
      filters.push({
        OR: [
          { id: { contains: q, mode: 'insensitive' } },
          { phone: { contains: q, mode: 'insensitive' } },
          { name: { contains: q, mode: 'insensitive' } },
          { address: { contains: q, mode: 'insensitive' } },
          { city: { name: { contains: q, mode: 'insensitive' } } },
        ],
      });
    }
    const attentionWhere: Prisma.LeadWhereInput = {
      OR: [
        { processingStatus: { in: ['MANUAL_CHECK', 'NON_SALES_NOT_SENT', 'ADDRESS_CLARIFICATION', 'MANUAL_CHECK_API', 'PHONE_CHECK_FAILED', 'PHONE_INVALID_NOT_SENT', 'DELIVERY_QUEUE_ERROR', 'DELIVERY_ERROR_EMAIL_SENT', 'DELIVERY_ERROR_EMAIL_FAILED', 'DELIVERY_API_OUTCOME_UNKNOWN', 'DELIVERY_EMAIL_OUTCOME_UNKNOWN'] } },
        { processingStatus: 'PENDING', deliveryNextAttempt: null, updatedAt: { lt: new Date(Date.now() - reviewAgeMs) } },
        { notification: { is: { OR: [{ status: 'FAILED' }, { errorCode: { not: null } }] } } },
      ],
    };
    if (query.needsAttention === 'true') filters.push(attentionWhere);
    const filterWhere: Prisma.LeadWhereInput = filters.length ? { AND: [...filters] } : {};
    if (cursor) {
      filters.push({
        OR: [
          { createdAt: { lt: cursor.sortValue } },
          { createdAt: cursor.sortValue, id: { lt: cursor.id } },
        ],
      });
    }
    const where: Prisma.LeadWhereInput = filters.length ? { AND: filters } : {};
    const [rows, total, allTotal, newTotal, pendingTotal, attentionTotal] = await this.prisma.$transaction([
      this.prisma.lead.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        select: {
          id: true,
          name: true,
          phone: true,
          address: true,
          source: true,
          reasonCode: true,
          reasonLabel: true,
          reasonRoute: true,
          status: true,
          processingStatus: true,
          createdAt: true,
          city: { select: { id: true, name: true, slug: true } },
          notification: { select: { status: true, errorCode: true } },
        },
      }),
      this.prisma.lead.count({ where: filterWhere }),
      this.prisma.lead.count(),
      this.prisma.lead.count({ where: { status: 'NEW' } }),
      this.prisma.lead.count({ where: { processingStatus: { in: ['DECISION_PENDING', 'DECISION_RUNNING', 'PHONE_CHECK_RETRY', 'PENDING'] } } }),
      this.prisma.lead.count({ where: attentionWhere }),
    ]);
    const hasNextPage = rows.length > limit;
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return {
      items,
      pageInfo: {
        limit,
        total,
        hasNextPage,
        nextCursor: hasNextPage && last ? encodeCursor(last.createdAt, last.id) : null,
      },
      summary: { total: allTotal, new: newTotal, pending: pendingTotal, attention: attentionTotal },
    };
  }

  @Get('reasons')
  reasons() {
    return LEAD_REASONS;
  }

  @Get(':id')
  async detail(@Param('id') id: string) {
    const lead = await this.prisma.lead.findUniqueOrThrow({
      where: { id },
      include: { site: true, city: true, page: true, tariff: true, addressCheck: true, history: true, decisionEvents: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }, deliveryAttempts: true, notification: true, activityEvents: true, duplicateOf: true },
    });
    return { ...lead, deliveryReview: deliveryReview(lead), commentAnalysisLatestVersion: LEAD_COMMENT_RULES_VERSION };
  }

  @Post(':id/retry-phone-check')
  async retryPhoneCheck(@Param('id') id: string, @Req() request: { user?: { id: string } }) {
    const attemptNumber = await this.prisma.$transaction(async (tx) => {
      const lead = await tx.lead.findUnique({ where: { id } });
      if (!lead) throw new NotFoundException('Заявка не найдена');
      if (lead.processingStatus !== 'PHONE_CHECK_FAILED' || lead.phoneCheckStatus !== 'FAILED' || lead.phoneCheckQc !== null) {
        throw new BadRequestException('Ручной повтор возможен только после технической ошибки проверки телефона');
      }
      const nextAttempt = (lead.phoneCheckAttempt ?? 0) + 1;
      const previousStatus = lead.phoneCheckStatus;
      const previousAttempt = lead.phoneCheckAttempt ?? 0;
      const previousErrorCode = lead.phoneCheckErrorCode || 'UNKNOWN';
      const claimed = await tx.lead.updateMany({
        where: { id, processingStatus: 'PHONE_CHECK_FAILED', phoneCheckStatus: 'FAILED', phoneCheckQc: null,
          phoneCheckAttempt: lead.phoneCheckAttempt, updatedAt: lead.updatedAt },
        data: { processingStatus: 'DECISION_PENDING', phoneCheckStatus: 'PENDING', phoneCheckNextAttemptAt: null,
          phoneCheckErrorCode: null, decisionLeaseUntil: null, decisionAttemptNumber: null },
      });
      if (claimed.count !== 1) throw new ConflictException('Заявка уже изменена. Обновите карточку перед повтором.');
      await tx.leadDecisionEvent.create({ data: {
        leadId: id, type: 'MANUAL_PHONE_RETRY', outcome: 'REQUESTED', attemptNumber: nextAttempt,
        actorId: request.user?.id || 'service:admin-token',
        evidence: { previousStatus, previousAttempt, previousErrorCode },
      } });
      return nextAttempt;
    });
    const queued = await this.decisions.enqueueTracked(id, attemptNumber);
    return { id, processingStatus: 'DECISION_PENDING', attemptNumber, queued: queued.queued };
  }

  @Post(':id/reanalyze-comment')
  async reanalyzeComment(@Param('id') id: string, @Req() request: { user?: { id: string } }) {
    return this.prisma.$transaction(async (tx) => {
      const lead = await tx.lead.findUnique({ where: { id } });
      if (!lead) throw new NotFoundException('Заявка не найдена');
      const analysis = analyzeLeadComment(lead.comment, lead.reasonCode || undefined);
      if (!analysis) throw new BadRequestException('У заявки нет комментария для анализа');
      if (lead.commentAnalysisVersion !== null && lead.commentAnalysisVersion >= analysis.version) {
        throw new BadRequestException('Комментарий уже проанализирован актуальной версией правил');
      }
      const before = { version: lead.commentAnalysisVersion, outcome: lead.commentAnalysisOutcome,
        category: lead.commentAnalysisCategory, evidence: lead.commentAnalysisEvidence };
      const claimed = await tx.lead.updateMany({
        where: { id, updatedAt: lead.updatedAt, commentAnalysisVersion: lead.commentAnalysisVersion },
        data: { commentAnalysisVersion: analysis.version, commentAnalysisOutcome: analysis.outcome,
          commentAnalysisCategory: analysis.category, commentAnalysisEvidence: analysis.evidence as unknown as Prisma.InputJsonArray,
          commentAnalysisExplanation: analysis.explanation },
      });
      if (claimed.count !== 1) throw new ConflictException('Заявка уже изменена. Обновите карточку перед повтором.');
      await tx.leadDecisionEvent.create({ data: {
        leadId: id, type: 'COMMENT_REANALYSIS', outcome: analysis.outcome,
        actorId: request.user?.id || 'service:admin-token',
        evidence: { before,
          after: { version: analysis.version, outcome: analysis.outcome, category: analysis.category,
            evidence: analysis.evidence } } as unknown as Prisma.InputJsonObject,
      } });
      return { version: analysis.version, outcome: analysis.outcome, category: analysis.category };
    });
  }

  @Post(':id/retry-delivery')
  async retryDelivery(@Param('id') id: string, @Body() body: RetryDeliveryBodyDto) {
    await this.prisma.$transaction(async tx => {
      const lead = await tx.lead.findUnique({ where: { id }, include: { deliveryAttempts: { select: reviewAttemptFields } } });
      if (!lead) throw new NotFoundException('Заявка не найдена');
      this.checkReviewVersion(lead.updatedAt, body);
      if (deliveryReview(lead).mode !== 'ORPHAN') throw new BadRequestException('Прямой повтор доступен только до первой передачи');
      const claimed = await tx.lead.updateMany({
        where: { id, processingStatus: lead.processingStatus, updatedAt: lead.updatedAt, deliveryNextAttempt: null,
          deliveryAttempts: { none: { channel: { in: ['API', 'EMAIL'] } } } },
        data: { processingStatus: 'PENDING', ...emptySchedule, updatedAt: new Date() },
      });
      if (!claimed.count) throw new ConflictException('Заявка уже изменена. Обновите карточку.');
    });
    return { id, ...await this.delivery.enqueueTracked(id, 1, 0, 1) };
  }

  private checkReviewVersion(current: Date, body?: RetryDeliveryBodyDto) {
    if (!body?.expectedUpdatedAt || !Number.isFinite(Date.parse(body.expectedUpdatedAt))) throw new BadRequestException('Обновите карточку перед операцией');
    if (Date.parse(body.expectedUpdatedAt) !== current.getTime()) throw new ConflictException('Заявка уже изменена. Обновите карточку.');
  }

  @Post(':id/reconcile-delivery')
  async reconcileDelivery(@Param('id') id: string, @Body() body: ReconcileDeliveryBodyDto, @Req() request: { user?: { id: string } }) {
    const reason = body?.reason?.trim();
    const externalId = body?.externalId?.trim();
    if (!reason || !['FOUND', 'ABSENT', 'UNRESOLVED'].includes(body.outcome)) throw new BadRequestException('Укажите результат и основание сверки');
    if (body.outcome === 'FOUND' ? !externalId : externalId) throw new BadRequestException('Внешний номер нужен только для найденной заявки');
    const result = await this.prisma.$transaction(async tx => {
      const lead = await tx.lead.findUnique({ where: { id }, include: { deliveryAttempts: { select: reviewAttemptFields } } });
      if (!lead) throw new NotFoundException('Заявка не найдена');
      this.checkReviewVersion(lead.updatedAt, body);
      const review = deliveryReview(lead);
      if (review.mode !== 'RECONCILE') throw new BadRequestException('Для этой заявки сверка сейчас недоступна');
      if (body.outcome === 'ABSENT' && !review.allowResend) throw new BadRequestException('Повторная передача запрещена. Проверьте данные заявки.');
      const now = new Date(Math.max(Date.now(), lead.updatedAt.getTime() + 1));
      const hold = review.channel === 'EMAIL' ? 'DELIVERY_EMAIL_OUTCOME_UNKNOWN' : 'DELIVERY_API_OUTCOME_UNKNOWN';
      const status = body.outcome === 'FOUND' ? 'DELIVERED' : body.outcome === 'ABSENT' ? 'PENDING' :
        lead.processingStatus === 'MANUAL_CHECK' ? 'MANUAL_CHECK' : hold;
      const claimed = await tx.lead.updateMany({
        where: { id, processingStatus: lead.processingStatus, updatedAt: lead.updatedAt },
        data: { ...emptySchedule, processingStatus: status, updatedAt: now,
          ...(body.outcome === 'FOUND' ? { externalLeadId: externalId, externalStatus: 'operator_verified' } : {}),
          ...(body.outcome === 'ABSENT' ? { deliveryNextAttempt: review.nextApiAttempt, deliveryNextRetryNumber: 1,
            deliveryDueAt: now, deliveryRetryBasis: 'OPERATOR_VERIFIED_ABSENT' } : {}) },
      });
      if (!claimed.count) throw new ConflictException('Результат изменён другим оператором. Обновите карточку.');
      await tx.leadDecisionEvent.create({ data: {
        leadId: id, type: 'DELIVERY_RECONCILIATION', outcome: body.outcome, actorId: request.user?.id || 'service:admin-token',
        attemptNumber: review.attemptNumber, evidence: { reason, channel: review.channel, previousStatus: lead.processingStatus,
          ...(externalId ? { externalId } : {}), ...(body.outcome === 'ABSENT' ? { nextApiAttempt: review.nextApiAttempt } : {}) },
      } });
      return { processingStatus: status, nextApiAttempt: review.nextApiAttempt };
    });
    if (body.outcome !== 'ABSENT') return { id, processingStatus: result.processingStatus, queued: false };
    return { id, ...await this.delivery.enqueueTracked(id, result.nextApiAttempt, 0, 1) };
  }

  @Post(':id/retry-notification')
  retryNotification(@Param('id') id: string) {
    return this.notifications.retryForLead(id);
  }

  @Post(':id/revoke-fallback-access')
  async revokeFallbackAccess(@Param('id') id: string) {
    const lead = await this.prisma.lead.findUnique({ where: { id }, select: { id: true } });
    if (!lead) throw new NotFoundException('Заявка не найдена');
    return { id, revokedTokens: await this.leadAccess.revoke(id) };
  }

  @Patch(':id/status')
  async updateStatus(@Param('id') id: string, @Body() body: StatusBody, @Req() request: { user?: { id: string } }) {
    if (!body || !['NEW', 'IN_PROGRESS', 'CALL_LATER', 'CONNECTED', 'REJECTED'].includes(body.status)) {
      throw new BadRequestException('Неизвестный статус заявки');
    }
    if (body.comment !== undefined && (typeof body.comment !== 'string' || body.comment.length > 5000)) {
      throw new BadRequestException('Комментарий должен содержать не более 5000 символов');
    }
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const current = await tx.lead.findUnique({ where: { id } });
      if (!current) throw new NotFoundException('Заявка не найдена');
      if (current.status === body.status) return current;
      const updated = await tx.lead.updateMany({
        where: { id, status: current.status, updatedAt: current.updatedAt },
        data: { status: body.status },
      });
      if (updated.count !== 1) throw new ConflictException('Заявка изменена другим оператором. Обновите список');
      await tx.leadStatusHistory.create({
        data: { leadId: id, fromStatus: current.status, toStatus: body.status,
          comment: body.comment?.trim(), actorId: request.user?.id || 'service:admin-token' },
      });
      return tx.lead.findUniqueOrThrow({ where: { id } });
    });
  }
}
