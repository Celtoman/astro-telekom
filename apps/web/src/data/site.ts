import { parseSchemaSettings, type SiteSchemaSettings } from '../../../api/src/site-schema-settings';
import { assertSiteMediaManifest, type PublishedSiteMedia } from '../../../api/src/site-media-manifest';
import type { CookieNotice } from '../../../api/src/cookie-notice-model';
import { globalPagePolicy, OPTIONAL_GLOBAL_PAGES } from '../../../api/src/public-route-policy';
import { COOKIE_POLICY_SLUG } from '../../../api/src/global-page-paths';
import { assertOfficialSitePage } from './official-site-page';
import { editorialCatalog } from './news';
import { newsRoutes } from '../../../api/src/news-projection';
import type { EditorialSource } from '../../../api/src/editorial-publication-model';
import { parseMetrikaConfig, type MetrikaConfig } from '../../../api/src/metrika-model';
import { ADDRESS_PAGE_SLUG, ADDRESS_PAGE_BLOCK_ORDER, ADDRESS_PAGE_VERSION, ADDRESS_PAGE_IMPLEMENTATION } from '../../../api/src/address-page-model';
import { assertAccountPage } from './account-page';
import { MOVIX_PAGE_TYPE } from '../../../api/src/movix-page-model';
import { assertMovixPage } from './movix-page';
import { ROUTER_PAGE_TYPE } from '../../../api/src/router-page-model';
import { assertRouterPage } from './router-page';
import { assertSpeedTestPage } from './speed-test-page';
import { assertSupportMedia, type SupportMediaRegistry } from '../../../api/src/support-media-model';
import { assertSupportPage } from './support-page';
import { projectCityHomeBlocks } from '../../../api/src/tariff-collection-model';
import { tariffDetailContent, type TariffDetailContent } from '../../../api/src/tariff-detail-content';
import { tariffView, type TariffView } from './tariff-view';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { normalizePublicHtmlPath, publicHtmlPath } from './public-url';
import { homeHeroDefaults } from '../../../api/src/home-hero-model';
import { CITY_HOME_BLOCK_ORDER, CITY_HOME_VERSION, CITY_HOME_IMPLEMENTATION } from '../../../api/src/city-home-model';
import type { SitePublicDisplay } from '../../../api/src/site-public-display-model';
import { publicDisplayForCatalog } from '../lib/public-display';
import { generalHomeCatalog, type GeneralHomeCatalog } from './general-home';

export interface PageView {
  type: string;
  slug: string;
  title?: string;
  status: string;
  content?: Record<string, unknown> | null;
  blocks?: Array<{ blockType: string; data: Record<string, unknown> }>;
}

export interface CityView {
  id?: string;
  name: string;
  nameIn: string;
  nameOf?: string;
  slug: string;
  region: { name: string; slug: string };
  status: string;
  pages: PageView[];
  tariffs: TariffView[];
}

export interface SiteView {
  schema?: SiteSchemaSettings;
  mediaPlacements?: PublishedSiteMedia;
  name: string;
  slug: string;
  domain?: string | null;
  connectionPhone: string;
  supportPhone: string;
  corporatePhone?: string | null;
  cookieNotice?: CookieNotice;
  connectionHours?: string;
  callbackWithinMinutes?: number;
  publicDisplay?: SitePublicDisplay;
}

export interface RedirectView {
  id: string;
  sourcePath: string;
  targetPath: string;
  status: string;
}

export interface PublicRouteView {
  id: string;
  kind: 'HOME' | 'CITY_HOME' | 'CITY_TARIFF_DETAIL' | 'CITY_ADDRESS_CHECK' | 'CITY_SUPPORT' | 'GLOBAL_PAGE' | 'NEWS_LIST' | 'NEWS_CATEGORY' | 'NEWS_ARTICLE';
  path: string;
  citySlug?: string;
  tariffSlug?: string;
  pageType?: string;
  page?: number;
  newsSlug?: string;
  categorySlug?: string;
}

export interface SiteCatalog {
  metrika?: MetrikaConfig;
  tariffDetail?: TariffDetailContent;
  variableSources?: { providerName: string | null; resolvedAt: string };
  supportMedia?: SupportMediaRegistry;
  editorial?: EditorialSource;
  generalHome?: GeneralHomeCatalog;
  homeHero?: Record<string, unknown>;
  homeHeroVersion?: '1.0.0' | '2.0.0';
  site: SiteView;
  globalPages: PageView[];
  routes: PublicRouteView[];
  cities: CityView[];
  redirects: RedirectView[];
  sitemap: { excludedPaths: string[] };
  seoByPath?: Record<string, { title: string; h1?: string; description: string; indexState: 'INDEX' | 'NOINDEX'; ogTitle: string; ogDescription: string; ogImage: string; type?: "website" | "article"; ogImageWidth?: number; ogImageHeight?: number; ogImageAlt?: string }>;
}

export const defaultSiteImagePath = '/images/home-connection-equipment.webp';

export const publicSiteSlug = import.meta.env.PUBLIC_SITE_SLUG || 'domru-site';
const fallbackConnectionPhone = import.meta.env.PUBLIC_CONNECTION_PHONE || '8 (800) 000-00-00';
const fallbackSupportPhone = import.meta.env.PUBLIC_SUPPORT_PHONE || fallbackConnectionPhone;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const redirectIdPattern = /^[a-zA-Z0-9_-]+$/;
const redirectPathPattern = /^\/[a-z0-9._~/-]*$/;
const cityHomeBlockSequence = ['hero', 'tariff_grid'];

function normalizePage(item: Record<string, any>): PageView {
  const { seo: _legacySeo, ...page } = item;
      return {
    ...page,
    type: String(item.type || ''),
    slug: String(item.slug || ''),
    title: typeof item.title === 'string' ? item.title : undefined,
    status: 'PUBLISHED',
    content: item.content && typeof item.content === 'object' ? item.content : {},
    blocks: Array.isArray(item.blocks) ? item.type === 'HOME' ? projectCityHomeBlocks(item.blocks) : item.blocks : [],
  };
}

function assertCityHomeTemplate(city: CityView): void {
  const homePages = city.pages.filter((page) => page.type === 'HOME');
  if (homePages.length !== 1 || homePages[0]?.slug !== '') {
    throw new Error(`Город «${city.name}» должен иметь ровно одну опубликованную HOME с пустым slug`);
  }
  const home = homePages[0];
  const version = home.content?.homeCompositionVersion;
  const isV3 = version === CITY_HOME_VERSION;
  if (version !== undefined && version !== '2.0.0' && !isV3) throw new Error(`Город «${city.name}»: неизвестная версия HOME`);
  if (isV3 && home.content?.cityHomeImplementationVersion !== CITY_HOME_IMPLEMENTATION) throw new Error(`Город «${city.name}»: неизвестная реализация HOME`);
  const sequence = home.blocks?.map((block) => block.blockType) || [];
  if (JSON.stringify(sequence) !== JSON.stringify(isV3 ? CITY_HOME_BLOCK_ORDER : cityHomeBlockSequence)) {
    throw new Error(`Город «${city.name}»: опубликованная HOME не соответствует каноническому шаблону из 2 блоков`);
  }
  if (isV3 && city.tariffs.length === 0) throw new Error(`Город «${city.name}»: добавьте хотя бы один опубликованный тариф`);
}

function expectedReleaseOneRoutes(cities: CityView[], globalPages: PageView[]): PublicRouteView[] {
  const pagesByType = new Map(globalPages.map((page) => [page.type, page]));
  const { required, supported } = globalPagePolicy(globalPages);
  if (pagesByType.size !== globalPages.length || globalPages.some(p => !supported.some(e => e.type === p.type))) {
    throw new Error(`Release 1 требует ровно ${required.length} опубликованные общие страницы`);
  }

  const routes: PublicRouteView[] = [{ id: 'HOME', kind: 'HOME', path: '/' }];
  const occupiedPaths = new Set(['/']);
  for (const expected of supported) {
    const page = pagesByType.get(expected.type);
    if (!page && OPTIONAL_GLOBAL_PAGES.some(item => item.type === expected.type)) continue;
    if (page?.type === ROUTER_PAGE_TYPE) assertRouterPage(page.content);
    if (page?.type === MOVIX_PAGE_TYPE) assertMovixPage(page.content);
    if (page?.type === 'SPEED_TEST') assertSpeedTestPage(page.content);
    if (page?.type === 'OFFICIAL_SITE') assertOfficialSitePage(page.content);
    if (page?.type === 'ACCOUNT') assertAccountPage(page.content);
    if (!page) throw new Error(`Не опубликована обязательная общая страница Release 1: ${expected.type}`);
    if (page.slug !== expected.slug) throw new Error(`Некорректный slug общей страницы ${expected.type}: ожидается ${expected.slug}`);
    const path = publicHtmlPath(expected.slug);
    occupiedPaths.add(path);
    routes.push({ id: expected.type, kind: 'GLOBAL_PAGE', path, pageType: expected.type });
  }

  const citySlugs = new Set<string>();
  for (const city of cities) {
    if (citySlugs.has(city.slug)) throw new Error(`Конфликт опубликованного URL /${city.slug}: дублируется slug города`);
    citySlugs.add(city.slug);
    const path = publicHtmlPath(city.slug);
    if (occupiedPaths.has(path)) throw new Error(`Конфликт маршрута Release 1: ${path}`);
    occupiedPaths.add(path);
    routes.push({ id: 'CITY_HOME', kind: 'CITY_HOME', path, citySlug: city.slug });
    const address = city.pages.find(page => page.type === 'ADDRESS_CHECK' && page.slug === ADDRESS_PAGE_SLUG);
    if (address?.content?.addressCheckCompositionVersion) {
      if (address.content.addressCheckCompositionVersion !== ADDRESS_PAGE_VERSION || address.content.addressCheckImplementationVersion !== ADDRESS_PAGE_IMPLEMENTATION
        || JSON.stringify(address.blocks?.map(block => block.blockType)) !== JSON.stringify(ADDRESS_PAGE_BLOCK_ORDER)) throw new Error(`Неизвестная композиция ADDRESS: ${city.slug}`);
      const addressPath = publicHtmlPath(city.slug, ADDRESS_PAGE_SLUG);
      occupiedPaths.add(addressPath);
      routes.push({ id: 'CITY_ADDRESS_CHECK', kind: 'CITY_ADDRESS_CHECK', path: addressPath, citySlug: city.slug });
    }

    const supportPages = city.pages.filter(page => page.type === 'CITY_SUPPORT');
    if (supportPages.length > 1) throw new Error('Дублируется страница поддержки: ' + city.slug);
    if (supportPages.length) {
      if (supportPages[0].slug !== 'tehpodderzhka') throw new Error('Некорректный адрес поддержки: ' + city.slug);
      assertSupportPage(supportPages[0].content);
      const supportPath = publicHtmlPath(city.slug, 'tehpodderzhka');
      if (occupiedPaths.has(supportPath)) throw new Error('Конфликт маршрута поддержки: ' + supportPath);
      occupiedPaths.add(supportPath);
      routes.push({ id: 'CITY_SUPPORT', kind: 'CITY_SUPPORT', path: supportPath, citySlug: city.slug });
    }
    for (const tariff of city.tariffs) {
      if (!slugPattern.test(tariff.slug)) throw new Error(`Некорректный slug опубликованного тарифа: ${tariff.slug || '(пусто)'}`);
      const tariffPath = publicHtmlPath(city.slug, tariff.slug);
      if (occupiedPaths.has(tariffPath)) throw new Error(`Конфликт маршрута Release 1: ${tariffPath}`);
      occupiedPaths.add(tariffPath);
      routes.push({
        id: 'CITY_TARIFF_DETAIL',
        kind: 'CITY_TARIFF_DETAIL',
        path: tariffPath,
        citySlug: city.slug,
        tariffSlug: tariff.slug,
      });
    }
  }
  return routes;
}

function normalizeRoutes(value: unknown, expected: PublicRouteView[]) {
  if (!Array.isArray(value)) throw new Error('API не вернул реестр маршрутов Release 1');
  const routes = value.map((item: Record<string, unknown>) => ({
    id: String(item.id || ''),
    kind: String(item.kind || '') as PublicRouteView['kind'],
    path: normalizePublicHtmlPath(String(item.path || '')),
    ...(item.citySlug ? { citySlug: String(item.citySlug) } : {}),
    ...(item.tariffSlug ? { tariffSlug: String(item.tariffSlug) } : {}),
    ...(item.pageType ? { pageType: String(item.pageType) } : {}),
    ...(item.page !== undefined ? {page: Number(item.page)} : {}),
    ...(item.newsSlug ? {newsSlug: String(item.newsSlug)} : {}),
    ...(item.categorySlug ? {categorySlug: String(item.categorySlug)} : {}),
  }));
  if (JSON.stringify(routes) !== JSON.stringify(expected)) {
    throw new Error('API вернул реестр маршрутов, который не соответствует структуре Release 1');
  }
  return routes;
}

function normalizeRedirects(value: unknown, routes: PublicRouteView[]): RedirectView[] {
  const redirects = (Array.isArray(value) ? value : [])
    .filter((item: Record<string, unknown>) => item?.status === 'PUBLISHED')
    .map((item: Record<string, unknown>) => ({
      id: String(item.id || ''),
      sourcePath: normalizePublicHtmlPath(String(item.sourcePath || '')),
      targetPath: normalizePublicHtmlPath(String(item.targetPath || '')),
      status: 'PUBLISHED',
    }));
  const routePaths = new Set(routes.map((route) => route.path));
  const sourcePaths = new Set<string>();
  for (const redirect of redirects) {
    if (!redirectIdPattern.test(redirect.id)) throw new Error('Некорректный id опубликованного redirect');
    for (const [field, path] of [['sourcePath', redirect.sourcePath], ['targetPath', redirect.targetPath]] as const) {
      if (!redirectPathPattern.test(path) || path.includes('//') || path.includes('..')) {
        throw new Error(`Некорректный ${field} опубликованного redirect: ${path || '(пусто)'}`);
      }
    }
    if (redirect.sourcePath === '/' || redirect.sourcePath === redirect.targetPath) throw new Error('Некорректная петля опубликованного redirect');
    if (sourcePaths.has(redirect.sourcePath)) throw new Error(`Дублируется sourcePath redirect: ${redirect.sourcePath}`);
    if (routePaths.has(redirect.sourcePath)) throw new Error(`sourcePath redirect занят опубликованным URL: ${redirect.sourcePath}`);
    sourcePaths.add(redirect.sourcePath);
  }
  for (const redirect of redirects) {
    if (sourcePaths.has(redirect.targetPath)) throw new Error(`Цепочка redirects запрещена: ${redirect.sourcePath} -> ${redirect.targetPath}`);
    if (!routePaths.has(redirect.targetPath)) throw new Error(`targetPath redirect не опубликован: ${redirect.targetPath}`);
  }
  return redirects;
}

function normalizeSitemap(value: unknown, routes: PublicRouteView[], seoByPath?: SiteCatalog['seoByPath']) {
  const raw = value && typeof value === 'object' && Array.isArray((value as Record<string, unknown>).excludedPaths)
    ? (value as { excludedPaths: unknown[] }).excludedPaths
    : [];
  const routePaths = new Set(routes.map((route) => route.path));
  const excludedPaths = raw.map((item) => normalizePublicHtmlPath(String(item || '')));
  const unique = new Set<string>();
  for (const path of excludedPaths) {
    if (path === '/' && seoByPath?.['/']?.indexState !== 'NOINDEX') throw new Error('Корневой URL нельзя исключить из sitemap без noindex');
    if (!routePaths.has(path)) throw new Error(`Sitemap исключает неизвестный опубликованный URL: ${path}`);
    if (unique.has(path)) throw new Error(`Sitemap содержит дублирующее исключение: ${path}`);
    unique.add(path);
  }
  if (seoByPath) for (const [path, meta] of Object.entries(seoByPath)) {
    if (meta.indexState === 'NOINDEX' && !unique.has(path)) throw new Error(`noindex URL отсутствует в исключениях sitemap: ${path}`);
  }
  return { excludedPaths: [...unique].sort() };
}

function normalizeSeoByPath(value: unknown, routes: PublicRouteView[]): SiteCatalog['seoByPath'] {
  if (value === undefined) return undefined; // Historical publication snapshot.
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('API вернул некорректный SEO-снимок');
  const source = value as Record<string, any>;
  if (Object.keys(source).length !== routes.length) throw new Error('SEO-снимок не покрывает все маршруты Release 1');
  const normalized: NonNullable<SiteCatalog['seoByPath']> = {};
  for (const route of routes) {
    const meta = source[route.path];
    if (!meta || typeof meta.title !== 'string' || !meta.title.trim() || typeof meta.description !== 'string' || !meta.description.trim() || !['INDEX', 'NOINDEX'].includes(meta.indexState)) {
      throw new Error(`Некорректное SEO для маршрута ${route.path}`);
    }
    for (const field of ['h1', 'ogTitle', 'ogDescription', 'ogImage'] as const) {
      if (meta[field] !== undefined && (typeof meta[field] !== 'string' || !meta[field].trim())) {
        throw new Error(`Некорректное поле ${field} SEO-снимка: ${route.path}`);
      }
    }
    normalized[route.path] = {
      ...(meta.type === "article" ? {type: "article" as const} : {}),
      ...(Number.isSafeInteger(meta.ogImageWidth) && meta.ogImageWidth > 0 && Number.isSafeInteger(meta.ogImageHeight) && meta.ogImageHeight > 0 ? {ogImageWidth:meta.ogImageWidth,ogImageHeight:meta.ogImageHeight,ogImageAlt:String(meta.ogImageAlt ?? "")} : {}),
      title: meta.title.trim(), description: meta.description.trim(), indexState: meta.indexState,
      ...(route.kind === 'CITY_TARIFF_DETAIL' && meta.h1 ? { h1: meta.h1.trim() } : {}),
      ogTitle: meta.ogTitle?.trim() || meta.title.trim(),
      ogDescription: meta.ogDescription?.trim() || meta.description.trim(),
      ogImage: meta.ogImage?.trim() || defaultSiteImagePath,
    };
  }
  return normalized;
}

const demoGlobalPages: PageView[] = [
  { type: 'CITIES', slug: 'goroda-obsluzhivaniya', title: 'Города обслуживания', status: 'PUBLISHED', content: { text: 'Список опубликованных городов обслуживания.' } },
  { type: 'PRIVACY', slug: 'politika-konfidencialnosti', title: 'Политика конфиденциальности', status: 'PUBLISHED', content: { text: 'Демонстрационный текст политики конфиденциальности.' } },
  { type: 'PERSONAL_DATA_CONSENT', slug: 'soglasie-na-obrabotku-personalnyh-dannyh', title: 'Согласие на обработку персональных данных', status: 'PUBLISHED', content: { text: 'Демонстрационный текст согласия на обработку персональных данных.' } },
  { type: 'COOKIE_POLICY', slug: COOKIE_POLICY_SLUG, title: 'Политика обработки файлов cookie', status: 'PUBLISHED', content: { text: 'Демонстрационный текст политики обработки файлов cookie.' } },
];
const demoCities: CityView[] = [{
  name: 'Казань',
  nameIn: 'Казани',
  slug: 'kazan',
  region: { name: 'Республика Татарстан', slug: 'respublika-tatarstan' },
  status: 'PUBLISHED',
  pages: [{
    type: 'HOME', slug: '', title: 'Домашний интернет в Казани', status: 'PUBLISHED', blocks: [
      { blockType: 'hero', data: { eyebrow: 'Дом.ру в Казани', title: 'Домашний интернет и телевидение в Казани', text: 'Выберите услугу и проверьте подключение по адресу.' } },
      { blockType: 'service_grid', data: { title: 'Услуги для дома', items: [{ pageType: 'INTERNET', title: 'Домашний интернет', text: 'Тарифы для квартиры и дома.' }] } },
      { blockType: 'tariff_grid', data: { title: 'Популярные тарифы' } },
      { blockType: 'steps', data: { title: 'Как проходит подключение', items: [{ title: 'Проверка адреса', text: 'Уточняем техническую возможность.' }, { title: 'Заявка', text: 'Оператор подтверждает условия.' }] } },
      { blockType: 'feature_grid', data: { title: 'Оборудование', items: [{ title: 'Wi-Fi-роутер', text: 'Условия предоставления уточнит оператор.' }] } },
      { blockType: 'feature_grid', data: { title: 'Что важно при выборе', items: [{ title: 'Скорость', text: 'Сравните опубликованные тарифы.' }] } },
      { blockType: 'faq', data: { title: 'Популярные вопросы', items: [{ question: 'Как проверить адрес?', answer: 'Введите точный адрес в форме на первом экране.' }] } },
    ],
  }],
  tariffs: [
    tariffView({ sku: 100001, availability: true, standardPrice: 500, slug: 'internet-300', name: 'Интернет 300 Мбит/с', serviceType: 'INTERNET', speed: 300 }),
    tariffView({
      sku: 100002, availability: true, standardPrice: 700,
      slug: 'internet-tv-500',
      name: 'Интернет + ТВ 500 Мбит/с',
      serviceType: 'INTERNET_TV',
      speed: 500,
      attributes: { tv_channels_total: 190, tv_channels_hd: 60 },
    }),
  ],
}];
const demoRoutes = expectedReleaseOneRoutes(demoCities, demoGlobalPages);
const demoTariffHeadings = new Map<string, { title: string; h1: string }>(demoCities.flatMap(city => city.tariffs.map(tariff => [
  `/${city.slug}/${tariff.slug}`, {
    title: `Тариф Дом.ру ${tariff.name} в ${city.nameIn} — цена и подключение`,
    h1: `Тариф ${tariff.name} от Дом.ру в ${city.nameIn}`,
  },
] as const)));
const demoCatalog: SiteCatalog = {
  homeHero: homeHeroDefaults(), homeHeroVersion: '2.0.0',
  site: { name: 'Дом.ру', slug: publicSiteSlug, connectionPhone: fallbackConnectionPhone, supportPhone: fallbackSupportPhone },
  globalPages: demoGlobalPages,
  routes: demoRoutes,
  redirects: [],
  sitemap: { excludedPaths: [] },
  cities: demoCities,
};

function normalizeHomeHeroVersion(value: unknown): '1.0.0' | '2.0.0' {
  if (value === undefined || value === '1.0.0') return '1.0.0';
  if (value === '2.0.0') return value;
  throw new Error('Неизвестная версия первого экрана HOME');
}
function normalizedCatalog(value: unknown): SiteCatalog {
  if (!value || typeof value !== 'object') throw new Error('API вернул некорректный каталог');
  const payload = value as Record<string, any>;
  if (!payload.site || !Array.isArray(payload.cities) || !Array.isArray(payload.globalPages)) {
    throw new Error('API вернул неполный каталог Release 1');
  }
  const cities = payload.cities
    .filter((item: Record<string, unknown>) => item?.status === 'PUBLISHED')
    .map((item: Record<string, any>) => {
      const slug = String(item.slug || '');
      if (!slugPattern.test(slug)) throw new Error(`Некорректный slug опубликованного города: ${slug || '(пусто)'}`);
      const regionName = String(item.region?.name || '').trim();
      const regionSlug = String(item.region?.slug || '').trim();
      if (!regionName || !slugPattern.test(regionSlug)) throw new Error(`Город «${item.name || slug}»: API не вернул корректный регион`);
      const city = {
        id: typeof item.id === 'string' && item.id ? item.id : slug,
        name: String(item.name || slug),
        nameIn: String(item.namePrepositional || item.name || slug),
        nameOf: String(item.nameGenitive || item.name || slug),
        slug,
        region: { name: regionName, slug: regionSlug },
        status: 'PUBLISHED',
        pages: (Array.isArray(item.pages) ? item.pages : [])
          .filter((page: Record<string, unknown>) => page?.status === 'PUBLISHED')
          .map((page: Record<string, any>) => normalizePage(page)),
        tariffs: (Array.isArray(item.tariffs) ? item.tariffs : [])
          .filter((tariff: Record<string, unknown>) => tariff?.status === 'PUBLISHED')
          .map((tariff: Record<string, unknown>) => tariffView(tariff)),
      } satisfies CityView;
      assertCityHomeTemplate(city);
      return city;
    });
  const globalPages = payload.globalPages
    .filter((item: Record<string, unknown>) => item?.status === 'PUBLISHED')
    .map((item: Record<string, any>) => normalizePage(item));
  const editorial = editorialCatalog(payload.editorial);
  const supportCities=cities.filter((city:CityView)=>city.pages.some(page=>page.type==='CITY_SUPPORT'));
  if(supportCities.length && supportCities.length!==cities.length)throw new Error('SUPPORT: страница должна существовать у каждого опубликованного города.');
  for(const city of supportCities)for(const page of city.pages.filter((p:PageView)=>p.type==='CITY_SUPPORT')){assertSupportPage(page.content);assertSupportMedia(page.content,payload.supportMedia);}
  if(supportCities.length && String(payload.site.corporatePhone??'').replace(/\D/g,'').length!==11)throw new Error('SUPPORT: не задан телефон для бизнеса.');
  const expectedRoutes = [...expectedReleaseOneRoutes(cities, globalPages), ...(editorial ? newsRoutes(editorial) : [])];
  const routes = normalizeRoutes(payload.routes, expectedRoutes);
  const redirects = normalizeRedirects(payload.redirects, routes);
  const seoByPath = normalizeSeoByPath(payload.seoByPath, routes);
  const sitemap = normalizeSitemap(payload.sitemap, routes, seoByPath);
  const connectionPhone = String(payload.site.connectionPhone || '').trim();
  const supportPhone = String(payload.site.supportPhone || '').trim();
  if (!connectionPhone || !supportPhone) throw new Error('API не вернул обязательные телефоны сайта');
  const generalHome = generalHomeCatalog(payload.generalHome);
  if (payload.site.mediaPlacements !== undefined) assertSiteMediaManifest(payload.site.mediaPlacements);
  const publicDisplay = publicDisplayForCatalog(payload.site, generalHome);
  return {
    ...(payload.tariffDetail ? { tariffDetail: tariffDetailContent(payload.tariffDetail) } : {}),
    ...(typeof payload.variableSources?.resolvedAt === 'string' ? { variableSources: payload.variableSources } : {}),
    site: {
      ...(payload.site.schema !== undefined ? { schema: parseSchemaSettings(payload.site.schema) } : {}),
      ...(payload.site.mediaPlacements ? { mediaPlacements: payload.site.mediaPlacements } : {}),
      name: String(payload.site.name || 'Дом.ру'),
      slug: String(payload.site.slug || publicSiteSlug),
      domain: typeof payload.site.domain === 'string' ? payload.site.domain : null,
      connectionPhone,
      supportPhone,
      corporatePhone: typeof payload.site.corporatePhone==='string'?payload.site.corporatePhone:null,
      ...(payload.site.cookieNotice ? { cookieNotice: payload.site.cookieNotice as CookieNotice } : {}),
      publicDisplay,
      connectionHours: publicDisplay.connectionHours,
      callbackWithinMinutes: publicDisplay.callbackWithinMinutes,
    },
    ...(generalHome ? { generalHome, homeHero: generalHome.blocks[0].data, homeHeroVersion: '2.0.0' as const } : payload.homeHero ? { homeHero: payload.homeHero, homeHeroVersion: normalizeHomeHeroVersion(payload.homeHeroVersion) } : {}),
    ...(editorial ? {editorial} : {}),
    ...(payload.metrika !== undefined ? { metrika: parseMetrikaConfig(payload.metrika) } : {}),
    ...(payload.supportMedia?{supportMedia:payload.supportMedia}:{}),
    globalPages,
    routes,
    cities,
    redirects,
    sitemap,
    seoByPath,
  };
}

export function seoMeta(catalog: SiteCatalog, path: string, fallback: { title: string; description: string }) {
  const meta = catalog.seoByPath?.[path];
  if (catalog.seoByPath && !meta) throw new Error(`SEO-снимок не содержит ${path}`);
  if (meta) return meta;
  const demo = catalog === demoCatalog ? demoTariffHeadings.get(path) : undefined;
  const title = demo?.title ?? fallback.title;
  return { ...fallback, title, h1: demo?.h1, indexState: 'INDEX' as const, ogTitle: title, ogDescription: fallback.description, ogImage: defaultSiteImagePath };
}

let catalogPromise: Promise<SiteCatalog> | undefined;

export function loadSiteData(): Promise<SiteCatalog> {
  catalogPromise ??= (async () => {
    if (process.env.SITE_DATA_SNAPSHOT_FILE) {
      const snapshot = JSON.parse(await readFile(process.env.SITE_DATA_SNAPSHOT_FILE, 'utf8'));
      if (snapshot.publicationId !== process.env.SITE_DATA_PUBLICATION_ID || snapshot.siteSlug !== publicSiteSlug
        || createHash('sha256').update(JSON.stringify(snapshot.catalog)).digest('hex') !== snapshot.catalogDigest) {
        throw new Error('Exact publication snapshot integrity mismatch');
      }
      return normalizedCatalog(snapshot.catalog);
    }
    const apiUrl = import.meta.env.SITE_DATA_API_URL
      || import.meta.env.PUBLIC_API_URL
      || 'http://localhost:3000/api/v1';
    const publicationMode = process.env.SITE_DATA_PUBLICATION_MODE === 'processing';
    const publicationToken = process.env.SITE_DATA_API_TOKEN;
    const catalogPath = publicationMode
      ? `/internal/site-publications/${publicSiteSlug}/catalog`
      : `/public/sites/${publicSiteSlug}/cities`;
    try {
      if (publicationMode && !publicationToken) throw new Error('SITE_DATA_API_TOKEN is required for processing publication mode');
      const response = await fetch(`${apiUrl}${catalogPath}`, {
        signal: AbortSignal.timeout(5000),
        ...(publicationToken ? { headers: { 'x-admin-token': publicationToken } } : {}),
      });
      if (!response.ok) throw new Error(`API responded ${response.status}`);
      return normalizedCatalog(await response.json());
    } catch (error) {
      if (process.env.ALLOW_DEMO_DATA === 'true') {
        console.warn(`[site] ALLOW_DEMO_DATA=true: используются демонстрационные данные вместо ${apiUrl}. Причина: ${(error as Error).message}`);
        return demoCatalog;
      }
      throw new Error(
        `Не удалось получить каталог опубликованных городов из ${apiUrl}: ${(error as Error).message}. Поднимите API перед сборкой либо явно установите ALLOW_DEMO_DATA=true для демонстрационной сборки.`,
      );
    }
  })();
  return catalogPromise;
}

export function pageMeta(fallbackTitle: string, fallbackDescription: string) {
  return {
    title: fallbackTitle,
    description: fallbackDescription,
  };
}
