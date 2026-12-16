import type { TariffView } from './tariff-view';

// Pure shared model: API, Astro and sandbox preview use the same content/order/HTML.
export const TARIFF_COLLECTION_VERSION = '1.0.0';
export const TARIFF_COLLECTION_IMPLEMENTATION = 'tariff-collection-v1';
export const HOME_COMPOSITION_VERSION = '2.0.0';
export const LEGACY_CITY_HOME_SEQUENCE = ['hero', 'service_grid', 'tariff_grid', 'steps', 'feature_grid', 'feature_grid', 'faq'];
export const CITY_HOME_SEQUENCE = ['hero', 'tariff_grid'];
export function tariffCollectionDefaults() {
  return { title: 'Тарифы Дом.ру с интернетом и телевидением', text: 'Сравните скорость, телевидение и дополнительные возможности. В карточке сразу видны ключевые условия.', connectButtonText: 'Подключить', detailsButtonText: 'Подробнее', moreButtonText: 'Показать ещё', initialCount: 6, sort: 'PRICE_ASC' };
}
export function projectCityHomeBlocks<T extends { blockType: string; visible?: boolean; data: any }>(blocks: T[]): T[] {
  const visible = blocks.filter(block => block.visible !== false);
  if (JSON.stringify(visible.map(block => block.blockType)) !== JSON.stringify(LEGACY_CITY_HOME_SEQUENCE)) return visible;
  // Explicit compatibility for immutable pre-v2 snapshots only; unknown sequences stay invalid.
  return visible.filter(block => ['hero', 'tariff_grid'].includes(block.blockType)).map(block => block.blockType === 'tariff_grid'
    ? { ...block, data: { ...tariffCollectionDefaults(), title: block.data.title } } : block);
}
export function sortCollectionTariffs<T extends { slug: string; priceAmount?: number | null; isSticky?: boolean; attributes?: any }>(tariffs: T[], sort: string): T[] {
  const sticky = (tariff: T) => tariff.isSticky === true || tariff.attributes?.is_sticky === true;
  return tariffs.map((tariff, index) => ({ tariff, index })).sort((a, b) => {
    const priority = Number(sticky(b.tariff)) - Number(sticky(a.tariff));
    if (priority) return priority;
    const left = a.tariff.priceAmount, right = b.tariff.priceAmount;
    if (left == null || right == null) return left == null ? right == null ? a.index - b.index : 1 : -1;
    return (sort === 'PRICE_DESC' ? right - left : left - right) || a.index - b.index;
  }).map(item => item.tariff);
}
const tariffWord = (count: number) => count % 100 >= 11 && count % 100 <= 14 ? 'тарифов' : count % 10 === 1 ? 'тариф' : count % 10 >= 2 && count % 10 <= 4 ? 'тарифа' : 'тарифов';
export interface CollectionFilters { category?: 'ALL' | 'INTERNET' | 'INTERNET_TV'; gaming?: boolean; cinemas?: boolean; fast?: boolean }
export function filterCollectionTariffs<T extends { serviceType: string; speedMbps?: number | null; cinemas?: unknown[]; game?: { status: string } | null }>(tariffs: readonly T[], filters: CollectionFilters): T[] {
  return tariffs.filter(tariff => (!filters.category || filters.category === 'ALL' || tariff.serviceType === filters.category)
    && (!filters.gaming || tariff.game?.status === 'INCLUDED')
    && (!filters.cinemas || Boolean(tariff.cinemas?.length))
    && (!filters.fast || tariff.speedMbps != null && tariff.speedMbps >= 500));
}
const escapeHtml = (value: unknown) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');


const games = {
  lesta: { title: 'Игровая опция «Леста Игры»', bonus: 'Премиум в «Мире танков» и «Мире кораблей»' },
  warface: { title: 'Игровая опция Warface', bonus: '25 кредитов Warface в день' },
} as const;
const cardServices = [
  ['staticip', 'static-ip'],
  ['vkplaycloud', 'vk-play-cloud'],
  ['litres', 'litres'],
] as const;
const plural = new Intl.PluralRules('ru-RU');
const monthNames: Record<string, string> = { one: 'месяц', few: 'месяца', many: 'месяцев' };
const subscriptionNames: Record<string, string> = { one: 'подписка', few: 'подписки', many: 'подписок' };
const withoutPeriod = (value: string) => value.replace(/мес\.$/, 'мес');

export interface TariffCardRenderOptions {
  interactive: boolean;
  citySlug?: string;
  cityName?: string;
  dialogId?: string;
  asset?: (path: string) => string;
}

export function renderTariffCardGrid(
  data: { connectButtonText: string; detailsButtonText: string; initialCount: number },
  tariffs: readonly TariffView[],
  options: TariffCardRenderOptions,
): string {
  const e = escapeHtml;
  const icon = (name: string, size: number) => {
    const path = '/images/tariff-card/' + name + '.svg';
    const src = options.asset ? options.asset(path) : path;
    return src ? '<img src="' + e(src) + '" width="' + size + '" height="' + size + '" alt="" loading="lazy">' : '';
  };
  const cards = tariffs.map((tariff, index) => {
    const gaming = tariff.game?.status === 'INCLUDED';
    const game = gaming && tariff.game ? games[tariff.game.code] : null;
    const gamePanel = game ? `<div class="collection-game">${icon('joystick', 20)}<div><strong>${game.title}</strong><p>${game.bonus}</p></div></div>` : '';
    const services = cardServices.map(([code, image]) => {
      const service = tariff.services?.find(item => item.code === code && item.status === 'INCLUDED');
      return service ? `<li>${icon(image + (gaming ? '-dark' : ''), 16)}<span>${e(service.title)}</span></li>` : '';
    }).join('');

    const subscriptions = (tariff.cinemas ?? []).map(cinema =>
      `<span class="collection-subscription" data-cinema="${e(cinema.code)}">${e(cinema.title)}</span>`).join('');
    const count = tariff.cinemaSelectionCount;
    const selection = tariff.cinemaLabel ? `<p>${e(tariff.cinemaLabel)}</p>` : count ? `<p>В стоимость ${plural.select(count) === 'one' ? 'входит' : 'входят'} ${count} ${subscriptionNames[plural.select(count)]} на выбор</p>` : '';

    const installments = (tariff.equipment ?? []).map(item => {
      const offer = item.options.find(option => option.kind === 'INSTALLMENT' && option.months && option.amount > 0);
      if (!offer?.months) return '';
      return `<li>${icon(item.code + (gaming ? '-dark' : ''), 20)}<span>${e(item.code === 'router' ? 'Wi-Fi роутер' : item.title)}</span><div><strong>${e(withoutPeriod(offer.amountLabel))}</strong><span>на ${offer.months} ${monthNames[plural.select(offer.months)]}</span></div></li>`;
    }).join('');

    const internet = tariff.speedMbps != null && tariff.speedMbps > 0
      ? `<div><span>Интернет</span><strong>${e(tariff.speedMbps)} Мбит/с</strong></div>` : '';
    const television = tariff.tvChannelsTotal != null || tariff.serviceType === 'INTERNET_TV' || String(tariff.serviceType) === 'TV'
      ? `<div data-tv-metric><span>Телевидение</span><strong>${tariff.tvChannelsTotal == null ? 'Условия уточняются' : `${e(tariff.tvChannelsTotal)} каналов`}</strong>${tariff.tvChannelsHd ? `<small>из них ${e(tariff.tvChannelsHd)} HD</small>` : ''}</div>` : '';
    const details = options.interactive ? `href="/${e(options.citySlug)}/${e(tariff.slug)}"` : 'aria-disabled="true"';
    const connect = options.interactive ? `data-callback-trigger data-callback-tariff-slug="${e(tariff.slug)}" data-callback-tariff-name="${e(tariff.name)}" data-callback-city-slug="${e(options.citySlug)}" data-callback-city-name="${e(options.cityName)}" aria-haspopup="dialog"` : 'disabled';
    const connection = tariff.connection?.replace(/ ₽$/, ' ₽ разово');

    return `<article class="collection-card${gaming ? ' collection-card-gaming' : ''}" data-collection-card${tariff.sku ? ` data-tariff-sku="${e(tariff.sku)}" data-base-price="${e(tariff.pricing.standardAmount ?? tariff.pricing.currentAmount)}" data-visible-price="${e(tariff.pricing.currentAmount)}"` : ''} data-service-type="${e(tariff.serviceType)}" data-speed="${e(tariff.speedMbps)}" data-gaming="${gaming}" data-cinemas="${Boolean(subscriptions)}"${index >= data.initialCount ? ' data-collection-overflow' + (!options.interactive ? ' hidden' : '') : ''}>
      <div class="collection-summary">
        <div class="collection-card-level">${tariff.badge ? `<span class="collection-badge">${e(tariff.badge)}</span>` : ''}</div>
        <div class="collection-card-level collection-heading"><h3>${e(tariff.name)}</h3>${tariff.subtitle ? `<p>${e(tariff.subtitle)}</p>` : ''}</div>
        <div class="collection-card-level">${internet || television ? `<div class="collection-metrics">${internet}${television}</div>` : ''}</div>
        <div class="collection-card-level collection-content">${gamePanel}${subscriptions ? `<div class="collection-subscriptions"><strong>${selection ? 'Подписки в тарифе' : 'Доступные кинотеатры'}</strong><div>${subscriptions}</div>${selection}</div>` : ''}${services ? `<ul class="collection-services">${services}</ul>` : ''}</div>
        <div class="collection-card-level collection-equipment">${installments ? `<strong>Оборудование в рассрочку</strong><ul>${installments}</ul>` : ''}</div>
      </div>
      <div class="collection-card-level collection-price"><span>Абонентская плата</span><strong>${e(withoutPeriod(tariff.price))}</strong>${connection ? `<p>${e(connection)}</p>` : ''}</div>
      <div class="collection-actions"><button type="button" class="collection-connect" ${connect} aria-label="${e(data.connectButtonText)}: ${e(tariff.name)}">${e(data.connectButtonText)}</button><a class="collection-details" ${details} aria-label="${e(data.detailsButtonText)}: ${e(tariff.name)}">${e(data.detailsButtonText)}</a></div>
    </article>`;
  }).join('');
  return `<div class="collection-grid" role="group" aria-label="Карточки тарифов" tabindex="0">${cards}</div>`;
}
export function renderTariffCollection(raw: Record<string, any>, tariffs: readonly TariffView[], options: TariffCardRenderOptions) {
  const data = { ...tariffCollectionDefaults(), ...raw };
  const ordered = sortCollectionTariffs(tariffs.filter(tariff => tariff.availability !== false), data.sort);
  const e = escapeHtml;
  const remaining = Math.max(0, ordered.length - data.initialCount);
  const cards = renderTariffCardGrid(data, ordered, options);
  const filterButton = (key: string, value: string, label: string, selected = false) => `<button type="button" data-collection-${key}="${value}" aria-pressed="${selected}"${options.interactive ? '' : ' disabled'}>${label}</button>`;
  const filters = `<div class="collection-filter-row"><div class="collection-filter-track" role="group" aria-label="Фильтры тарифов">${filterButton('category', 'ALL', 'Все тарифы', true)}${filterButton('category', 'INTERNET', 'Только интернет')}${filterButton('category', 'INTERNET_TV', 'Интернет + ТВ')}<span class="collection-filter-divider" aria-hidden="true"></span>${filterButton('quick', 'gaming', 'Для геймеров')}${filterButton('quick', 'cinemas', 'Онлайн-кинотеатры')}${filterButton('quick', 'fast', 'От 500 Мбит/с')}</div><button class="collection-reset" type="button" data-collection-reset${options.interactive ? ' hidden' : ' disabled'}>Сбросить фильтры</button></div><p class="collection-count" data-collection-count>${ordered.length} ${tariffWord(ordered.length)}</p>`;
  return `<section class="tariff-collection" id="tariffs" data-block-type="tariff_grid" data-initial-count="${e(data.initialCount)}"><div class="collection-container"><h2>${e(data.title)}</h2>${data.text ? `<p class="collection-intro">${e(data.text)}</p>` : ''}${filters}${ordered.length ? `<div class="collection-mobile-guide"><span>Листайте тарифы →</span></div>${cards}` : '<p class="collection-empty">Опубликованные тарифы пока не добавлены.</p>'}<div class="collection-empty" data-collection-empty hidden><p>По выбранным фильтрам тарифов не найдено.</p><button type="button" class="collection-reset" data-collection-reset${options.interactive ? '' : ' disabled'}>Сбросить фильтры</button></div>${remaining ? `<div class="collection-more"><button type="button" data-collection-more data-more-label="${e(data.moreButtonText)}" data-remaining="${remaining}" ${options.interactive ? 'hidden' : 'disabled'}>${e(data.moreButtonText)} <span>· ${remaining}</span></button></div>` : ''}<p class="collection-sr-only" data-collection-status role="status"></p></div></section>`;
}
