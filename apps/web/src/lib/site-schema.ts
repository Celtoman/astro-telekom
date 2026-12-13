import type { CityView, PublicRouteView, SiteCatalog } from '../data/site';
import { type TariffView, selectRelatedTariffs } from '../data/tariff-view.ts';
import { selectAddressPopularTariffs } from '../../../api/src/address-tariff-selection.ts';
import { sortCollectionTariffs, tariffCollectionDefaults } from '../../../api/src/tariff-collection-model.ts';
import { readSchemaSettings } from '../../../api/src/site-schema-settings.ts';
import { selectDirectoryRegions } from './cities-directory.mjs';
import { equipmentProducts } from './schema-equipment.ts';

type Entity = Record<string, unknown>;
interface SchemaContext {
  catalog: SiteCatalog;
  route?: PublicRouteView;
  city?: CityView;
  title: string;
  description: string;
  canonical: URL;
  editorial?: Entity;
  asset: (path: string) => string;
}

const ref = (id: string) => ({ '@id': id });
const entity = (type: string, id: string, fields: Entity): Entity => ({ '@type': type, '@id': id, ...fields });
const tariffUrl = (origin: string, city: CityView, tariff: TariffView) => origin + '/' + city.slug + '/' + tariff.slug;

function place(origin: string, city: CityView) {
  const url = origin + '/' + city.slug;
  // Publication status is not a municipal classification. Never infer a city from PUBLISHED.
  return entity('Place', url + '#place', {
    name: city.name, url,
    containedInPlace: { '@type': 'AdministrativeArea', name: city.region.name },
  });
}

function tariffProduct(tariff: TariffView, city: CityView, origin: string, image: string, detail: boolean) {
  const url = tariffUrl(origin, city, tariff);
  const price = tariff.pricing.standardAmount ?? tariff.pricing.currentAmount;
  if (!tariff.sku || price == null || price <= 0 || !Number.isFinite(price)) {
    throw new Error(url + ' — для разметки тарифа нужны SKU и постоянная абонплата.');
  }
  const properties = [];
  if (tariff.speedMbps != null) properties.push({ '@type': 'PropertyValue', name: 'Скорость интернета', maxValue: tariff.speedMbps, unitText: 'Мбит/с' });
  if (tariff.tvChannelsTotal != null) properties.push({ '@type': 'PropertyValue', name: 'Телеканалы', value: tariff.tvChannelsTotal });
  return entity('Product', url + '#product', {
    name: tariff.name, sku: tariff.sku, url, image, category: tariff.service, brand: ref(origin + '/#brand'),
    ...(detail && tariff.description ? { description: tariff.description } : {}),
    ...(properties.length ? { additionalProperty: properties } : {}),
    offers: entity('Offer', url + '#offer', {
      url, price, priceCurrency: 'RUB', description: 'Абонентская плата за месяц',
      availability: 'https://schema.org/InStock', areaServed: ref(origin + '/' + city.slug + '#place'),
    }),
  });
}

function itemList(url: string, items: Entity[]) {
  return entity('ItemList', url + '#items', {
    numberOfItems: items.length,
    itemListElement: items.map((item, index) => ({ '@type': 'ListItem', position: index + 1, ...item })),
  });
}

function contacts(role: string, phone?: string | null, hours?: string, audience?: string) {
  if (!phone) return [];
  return [{
    '@type': 'ContactPoint', contactType: role, telephone: phone,
    ...(hours ? { description: hours } : {}), ...(audience ? { name: audience } : {}),
  }];
}

function identities({ catalog: { site }, canonical, asset, route }: SchemaContext) {
  const config = readSchemaSettings(site);
  const root = canonical.origin + '/';
  const full = canonical.pathname === '/';
  const owner = ref(root + '#publisher');
  const provider = ref(root + '#provider');
  const logo = site.mediaPlacements?.logo?.variants.at(-1)?.src;
  const providerLogo = site.mediaPlacements?.['schema.providerLogo']?.variants.at(-1)?.src;
  const image = (src: string) => new URL(asset(src), canonical).href;
  const help = [
    ...contacts('technical support', site.supportPhone, site.publicDisplay?.supportHours),
    ...(route?.kind === 'CITY_SUPPORT' ? contacts('customer service', site.corporatePhone, undefined, 'Корпоративные клиенты') : []),
  ];
  return [
    entity('WebSite', root + '#website', {
      url: root, name: config.siteName, inLanguage: 'ru-RU', publisher: owner,
      ...(full ? { alternateName: config.alternateName || canonical.hostname, description: config.description } : {}),
    }),
    entity('Organization', owner['@id'], {
      name: config.ownerName, url: root, ...(logo ? { logo: image(logo) } : {}),
      contactPoint: contacts('sales', site.connectionPhone, site.publicDisplay?.connectionHours ?? site.connectionHours),
      ...(full ? {
        legalName: config.ownerLegalName, taxID: config.ownerInn,
        identifier: { '@type': 'PropertyValue', propertyID: 'ОГРНИП', value: config.ownerOgrnip },
        email: config.ownerEmail || 'info@' + canonical.hostname,
      } : {}),
    }),
    entity('Organization', provider['@id'], {
      name: config.providerLegalName, url: config.providerUrl, brand: ref(root + '#brand'),
      ...(help.length ? { contactPoint: help } : {}),
      ...(providerLogo ? { logo: image(providerLogo) } : {}),
      ...(full && config.providerSameAs.length ? { sameAs: config.providerSameAs } : {}),
    }),
    entity('Brand', root + '#brand', { name: config.providerBrand }),
  ];
}

const pageNames: Record<string, string> = {
  CITY_SUPPORT: 'Техподдержка', CITY_ADDRESS_CHECK: 'Проверка подключения по адресу',
  CITIES: 'Города обслуживания', EQUIPMENT_ROUTER: 'Wi-Fi-роутеры', EQUIPMENT_TV_BOX: 'ТВ-приставки Movix',
  ACCOUNT: 'Личный кабинет', OFFICIAL_SITE: 'Официальный сайт', SPEED_TEST: 'Проверка скорости',
  PRIVACY: 'Политика конфиденциальности', COOKIE_POLICY: 'Политика обработки файлов cookie',
  PERSONAL_DATA_CONSENT: 'Согласие на обработку персональных данных',
};

export function siteSchema(context: SchemaContext) {
  const { catalog, route, city, title, description, canonical, editorial, asset } = context;
  const { origin, href: url } = canonical;
  if (!route || route.path !== canonical.pathname) throw new Error('В снимке отсутствует маршрут ' + url);
  const publisher = ref(origin + '/#publisher');
  const provider = ref(origin + '/#provider');
  const common = { isPartOf: ref(origin + '/#website'), publisher };
  const graph: Entity[] = [];
  const result = () => ({ '@context': 'https://schema.org', '@graph': [...graph, ...identities(context)] });

  if (editorial) {
    for (const node of editorial['@graph'] as Entity[]) {
      const type = String(node['@type']);
      if (['WebPage', 'CollectionPage', 'FAQPage'].includes(type)) graph.push({ description, ...node, ...common });
      else if (['Article', 'NewsArticle', 'BlogPosting'].includes(type)) graph.push({ ...node, publisher });
      else graph.push(node);
    }
    return result();
  }

  const global = catalog.globalPages.find(page => page.type === route.pageType);
  const collection = route.kind === 'CITY_HOME' || ['CITIES', 'EQUIPMENT_ROUTER', 'EQUIPMENT_TV_BOX'].includes(route.id);
  const page = entity(collection ? 'CollectionPage' : 'WebPage', url + '#webpage', {
    url, name: title, description, inLanguage: 'ru-RU', ...common,
  });
  graph.push(page);
  const image = (path: string) => new URL(asset(path), canonical).href;
  const addList = (items: Entity[], primary = true) => {
    if (!items.length) return;
    graph.push(itemList(url, items));
    page[primary ? 'mainEntity' : 'mentions'] = ref(url + '#items');
  };

  const tariff = city?.tariffs.find(item => item.slug === route.tariffSlug);
  if (route.kind !== 'HOME') {
    const trail = [{ name: 'Главная', item: origin + '/' }];
    if (city && route.kind !== 'CITY_HOME') trail.push({ name: city.name, item: origin + '/' + city.slug });
    const name = route.kind === 'CITY_HOME' ? city?.name : tariff?.name || pageNames[route.id] || global?.title;
    trail.push({ name: name || title, item: url });
    graph.push(entity('BreadcrumbList', url + '#breadcrumbs', {
      itemListElement: trail.map((step, index) => ({ '@type': 'ListItem', position: index + 1, ...step })),
    }));
    page.breadcrumb = ref(url + '#breadcrumbs');
  }

  const area = city ? ref(origin + '/' + city.slug + '#place') : undefined;
  if (city) {
    graph.push(place(origin, city));
    page.spatialCoverage = area;
  }
  if (route.kind === 'HOME' || route.kind === 'CITY_HOME') {
    const services = [['internet', 'Домашний интернет'], ['tv', 'Телевидение'], ['internet-tv', 'Домашний интернет и телевидение']];
    const hasTv = !city || city.tariffs.some(t => t.availability && t.serviceType === 'INTERNET_TV');
    page.about = services.filter(([key]) => hasTv || key === 'internet').map(([key, name]) => {
      const id = url + '#service-' + key;
      graph.push(entity('Service', id, { name, provider, ...(area ? { areaServed: area } : {}) }));
      return ref(id);
    });
  }
  if (route.kind === 'CITY_SUPPORT' || ['ACCOUNT', 'OFFICIAL_SITE'].includes(route.id)) page.about = provider;
  if (route.id === 'CITIES') {
    const cities: CityView[] = selectDirectoryRegions(catalog.cities).flatMap(group => group.cities);
    addList(cities.map(city => ({ item: place(origin, city) })));
  }
  if (route.id === 'EQUIPMENT_ROUTER' || route.id === 'EQUIPMENT_TV_BOX') {
    addList(equipmentProducts(route.id, global?.content, url, image).map(item => ({ item })));
  }
  if (city) {
    const link = (t: TariffView) => ({ name: t.name, url: tariffUrl(origin, city, t) });
    const picture = image(catalog.site.mediaPlacements?.['schema.tariffImage']?.variants.at(-1)?.src ?? '/images/tariff-provider.png');
    // CODE can rebuild an immutable pre-migration snapshot. Never mint synthetic SKU in Astro.
    const legacy = !catalog.site.schema && !city.tariffs.some(t => t.sku);
    if (route.kind === 'CITY_HOME') {
      const grid = city.pages.find(page => page.type === 'HOME')?.blocks?.find(b => b.blockType === 'tariff_grid');
      const sort = String(grid?.data.sort ?? tariffCollectionDefaults().sort);
      const tariffs = sortCollectionTariffs(city.tariffs.filter(t => t.availability), sort);
      addList(tariffs.map(t => legacy ? link(t) : { item: tariffProduct(t, city, origin, picture, false) }));
    } else if (route.kind === 'CITY_TARIFF_DETAIL') {
      if (!tariff) throw new Error('В снимке отсутствует тариф ' + url);
      if (!legacy) {
        graph.push(tariffProduct(tariff, city, origin, picture, true));
        page.mainEntity = ref(url + '#product');
      }
      addList(selectRelatedTariffs(tariff, city.tariffs).map(link), false);
    } else if (route.kind === 'CITY_ADDRESS_CHECK') {
      graph.push(entity('Service', url + '#check', {
        name: 'Проверка возможности подключения по адресу', provider: publisher, isAccessibleForFree: true, areaServed: area,
      }));
      page.mainEntity = ref(url + '#check');
      addList(selectAddressPopularTariffs(city.tariffs).map(link), false);
    }
  }
  return result();
}
