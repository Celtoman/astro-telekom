import { movixCatalogV1, movixComparisonGroups } from '../../../api/src/movix-catalog-v1.ts';
import { movixModelKeys, type MovixModelKey, type MovixPageContent } from '../../../api/src/movix-page-model.ts';
import { homeHtml, renderImageSources, renderHomeFaq } from './general-home-render.ts';

export const movixAssetsV1 = '/images/movix/v1';
const featureAssets = { voice: 'voice', android: 'android', parental: 'parental', ultraHd: 'ultra-hd', bluetooth: 'bluetooth' } as const;
const cinemaAssets = ['ivi', 'kinopoisk', 'okko', 'start', 'premier', 'amediateka', 'viju', 'dorama'];
const categoryAssets = ['main', 'sports', 'movies', 'kids', 'knowledge', 'music'];
const channels = [
  ['first', 'Первый канал HD', 'pervyj-kanal-hd'],
  ['match', 'Матч ТВ', 'match-tv'],
  ['carousel', 'Карусель', 'karusel-detsko-yunosheskij-telekanal-karusel'],
  ['russia-1', 'Россия 1', 'rossiya-1'],
  ['ntv', 'НТВ', 'ntv-telekompaniya-ntv'],
  ['sts', 'СТС', 'sts'],
  ['tnt', 'ТНТ', 'tnt'],
  ['friday', 'Пятница', 'pyatnica'],
  ['mosfilm', 'Мосфильм. Золотая коллекция HD', 'mosfilm-zolotaya-kollekciya-hd'],
  ['domashniy', 'Домашний', 'domashnij'],
  ['ren', 'РЕН ТВ', 'ren-tv'],
  ['fifth', 'Пятый канал', 'pyatyj-kanal-peterburg-5-kanal'],
  ['tv-3', 'ТВ-3', 'tv-3'],
  ['russia-24', 'Россия 24', 'rossiya-24'],
  ['russia-k', 'Россия К', 'rossiya-kultura'],
] as const;

interface Options { asset: (path: string) => string; interactive?: boolean; phoneLinks?: string[] }
const e = homeHtml;
const assetPath = (name: string) => `${movixAssetsV1}/${name}.webp`;
const asset = (o: Options, name: string) => e(o.asset(assetPath(name)));
// These illustrations use layout dimensions smaller than their source canvas.
const sourceWidths: Record<string, number> = { 'about-devices': 1277, 'about-films': 1280, 'ultra-hd': 1280 };
function image(o: Options, name: string, alt: string, width: number, height: number, eager = false) {
  const sizes = eager ? '(max-width: 1100px) calc(100vw - 32px), min(49vw, 700px)' : 'auto, (max-width: 620px) 100vw, 50vw';
  const sources = renderImageSources(assetPath(name), sizes, o.asset, sourceWidths[name] ?? width);
  return `<img src="${asset(o, name)}"${sources} alt="${e(alt)}" width="${width}" height="${height}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">`;
}
function actionLink(o: Options, id: string, label: string, primary = false) {
  return `<a class="${primary ? 'movix-primary' : 'movix-link'}" ${o.interactive === false ? 'aria-disabled="true"' : `href="#${id}"`}>${e(label)}${primary ? '' : icon(o, 'arrow', 16)}</a>`;
}
function icon(o: Options, name: string, size: number) {
  return `<img class="movix-icon" src="${e(o.asset(`${movixAssetsV1}/icon-${name}.svg`))}" alt="" width="${size}" height="${size}">`;
}
function orderButton(c: MovixPageContent, key: MovixModelKey, o: Options) {
  const model = movixCatalogV1[key];
  return `<button type="button" class="movix-primary" aria-label="${e(`${c.catalog.order} ${model.name}`)}" data-callback-trigger data-movix-order data-callback-movix-key="${key}" data-callback-movix-name="${e(model.name)}" data-callback-movix-price="${e(c.offers[key].price)}" data-callback-movix-intro="${e(c.order.intro)}" data-callback-movix-confirmation="${e(c.order.confirmation)}" ${o.interactive === false ? 'disabled' : ''}>${e(c.catalog.order)}</button>`;
}

export function renderMovixIntro(c: MovixPageContent, o: Options) {
  const hero = c.hero;
  const pills = [['models', hero.models], ['resolution', hero.resolution], ['warranty', hero.warranty]];
  return `<section class="movix-hero" aria-labelledby="movix-title"><div class="movix-hero-copy">
    <div class="movix-hero-heading"><p class="movix-eyebrow">${e(hero.eyebrow)}</p><h1 id="movix-title">${e(hero.h1)}</h1></div><p>${e(hero.intro)}</p>
    <ul class="movix-pills">${pills.map(([name, text]) => `<li>${icon(o, name, 20)}${e(text)}</li>`).join('')}</ul>
    <div class="movix-hero-actions">${actionLink(o, 'movix-models', hero.choose, true)}${actionLink(o, 'movix-comparison', c.catalog.compare)}</div>
  </div>${image(o, 'hero', 'Телевизор, приставка и пульт Movix', 700, 444, true)}</section>
  <section id="movix-models" tabindex="-1" aria-labelledby="movix-models-title" class="movix-models">
    <div class="movix-heading"><h2 id="movix-models-title">${e(c.catalog.title)}</h2><p>${e(c.catalog.intro)}</p>${actionLink(o, 'movix-comparison', c.catalog.compare)}</div>
    <p class="movix-rail-hint">${e(c.catalog.hint)} <span aria-hidden="true">→</span></p>
    <div class="movix-model-grid" aria-labelledby="movix-models-title" tabindex="0">${movixModelKeys.map(key => {
      const m = movixCatalogV1[key], offer = c.offers[key];
      const memory = `${m.values.ram.split(' ')[0]} / ${m.values.storage}`;
      const summary = [['Изображение', m.values.dolbyVision === 'Есть' ? '4K, Dolby Vision' : '4K, HDR10'], ['Память', memory], ['Подключение', m.values.ethernet === 'Нет' ? 'Wi-Fi' : 'Wi-Fi, Ethernet']];
      return `<article class="movix-model" data-movix-model="${key}"><div class="movix-model-media">${image(o, m.image, m.name, key === 'movix-pro' ? 400 : 724, key === 'movix-pro' ? 284 : 529)}</div><div class="movix-model-copy">
        <div class="movix-model-heading"><p class="movix-model-kicker">${e(offer.title)}</p><h3>${e(m.name)}</h3><p class="movix-model-description">${e(offer.body)}</p></div>
        <dl>${summary.map(([label, value]) => `<div><dt>${label}</dt><dd>${e(value)}</dd></div>`).join('')}</dl>
        <div class="movix-model-bottom"><p class="movix-price">${e(offer.price)}</p>${offer.installment ? `<p>${e(offer.installment)}</p>` : ''}
        <div class="movix-model-actions">${orderButton(c, key, o)}<button type="button" class="movix-link" aria-label="${e(`${c.catalog.details} ${m.name}`)}" data-movix-details="${key}" ${o.interactive === false ? 'disabled' : ''}>${e(c.catalog.details)}</button></div></div></div></article>`;
    }).join('')}</div></section>`;
}

function renderComparison(c: MovixPageContent, o: Options) {
  const modelHeaders = movixModelKeys.map(key => `<th scope="col" role="columnheader"><strong>${e(movixCatalogV1[key].name)}</strong><small>${e(movixCatalogV1[key].revision)}</small></th>`).join('');
  const total = movixComparisonGroups.reduce((count, group) => count + group.fields.length, 0);
  return `<section id="movix-comparison" tabindex="-1" aria-labelledby="movix-comparison-title"><h2 id="movix-comparison-title">${e(c.comparison.title)}</h2><p>${e(c.comparison.intro)}</p>
    <div class="movix-comparison-toolbar"><label><input type="checkbox" data-movix-differences ${o.interactive === false ? 'disabled' : ''}><span>${e(c.comparison.differences)}</span></label><span data-movix-count aria-live="polite">${total} параметров</span></div>
    <table class="movix-compare-table" aria-label="${e(c.comparison.title)}"><colgroup><col class="movix-compare-label-col"><col span="3"></colgroup><thead role="rowgroup"><tr role="row"><th class="movix-compare-corner" scope="col" role="columnheader">Параметр</th>${modelHeaders}</tr></thead>
    ${movixComparisonGroups.map(group => `<tbody role="rowgroup" data-movix-comparison-group><tr role="row" class="movix-compare-category"><th role="rowheader" scope="rowgroup">${e(group.title)}</th><td colspan="3" aria-hidden="true"></td></tr>${group.fields.map(([field, label]) => {
      const values = movixModelKeys.map(key => movixCatalogV1[key].values[field]);
      return `<tr role="row" data-movix-compare-row ${new Set(values).size === 1 ? 'data-movix-common' : ''}><th role="rowheader" scope="row">${e(label)}</th>${values.map(v => `<td role="cell">${e(v)}</td>`).join('')}</tr>`;
    }).join('')}</tbody>`).join('')}</table><p class="movix-note">${e(c.comparison.note)}</p></section>`;
}

function renderAbout(c: MovixPageContent, o: Options) {
  const about = c.about;
  return `<section aria-labelledby="movix-about-title"><h2 id="movix-about-title">${e(about.title)}</h2><p>${e(about.intro)}</p><div class="movix-about-grid">
    <article class="movix-about-devices">${image(o, 'about-devices', '', 628, 472)}<p>${e(about.devices)}</p></article>
    ${(['channels', 'films', 'archive'] as const).map(key => `<article class="movix-stat movix-stat-${key}"><div><strong>${e(about[key].title)}</strong><p>${e(about[key].body)}</p>${key === 'archive' ? `<small>${e(about.archive.note)}</small>` : ''}</div>${image(o, `about-${key}`, '', 486, 364)}</article>`).join('')}
  </div></section>`;
}

function renderFeatures(c: MovixPageContent, o: Options) {
  return `<section aria-labelledby="movix-features-title"><h2 id="movix-features-title">${e(c.features.title)}</h2><div class="movix-feature-grid">
    ${(Object.keys(featureAssets) as Array<keyof typeof featureAssets>).map(key => `<article class="movix-feature movix-feature-${featureAssets[key]}"><div><h3>${e(c.features[key].title)}</h3><p>${e(c.features[key].body)}</p></div>${image(o, featureAssets[key], '', 399, 300)}</article>`).join('')}
  </div></section>`;
}

function renderEntertainment(c: MovixPageContent, o: Options) {
  const data = c.entertainment;
  return `<section class="movix-entertainment" aria-labelledby="movix-entertainment-title"><h2 id="movix-entertainment-title">${e(data.title)}</h2><p>${e(data.intro)}</p>
    <div class="movix-entertainment-group"><h3 id="movix-cinemas-title">${e(data.cinemasTitle)}</h3><div class="movix-entertainment-scroll"><p class="movix-rail-hint">${data.cinemas.length} онлайн-кинотеатров · Листайте <span aria-hidden="true">→</span></p><div class="movix-entertainment-rail movix-cinemas" aria-labelledby="movix-cinemas-title" tabindex="0">${data.cinemas.map((card, index) => `<article>${image(o, `cinema-${cinemaAssets[index]}`, '', 320, 107)}<div><h4>${e(card.title)}</h4><p>${e(card.body)}</p></div></article>`).join('')}</div></div></div>
    <div class="movix-entertainment-group"><div class="movix-channels-heading"><h3 id="movix-channels-title">${e(data.categoryTitle)}</h3><p>${e(data.categoryIntro)}</p></div><div class="movix-entertainment-scroll"><p class="movix-rail-hint">${data.categories.length} категорий · Листайте <span aria-hidden="true">→</span></p><div class="movix-entertainment-rail movix-categories" aria-labelledby="movix-channels-title" tabindex="0">${data.categories.map((card, index) => `<article><div><h4>${e(card.title)}</h4><p>${e(card.body)}</p></div>${image(o, `category-${categoryAssets[index]}`, '', 214, 144)}</article>`).join('')}</div></div>
    <div class="movix-entertainment-scroll"><p class="movix-rail-hint">${channels.length} каналов · Листайте <span aria-hidden="true">→</span></p><ul class="movix-channel-list" aria-label="Примеры телеканалов Movix" tabindex="0">${channels.map(([key, name, slug]) => `<li><a ${o.interactive === false ? 'aria-disabled="true"' : `href="https://movix.ru/television/${slug}" target="_blank" rel="noopener noreferrer"`}>${image(o, `channel-${key}`, name, 104, 59)}</a></li>`).join('')}</ul></div></div>
  </section>`;
}

function renderDetails(c: MovixPageContent, o: Options) {
  return movixModelKeys.map(key => {
    const m = movixCatalogV1[key], offer = c.offers[key];
    const interfaces = m.values.ethernet === 'Нет' ? 'Wi-Fi, Bluetooth' : 'Wi-Fi, Ethernet, Bluetooth';
    const imageFormats = m.values.dolbyVision === 'Есть' ? `4K, Dolby Vision, ${m.values.hdr}` : '4K, HDR10';
    const rows = [['Изображение', imageFormats], ['Звук', m.sound], ['Память', `${m.values.ram} оперативной, ${m.values.storage} встроенной`],
      ['Интерфейсы', interfaces], ['Разъёмы', m.ports], ['Питание', m.values.power], ['Система', m.values.os], ['Гарантия', m.values.warranty]];
    return `<dialog class="movix-detail" data-movix-detail="${key}" aria-labelledby="movix-detail-${key}-title">
      <header><div><h2 id="movix-detail-${key}-title">${e(m.name)}</h2><p>${e(m.revision)}</p></div><form method="dialog"><button type="submit" class="movix-close" aria-label="Закрыть">×</button></form></header>
      <div class="movix-detail-body" tabindex="0" aria-label="Характеристики ${e(m.name)}"><div class="movix-detail-gallery">
        <figure><img data-movix-gallery-image src="${asset(o, m.gallery[0][0])}" width="264" height="168" alt="${e(m.gallery[0][1])}" loading="lazy"><figcaption>${e(m.gallery[0][1])}</figcaption></figure>
        ${m.gallery.length > 1 ? `<div class="movix-thumbnails">${m.gallery.map(([file, label], index) => `<button type="button" aria-pressed="${index === 0}" aria-label="${e(label)}" data-movix-gallery-src="${asset(o, file)}">${image(o, file, '', 42, 34)}</button>`).join('')}</div>` : ''}
        <p class="movix-model-kicker">${e(offer.title)}</p><p>${e(offer.body)}</p></div><div><h3>Характеристики</h3>
        <dl>${rows.map(([label, value]) => `<div><dt>${e(label)}</dt><dd>${e(value)}</dd></div>`).join('')}</dl>
        <h4>Комплектация</h4><p>${e(c.order.kit)}</p>${offer.terms ? `<p>${e(offer.terms)}</p>` : ''}</div></div>
      <footer><p class="movix-price">${e(offer.price)}</p>${orderButton(c, key, o)}</footer></dialog>`;
  }).join('');
}

export function renderMovixBody(c: MovixPageContent, o: Options) {
  return renderComparison(c, o) + renderAbout(c, o) + renderFeatures(c, o) + renderEntertainment(c, o) +
    renderHomeFaq(c.faq, { interactive: o.interactive, faqPhoneLinks: o.phoneLinks }) + (o.interactive === false ? '' : renderDetails(c, o));
}
