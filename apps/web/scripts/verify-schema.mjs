import { parseFragment } from 'parse5';
import { getAttribute, textContent } from './verify-page-content.mjs';

const attr = (node, name) => node && getAttribute(node, name);
const has = (node, name) => attr(node, name) !== undefined;
const cls = (node, name) => attr(node, 'class')?.split(/\s+/).includes(name);
const text = node => node ? textContent(node) : '';
const value = str => String(str ?? '').replace(/\s+/gu, ' ').trim();

function elements(root, result = []) {
  for (const child of root?.childNodes ?? []) {
    if (!child.tagName) continue;
    result.push(child);
    elements(child, result);
  }
  return result;
}
const forbidden = new Set([
  'ProfessionalService', 'HowTo', 'QAPage', 'Review', 'AggregateRating', 'WebApplication',
  'OfferCatalog', 'LocalBusiness', 'UnitPriceSpecification',
]);
const collections = new Set(['CITIES', 'CITY_HOME', 'EQUIPMENT_ROUTER', 'EQUIPMENT_TV_BOX', 'NEWS_CATEGORY', 'NEWS_LIST']);
const newsTypes = new Set(['NewsArticle', 'Article']);

function inspectNodes(graph, origin, fail) {
  const ids = new Map(), references = new Set(), nodes = [];
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    const type = node['@type'], id = node['@id'];
    if (type) {
      if (typeof type !== 'string' || forbidden.has(type) || /Action$/.test(type)) fail('запрещённый тип ' + type);
      nodes.push(node);
    }
    for (const key of ['priceValidUntil', 'seller', 'dateModified', 'potentialAction', 'review', 'aggregateRating']) {
      if (Object.hasOwn(node, key)) fail('запрещённое поле ' + key);
    }
    if (id) {
      if (URL.parse(id)?.origin !== origin) fail('неверный домен @id ' + id);
      if (!type) references.add(id);
      else {
        if (ids.has(id)) fail('повтор @id ' + id);
        ids.set(id, node);
      }
    }
    for (const child of Object.values(node)) visit(child);
  }
  for (const node of graph) {
    if (!node?.['@type'] || !node['@id']) fail('у узла графа отсутствует тип или @id');
    visit(node);
  }
  for (const id of references) if (!ids.has(id)) fail('ссылка на отсутствующий узел ' + id);
  return { ids, ofType: type => nodes.filter(node => node['@type'] === type) };
}

function checkProduct(product, card, context, equipment = false) {
  const { fail, schemaIndex, origin, area, url, kind } = context;
  const { sku, offers, image, name } = product;
  const id = product['@id'];
  if (typeof sku !== 'string' || !/^[1-9]\d+$/.test(sku) || !Number.isSafeInteger(Number(sku))
    || (equipment ? +sku < 10001 || +sku > 99999 : +sku < 100001)) fail('неверный SKU ' + sku);
  if (!name || URL.parse(image)?.origin !== origin || !id?.startsWith(product.url + '#product')) fail('товар без имени, изображения или @id');
  const same = (key, fingerprint) => {
    if (schemaIndex.has(key) && schemaIndex.get(key) !== fingerprint) fail('расхождение карточки и каталога или повтор SKU ' + sku);
    schemaIndex.set(key, fingerprint);
  };
  same('sku:' + sku, id);
  same('product:' + id, JSON.stringify([sku, name, image, product.additionalProperty, offers]));
  if (offers && (offers['@type'] !== 'Offer' || offers.url !== product.url || offers.priceCurrency !== 'RUB'
    || !Number.isFinite(offers.price) || offers.price <= 0 || offers.availability !== 'https://schema.org/InStock'
    || offers['@id'] !== id?.replace('#product', '#offer'))) fail('неверное предложение ' + sku);
  const fields = elements(card);
  const find = name => fields.find(node => cls(node, name));
  if (equipment) {
    const price = find('movix-price') ?? elements(find('router-card-pricing')).find(node => node.tagName === 'strong');
    const exact = text(price).match(/^([1-9]\d{0,2}(?: \d{3})+|[1-9]\d*)(?:[.,](\d{1,2}))?\s*(?:₽|руб\.?|рубль|рубля|рублей|р\.|RUB)$/iu);
    const amount = exact ? Number(exact[1].replaceAll(' ', '') + '.' + (exact[2] ?? '0')) : undefined;
    if (product.url !== url || offers?.price !== amount || !product.description
      || text(fields.find(node => node.tagName === 'h3')) !== value(name)
      || !fields.some(node => node.tagName === 'img' && URL.parse(attr(node, 'src'), origin)?.href === image)) {
      fail('оборудование отличается от видимой карточки ' + sku);
    }
    return;
  }
  const detail = kind === 'CITY_TARIFF_DETAIL';
  const target = detail ? url : URL.parse(attr(find('collection-details'), 'href'), origin)?.href;
  const label = detail ? elements(find('tariff-breadcrumbs')).find(node => attr(node, 'aria-current') === 'page')
    : fields.find(node => node.tagName === 'h3');
  if (product.url !== target || id !== target + '#product' || attr(card, 'data-tariff-sku') !== sku
      || value(name) !== text(label) || product.brand?.['@id'] !== origin + '/#brand' || !product.category
      || !offers || offers.price !== Number(attr(card, 'data-base-price')) || !offers.description?.includes('месяц')
      || !area || offers.areaServed?.['@id'] !== area['@id']) fail('тариф, цена или география отличаются от HTML ' + sku);
  // The actual displayed amount is checked separately from the immutable base price.
  const regular = detail && fields.find(node => cls(node, 'tariff-payment-note') && text(node).startsWith('Без акции'));
  const labelPrice = detail ? text(regular || elements(find('tariff-charge-list')).find(node => node.tagName === 'dd'))
    : text(elements(find('collection-price')).find(node => node.tagName === 'strong'));
  const visible = labelPrice.replace(/\s/g, '').match(/(\d+(?:[,.]\d+)?)₽/u)?.[1];
  if (!visible || Number(visible.replace(',', '.')) !== Number(attr(card, 'data-visible-price') ?? offers?.price)) fail('видимая цена не совпадает с тарифом ' + sku);
  const facts = product.additionalProperty ?? [];
  const metrics = text(find(detail ? 'tariff-facts' : 'collection-metrics')).replace(/\s/g, '');
  const speed = metrics.match(/(\d+)Мбит\/с/u)?.[1];
  const channels = metrics.match(/(\d+)(?:теле)?канал/u)?.[1];
  if (facts.length !== Number(!!speed) + Number(!!channels)
    || (speed && !facts.some(item => item.maxValue === +speed && item.unitText === 'Мбит/с'))
    || (channels && !facts.some(item => item.name === 'Телеканалы' && item.value === +channels))) {
    fail('характеристики расходятся с HTML ' + sku);
  }
}

function checkEditorial({ page, all, graph, kind, url, origin, items, fail }) {
  if (kind === 'FAQ') {
    const details = all.filter(node => cls(node, 'faq-question'));
    const questions = page.mainEntity;
    if (!details.length || questions?.length !== details.length) fail('не совпадает состав FAQ');
    details.forEach((detail, i) => {
      const row = questions?.[i], fields = elements(detail);
      if (row?.['@type'] !== 'Question' || row['@id'] !== url + '#' + attr(detail, 'id')
        || value(row.name) !== text(fields.find(node => node.tagName === 'summary'))
        || row.acceptedAnswer?.['@type'] !== 'Answer' || !row.acceptedAnswer.text
        || text(parseFragment(row.acceptedAnswer.text)) !== text(fields.find(node => cls(node, 'faq-answer')))) fail('FAQ отличается от HTML, вопрос ' + (i + 1));
    });
  }
  if (kind === 'NEWS_CATEGORY' || kind === 'NEWS_LIST') {
    const cards = all.filter(node => cls(node, 'news-card'));
    if (items.length !== cards.length || cards.some((card, i) => items[i]?.url !== origin + attr(card, 'href')
      || value(items[i]?.name) !== text(elements(card).find(node => cls(node, 'news-card-title'))))) fail('состав новостей не совпадает с HTML');
  }
  const articles = graph.filter(node => newsTypes.has(node['@type']));
  if (kind !== 'NEWS_ARTICLE') {
    if (articles.length) fail('статья вне страницы новости');
    return;
  }
  const article = articles[0];
  const header = elements(all.find(node => cls(node, 'news-article-header')));
  const byline = all.find(node => cls(node, 'news-attribution'));
  const cover = header.find(node => cls(node, 'news-article-cover'));
  if (articles.length !== 1 || article?.publisher?.['@id'] !== origin + '/#publisher'
    || article.mainEntityOfPage?.['@id'] !== page['@id'] || page.mainEntity?.['@id'] !== article['@id']
    || value(article.headline) !== text(header.find(node => node.tagName === 'h1'))
    || !article.datePublished || article.datePublished !== attr(header.find(node => node.tagName === 'time'), 'datetime')
    || !article.description || value(article.articleSection) !== text(header.find(node => cls(node, 'news-category-chip')))
    || Boolean(cover) !== Boolean(article.image) || (cover && !(article.image?.width > 0 && article.image?.height > 0 && URL.parse(article.image.url)?.origin === origin))
    || (article.author && !text(byline).includes(value(article.author.name)))
    || (article.isBasedOn && !elements(byline).some(node => attr(node, 'href') === article.isBasedOn))) fail('данные новости отличаются от публикации');
}

function inspect({ document, route, origin, errors, htmlRoutes, schemaIndex = new Map() }) {
  const fail = message => errors.push(route + ' — Schema.org, ' + message);
  const all = elements(document), body = all.find(node => node.tagName === 'body');
  const scripts = all.filter(node => node.tagName === 'script' && attr(node, 'type')?.toLowerCase() === 'application/ld+json');
  const metas = all.filter(node => node.tagName === 'meta');
  if (route === '/404' || metas.some(node => attr(node, 'name')?.toLowerCase() === 'robots' && /\bnoindex\b/i.test(attr(node, 'content')))) {
    if (scripts.length) fail('JSON-LD на неиндексируемой странице');
    return;
  }
  if (scripts.length !== 1 || scripts[0].parentNode?.tagName !== 'head') return fail('ожидается один JSON-LD в head');
  if (metas.some(node => attr(node, 'property') === 'article:modified_time')) fail('дата технической правки новости');
  const data = JSON.parse(scripts[0].childNodes.map(node => node.value).join(''));
  const graph = data['@graph'];
  if (data['@context'] !== 'https://schema.org' || !Array.isArray(graph) || !graph.length) return fail('нет единого @graph');
  const { ids, ofType } = inspectNodes(graph, origin, fail);
  const kind = attr(body, 'data-page-kind');
  const root = origin + '/', url = origin + route;
  const type = route === '/faq' ? 'FAQPage' : collections.has(kind) ? 'CollectionPage' : 'WebPage';
  const pages = graph.filter(node => ['WebPage', 'CollectionPage', 'FAQPage'].includes(node['@type']));
  const page = pages[0];
  if (pages.length !== 1 || page?.url !== url || page['@type'] !== type || !page.name || !page.description
    || (route !== '/faq' && ofType('Question').length)) return fail('неверный тип, URL или метаданные страницы');
  const website = ids.get(root + '#website'), owner = ids.get(root + '#publisher'), provider = ids.get(root + '#provider');
  if (ofType('WebSite').length !== 1 || website?.['@type'] !== 'WebSite' || website.url !== root || !website.name
    || website.publisher?.['@id'] !== root + '#publisher' || page.publisher?.['@id'] !== root + '#publisher'
    || page.isPartOf?.['@id'] !== root + '#website' || owner?.['@type'] !== 'Organization'
    || provider?.['@type'] !== 'Organization' || !owner.name || !provider.name || owner.name === provider.name
    || ids.get(root + '#brand')?.['@type'] !== 'Brand' || provider.brand?.['@id'] !== root + '#brand') fail('неверно связаны сайт, издатель, бренд и провайдер');
  const checkLink = href => {
    const link = URL.parse(href);
    if (!link || link.origin !== origin || link.search || link.hash || (htmlRoutes && !htmlRoutes.has(link.pathname))) fail('ссылка вне маршрутов ' + href);
  };
  const trails = ofType('BreadcrumbList');
  if (route === '/') {
    if (trails.length || ofType('Service').length !== 3 || !owner?.legalName || !owner?.taxID || !owner?.email) fail('неполный граф главной');
  } else {
    const steps = trails[0]?.itemListElement ?? [];
    const cityChild = ['CITY_SUPPORT', 'CITY_ADDRESS_CHECK', 'CITY_TARIFF_DETAIL'].includes(kind);
    const newsChild = ['NEWS_CATEGORY', 'NEWS_ARTICLE'].includes(kind);
    if (trails.length !== 1 || page.breadcrumb?.['@id'] !== trails[0]['@id'] || steps.length !== (cityChild || newsChild ? 3 : 2)
      || steps[0]?.item !== root || steps.at(-1)?.item !== url
      || (cityChild && steps[1].item !== root + route.split('/')[1]) || (newsChild && steps[1].item !== origin + '/news')) fail('неверная иерархия BreadcrumbList');
    steps.forEach((step, i) => {
      if (step.position !== i + 1 || !step.name || step['@type'] !== 'ListItem') fail('неверная позиция в BreadcrumbList');
      checkLink(step.item);
    });
  }
  const area = ids.get(page.spatialCoverage?.['@id']);
  if (kind?.startsWith('CITY_') && (!area || area.name !== attr(body, 'data-city-name')
    || area.containedInPlace?.name !== attr(body, 'data-region-name') || area.url !== root + route.split('/')[1])) fail('неверный населённый пункт или регион');
  if (['CITY_SUPPORT', 'ACCOUNT', 'OFFICIAL_SITE'].includes(kind) && page.about?.['@id'] !== root + '#provider') fail('не указан оператор');
  if (kind === 'CITY_ADDRESS_CHECK' && (ofType('Service').length !== 1 || !ofType('Service')[0].isAccessibleForFree)) fail('нет бесплатной проверки адреса');
  const lists = ofType('ItemList'), items = lists[0]?.itemListElement ?? [];
  if (lists.length && (lists.length !== 1 || items.length === 0 || items.length !== lists[0].numberOfItems
    || (page.mainEntity?.['@id'] !== lists[0]['@id'] && page.mentions?.['@id'] !== lists[0]['@id']))) fail('неверный состав ItemList');
  const links = new Set();
  items.forEach((row, i) => {
    const target = row.item?.url ?? row.url;
    if (row.position !== i + 1 || row['@type'] !== 'ListItem' || !(row.item?.name || row.name)) fail('неверная позиция списка');
    const key = row.item?.['@id'] ?? target;
    if (links.has(key)) fail('повтор в списке ' + key);
    links.add(key);
    checkLink(target);
  });
  const context = { page, all, graph, kind, url, origin, items, fail, area, schemaIndex };
  const products = ofType('Product');
  let expected = 0;
  if (kind === 'CITIES') {
    const cities = all.filter(node => has(node, 'data-directory-city'));
    if (items.length !== cities.length || cities.some((node, i) => items[i]?.item?.url !== origin + attr(elements(node)[0], 'href')
      || items[i]?.item?.name !== attr(node, 'data-city-name') || !items[i]?.item?.containedInPlace?.name)) fail('состав справочника отличается от HTML');
  }
  if (['EQUIPMENT_TV_BOX', 'EQUIPMENT_ROUTER'].includes(kind)) {
    const cards = all.filter(node => cls(node, 'router-card') || cls(node, 'movix-model'));
    expected = cards.length;
    if (!expected || items.length !== expected) fail('неверный список оборудования');
    cards.forEach((card, i) => checkProduct(items[i].item, card, context, true));
  }
  if (['CITY_HOME', 'CITY_TARIFF_DETAIL', 'CITY_ADDRESS_CHECK'].includes(kind)) {
    const cards = all.filter(node => has(node, 'data-collection-card'));
    if (cards.length !== items.length || (kind === 'CITY_ADDRESS_CHECK' && items.length > 3)) fail('не совпадает состав тарифов');
    cards.forEach((card, i) => {
      if (kind === 'CITY_HOME' && has(card, 'data-tariff-sku')) {
        expected++;
        checkProduct(items[i].item, card, context);
      } else {
        const fields = elements(card);
        if (items[i]?.url !== origin + attr(fields.find(node => cls(node, 'collection-details')), 'href')
          || value(items[i]?.name) !== text(fields.find(node => node.tagName === 'h3'))) fail('неверная ссылка на тариф');
      }
    });
    const detail = all.find(node => has(node, 'data-tariff-detail'));
    if (kind === 'CITY_TARIFF_DETAIL' && has(detail, 'data-tariff-sku')) {
      expected = 1;
      if (page.mainEntity?.['@id'] !== url + '#product') fail('нет главного Product');
      checkProduct(products[0], detail, context);
    }
  }
  if (products.length !== expected || ofType('Offer').length !== products.filter(p => p.offers).length) fail('лишние или пропущенные предложения');
  checkEditorial(context);
}

export function verifySchema(options) {
  try {
    inspect(options);
  } catch (error) {
    options.errors.push(options.route + ' — ошибка JSON-LD, ' + error.message);
  }
}
