import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'parse5';
import { renderTariffCollection } from '../apps/api/src/tariff-collection-model.ts';
import { tariffView } from '../apps/api/src/tariff-view.ts';
import { schemaSettingsDefaults } from '../apps/api/src/site-schema-settings.ts';
import { siteSchema } from '../apps/web/src/lib/site-schema.ts';
import { newsStructuredData } from '../apps/web/src/lib/news-seo.ts';
import { verifySchema } from '../apps/web/scripts/verify-schema.mjs';

const origin = 'https://partner.example';
const site = {
  schema: schemaSettingsDefaults(), connectionPhone: '88000001001', supportPhone: '88000001002',
  publicDisplay: { connectionHours: 'Ежедневно', supportHours: 'Круглосуточно' }, corporatePhone: '88000001003',
};
const internet = { sku: 100001, slug: 'net', name: 'Интернет', speed: 500, serviceType: 'INTERNET', availability: true, standardPrice: 900, promoPrice: 450 };
const tv = { ...internet, sku: 100002, slug: 'tv', name: 'Пакет', serviceType: 'INTERNET_TV', promoPrice: null, standardPrice: 1100, attributes: { is_sticky: true, tv_channels_total: 190, tv_channels_hd: 60, opisanie_tarifa: 'Описание тарифа' } };
const city = { slug: 'kazan', region: { name: 'Татарстан', slug: 'tat' }, name: 'Казань', pages: [], tariffs: [tariffView(internet), tariffView(tv)] };
const kindPath = { HOME: '/', CITY_HOME: '/kazan', CITY_TARIFF_DETAIL: '/kazan/tv', CITY_ADDRESS_CHECK: '/kazan/check', CITY_SUPPORT: '/kazan/support' };

function context(kind, options = {}) {
  const path = kindPath[kind] ?? '/' + kind.toLowerCase();
  return {
    canonical: new URL(path, origin), title: 'SEO Title', description: 'Описание',
    route: { id: kind, kind: kindPath[kind] ? kind : 'GLOBAL_PAGE', path, tariffSlug: kind === 'CITY_TARIFF_DETAIL' ? 'tv' : undefined },
    catalog: { site, cities: [city], globalPages: [] }, city: kind.startsWith('CITY_') ? city : undefined,
    asset: path => '/version' + path, ...options,
  };
}
const nodes = ctx => siteSchema(ctx)['@graph'];
const find = (graph, type) => graph.find(node => node['@type'] === type);
const list = graph => find(graph, 'ItemList')?.itemListElement ?? [];
const check = (ctx, data, body, schemaIndex = new Map(), head = '') => {
  const errors = [];
  const document = parse('<html><head>' + head + '<script type="application/ld+json">' + JSON.stringify(data)
    + '</script></head><body data-page-kind="' + ctx.route.id + '" data-city-name="Казань" data-region-name="Татарстан">' + body + '</body></html>');
  verifySchema({ document, route: ctx.route.path, origin, errors, schemaIndex });
  return errors;
};
const render = (tariffs = city.tariffs) => renderTariffCollection({}, tariffs, { interactive: true, citySlug: city.slug, cityName: city.name });

test('HOME separates publisher, brand and network provider, resolves the build host and only published media', () => {
  const ctx = context('HOME'), data = siteSchema(ctx), graph = data['@graph'];
  assert.deepEqual(check(ctx, data, ''), []);
  const [owner, operator] = graph.filter(n => n['@type'] === 'Organization');
  assert.equal(owner.email, 'info@partner.example');
  assert.equal(find(graph, 'WebSite').alternateName, 'partner.example');
  assert.equal(owner.contactPoint[0].contactType, 'sales');
  assert.deepEqual(operator.contactPoint.map(c => c.contactType), ['technical support']);
  const support = nodes(context('CITY_SUPPORT')).find(n => n['@id'] === origin + '/#provider');
  assert.deepEqual(support.contactPoint.map(c => c.contactType), ['technical support', 'customer service']);
  assert.equal(operator.contactPoint[0].description, 'Круглосуточно');
  assert.equal(graph.filter(n => n['@type'] === 'Service' && n.provider['@id'] === operator['@id']).length, 3);
  assert.equal(find(graph, 'Offer'), undefined);
  const updated = nodes(context('HOME', { catalog: { ...ctx.catalog, site: { ...site,
    mediaPlacements: { 'schema.providerLogo': { variants: [{ src: '/operator.png' }] } },
    schema: { ...site.schema, siteName: 'Новый сайт', providerSameAs: ['https://social.example/brand'] } } } }));
  assert.equal(find(updated, 'WebSite').name, 'Новый сайт');
  assert.equal(find(updated, 'Organization').logo, undefined);
  assert.equal(updated.find(n => n.sameAs).logo, origin + '/version/operator.png');
});

test('same tariff in city and detail, sticky before low price, no HD and no installment or promo in price', () => {
  const grid = nodes(context('CITY_HOME')), detail = nodes(context('CITY_TARIFF_DETAIL'));
  const [first, second] = list(grid).map(row => row.item);
  assert.deepEqual([first.sku, second.sku], ['100002', '100001']);
  assert.equal(first.name, tv.name);
  assert.equal(first.description, undefined);
  assert.equal(first.additionalProperty.length, 2);
  assert.equal(second.additionalProperty.length, 1);
  assert.equal(second.offers.price, 900);
  assert.equal(first.image, origin + '/version/images/tariff-provider.png');
  assert.deepEqual(find(detail, 'Product'), { ...first, description: 'Описание тарифа' });
  assert.equal(first.offers.areaServed['@id'], origin + '/kazan#place');
  assert.equal(find(grid, 'Place').containedInPlace.name, city.region.name);
  const other = { ...city, tariffs: [tariffView({ ...internet, standardPrice: 1200, promoPrice: null })] };
  const changed = nodes(context('CITY_HOME', { city: other }));
  assert.equal(list(changed)[0].item.offers.price, 1200);
  assert.equal(list(changed)[0].item.sku, second.sku);
  assert.equal(changed.filter(n => n['@type'] === 'Service').length, 1);
  assert.match(render(other.tariffs), /data-base-price="1200"/);
});

test('legacy CODE, missing price, invalid SKU and stale input have different outcomes', () => {
  const legacy = { ...city, tariffs: [tariffView({ ...internet, sku: undefined })] };
  const ctx = context('CITY_HOME', { city: legacy, catalog: { site: {}, globalPages: [] } });
  assert.equal(list(nodes(ctx))[0].url, origin + '/kazan/net');
  assert.deepEqual(check(ctx, siteSchema(ctx), render(legacy.tariffs)), []);
  assert.throws(() => nodes(context('CITY_HOME', { city: legacy })), /SKU/);
  assert.throws(() => tariffView({ ...internet, sku: 100000 }), /артикул/);
  const noPrice = tariffView({ ...internet, standardPrice: null, promoPrice: null });
  assert.throws(() => nodes(context('CITY_HOME', { city: { ...city, tariffs: [noPrice] } })), /абонплата/);
});

test('support, informational pages, address selection and related links never manufacture extra offers', () => {
  for (const kind of ['CITY_SUPPORT', 'OFFICIAL_SITE', 'ACCOUNT']) {
    const graph = nodes(context(kind));
    assert.equal(graph[0].about['@id'], origin + '/#provider');
    assert.equal(find(graph, 'Product'), undefined);
  }
  const many = { ...city, tariffs: Array.from({ length: 8 }, (_, i) => tariffView({ ...tv, sku: 100002 + i, slug: i ? 'tv-' + i : 'tv' })) };
  const graph = nodes(context('CITY_ADDRESS_CHECK', { city: many }));
  assert.equal(find(graph, 'Service').isAccessibleForFree, true);
  assert.equal(list(graph).length, 3);
  assert.equal(list(nodes(context('CITY_HOME', { city: many }))).length, 8);
  const related = list(nodes(context('CITY_TARIFF_DETAIL', { city: many })));
  assert.equal(related.length, 3);
  assert.equal(graph[0].mentions['@id'], origin + '/kazan/check#items');
  assert.ok([...list(graph), ...related].every(row => row.url && !row.item && !row.offers));
  assert.equal(list(nodes(context('CITIES')))[0].item.url, origin + '/kazan');
});

test('same page and cross-page validation block wrong SKU, price, geography, types, identifiers, positions and HTML', () => {
  const ctx = context('CITY_HOME'), valid = siteSchema(ctx), html = render();
  assert.deepEqual(check(ctx, valid, html), []);
  for (const change of [
    (item) => { item.sku = '10001'; }, (item) => { item.offers.price = 1; },
    (item) => { item.offers.areaServed = { '@id': origin + '/other#place' }; },
    (item) => { item.image = ''; }, (item) => { item.additionalProperty.pop(); },
    (item) => { item.offers.seller = {}; }, (item) => { item['@type'] = 'Review'; },
    (item, graph) => graph.push(item), (item, graph) => list(graph).reverse(),
    (item, graph) => { find(graph, 'BreadcrumbList').itemListElement[0].position = 2; },
  ]) {
    const data = structuredClone(valid), graph = data['@graph'];
    change(list(graph)[0].item, graph);
    assert.ok(check(ctx, data, html).length > 0, String(change));
  }
  assert.match(check(ctx, valid, html.replace(/450\s*₽/, '451 ₽')).join(' '), /видимая цена/);
  const shared = new Map();
  assert.deepEqual(check(ctx, valid, html, shared), []);
  const altered = structuredClone(valid);
  list(altered['@graph'])[0].item.offers.price = 1200;
  assert.match(check(ctx, altered, html.replace('data-base-price="1100"', 'data-base-price="1200"'), shared).join(' '), /расхождение/);
  assert.ok(check(ctx, valid, html, shared, '<meta name="robots" content="noindex, follow">').length);
  assert.ok(check(ctx, valid, html, shared, '<script type="application/ld+json">{}</script>').length);
});

test('news pages preserve original dates, current list URL and avoid empty lists', () => {
  const path = '/news/page/2', editorial = { settings: { title: 'Новости' }, categories: [] };
  const payload = newsStructuredData({ kind: 'list', articles: [], editorial }, path, origin);
  assert.equal(find(payload['@graph'], 'ItemList'), undefined);
  assert.equal(find(payload['@graph'], 'BreadcrumbList').itemListElement.at(-1).item, origin + path);
  const article = { title: 'Статья', summary: 'Анонс', schemaType: 'NewsArticle', publishedDate: '2021-01-02', dateModified: '2026-01-02' };
  const data = newsStructuredData({ kind: 'article', article, editorial }, '/news/test', origin);
  const graph = nodes(context('NEWS_ARTICLE', { editorial: data, canonical: new URL('/news/test', origin), route: { path: '/news/test' } }));
  const news = find(graph, 'NewsArticle');
  assert.equal(news.publisher['@id'], origin + '/#publisher');
  assert.equal(news.dateModified, undefined);
  assert.equal(news.datePublished, article.publishedDate);
});
