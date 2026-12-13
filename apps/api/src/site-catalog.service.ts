import { validateMovixPage } from './movix-page';
import { validateRouterPage } from './router-page';
import { validateSpeedTestPage } from './speed-test-page';
import { captureSupportMedia, assertSupportMedia, type SupportMediaRegistry } from './support-media-registry';
import { validateSupportPage } from './support-page';
import { readCorporatePhone } from './site-contact-settings';
import { readSchemaSettings } from './site-schema-settings';
import { readCookieNotice, validateFaqPage } from './faq-cookie-validation';
import { validateOfficialSitePage } from './official-site-page';
import { projectCityHomeBlocks } from './tariff-collection-model';
import { tariffDetailContent } from './tariff-detail-content';
import { validateAccountPage } from './account-page';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated';
import { validateCityHomeBlocks, validatePublishedBlocks } from './block-validation';
import { resolveCatalogVariables } from './catalog-variables';
import { mergeContent, publicContent } from './content-resolution';
import { PrismaService } from './prisma.service';
import { buildReleaseOneRoutes } from './public-route-policy';
import { COVERAGE_PAGE_SLUG, COOKIE_POLICY_SLUG } from './global-page-paths';
import { validateAddressPageComposition } from './address-page';
import { normalizeRedirectPath } from './redirect-path';
import { materializeCityHomeSource } from './page-template';
import { formatSitePhone } from './site-phone';
import { resolveSeoTemplates } from './seo-templates';
import type { PublicationResolutionContext } from './publication-validation';
import { collectSeoTemplateUsages } from './seo-template-usages';
import { firstScreenFromTemplate, validateFirstScreen } from './first-screen';
import { generalHomeFromTemplate } from './general-home-template';
import { readSitePublicDisplay } from './site-public-display';
import { CITY_HOME_VERSION } from './city-home-model';
import type { EditorialSource } from './editorial-publication-model';
import { editorialServingRouteInventory, editorialServingSource, editorialServingWorkingPreviewBase } from './editorial-serving-source';
import { readWorkingCatalogTariffs } from './working-catalog-tariffs';
import { parseMetrikaConfig, type MetrikaConfig } from './metrika-model';

type WorkingPreviewCapture = {
  base?: Awaited<ReturnType<typeof editorialServingWorkingPreviewBase>> | null;
  compactTariffDescriptions?: { preserveCitySlug?: string };
};
import { newsRoutes, newsSeoForRoute, type NewsRouteSource } from './news-projection';
import { cityTariffFacts } from './city-tariff-facts';
import { previewRouteOptions } from './preview-route-labels';
import { resolveVariableText, VariableTextTemplates } from './variable-registry';
import { createSupportTextRunReader, type SupportTextRunReader } from './support-rich-text';

import { captureSiteMedia, type PublishedSiteMedia } from './site-media-registry';

type CatalogClient = Prisma.TransactionClient | PrismaService;
export type CatalogSource = {
  metrika?: MetrikaConfig;
  metrikaRevision?: number;
  site: any;
  cities: any[];
  globalPages: any[];
  redirects: Array<{ id: string; sourcePath: string; targetPath: string; status: string }>;
  sitemapExclusions: Array<{ path: string }>;
  seoTemplates: any[];
  pageTemplates?: any[];
  editorial?: EditorialSource;
  publicationBaseId?: string;
  supportMedia?: SupportMediaRegistry;
  mediaPlacements?: PublishedSiteMedia;
};

@Injectable()
export class SiteCatalogService {
  constructor(private readonly prisma: PrismaService) {}

  list(siteSlug: string, client: CatalogClient = this.prisma) {
    return this.build({ slug: siteSlug, status: 'PUBLISHED' }, client);
  }

  listBySiteId(siteId: string, client: CatalogClient = this.prisma) {
    return this.build({ id: siteId, status: 'PUBLISHED' }, client);
  }

  captureSourceBySiteId(siteId: string, client: CatalogClient = this.prisma, preview?: WorkingPreviewCapture) {
    return this.loadSource({ id: siteId, status: 'PUBLISHED' }, client, preview);
  }

  async readWorkingPreviewBase(site: { id: string; slug: string }, client: CatalogClient) {
    return await this.editorialRelease(client, site.id) ? editorialServingWorkingPreviewBase(client, site) : null;
  }

  async previewInventory(siteId: string, client: CatalogClient = this.prisma) {
    const site = await client.site.findUnique({
      where: { id: siteId },
      select: { id: true, slug: true, status: true, workingRevision: true, publishedRevision: true,
        settings: true, connectionPhone: true, supportPhone: true, provider: { select: { name: true } } },
    });
    if (!site || site.status !== 'PUBLISHED') throw new NotFoundException('Site not found');
    const [cities, pages, templates, editorialRelease] = await Promise.all([
      client.city.findMany({
        where: { siteId, status: 'PUBLISHED' }, orderBy: { name: 'asc' }, select: {
          slug: true, name: true,
          pages: { where: { status: 'PUBLISHED' }, select: { type: true, slug: true } },
          tariffs: { where: { status: 'PUBLISHED', availability: 'ACTIVE' }, orderBy: { createdAt: 'asc' }, select: { slug: true, name: true } },
        },
      }),
      client.page.findMany({
        where: { siteId, cityId: null, status: 'PUBLISHED' }, orderBy: { createdAt: 'asc' }, select: { type: true, slug: true, title: true },
      }),
      client.pageTemplate.findMany({ where: { siteId }, select: { kind: true } }),
      this.editorialRelease(client, siteId),
    ]);
    const editorial = editorialRelease ? await editorialServingRouteInventory(client, site) : null;
    const { allRoutes } = this.catalogRoutes(cities, pages, templates, editorial?.editorial);
    const context = {
      site: { ...readSitePublicDisplay(site.settings), connectionPhone: site.connectionPhone, supportPhone: site.supportPhone,
        corporatePhone: readCorporatePhone(site.settings) },
      provider: site.provider, now: new Date(),
    };
    const globalPages = pages.map((page, index) => ({
      ...page, title: resolveVariableText(page.title, context, { path: `globalPages[${index}].title`, field: 'TEXT' }).text,
    }));
    return {
      siteId: site.id, workingRevision: site.workingRevision, publishedRevision: site.publishedRevision,
      basePublicationId: editorial?.publicationId ?? null,
      options: previewRouteOptions({ routes: allRoutes, cities, globalPages }),
    };
  }

  private editorialRelease(client: CatalogClient, siteId: string) {
    return client.sitePublication?.findFirst?.({
      where: { siteId, scopeKey: { not: 'legacy' }, status: { in: ['PENDING', 'RUNNING', 'SUCCEEDED'] } },
      select: { id: true },
    });
  }

  private catalogRoutes(cities: Parameters<typeof buildReleaseOneRoutes>[0], pages: Parameters<typeof buildReleaseOneRoutes>[1],
    templates: Array<{ kind: string }> | undefined, editorial?: NewsRouteSource) {
    const routes = buildReleaseOneRoutes(cities, pages, {
      addressCheck: templates?.some(template => template.kind === 'CITY_ADDRESS_CHECK'),
      support: templates?.some(template => template.kind === 'CITY_SUPPORT'),
    });
    const editorialRoutes = editorial ? newsRoutes(editorial) : [];
    const allRoutes = [...routes, ...editorialRoutes];
    if (new Set(allRoutes.map(route => route.path)).size !== allRoutes.length) {
      throw new BadRequestException('Адрес раздела новостей занят существующей страницей');
    }
    return { routes, editorialRoutes, allRoutes };
  }

  private async build(siteWhere: Prisma.SiteWhereInput, client: CatalogClient) {
    return this.renderSource(await this.loadSource(siteWhere, client));
  }

  private async loadSource(siteWhere: Prisma.SiteWhereInput, client: CatalogClient, preview?: WorkingPreviewCapture): Promise<CatalogSource> {
    const site = await client.site.findFirst({
      where: siteWhere,
      include: { provider: { select: { name: true, settings: true } } },
    });
    if (!site) throw new NotFoundException('Site not found');

    const compactTariffs = preview?.compactTariffDescriptions
      ? await readWorkingCatalogTariffs(client, site.id, preview.compactTariffDescriptions.preserveCitySlug) : null;
    const [cityRows, globalPages, redirects, sitemapExclusions, seoTemplates, pageTemplates] = await Promise.all([
      client.city.findMany({
        where: { siteId: site.id, status: 'PUBLISHED' },
        orderBy: { name: 'asc' },
        include: {
          region: { select: { name: true, slug: true } },
          pages: { where: { status: 'PUBLISHED' }, orderBy: { createdAt: 'asc' }, include: { blocks: { where: { visible: true, archivedAt: null }, orderBy: [{ position: 'asc' }, { id: 'asc' }] } } },
          ...(compactTariffs === null ? { tariffs: { where: { status: 'PUBLISHED', availability: 'ACTIVE' }, orderBy: { createdAt: 'asc' } } } as const : {}),
        },
      }),
      client.page.findMany({
        where: { siteId: site.id, cityId: null, status: 'PUBLISHED' },
        orderBy: { createdAt: 'asc' },
        include: { blocks: { where: { visible: true, archivedAt: null }, orderBy: [{ position: 'asc' }, { id: 'asc' }] } },
      }),
      client.redirect.findMany({
        where: { siteId: site.id, status: 'PUBLISHED' },
        orderBy: { sourcePath: 'asc' },
        select: { id: true, sourcePath: true, targetPath: true, status: true },
      }),
      client.sitemapExclusion.findMany({
        where: { siteId: site.id },
        orderBy: { path: 'asc' },
        select: { path: true },
      }),
      client.seoTemplate.findMany({
        where: { siteId: site.id },
        orderBy: { kind: 'asc' },
      }),
      client.pageTemplate.findMany({
        where: { siteId: site.id },
        include: { blocks: { orderBy: [{ position: 'asc' }, { id: 'asc' }] } },
      }),
    ]);
    const cities = compactTariffs === null ? cityRows : cityRows.map(city => ({ ...city, tariffs: compactTariffs.get(city.id) ?? [] }));

    // No draft editorial rows enter legacy capture. Before editorial activation
    // this leaves historical/bootstrap sources unchanged; afterwards live source
    // is authoritative even when working legacy content has changed.
    let editorial:EditorialSource|undefined;
    let metrika: Pick<CatalogSource, 'metrika' | 'metrikaRevision'> = {};
    let publicationBaseId:string|undefined;
    const serving = preview
      ? (preview.base === undefined ? await this.readWorkingPreviewBase(site, client) : preview.base)
      : await this.editorialRelease(client, site.id) ? await editorialServingSource(client, site) : null;
    if (serving) {
      const baseline = serving.source;
      if (baseline.metrika) metrika = { metrika: baseline.metrika, metrikaRevision: baseline.metrikaRevision };
      publicationBaseId=serving.publication.id;
      editorial=baseline.editorial;
      const owned=new Set(editorial?.redirectIds??[]);
      const aliases=baseline.redirects.filter(item=>owned.has(item.id));
      for(const alias of aliases){
        if(alias.status!=='PUBLISHED')throw new BadRequestException('Некорректный статус опубликованного редакционного перенаправления');
        const index=redirects.findIndex(item=>item.id===alias.id);
        if(index>=0)redirects.splice(index,1,{...alias,status:'PUBLISHED'});else redirects.push({...alias,status:'PUBLISHED'});
      }
    }
    const placements = await captureSiteMedia(site.id, site.settings, client.mediaAsset);
    const supportMedia=await captureSupportMedia(site.id,pageTemplates,client.mediaAsset);
    return { site, cities, globalPages, redirects, sitemapExclusions, seoTemplates, pageTemplates, ...(Object.keys(placements).length ? {mediaPlacements: placements} : {}), ...metrika, ...(Object.keys(supportMedia).length?{supportMedia}:{}), ...(editorial?{editorial}:{}),...(publicationBaseId?{publicationBaseId}:{}) };
  }

  renderSource(source: CatalogSource, now = new Date(), resolution?: PublicationResolutionContext) {
    const verifiedCityHomes = new WeakSet<object>();
    const readSupportRuns = createSupportTextRunReader();
    const { site, cities, globalPages, redirects, sitemapExclusions, seoTemplates } = materializeCityHomeSource(source, verifiedCityHomes);
    const homeTemplate = source.pageTemplates?.find(template => template.kind === 'HOME');
    const homeScreen = homeTemplate ? firstScreenFromTemplate(homeTemplate) : undefined;
    const homeHero = homeScreen?.data;
    const generalHome = homeTemplate ? generalHomeFromTemplate(homeTemplate) : null;
    const tariffDetailTemplate = source.pageTemplates?.find(template => template.kind === 'CITY_TARIFF_DETAIL');
    let tariffDetail;
    try { tariffDetail = tariffDetailTemplate?.content == null ? null : tariffDetailContent(tariffDetailTemplate.content); }
    catch (error) { throw new BadRequestException((error as Error).message); }
    const publicDisplay = readSitePublicDisplay(site.settings);
    const cookieNotice = readCookieNotice(site.settings);
    if (source.pageTemplates?.some(t => t.kind === 'CITY_SUPPORT') && !readCorporatePhone(site.settings)) throw new BadRequestException('CITY_SUPPORT: заполните телефон корпоративной поддержки в общих настройках сайта.');
    if (homeScreen) validateFirstScreen('HOME', homeHero, false, homeScreen.passportVersion);
    const resolvedGlobalPages = globalPages.map((page: any) => this.pageResponse(page, mergeContent(publicContent(site.provider.settings), publicContent(site.settings)), {}));
    const { routes, editorialRoutes, allRoutes } = this.catalogRoutes(cities, resolvedGlobalPages, source.pageTemplates, source.editorial);
    const currentReleaseRoutes = resolvedGlobalPages.some(page => page.type === 'COOKIE_POLICY' && page.slug === COOKIE_POLICY_SLUG);
    const excludedPaths = sitemapExclusions.map(item => item.path)
      .filter(path => !currentReleaseRoutes || path !== '/' + COVERAGE_PAGE_SLUG);
    const variableTemplates = resolution?.variableTemplates ?? new VariableTextTemplates();
    const resolved = resolveCatalogVariables({
      ...(generalHome ? { generalHome } : {}),
      ...(homeHero ? { homeHero, homeHeroVersion: homeScreen!.passportVersion, homeHeroBlockId: homeTemplate.blocks.find((block: any) => block.blockType === 'home.hero').id } : {}),
      site: {
        name: site.name,
        slug: site.slug,
        domain: site.domain,
        connectionPhone: site.connectionPhone ? formatSitePhone(site.connectionPhone) : null,
        supportPhone: site.supportPhone ? formatSitePhone(site.supportPhone) : null,
        corporatePhone: readCorporatePhone(site.settings) ? formatSitePhone(readCorporatePhone(site.settings)!) : null,
        connectionHours: publicDisplay.connectionHours,
        callbackWithinMinutes: publicDisplay.callbackWithinMinutes,
        publicDisplay,
        schema: readSchemaSettings(site.settings),
        ...(source.mediaPlacements ? {mediaPlacements: source.mediaPlacements} : {}),
        ...(cookieNotice ? { cookieNotice } : {}),
      },
      globalPages: resolvedGlobalPages,
      routes:allRoutes,
      sitemap: { excludedPaths },
      redirects: this.effectiveRedirects(allRoutes, redirects),
      cities: cities.map((city: any) => this.cityResponse(city, site, verifiedCityHomes, readSupportRuns)),
    }, {
      site: { ...publicDisplay, connectionPhone: site.connectionPhone, supportPhone: site.supportPhone, corporatePhone: readCorporatePhone(site.settings) },
      provider: { name: site.provider.name },
      now,
    }, variableTemplates, readSupportRuns);
    for (const page of resolved.globalPages) { if (page.type === 'ACCOUNT') validateAccountPage(page.content); if (page.type === 'SPEED_TEST') validateSpeedTestPage(page.content); if (page.type === 'EQUIPMENT_ROUTER') validateRouterPage(page.content); if (page.type === 'EQUIPMENT_TV_BOX') validateMovixPage(page.content); if (page.type === 'OFFICIAL_SITE') validateOfficialSitePage(page.content); }
    for (const city of resolved.cities) for (const page of city.pages) if (page.type === 'CITY_SUPPORT') { validateSupportPage(page.content, false, readSupportRuns); assertSupportMedia(page.content,source.supportMedia); }
    const seo = resolveSeoTemplates({
      routes,
      templates: seoTemplates,
      cities: resolved.cities,
      site: { connectionPhone: site.connectionPhone, supportPhone: site.supportPhone },
      provider: { name: site.provider.name },
      now,
    }, resolution?.seo, variableTemplates);
    const noindexPaths = Object.entries(seo.byPath).filter(([, meta]) => meta.indexState === 'NOINDEX').map(([path]) => path);
    return {
      ...resolved,
      ...(tariffDetail ? { tariffDetail } : {}),
      ...(source.supportMedia?{supportMedia:source.supportMedia}:{}),
      ...(source.metrika !== undefined ? { metrika: parseMetrikaConfig(source.metrika) } : {}),
      ...(source.editorial?{editorial:structuredClone(source.editorial)}:{}),
      variableUsages: [...resolved.variableUsages, ...collectSeoTemplateUsages(seoTemplates)],
      variableUsageVersion: 2,
      sitemap: { excludedPaths: [...new Set([...resolved.sitemap.excludedPaths, ...noindexPaths])].sort() },
      seoByPath: {...seo.byPath,...Object.fromEntries(editorialRoutes.map(route=>[route.path,newsSeoForRoute(source.editorial!,route)]))},
      seoWarnings: seo.warnings,
    };
  }

  async getCity(siteSlug: string, citySlug: string, client: CatalogClient = this.prisma) {
    const city = await client.city.findFirst({
      where: { site: { slug: siteSlug, status: 'PUBLISHED' }, slug: citySlug, status: 'PUBLISHED' },
      include: {
        site: { select: { settings: true, provider: { select: { settings: true } }, pageTemplates: { include: { blocks: { orderBy: [{ position: 'asc' }, { id: 'asc' }] } } } } },
        region: { select: { name: true, slug: true } },
        pages: { where: { status: 'PUBLISHED' }, orderBy: { createdAt: 'asc' }, include: { blocks: { where: { visible: true, archivedAt: null }, orderBy: [{ position: 'asc' }, { id: 'asc' }] } } },
        tariffs: { where: { status: 'PUBLISHED', availability: 'ACTIVE' }, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!city) throw new NotFoundException('City not found');
    const { pageTemplates, ...site } = city.site;
    const materialized = materializeCityHomeSource({
      site, cities: [city], globalPages: [], redirects: [], sitemapExclusions: [], seoTemplates: [], pageTemplates,
    });
    return this.cityResponse(materialized.cities[0], site);
  }

  cityResponse(city: any, site: any, verifiedCityHomes?: WeakSet<object>, readSupportRuns?: SupportTextRunReader) {
    const inheritedContent = mergeContent(publicContent(site.provider.settings), publicContent(site.settings));
    const inheritedSeo: Record<string, unknown> = {};
    const { site: _site, region, pages, tariffs, ...cityData } = city;
    const homePages = pages.filter((page: any) => page.type === 'HOME');
    if (homePages.length !== 1) {
      throw new BadRequestException(`У опубликованного города «${city.name}» должна быть ровно одна страница HOME`);
    }
    if (homePages[0].slug !== '') {
      throw new BadRequestException(`Городская HOME «${city.name}» должна иметь пустой slug`);
    }
    if (homePages[0].content?.homeCompositionVersion === CITY_HOME_VERSION && !tariffs.some((tariff: any) => !['DRAFT', 'ARCHIVED'].includes(tariff.status))) {
      throw new BadRequestException(`Город «${city.name}» нельзя опубликовать без опубликованного тарифа. Добавьте тариф или снимите город с публикации.`);
    }
    return {
      ...cityData,
      content: inheritedContent,
      seo: inheritedSeo,
      region: { name: region.name, slug: region.slug },
      tariffFacts: cityTariffFacts(tariffs),
      pages: pages.map((page: any) => this.pageResponse(page, inheritedContent, inheritedSeo, city.name, verifiedCityHomes, readSupportRuns)),
      tariffs: tariffs.map((tariff: any) => ({
        ...tariff,
        seo: inheritedSeo,
      })),
    };
  }

  pageResponse(page: any, inheritedContent: Record<string, unknown>, inheritedSeo: Record<string, unknown>, cityName?: string, verifiedCityHomes?: WeakSet<object>, readSupportRuns?: SupportTextRunReader) {
    if (page.type === 'CITY_SUPPORT') { validateSupportPage(page.content, false, readSupportRuns); return { ...page, content: page.content, seo: inheritedSeo }; }
    if (page.type === 'FAQ' && page.cityId === null) { validateFaqPage(page.content); return { ...page, content: page.content, seo: inheritedSeo }; }
    if (page.type === 'EQUIPMENT_TV_BOX') { validateMovixPage(page.content); return { ...page, content: page.content, seo: inheritedSeo }; }
    if (page.type === 'EQUIPMENT_ROUTER') { validateRouterPage(page.content); return { ...page, content: page.content, seo: inheritedSeo }; }
    if (page.type === 'SPEED_TEST') { validateSpeedTestPage(page.content); return { ...page, content: page.content, seo: inheritedSeo }; }
    if (page.type === 'OFFICIAL_SITE') { validateOfficialSitePage(page.content); return { ...page, content: page.content, seo: inheritedSeo }; }
    if (page.type === 'ACCOUNT') { validateAccountPage(page.content); return { ...page, content: page.content, seo: inheritedSeo }; }
    if (page.type === 'HOME' && cityName) {
      if (!verifiedCityHomes?.has(page)) {
        page = { ...page, blocks: projectCityHomeBlocks(page.blocks || []) };
        validateCityHomeBlocks(page.blocks, cityName, page.content?.homeCompositionVersion);
      }
    } else if (page.type === 'ADDRESS_CHECK' && page.content?.addressCheckCompositionVersion) validateAddressPageComposition(page.blocks.map(({ blockType, data }: any) => ({ blockType, data })), { version: page.content.addressCheckCompositionVersion });
    else validatePublishedBlocks(page.blocks, { pageType: cityName ? page.type : undefined });
    const { templateId: _templateId, ...publicPage } = page;
    return {
      ...publicPage,
      content: mergeContent(inheritedContent, page.content),
      seo: inheritedSeo,
    };
  }

  effectiveRedirects(routes: Array<{ path: string }>, redirects: Array<{ id: string; sourcePath: string; targetPath: string; status: string }>) {
    const publishedPaths = new Set(routes.map((route) => route.path));
    return redirects.flatMap((redirect) => {
      try {
        const sourcePath = normalizeRedirectPath(redirect.sourcePath, 'sourcePath');
        const targetPath = normalizeRedirectPath(redirect.targetPath, 'targetPath');
        if (publishedPaths.has(sourcePath) || !publishedPaths.has(targetPath)) return [];
        return [{ ...redirect, sourcePath, targetPath }];
      } catch {
        return [];
      }
    });
  }
}
