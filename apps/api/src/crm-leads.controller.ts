import { leadCutoff } from './lead-retention';
import { leadWindow, partnerFlow } from './lead-launch';
import { leadReference } from './lead-reference';
import { exportLeadJournal } from './lead-journal-export';
import { StreamableFile, Header } from '@nestjs/common';
import { LeadJournalQuery, readLeadJournal } from './lead-journal';
import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { IsDateString, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { Prisma } from '../generated';
import { decodeCursor, encodeCursor, pageSize, searchQuery } from './admin-pagination';
import { AdminTokenGuard } from './admin-token.guard';
import { PrismaService } from './prisma.service';
import { LeadDeliveryService } from './lead-delivery.service';
import { LeadAccessService } from './lead-access.service';
import { LeadNotificationOutboxService } from './lead-notification-outbox.service';
import { LEAD_REASONS } from './lead-reasons';
import { analyzeLeadComment, LEAD_COMMENT_RULES_VERSION } from './lead-comment-analyzer';
import { LeadReviewDto } from './lead-review.dto';
import { LeadReviewService } from './lead-review.service';
import { LeadDecisionService } from './lead-decision.service';

type LeadStatus = 'NEW' | 'IN_PROGRESS' | 'CALL_LATER' | 'CONNECTED' | 'REJECTED';

interface StatusBody {
  status: LeadStatus;
  comment?: string;
}

export class LeadListQueryDto extends LeadJournalQuery {}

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

export class JournalCommandDto extends RetryDeliveryBodyDto {
  @IsOptional() @IsDateString() expectedSourceUpdatedAt?: string;
  @IsOptional() @IsString() @MaxLength(1000) reason?: string;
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

type ReviewLead = Parameters<typeof deliveryReview>[0] & {
  intakeVersion?: number | null;
  siteId: string;
  duplicateReviewStartedAt: Date | null;
  duplicateReviewBasis: string | null;
  reviewResolvedAt: Date | null;
};
type SourceLead = Parameters<typeof deliveryReview>[0] & {
  deliveryConfirmedAt?: Date | null;
  siteId: string;
  externalStatus: string | null;
  externalLeadId: string | null;
};

export function journalDelivery(lead: SourceLead & {groupOutcome?:string|null}) {
  if(lead.processingStatus==='DELIVERED'){
    if (lead.externalStatus === 'operator_verified' && lead.deliveryConfirmedAt) return 'accepted';
    return lead.externalLeadId?.trim() && ['created','created_duplicate','operator_verified'].includes(lead.externalStatus??'')
      ? 'accepted':'unknown';
  }
  if(lead.groupOutcome==='sending' || lead.groupOutcome==='ready' ||
    (lead.processingStatus==='PENDING' && lead.deliveryNextAttempt))return 'queued';
  if(lead.groupOutcome==='unconfirmed' || lead.groupOutcome==='reconcile' ||
    deliveryReview(lead).mode!=='NONE' || lead.processingStatus.includes('OUTCOME_UNKNOWN'))return 'unknown';
  return 'not_sent';
}

function journalActions(lead: ReviewLead, source: SourceLead | null) {
  if (lead.intakeVersion != null) {
    return { canResolve: false, canRecheck: false, canSend: false, requiresBasis: false,
      restriction: 'Для новой формы прежние действия недоступны' };
  }
  const isReady = lead.processingStatus === 'AWAITING_MANUAL_SEND';
  const review = deliveryReview(lead);
  const canResolve =
    !lead.reviewResolvedAt &&
    (isReady || ['ADDRESS_CLARIFICATION', 'MANUAL_CHECK', 'MANUAL_CHECK_API'].includes(lead.processingStatus)) &&
    review.mode === 'NONE' &&
    lead.deliveryNextAttempt === null;
  let restriction: string | null = null;
  if (!source || source.siteId !== lead.siteId) restriction = 'Нет исходной заявки для сравнения';
  else if (
    deliveryReview(source).mode !== 'NONE' ||
    ['DELIVERY_QUEUE_ERROR', 'PENDING', 'DECISION_PENDING', 'DECISION_RUNNING', 'PHONE_CHECK_RETRY'].includes(
      source.processingStatus,
    )
  )
    restriction = 'Дождитесь результата или сверьте доставку исходной заявки';
  else if (
    source.processingStatus === 'DELIVERED' &&
    (!source.externalLeadId ||
      !['created', 'created_duplicate', 'operator_verified'].includes(source.externalStatus || ''))
  )
    restriction = 'Требуется подтверждение результата исходной заявки';
  if (lead.reviewResolvedAt) restriction = 'Разбор уже завершён';
  if (lead.deliveryAttempts.some((a) => a.channel === 'API' || a.channel === 'EMAIL'))
    restriction = 'У заявки уже есть попытка передачи';
  return {
    canResolve,
    canRecheck: !restriction && lead.processingStatus === 'DUPLICATE_SUPPRESSED' && !lead.duplicateReviewStartedAt,
    canSend: !restriction && isReady && !!lead.duplicateReviewStartedAt,
    requiresBasis: source?.processingStatus === 'DELIVERED' && !lead.duplicateReviewBasis,
    restriction: isReady || lead.processingStatus === 'DUPLICATE_SUPPRESSED' ? restriction : null,
  };
}

function contractEvidence(value: Prisma.JsonValue | null) {
  if (!value || Array.isArray(value) || typeof value !== 'object') return { status: 'MISSING' };
  const response = value.response;
  const contacts = response && !Array.isArray(response) && typeof response === 'object' ? response.contacts : null;
  const contracts = new Map<string, Set<string>>();
  if (Array.isArray(contacts))
    for (const contact of contacts) {
      if (!contact || Array.isArray(contact) || typeof contact !== 'object') continue;
      if (typeof contact.agreementId !== 'string' && typeof contact.agreementId !== 'number') continue;
      const id = String(contact.agreementId);
      if (!contracts.has(id)) contracts.set(id, new Set());
      if (typeof contact.address === 'string' && contact.address.trim()) contracts.get(id)!.add(contact.address);
    }
  let status = value.status;
  if (status === 'ACTIVE' && (!Array.isArray(contacts) || !contacts.length || value.active !== true)) status = 'UNKNOWN';
  if (status === 'NOT_FOUND' && (!Array.isArray(contacts) || contacts.length || value.active !== false))
    status = 'UNKNOWN';
  if (status === 'REGIONAL_NOT_FOUND' && (!Array.isArray(contacts) || contacts.length || value.active !== null))
    status = 'UNKNOWN';
  return {
    status: typeof status === 'string' ? status : 'UNKNOWN',
    message: typeof value.message === 'string' ? value.message : null,
    contactCount: Array.isArray(contacts) ? contacts.length : null,
    contracts: [...contracts].map(([id, addresses]) => ({
      maskedId: '••••' + id.slice(-4),
      addresses: [...addresses],
    })),
  };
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
    private readonly reviews: LeadReviewService,
  ) {}

  @Get()
  async list(@Query() query: LeadListQueryDto = {}) {
    if (
      [
        query.from,
        query.to,
        query.transfer,
        query.outcome,
        query.outcomeReason,
        query.stage,
        query.delivery,
        query.notificationFailed,
        query.sort,
      ].some((v) => v !== undefined)
    ) {
      const [page,retention]=await Promise.all([
        readLeadJournal(this.prisma,query),
        this.prisma.$queryRaw<{clearedBefore:Date;verifiedAt:Date;held:number}[]>`
          SELECT r."clearedBefore",r."verifiedAt",r.held FROM "LeadRetentionState" r
          JOIN "Site" s ON s.id=r."siteId" WHERE s.slug='domru-site'`,
      ]);
      return {...page,retention:retention[0]??null};
    }
    const limit = pageSize(query.limit);
    const q = searchQuery(query.q);
    const cursor = decodeCursor(query.cursor);
    const active = partnerFlow() ? {intakeVersion:2,launchWindow:leadWindow(),site:{slug:'domru-site'}} : {};
    const filters: Prisma.LeadWhereInput[] = partnerFlow() ? [active] : [];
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
      ...active,
      OR: [
        {
          processingStatus: {
            in: [
              'MANUAL_CHECK',
              'NON_SALES_NOT_SENT',
              'ADDRESS_CLARIFICATION',
              'MANUAL_CHECK_API',
              'PHONE_CHECK_FAILED',
              'PHONE_INVALID_NOT_SENT',
              'DELIVERY_QUEUE_ERROR',
              'DELIVERY_ERROR_EMAIL_SENT',
              'DELIVERY_ERROR_EMAIL_FAILED',
              'DELIVERY_API_OUTCOME_UNKNOWN',
              'DELIVERY_EMAIL_OUTCOME_UNKNOWN',
            ],
          },
        },
        {
          processingStatus: 'PENDING',
          deliveryNextAttempt: null,
          updatedAt: { lt: new Date(Date.now() - reviewAgeMs) },
        },
        { notification: { is: { OR: [{ status: 'FAILED' }, { errorCode: { not: null } }] } } },
      ],
    };
    if (query.needsAttention === 'true') filters.push(attentionWhere);
    const filterWhere: Prisma.LeadWhereInput = filters.length ? { AND: [...filters] } : {};
    if (cursor) {
      filters.push({
        OR: [{ createdAt: { lt: cursor.sortValue } }, { createdAt: cursor.sortValue, id: { lt: cursor.id } }],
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
      partnerFlow() ? this.prisma.lead.count({where:active}) : this.prisma.lead.count(),
      this.prisma.lead.count({ where: { ...active, status: 'NEW' } }),
      this.prisma.lead.count({
        where: { ...active, processingStatus: { in: ['DECISION_PENDING', 'DECISION_RUNNING', 'PHONE_CHECK_RETRY', 'PENDING'] } },
      }),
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

  @Post('export')
  @Header('Cache-Control', 'no-store')
  async exportJournal(@Body() filters: LeadJournalQuery) {
    const file = await exportLeadJournal(this.prisma, filters);
    return new StreamableFile(file, {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: 'attachment; filename="leads-' + filters.from + '_' + filters.to + '.xlsx"',
    });
  }

  @Get('reasons')
  reasons() {
    return LEAD_REASONS;
  }

  @Get(':id')
  async detail(@Param('id') id: string) {
    const lead = await this.prisma.lead.findUniqueOrThrow({
      where: { id },
      include: {
        site: true,
        city: true,
        page: true,
        tariff: true,
        addressCheck: true,
        history: true,
        decisionEvents: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] },
        deliveryAttempts: true,
        notification: true,
        activityEvents: true,
        duplicateOf: true,
      },
    });
    return { ...lead, deliveryReview: deliveryReview(lead), commentAnalysisLatestVersion: LEAD_COMMENT_RULES_VERSION };
  }

  @Get(':id/journal')
  async journalDetail(@Param('id') id: string) {
    const lead = await this.prisma.lead.findFirst({
      where: { id, site: { slug: 'domru-site' } },
      include: {
        duplicateOf: { include: { deliveryAttempts: { select: reviewAttemptFields } } },
        deliveryAttempts: {
          select: { ...reviewAttemptFields, id: true, nextAttemptAt: true },
          orderBy: { attemptNumber: 'desc' },
        },
        decisionEvents: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] },
        history: { orderBy: { createdAt: 'desc' } },
        notification: true,
        activityEvents: { orderBy: { createdAt: 'asc' } },
        city: { select: { name: true } },
        page: { select: { slug: true } },
        tariff: { select: { name: true } },
        addressCheck: { select: { status: true, address: true, createdAt: true } },
      },
    });
    if (!lead) throw new NotFoundException('Заявка не найдена');
    const source = lead.duplicateOf?.siteId === lead.siteId ? lead.duplicateOf : null;
    const related=lead.intakeGroupId&&lead.intakeVersion===2?await this.prisma.lead.findMany({
      where:{siteId:lead.siteId,intakeGroupId:lead.intakeGroupId,launchWindow:lead.launchWindow,id:{not:id},createdAt:{gt:leadCutoff(new Date())}},
      orderBy:{number:'desc'},select:{id:true,number:true},
    }):[];
    const operatorReview=lead.intakeVersion===2 && lead.intakeGroupId ? await this.reviews.card(id):null;
    if(operatorReview && +operatorReview.updatedAt!==+lead.updatedAt) throw new ConflictException('Данные изменились. Обновите заявку.');
    return {
      id: lead.id,
      reference: leadReference(lead.number),
      recipient: lead.intakeVersion===2 && lead.launchWindow==='PRELAUNCH' ? 'simulator' : 'tarifnik',
      phone: lead.phone,
      address: lead.address,
      createdAt: lead.createdAt,
      updatedAt: lead.updatedAt,
      processingStatus: lead.processingStatus,
      externalLeadId: lead.externalLeadId,
      externalStatus: lead.externalStatus,
      deliveryConfirmedAt: lead.deliveryConfirmedAt,
      reviewResolution: lead.reviewResolution,
      reviewResolvedAt: lead.reviewResolvedAt,
      duplicateReason: lead.duplicateReason,
      delivery:journalDelivery(lead),
      related:related.map(r=>({id:r.id,reference:leadReference(r.number)})),
      operatorReview, intakeType:lead.intakeType,placement:lead.placement,interestSnapshot:lead.interestSnapshot,
      sourceLead: source && {
        delivery:journalDelivery(source),
        deliveryConfirmedAt:source.deliveryConfirmedAt,
        id: source.id,
        reference: leadReference(source.number),
        recipient: source.intakeVersion===2 && source.launchWindow==='PRELAUNCH' ? 'simulator' : 'tarifnik',
        phone: source.phone,
        address: source.address,
        createdAt: source.createdAt,
        updatedAt: source.updatedAt,
        processingStatus: source.processingStatus,
        externalLeadId: source.externalLeadId,
        externalStatus: source.externalStatus,
        deliveryReview: deliveryReview(source),
      },
      actions: partnerFlow() || lead.intakeVersion===2 ? {canRecheck:false,canSend:false,canResolve:false,requiresBasis:false,restriction:null} : journalActions(lead, source),
      deliveryReview: deliveryReview(lead),
      deliveryAttempts: lead.deliveryAttempts,
      phoneCheck: {
        status: lead.phoneCheckStatus,
        normalized: lead.phoneCheckNormalized,
        quality: lead.phoneCheckQc,
        attempt: lead.phoneCheckAttempt,
        source: lead.phoneCheckSource,
        checkedAt: lead.phoneCheckCheckedAt,
      },
      subscriberCheck: {
        ...contractEvidence(lead.contractResult),
        checkedAt: lead.decisionEvents.find((e) => e.type === 'SUBSCRIBER_CHECK' || e.type==='CONTRACT_CHECK')?.createdAt ?? null,
      },
      notification: lead.notification,
      pageUrl: lead.pageUrl,
      formName: lead.formName,
      source: lead.source,
      city: lead.city,
      page: lead.page,
      tariff: lead.tariff,
      reasonLabel: lead.reasonLabel,
      reasonRoute: lead.reasonRoute,
      reasonRegistryVersion: lead.reasonRegistryVersion,
      phoneCheckStatus: lead.phoneCheckStatus,
      phoneCheckQc: lead.phoneCheckQc,
      phoneCheckNormalized: lead.phoneCheckNormalized,
      phoneCheckAttempt: lead.phoneCheckAttempt,
      phoneCheckSource: lead.phoneCheckSource,
      phoneCheckCheckedAt: lead.phoneCheckCheckedAt,
      phoneCheckErrorCode: lead.phoneCheckErrorCode,
      phoneCheckNextAttemptAt: lead.phoneCheckNextAttemptAt,
      addressCheck: lead.addressCheck,
      commentAnalysisVersion: lead.commentAnalysisVersion,
      consentVersion: lead.consentVersion,
      consentAcceptedAt: lead.consentAcceptedAt,
      commentAnalysisCategory: lead.commentAnalysisCategory,
      commentAnalysisOutcome: lead.commentAnalysisOutcome,
      commentAnalysisEvidence: lead.commentAnalysisEvidence,
      commentAnalysisLatestVersion: LEAD_COMMENT_RULES_VERSION,
      comment: lead.comment,
      commentAnalysisExplanation: lead.commentAnalysisExplanation,
      configurationSnapshot: lead.configurationSnapshot,
      attributionSnapshot: lead.attributionSnapshot,
      activityEvents: lead.activityEvents,
      history: lead.history,
      decisionEvents: lead.decisionEvents,
    };
  }

  @Get(':id/operator-review')
  @Header('Cache-Control', 'no-store')
  reviewCard(@Param('id') id:string) {
    return this.reviews.card(id);
  }

  @Post(':id/operator-review')
  reviewCommand(@Param('id') id:string, @Body() body:LeadReviewDto, @Req() req:{user?:{id:string}}) {
    return this.reviews.execute(id,body,{id:req.user?.id || '',channel:'ADMIN'});
  }

  @Post(':id/duplicate-review/recheck')
  recheckDuplicate(@Param('id') id: string, @Body() body: JournalCommandDto, @Req() req: { user?: { id: string } }) {
    return this.journalCommand(id, 'recheck', body, req.user?.id);
  }

  @Post(':id/duplicate-review/send')
  sendDuplicate(@Param('id') id: string, @Body() body: JournalCommandDto, @Req() req: { user?: { id: string } }) {
    return this.journalCommand(id, 'send', body, req.user?.id);
  }

  @Post(':id/review/resolve')
  resolveReview(@Param('id') id: string, @Body() body: JournalCommandDto, @Req() req: { user?: { id: string } }) {
    return this.journalCommand(id, 'resolve', body, req.user?.id);
  }

  private async journalCommand(
    id: string,
    action: 'recheck' | 'send' | 'resolve',
    body: JournalCommandDto,
    actor?: string,
  ) {
    const reason = body.reason?.trim();
    const result = await this.prisma.$transaction(async (tx) => {
      // Read both rows under the same ordered locks, including the source's delivery result.
      await tx.$queryRaw`SELECT id FROM "Lead" WHERE id IN (${id}, (SELECT "duplicateOfId" FROM "Lead" WHERE id=${id})) ORDER BY id FOR UPDATE`;
      const lead = await tx.lead.findFirst({
        where: { id, site: { slug: 'domru-site' } },
        include: {
          deliveryAttempts: { select: reviewAttemptFields },
          duplicateOf: { include: { deliveryAttempts: { select: reviewAttemptFields } } },
        },
      });
      if (!lead) throw new NotFoundException('Заявка не найдена');
      if (partnerFlow() || lead.intakeVersion != null) throw new ConflictException('Используйте актуальные действия заявки');
      this.checkReviewVersion(lead.updatedAt, body);
      if (lead.reviewResolvedAt) throw new ConflictException('Разбор уже завершён');
      const now = new Date(Math.max(Date.now(), lead.updatedAt.getTime() + 1));
      let data: Prisma.LeadUpdateInput;
      const actions = journalActions(lead, lead.duplicateOf);
      if (action === 'resolve') {
        if (!reason) throw new BadRequestException('Укажите основание завершения');
        if (!actions.canResolve) {
          throw new ConflictException('Сначала завершите доступную проверку или сверку доставки');
        }
        data = { reviewResolvedAt: now, reviewResolution: reason };
      } else {
        const source = lead.duplicateOf;
        if (!source || source.siteId !== lead.siteId) throw new ConflictException('Нет исходной заявки для сравнения');
        if (body.expectedSourceUpdatedAt && source.updatedAt.getTime() !== Date.parse(body.expectedSourceUpdatedAt)) {
          throw new ConflictException('Исходная заявка изменилась. Сравните результаты ещё раз');
        }
        if (actions.restriction) throw new ConflictException(actions.restriction);
        if (actions.requiresBasis && !reason) throw new BadRequestException('Укажите основание допуска дубля');
        if (action === 'recheck') {
          if (!actions.canRecheck) throw new ConflictException('Допуск уже использован или неприменим');
          data = {
            processingStatus: 'DECISION_PENDING',
            phoneCheckStatus: 'PENDING',
            duplicateReviewStartedAt: now,
            duplicateReviewBasis: reason || null,
          };
        } else {
          if (!actions.canSend) throw new ConflictException('Требуется успешная ручная проверка дубля');
          data = {
            processingStatus: 'PENDING',
            deliveryNextAttempt: 1,
            deliveryNextRetryNumber: 1,
            deliveryDueAt: now,
            deliveryRetryBasis: 'MANUAL_FIRST_SEND',
          };
        }
      }
      const updated = await tx.lead.update({
        where: { id },
        data: { ...data, updatedAt: now },
        select: { id: true, processingStatus: true, updatedAt: true, phoneCheckAttempt: true },
      });
      await tx.leadDecisionEvent.create({
        data: {
          leadId: id,
          type: 'MANUAL_REVIEW',
          outcome: action,
          actorId: actor || 'service:admin-token',
          evidence: {
            reason: reason || null,
            sourceId: lead.duplicateOfId,
            previousStatus: lead.processingStatus,
            sourceStatus: lead.duplicateOf?.processingStatus ?? null,
            sourceExternalId: lead.duplicateOf?.externalLeadId ?? null,
          },
        },
      });
      return updated;
    });
    if (action === 'recheck')
      return { ...result, ...(await this.decisions.enqueueTracked(id, (result.phoneCheckAttempt ?? 0) + 1)) };
    if (action === 'send') return { ...result, ...(await this.delivery.enqueueTracked(id)) };
    return result;
  }

  @Post(':id/retry-phone-check')
  async retryPhoneCheck(@Param('id') id: string, @Req() request: { user?: { id: string } }) {
    const attemptNumber = await this.prisma.$transaction(async (tx) => {
      const lead = await tx.lead.findUnique({ where: { id, site: { slug: 'domru-site' } } });
      if (!lead) throw new NotFoundException('Заявка не найдена');
      if (partnerFlow() || lead.intakeVersion != null) throw new ConflictException('Используйте актуальные действия заявки');
      if (
        lead.processingStatus !== 'PHONE_CHECK_FAILED' ||
        lead.phoneCheckStatus !== 'FAILED' ||
        lead.phoneCheckQc !== null
      ) {
        throw new BadRequestException('Ручной повтор возможен только после технической ошибки проверки телефона');
      }
      const nextAttempt = (lead.phoneCheckAttempt ?? 0) + 1;
      const previousStatus = lead.phoneCheckStatus;
      const previousAttempt = lead.phoneCheckAttempt ?? 0;
      const previousErrorCode = lead.phoneCheckErrorCode || 'UNKNOWN';
      const claimed = await tx.lead.updateMany({
        where: {
          id,
          processingStatus: 'PHONE_CHECK_FAILED',
          phoneCheckStatus: 'FAILED',
          phoneCheckQc: null,
          phoneCheckAttempt: lead.phoneCheckAttempt,
          updatedAt: lead.updatedAt,
        },
        data: {
          processingStatus: 'DECISION_PENDING',
          phoneCheckStatus: 'PENDING',
          phoneCheckNextAttemptAt: null,
          phoneCheckErrorCode: null,
          decisionLeaseUntil: null,
          decisionAttemptNumber: null,
        },
      });
      if (claimed.count !== 1) throw new ConflictException('Заявка уже изменена. Обновите карточку перед повтором.');
      await tx.leadDecisionEvent.create({
        data: {
          leadId: id,
          type: 'MANUAL_PHONE_RETRY',
          outcome: 'REQUESTED',
          attemptNumber: nextAttempt,
          actorId: request.user?.id || 'service:admin-token',
          evidence: { previousStatus, previousAttempt, previousErrorCode },
        },
      });
      return nextAttempt;
    });
    const queued = await this.decisions.enqueueTracked(id, attemptNumber);
    return { id, processingStatus: 'DECISION_PENDING', attemptNumber, queued: queued.queued };
  }

  @Post(':id/reanalyze-comment')
  async reanalyzeComment(@Param('id') id: string, @Req() request: { user?: { id: string } }) {
    return this.prisma.$transaction(async (tx) => {
      const lead = await tx.lead.findUnique({ where: { id, site: { slug: 'domru-site' } } });
      if (!lead) throw new NotFoundException('Заявка не найдена');
      if (partnerFlow() || lead.intakeVersion != null) throw new ConflictException('Используйте актуальные действия заявки');
      const analysis = analyzeLeadComment(lead.comment, lead.reasonCode || undefined);
      if (!analysis) throw new BadRequestException('У заявки нет комментария для анализа');
      if (lead.commentAnalysisVersion !== null && lead.commentAnalysisVersion >= analysis.version) {
        throw new BadRequestException('Комментарий уже проанализирован актуальной версией правил');
      }
      const before = {
        version: lead.commentAnalysisVersion,
        outcome: lead.commentAnalysisOutcome,
        category: lead.commentAnalysisCategory,
        evidence: lead.commentAnalysisEvidence,
      };
      const claimed = await tx.lead.updateMany({
        where: { id, updatedAt: lead.updatedAt, commentAnalysisVersion: lead.commentAnalysisVersion },
        data: {
          commentAnalysisVersion: analysis.version,
          commentAnalysisOutcome: analysis.outcome,
          commentAnalysisCategory: analysis.category,
          commentAnalysisEvidence: analysis.evidence as unknown as Prisma.InputJsonArray,
          commentAnalysisExplanation: analysis.explanation,
        },
      });
      if (claimed.count !== 1) throw new ConflictException('Заявка уже изменена. Обновите карточку перед повтором.');
      await tx.leadDecisionEvent.create({
        data: {
          leadId: id,
          type: 'COMMENT_REANALYSIS',
          outcome: analysis.outcome,
          actorId: request.user?.id || 'service:admin-token',
          evidence: {
            before,
            after: {
              version: analysis.version,
              outcome: analysis.outcome,
              category: analysis.category,
              evidence: analysis.evidence,
            },
          } as unknown as Prisma.InputJsonObject,
        },
      });
      return { version: analysis.version, outcome: analysis.outcome, category: analysis.category };
    });
  }

  @Post(':id/retry-delivery')
  async retryDelivery(@Param('id') id: string, @Body() body: RetryDeliveryBodyDto) {
    await this.prisma.$transaction(async (tx) => {
      const lead = await tx.lead.findUnique({
        where: { id, site: { slug: 'domru-site' } },
        include: { deliveryAttempts: { select: reviewAttemptFields } },
      });
      if (!lead) throw new NotFoundException('Заявка не найдена');
      if (partnerFlow() || lead.intakeVersion != null) throw new ConflictException('Используйте актуальные действия заявки');
      this.checkReviewVersion(lead.updatedAt, body);
      if (deliveryReview(lead).mode !== 'ORPHAN')
        throw new BadRequestException('Прямой повтор доступен только до первой передачи');
      const claimed = await tx.lead.updateMany({
        where: {
          id,
          processingStatus: lead.processingStatus,
          updatedAt: lead.updatedAt,
          deliveryNextAttempt: null,
          deliveryAttempts: { none: { channel: { in: ['API', 'EMAIL'] } } },
        },
        data: { processingStatus: 'PENDING', ...emptySchedule, updatedAt: new Date() },
      });
      if (!claimed.count) throw new ConflictException('Заявка уже изменена. Обновите карточку.');
    });
    return { id, ...(await this.delivery.enqueueTracked(id, 1, 0, 1)) };
  }

  private checkReviewVersion(current: Date, body?: RetryDeliveryBodyDto) {
    if (!body?.expectedUpdatedAt || !Number.isFinite(Date.parse(body.expectedUpdatedAt)))
      throw new BadRequestException('Обновите карточку перед операцией');
    if (Date.parse(body.expectedUpdatedAt) !== current.getTime())
      throw new ConflictException('Заявка уже изменена. Обновите карточку.');
  }

  @Post(':id/reconcile-delivery')
  async reconcileDelivery(
    @Param('id') id: string,
    @Body() body: ReconcileDeliveryBodyDto,
    @Req() request: { user?: { id: string } },
  ) {
    const reason = body?.reason?.trim();
    const externalId = body?.externalId?.trim();
    if (!reason || !['FOUND', 'ABSENT', 'UNRESOLVED'].includes(body.outcome))
      throw new BadRequestException('Укажите результат и основание сверки');
    if (body.outcome !== 'FOUND' && externalId)
      throw new BadRequestException('Внешний номер нужен только для найденной заявки');
    const result = await this.prisma.$transaction(async (tx) => {
      const lead = await tx.lead.findUnique({
        where: { id, site: { slug: 'domru-site' } },
        include: { deliveryAttempts: { select: reviewAttemptFields } },
      });
      if (!lead) throw new NotFoundException('Заявка не найдена');
      if (partnerFlow() || lead.intakeVersion != null) throw new ConflictException('Используйте актуальные действия заявки');
      this.checkReviewVersion(lead.updatedAt, body);
      const review = deliveryReview(lead);
      if (review.mode !== 'RECONCILE') throw new BadRequestException('Для этой заявки сверка сейчас недоступна');
      if (body.outcome === 'ABSENT' && !review.allowResend)
        throw new BadRequestException('Повторная передача запрещена. Проверьте данные заявки.');
      const now = new Date(Math.max(Date.now(), lead.updatedAt.getTime() + 1));
      const hold = review.channel === 'EMAIL' ? 'DELIVERY_EMAIL_OUTCOME_UNKNOWN' : 'DELIVERY_API_OUTCOME_UNKNOWN';
      const status =
        body.outcome === 'FOUND'
          ? 'DELIVERED'
          : body.outcome === 'ABSENT'
            ? 'PENDING'
            : lead.processingStatus === 'MANUAL_CHECK'
              ? 'MANUAL_CHECK'
              : hold;
      const claimed = await tx.lead.updateMany({
        where: { id, processingStatus: lead.processingStatus, updatedAt: lead.updatedAt },
        data: {
          ...emptySchedule,
          processingStatus: status,
          updatedAt: now,
          ...(body.outcome === 'FOUND'
            ? { externalLeadId: externalId || lead.externalLeadId || null, externalStatus: 'operator_verified', deliveryConfirmedAt: now }
            : {}),
          ...(body.outcome === 'ABSENT'
            ? {
                deliveryNextAttempt: review.nextApiAttempt,
                deliveryNextRetryNumber: 1,
                deliveryDueAt: now,
                deliveryRetryBasis: 'OPERATOR_VERIFIED_ABSENT',
              }
            : {}),
        },
      });
      if (!claimed.count) throw new ConflictException('Результат изменён другим оператором. Обновите карточку.');
      await tx.leadDecisionEvent.create({
        data: {
          leadId: id,
          type: 'DELIVERY_RECONCILIATION',
          decisionSource: 'ADMIN',
          outcome: body.outcome,
          actorId: request.user?.id || 'service:admin-token',
          attemptNumber: review.attemptNumber,
          evidence: {
            reason,
            channel: review.channel,
            previousStatus: lead.processingStatus,
            ...(externalId ? { externalId } : {}),
            ...(body.outcome === 'ABSENT' ? { nextApiAttempt: review.nextApiAttempt } : {}),
          },
        },
      });
      return { processingStatus: status, nextApiAttempt: review.nextApiAttempt };
    });
    if (body.outcome !== 'ABSENT') return { id, processingStatus: result.processingStatus, queued: false };
    return { id, ...(await this.delivery.enqueueTracked(id, result.nextApiAttempt, 0, 1)) };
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
        data: {
          leadId: id,
          fromStatus: current.status,
          toStatus: body.status,
          comment: body.comment?.trim(),
          actorId: request.user?.id || 'service:admin-token',
        },
      });
      return tx.lead.findUniqueOrThrow({ where: { id } });
    });
  }
}
