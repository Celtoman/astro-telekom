import { BadRequestException, Body, Controller, Logger, NotFoundException, Param, Post, Req, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma, type LeadProcessingStatus } from '../generated';
import { PrismaService } from './prisma.service';
import { LeadDecisionService } from './lead-decision.service';
import { LeadNotificationOutboxService } from './lead-notification-outbox.service';
import { findRecentLeadDuplicate, lockLeadDuplicateKeys } from './lead-duplicates';
import { normalizePhone } from './lead-utils';
import { CreateLeadDto, LeadDecisionStatusDto } from './public.dto';
import { readTarifnikCoverageSnapshot } from './coverage.service';
import { LEAD_CONSENT_VERSION } from './lead-consent';
import { configurationSnapshot, quoteFingerprint, quoteTariffConfiguration } from './tariff-configuration.service';
import { classifyLeadReason } from './lead-reasons';
import { analyzeLeadComment } from './lead-comment-analyzer';
import { buildLeadAttribution } from './lead-attribution';
import { globalPageType, servingEntities, servingPublication } from './serving-publication-context';
import { movixCatalogV1 } from './movix-catalog-v1';
import { MOVIX_PAGE_SLUG, MOVIX_PAGE_TYPE, MOVIX_PAGE_VERSION } from './movix-page-model';
import { readMovixCallbackInterest, type MovixCallbackInterest } from './callback-interest';
import { createVerifiedLead } from './lead-intake.service';

@Controller('leads')
export class PublicLeadsController {
  private readonly logger = new Logger(PublicLeadsController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly decisions: LeadDecisionService,
    private readonly notifications: LeadNotificationOutboxService,
  ) {}

  @Post(':id/decision-status')
  async decisionStatus(@Param('id') id: string, @Body() body: LeadDecisionStatusDto) {
    const lead = await this.prisma.lead.findFirst({
      where: { id, submissionKey: body.submissionKey },
      select: { processingStatus: true },
    });
    if (!lead) throw new NotFoundException('Заявка не найдена');
    const inProgress = ['DECISION_PENDING', 'DECISION_RUNNING', 'PHONE_CHECK_RETRY'].includes(lead.processingStatus);
    return { complete: !inProgress, subscriberMode: lead.processingStatus === 'ACTIVE_SUBSCRIBER_NOT_SENT' };
  }

  @Post()
  async create(@Body() body: CreateLeadDto, @Req() request: { ip?: string; headers?: Record<string, string | undefined>; url?: string }) {
    if (body.website) throw new BadRequestException('Некорректный запрос');
    if (body.addressSession || body.addressProof || body.placement || body.interestTariffSlug
      || body.interestCitySlug || body.routerModelKey || process.env.LEAD_INTAKE_V2 === 'true') {
      const { enqueue, ...receipt } = await createVerifiedLead(this.prisma, body, request);
      if (enqueue && process.env.LEAD_PROCESSING_V2 === 'true') await this.decisions.enqueueTracked(receipt.id);
      return receipt;
    }
    const reason = classifyLeadReason(body.reasonCode);
    const callback = reason?.code === 'callback_consultation';
    const globalSourceType = globalPageType(body.pageSlug);
    if (body.pageScope === 'GLOBAL' && (callback || body.tariffSlug || body.configuration || !globalSourceType)) throw new BadRequestException('Некорректный источник общей страницы');
    if (callback && (body.consentAccepted !== true || body.addressCheckId || body.address || body.configuration || body.pageSlug || body.objectType || body.serviceType)) {
      throw new BadRequestException('Для обратного звонка подтвердите согласие; проверка адреса оформляется отдельно');
    }
    if (callback && body.tariffSlug && !body.citySlug) throw new BadRequestException('Для выбранного тарифа укажите город');
    if (body.movixModelKey && (!callback || body.tariffSlug || body.citySlug || !Object.hasOwn(movixCatalogV1, body.movixModelKey))) {
      throw new BadRequestException('Модель Movix доступна для обратного звонка с общей страницы Movix');
    }
    if (body.reasonCode !== undefined && !reason) throw new BadRequestException('Неизвестная причина обращения');
    const comment = body.comment?.trim() || undefined;
    const commentAnalysis = analyzeLeadComment(comment, reason?.code, 1);
    const isSales = (!reason || reason.route === 'SALES') && commentAnalysis?.outcome !== 'MANUAL_REVIEW';
    if (typeof body.phone !== 'string' || !body.phone.trim() || (!callback && (typeof body.citySlug !== 'string' || !body.citySlug.trim()))) {
      throw new BadRequestException('Телефон и город обязательны');
    }
    if (!body.submissionKey || body.consentVersion !== LEAD_CONSENT_VERSION) {
      throw new BadRequestException('Не удалось подтвердить условия отправки заявки. Обновите страницу');
    }
    const phone = normalizePhone(body.phone);
    if (!/^79\d{9}$/.test(phone)) {
      throw new BadRequestException('Введите мобильный номер в формате +7 (9XX) XXX-XX-XX');
    }

    const findSubmission = () => this.prisma.lead.findUnique({
      where: { submissionKey: body.submissionKey },
      select: {
        id: true,
        status: true,
        processingStatus: true,
        siteId: true,
        cityId: true,
        addressCheckId: true,
        pageId: true,
        tariffId: true,
        intakeVersion: true,
        configurationSnapshot: true,
        attributionSnapshot: true,
        reasonCode: true,
        comment: true,
        serviceType: true,
        phone: true,
        address: true,
        objectType: true,
        site: { select: { slug: true } },
        city: { select: { slug: true } },
        page: { select: { slug: true, type: true } },
        tariff: { select: { slug: true, serviceType: true } },
      },
    });
    const returnExistingSubmission = (existing: Awaited<ReturnType<typeof findSubmission>>) => {
      if (!existing) return null;
      const matches = existing.intakeVersion == null && existing.site.slug === (body.siteSlug || 'domru-site')
        && (existing.city?.slug ?? null) === (body.citySlug ?? null)
        && (existing.page?.slug ?? null) === (body.pageSlug || null)
        && (Boolean(existing.page) && globalPageType(existing.page?.slug) === existing.page?.type) === (body.pageScope === 'GLOBAL')
        && (existing.tariff?.slug ?? null) === (body.tariffSlug || null)
        && (readMovixCallbackInterest(existing.attributionSnapshot)?.modelKey ?? null) === (body.movixModelKey ?? null)
        && existing.addressCheckId === (body.addressCheckId ?? null)
        && (!body.address?.trim() || existing.address === body.address.trim())
        && (!body.objectType || existing.objectType === body.objectType)
        && ((existing.configurationSnapshot as { fingerprint?: string } | null)?.fingerprint ?? null) === (body.configuration?.fingerprint ?? null)
        && (existing.serviceType ?? null) === (body.serviceType || existing.tariff?.serviceType || null)
        && existing.phone === phone
        && (existing.reasonCode ?? null) === (reason?.code ?? null)
        && (existing.comment ?? null) === (comment ?? null);
      if (!matches) throw new BadRequestException('Ключ отправки уже использован для другой заявки');
      return {
        id: existing.id,
        status: existing.status,
        message: 'Заявка принята',
        subscriberMode: existing.processingStatus === 'ACTIVE_SUBSCRIBER_NOT_SENT',
      };
    };
    const existingSubmission = returnExistingSubmission(await findSubmission());
    if (existingSubmission) return existingSubmission;

    const serving = body.citySlug ? await servingEntities(this.prisma, body.siteSlug || 'domru-site', body.citySlug, body.pageSlug, body.pageScope) : null;
    const rootPublication = callback && !body.citySlug ? await servingPublication(this.prisma, body.siteSlug || 'domru-site') : null;
    const site = serving?.site ?? (rootPublication ? { id: rootPublication.siteId } : null) ?? await this.prisma.site.findFirst({
      where: { slug: body.siteSlug || 'domru-site', status: 'PUBLISHED' },
    });
    if (!site) throw new BadRequestException('Сайт не найден');

    let movixInterest: MovixCallbackInterest | undefined;
    if (body.movixModelKey) {
      const currentPublication = rootPublication ?? await this.prisma.sitePublication.findFirst({
        where: { siteId: site.id, status: 'SUCCEEDED' }, orderBy: { releaseSequence: 'desc' }, select: { catalog: true },
      });
      const published = currentPublication?.catalog as { globalPages?: Array<{ type: string; slug: string; content?: { version?: string } }>; routes?: Array<{ path: string }> } | null;
      if (!published?.routes?.some(route => route.path === `/${MOVIX_PAGE_SLUG}`)
        || !published.globalPages?.some(page => page.type === MOVIX_PAGE_TYPE && page.slug === MOVIX_PAGE_SLUG && page.content?.version === MOVIX_PAGE_VERSION)) {
        throw new BadRequestException('Страница Movix пока недоступна для заказа');
      }
      movixInterest = { version: 1, modelKey: body.movixModelKey, modelName: movixCatalogV1[body.movixModelKey].name };
    }

    const city = serving?.city ?? (body.citySlug ? await this.prisma.city.findFirst({
      where: { siteId: site.id, slug: body.citySlug, status: 'PUBLISHED' },
    }) : null);
    if (!city && (!callback || body.citySlug)) throw new BadRequestException('Город не найден');

    const page = serving ? serving.page : body.pageSlug && city
      ? await this.prisma.page.findFirst({ where: { ...(body.pageScope === 'GLOBAL' ? { siteId: site.id, cityId: null, type: globalSourceType! } : { cityId: city.id }), slug: body.pageSlug, status: 'PUBLISHED' } })
      : null;
    const publication = !serving && body.configuration
      ? await this.prisma.sitePublication.findFirst({
        where: { siteId: site.id, status: 'SUCCEEDED' },
        orderBy: { releaseSequence: 'desc' },
        select: { catalog: true },
      })
      : null;
    const catalog = publication?.catalog as { cities?: Array<{ slug?: string; tariffs?: Array<Record<string, unknown>> }> } | null;
    const publishedCity = serving?.city ?? catalog?.cities?.find((item) => item.slug === city?.slug);
    const publishedTariff = publishedCity?.tariffs?.find((item) => item.slug === body.tariffSlug);
    const tariffRow = body.tariffSlug && city && (!(body.configuration || serving) || typeof publishedTariff?.id === 'string')
      ? await this.prisma.tariff.findFirst({ where: body.configuration || serving
        ? { id: publishedTariff!.id as string, cityId: city.id }
        : { cityId: city.id, slug: body.tariffSlug, status: 'PUBLISHED', availability: 'ACTIVE' } })
      : null;
    const tariff = serving && city && tariffRow && publishedTariff ? { ...tariffRow, ...publishedTariff, id: tariffRow.id, cityId: city.id } : tariffRow;
    const addressCheck = body.addressCheckId && city
      ? await this.prisma.addressCheck.findFirst({ where: { id: body.addressCheckId, cityId: city.id, siteId: site.id } })
      : null;

    if (addressCheck?.checkKind === 'USER' || (body.addressCheckId && !addressCheck)) {
      throw new BadRequestException('Проверка адреса не найдена для этого города');
    }
    if (addressCheck && addressCheck.pageId && addressCheck.pageId !== page?.id) throw new BadRequestException('Проверка адреса относится к другой странице');
    if (body.pageScope === 'GLOBAL' && addressCheck?.pageId !== page?.id) throw new BadRequestException('Выполните проверку адреса с этой общей страницы');
    if (body.pageSlug && !page) {
      throw new BadRequestException('Страница не найдена или не опубликована');
    }
    if (body.tariffSlug && !tariff) {
      throw new BadRequestException('Тариф не найден или не опубликован');
    }
    if (addressCheck && body.address?.trim() && body.address.trim() !== addressCheck.address) {
      throw new BadRequestException('Адрес изменился. Выполните проверку повторно');
    }
    if (addressCheck && body.objectType && body.objectType !== addressCheck.objectType) {
      throw new BadRequestException('Тип объекта изменился. Выполните проверку повторно');
    }

    const address = addressCheck?.address ?? body.address?.trim();
    const coverage = addressCheck ? readTarifnikCoverageSnapshot(addressCheck.response) : null;
    if (isSales && (!addressCheck || addressCheck.status !== 'AVAILABLE' || !coverage?.hasTargetProvider)) {
      throw new BadRequestException('Заявку можно отправить только после положительной проверки адреса');
    }

    const attribution = buildLeadAttribution(body, request);

    let storedConfiguration: Prisma.InputJsonValue | undefined;
    if (body.configuration) {
      if (!tariff || !publishedTariff || !body.tariffSlug) throw new BadRequestException('Условия тарифа изменились. Повторите расчёт');
      try {
        const quote = quoteTariffConfiguration(
          publishedTariff as unknown as Parameters<typeof quoteTariffConfiguration>[0],
          body.configuration.selection,
        );
        const snapshot = configurationSnapshot(quote);
        const fingerprint = quoteFingerprint(snapshot);
        if (fingerprint !== body.configuration.fingerprint) throw new Error('Условия тарифа изменились. Повторите расчёт');
        storedConfiguration = { ...snapshot, fingerprint, capturedAt: new Date().toISOString() } as Prisma.InputJsonObject;
      } catch (error) {
        throw new BadRequestException(error instanceof Error ? error.message : 'Неверная комплектация');
      }
    }

    const duplicateIdentity = { siteId: site.id, phone, address, premise: coverage?.suggestion.data };
    let leadAndNotification: {
      lead: { id: string; status: unknown };
      notification: { id: string };
      processingStatus: LeadProcessingStatus;
    };
    try {
      leadAndNotification = await this.prisma.$transaction(async (tx) => {
        await lockLeadDuplicateKeys(tx, duplicateIdentity);
        // Read after acquiring the locks, so a preceding submission's commit is visible.
        const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const duplicate = await findRecentLeadDuplicate(tx, { ...duplicateIdentity, cutoff, isSales });
        const duplicateReason = duplicate?.reason;

        let processingStatus: LeadProcessingStatus = 'DECISION_PENDING';
        if (commentAnalysis?.outcome === 'MANUAL_REVIEW') processingStatus = 'MANUAL_CHECK';
        else if (reason?.route === 'NON_SALES') processingStatus = 'NON_SALES_NOT_SENT';
        else if (reason?.route === 'MANUAL') processingStatus = 'MANUAL_CHECK';
        else if (duplicate) processingStatus = 'DUPLICATE_SUPPRESSED';

        const created = await tx.lead.create({
          data: {
            siteId: site.id,
            cityId: city?.id,
            pageId: page?.id,
            tariffId: tariff?.id,
            configurationSnapshot: storedConfiguration,
            reasonCode: reason?.code,
            reasonLabel: reason?.label,
            reasonRoute: reason?.route,
            reasonRegistryVersion: reason?.version,
            comment,
            commentAnalysisVersion: commentAnalysis?.version,
            commentAnalysisOutcome: commentAnalysis?.outcome,
            commentAnalysisCategory: commentAnalysis?.category,
            commentAnalysisEvidence: commentAnalysis?.evidence as Prisma.InputJsonValue | undefined,
            commentAnalysisExplanation: commentAnalysis?.explanation,
            name: body.name?.trim(),
            phone,
            submissionKey: body.submissionKey,
            consentVersion: LEAD_CONSENT_VERSION,
            consentAcceptedAt: new Date(),
            email: body.email?.trim(),
            address,
            objectType: addressCheck?.objectType ?? body.objectType,
            serviceType: body.serviceType || tariff?.serviceType,
            addressCheckId: addressCheck?.id,
            source: body.source || 'website',
            attributionSnapshot: { ...attribution.snapshot,
              ...(callback && tariff && city ? { callbackInterest: { version: 1, tariffName: tariff.name, cityName: city.name } } : {}),
              ...(movixInterest ? { movixInterest } : {}),
            } as Prisma.InputJsonObject,
            utm: attribution.legacy.utm as Prisma.InputJsonObject,
            referrer: attribution.legacy.referrer,
            pageUrl: attribution.legacy.pageUrl,
            formName: attribution.legacy.formName,
            timeOnSiteSeconds: attribution.legacy.timeOnSiteSeconds,
            deviceType: attribution.legacy.deviceType,
            viewedPages: attribution.legacy.viewedPages,
            processingStatus,
            phoneCheckStatus: processingStatus === 'DECISION_PENDING' ? 'PENDING' : 'SKIPPED',
            duplicateOfId: duplicate?.id,
            duplicateReason,
            deliveryKey: randomUUID(),
            apiResult: addressCheck ? { status: addressCheck.status, response: addressCheck.response } : undefined,
          },
        });
        if (processingStatus !== 'DECISION_PENDING') {
          await tx.leadDecisionEvent.create({ data: {
            leadId: created.id,
            type: 'ROUTE_DECISION',
            outcome: processingStatus,
            evidence: {
              reasonRoute: reason?.route || 'UNSPECIFIED',
              commentOutcome: commentAnalysis?.outcome || 'NONE',
              duplicate: Boolean(duplicate),
              ...(duplicate ? { duplicateOfId: duplicate.id, duplicateReason } : {}),
            },
          } });
        }
        if (Array.isArray(body.activity)) {
          const events = body.activity.filter((event) => event && typeof event.type === 'string').slice(-100);
          if (events.length) await tx.leadActivityEvent.createMany({
            data: events.map((event) => ({
              leadId: created.id,
              type: event.type,
              data: event.data ? event.data as Prisma.InputJsonValue : undefined,
            })),
          });
        }
        const createdNotification = await this.notifications.create(tx, created.id);
        return { lead: created, notification: createdNotification, processingStatus };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 8_000 });
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : null;
      if (code === 'P2002') {
        const racedSubmission = returnExistingSubmission(await findSubmission());
        if (racedSubmission) return racedSubmission;
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2010') {
        const adapterError = error.meta?.driverAdapterError as { cause?: { originalCode?: string } } | undefined;
        if (adapterError?.cause?.originalCode === '55P03') {
          throw new ServiceUnavailableException('Заявка пока не сохранена. Повторите отправку через несколько секунд');
        }
      }
      throw error;
    }
    const { lead, notification, processingStatus } = leadAndNotification;

    try {
      await this.notifications.enqueueTracked(notification.id);
    } catch {
      this.logger.error({
        message: 'Lead notification outbox could not be queued',
        leadId: lead.id,
        notificationId: notification.id,
        code: 'outbox_error',
      });
    }

    if (processingStatus === 'DECISION_PENDING') await this.decisions.enqueueTracked(lead.id);

    return { id: lead.id, status: lead.status, message: 'Заявка принята', subscriberMode: false };
  }
}
