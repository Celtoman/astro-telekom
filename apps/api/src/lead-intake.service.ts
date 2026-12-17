import { intakeBoundary, leadWindow } from './lead-launch';
import { BadRequestException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../generated';
import type { PrismaService } from './prisma.service';
import type { CreateLeadDto } from './public.dto';
import { LEAD_CONSENT_VERSION } from './lead-consent';
import { classifyLeadReason } from './lead-reasons';
import { normalizePhone } from './lead-utils';
import { registerGroup } from './lead-group.service';
import { analyzeLeadComment } from './lead-comment-analyzer';
import { buildLeadAttribution } from './lead-attribution';
import { configurationSnapshot, quoteFingerprint, quoteTariffConfiguration } from './tariff-configuration.service';
import { globalPageType, servingEntities } from './serving-publication-context';
import { acceptsAddressProof } from './lead-address-policy';
import { routerModelNames } from './router-models';
import { movixCatalogV1 } from './movix-catalog-v1';
import { MOVIX_PAGE_SLUG, MOVIX_PAGE_VERSION } from './movix-page-model';
import { ROUTER_PAGE_SLUG, ROUTER_PAGE_VERSION } from './router-page-model';
import type { AppealSubject } from './tarifnik-appeal-payload';

function invalid(): never {
  throw new BadRequestException('Проверьте выбранный тариф, оборудование и форму обращения');
}

function classify(b: CreateLeadDto): AppealSubject['type'] {
  const interest = !!b.interestCitySlug && !!b.interestTariffSlug;
  const equipment = !!(b.routerModelKey || b.movixModelKey);
  if (!b.placement || !!b.interestCitySlug !== !!b.interestTariffSlug || (b.routerModelKey && b.movixModelKey)) invalid();
  if (b.reasonCode === 'new_connection') {
    if (b.formName !== 'address-result-dialog' || interest || equipment || !!b.configuration !== !!b.tariffSlug
      || (b.pageScope === 'GLOBAL' && b.tariffSlug) || b.placement !== 'address_result') invalid();
    return b.tariffSlug ? 'connect_tariff' : 'connect_open';
  }
  if (b.reasonCode !== 'callback_consultation' || b.tariffSlug || b.configuration || b.serviceType || (interest && equipment)) invalid();
  if (b.movixModelKey) {
    if (b.formName !== 'movix-order' || b.pageScope !== 'GLOBAL' || b.pageSlug !== MOVIX_PAGE_SLUG
      || !Object.hasOwn(movixCatalogV1, b.movixModelKey)) invalid();
    return 'movix';
  }
  if (b.formName === 'home-connection-help' && !equipment && !interest && b.placement === 'inline') return 'help';
  if (b.formName !== 'callback-dialog' || b.placement === 'address_result' || b.placement === 'inline') invalid();
  if (b.routerModelKey) {
    if (b.pageScope !== 'GLOBAL' || b.pageSlug !== ROUTER_PAGE_SLUG || !Object.hasOwn(routerModelNames, b.routerModelKey)) invalid();
    return 'router';
  }
  return interest ? 'callback_tariff' : 'callback';
}

function requestDigest(b: CreateLeadDto, phone: string) {
  const selection = b.configuration?.selection;
  return createHash('sha256').update(JSON.stringify([
    b.siteSlug || 'domru-site', b.citySlug, b.pageScope, b.pageSlug, b.formName, b.placement, b.reasonCode,
    b.addressCheckId, b.addressSession, b.addressProof, b.address, b.objectType, b.tariffSlug,
    b.interestTariffSlug, b.interestCitySlug, b.movixModelKey, b.routerModelKey, b.serviceType,
    b.configuration?.fingerprint, selection?.router, selection?.tvbox, selection?.services,
    phone, b.comment, b.consentVersion, b.consentAccepted,
  ])).digest('hex');
}

function receipt(row: { id: string; status: string }) {
  return { id: row.id, status: row.status, message: 'Заявка принята', subscriberMode: false };
}

export async function createVerifiedLead(prisma: PrismaService, b: CreateLeadDto,
  request: { ip?: string; headers?: Record<string, string | undefined> }) {
  const phone = normalizePhone(b.phone);
  if (!/^79\d{9}$/.test(phone) || !b.submissionKey || b.consentAccepted !== true
    || b.consentVersion !== LEAD_CONSENT_VERSION || b.name || b.email || b.website) invalid();
  const type = classify(b);
  const reason = classifyLeadReason(b.reasonCode);
  if (!reason || !b.citySlug || !b.addressCheckId || !b.addressSession || !b.addressProof) invalid();
  const signature = requestDigest(b, phone);
  const prior = async () => {
    const row = await prisma.lead.findUnique({ where: { submissionKey: b.submissionKey },
      select: { id: true, status: true, attributionSnapshot: true } });
    if (!row) return null;
    if ((row.attributionSnapshot as { requestDigest?: string } | null)?.requestDigest !== signature) {
      throw new BadRequestException('Ключ отправки уже использован для другой заявки');
    }
    return { ...receipt(row), enqueue:false };
  };
  const existing = await prior();
  if (existing) return existing;

  const siteSlug = b.siteSlug || 'domru-site';
  const globalType = b.pageScope === 'GLOBAL' ? globalPageType(b.pageSlug) : null;
  if (b.pageScope === 'GLOBAL' && !globalType) invalid();
  const serving = await servingEntities(prisma, siteSlug, b.citySlug, b.pageSlug, b.pageScope);
  const site = serving?.site ?? await prisma.site.findFirst({ where: { slug: siteSlug, status: 'PUBLISHED' } });
  if (!site) invalid();
  const city = serving?.city ?? await prisma.city.findFirst({ where: { siteId: site.id, slug: b.citySlug, status: 'PUBLISHED' } });
  if (!city) invalid();
  const page = serving ? serving.page : b.pageSlug ? await prisma.page.findFirst({ where: {
    siteId: site.id, slug: b.pageSlug, status: 'PUBLISHED', cityId: globalType ? null : city.id,
    ...(globalType ? { type: globalType } : {}),
  } }) : null;
  if (b.pageSlug && !page) invalid();
  const addressCheck = await prisma.addressCheck.findFirst({ where: { id: b.addressCheckId, siteId: site.id, cityId: city.id } });
  const checkProof = () => {
    if (!addressCheck || !acceptsAddressProof(addressCheck, { siteId: site.id, cityId: city.id,
      addressSession: b.addressSession, addressProof: b.addressProof, addressCheckId: b.addressCheckId,
      targetProviderId: process.env.TARIFNIK_TARGET_PROVIDER_ID?.trim() })
      || (b.address && b.address.trim() !== addressCheck.address) || (b.objectType && b.objectType !== addressCheck.objectType)) {
      throw new BadRequestException({ code: 'ADDRESS_RECHECK_REQUIRED', message: 'Проверьте адрес ещё раз' });
    }
  };
  checkProof();
  if (!addressCheck) invalid();
  const needsCatalog = ['connect_tariff', 'callback_tariff', 'movix', 'router'].includes(type);
  const publication = needsCatalog && !serving
    ? await prisma.sitePublication.findFirst({ where: { siteId: site.id, status: 'SUCCEEDED' },
      orderBy: { releaseSequence: 'desc' }, select: { catalog: true } }) : null;
  const catalog = publication?.catalog as { cities?: Array<{ id: string; name: string; slug: string; tariffs?: Array<Record<string, unknown>> }>;
    globalPages?: Array<{ id: string; slug: string; type: string; content?: { version?: string } }>; routes?: Array<{ path: string }> } | null;
  let configuration: Prisma.InputJsonValue | undefined;
  let tariffId: string | undefined;
  let interest: Prisma.InputJsonObject | undefined;
  if (type === 'connect_tariff' || type === 'callback_tariff') {
    const offerSlug = b.interestCitySlug ?? b.citySlug;
    const origin = offerSlug === b.citySlug ? serving : await servingEntities(prisma, siteSlug, offerSlug);
    const offerCity = origin?.city ?? catalog?.cities?.find(c => c.slug === offerSlug);
    const offer = offerCity?.tariffs?.find(t => t.slug === (b.interestTariffSlug ?? b.tariffSlug));
    if (!offerCity || !offer || typeof offer.id !== 'string' || typeof offer.name !== 'string' || !offer.name.trim()
      || (origin && serving && origin.publication.id !== serving.publication.id)) invalid();
    if (offerSlug === city.slug) tariffId = offer.id;
    if (type === 'callback_tariff') {
      interest = { type, tariffName: offer.name, offerCity: offerCity.name, offerCitySlug: offerSlug,
        offerTariffSlug: b.interestTariffSlug!, connectionCity: city.name, otherCity: offerSlug !== city.slug };
    } else {
      try {
        const snapshot = configurationSnapshot(quoteTariffConfiguration(
          offer as unknown as Parameters<typeof quoteTariffConfiguration>[0], b.configuration!.selection));
        const fingerprint = quoteFingerprint(snapshot);
        if (fingerprint !== b.configuration!.fingerprint) invalid();
        configuration = { ...snapshot, fingerprint, capturedAt: new Date().toISOString() };
      } catch { throw new BadRequestException('Условия тарифа изменились. Повторите расчёт'); }
    }
  }
  if (type === 'router' || type === 'movix') {
    const published = serving ? serving.page : catalog?.globalPages?.find(p => p.type === globalType && p.slug === b.pageSlug);
    const version = (published?.content as { version?: string } | undefined)?.version;
    if (!published || version !== (type === 'router' ? ROUTER_PAGE_VERSION : MOVIX_PAGE_VERSION)
      || (!serving && !catalog?.routes?.some(route => route.path === '/' + b.pageSlug))) invalid();
    interest = type === 'router'
      ? { type, modelKey: b.routerModelKey!, modelName: routerModelNames[b.routerModelKey!] }
      : { type, modelKey: b.movixModelKey!, modelName: movixCatalogV1[b.movixModelKey!].name };
  }
  const attribution = buildLeadAttribution(b, request);
  const category = type === 'router' || type === 'movix' ? 'equipment' : type.startsWith('connect_') ? 'connection' : 'consultation';
  const analysis = analyzeLeadComment(b.comment, b.reasonCode);
  try {
    return await prisma.$transaction(async tx => {
      const launchWindow = leadWindow();
      const boundary = await intakeBoundary(tx);
      if (boundary && (!addressCheck.completedAt || addressCheck.completedAt < boundary)) {
        throw new BadRequestException({code:'ADDRESS_RECHECK_REQUIRED',message:'Проверьте адрес ещё раз'});
      }
      const group = await registerGroup(tx, {
        siteId: site.id, cityId: city.id, city, phone, launchWindow, addressCheck,
        comment: b.comment ?? null, commentAnalysisCategory: analysis?.category ?? null,
        configurationSnapshot: configuration, interestSnapshot: interest,
      });
      checkProof();
      const row = await tx.lead.create({ data: {
        siteId: site.id, cityId: city.id, pageId: page?.id, tariffId, configurationSnapshot: configuration,
        intakeType: type, intakeCategory: category, intakeVersion: 2, interestSnapshot: interest, placement: b.placement,
        launchWindow,
        reasonCode: reason.code, reasonLabel: reason.label, reasonRegistryVersion: reason.version, reasonRoute: reason.route,
        submissionKey: b.submissionKey, phone, consentVersion: b.consentVersion, consentAcceptedAt: new Date(),
        comment: b.comment, commentAnalysisVersion: analysis?.version, commentAnalysisCategory: analysis?.category,
        commentAnalysisOutcome: analysis?.outcome, commentAnalysisEvidence: analysis?.evidence as Prisma.InputJsonValue | undefined,
        commentAnalysisExplanation: analysis?.explanation, addressCheckId: addressCheck.id, address: addressCheck.address,
        objectType: addressCheck.objectType, serviceType: b.serviceType, source: 'website',
        ...attribution.legacy, utm: attribution.legacy.utm as Prisma.InputJsonObject,
        attributionSnapshot: { ...attribution.snapshot, requestDigest: signature,
          ...(type === 'movix' ? { movixInterest: { version: 1, ...interest } } : {}),
          ...(type === 'callback_tariff' ? { callbackInterest: { version: 1, tariffName: interest!.tariffName, cityName: interest!.offerCity } } : {}),
        } as Prisma.InputJsonObject,
        ...group, phoneCheckStatus: group.groupEndedAt ? 'SKIPPED' : 'PENDING', deliveryKey: randomUUID(),
        apiResult: { status: addressCheck.status, response: addressCheck.response } as Prisma.InputJsonObject,
      } });
      await tx.leadDecisionEvent.create({ data: { leadId: row.id, type: 'INTAKE', outcome: group.processingStatus,
        evidence: { groupVersion: group.groupVersion, groupOutcome: group.groupOutcome },
        toStatus: group.processingStatus, ruleVersion: 2, decisionSource: 'WEB', reasonCode: reason.code } });
      return { ...receipt(row), enqueue:row.groupOutcome==='pending' };
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      const raced = await prior();
      if (raced) return raced;
    }
    throw error;
  }
}
