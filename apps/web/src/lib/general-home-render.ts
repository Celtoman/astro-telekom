import { publicPhoneText } from './public-phone.mjs';
import { houseField } from './house-field-markup.ts';
import type { GeneralHomeDataByType } from '../../../api/src/general-home-model.ts';
import { safeHomeUrl } from '../data/general-home.ts';
import { linkRelAttribute } from './link-policy.mjs';
import { callbackMinutesLabel, publicPhoneLabel } from './public-display.ts';

import { placementImage, staticImageVariants, type ImagePlacementOptions } from './placement-image.ts';
import type { SiteMediaSlot } from '../../../api/src/site-media-placements.ts';

export interface HomeRenderOptions extends ImagePlacementOptions { placementScope?: 'home' | 'cityHome'; interactive?: boolean; tariffHref?: string | null; movixAvailable?: boolean; callbackWithinMinutes?: number; firstFaqOpen?: boolean; faqPhoneLinks?: readonly string[]; faqAnswerRenderer?: (value:string)=>string }
export interface HomeContactRenderOptions extends HomeRenderOptions { phone: string; phoneHref?: string; addressDialogId?: string | null; chooseCityForAddress?: boolean }
export interface HomeDirectoryCity { id?: string; slug: string; name: string; region: { name: string } }
export interface HomeHelpRenderOptions extends HomeContactRenderOptions { apiUrl?: string; siteSlug?: string; callbackNote?: string }
export const homeHtml = (value: unknown): string => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const resolveAsset = (path: string, options: HomeRenderOptions) => homeHtml((options.asset ?? (value => value))(safeHomeUrl(path)));
/** Responsive attributes for known static sources or the exact editorial variants of this use. */
export function renderImageSources(
  path: string, sizes: string, asset: (src: string) => string = src => src,
  originalWidth?: number, variants: readonly { src: string; width: number }[] | undefined = staticImageVariants(path),
) {
  if (!variants?.length) return '';
  const candidates = variants.map(v => `${asset(v.src)} ${v.width}w`);
  if (originalWidth && variants[variants.length - 1].width < originalWidth) {
    candidates.push(`${asset(path)} ${originalWidth}w`);
  }
  return ` srcset="${homeHtml(candidates.join(', '))}" sizes="${homeHtml(sizes)}"`;
}

export function renderPlacement(slot: SiteMediaSlot, path: string, alt: string, width: number, height: number, sizes: string, options: HomeRenderOptions, lazy = true) {
  const img = placementImage(slot, safeHomeUrl(path), alt, options);
  const dimensions = options.mediaPlacements?.[slot] ? img.dimensions : undefined;
  const sources = img.srcset ? ` srcset="${homeHtml(img.srcset)}" sizes="${homeHtml(sizes)}"` : '';
  return `<img src="${homeHtml(img.src)}"${sources} width="${dimensions?.width ?? width}" height="${dimensions?.height ?? height}" alt="${homeHtml(img.alt)}"${lazy ? ' loading="lazy"' : ''}>`;
}
const staticIcon = (name: string, options: HomeRenderOptions, size = 48) => `<img class="home-static-icon" src="${resolveAsset(`/images/general-home/${name}.svg`, options)}" width="${size}" height="${size}" alt="" loading="lazy">`;
const icon = (name: string, options: HomeRenderOptions, mobile = false, prefix = 'about') => `<picture class="home-card-icon">${mobile ? `<source media="(max-width:620px)" srcset="${resolveAsset(`/images/general-home/${prefix}-mobile-${name}.svg`, options)}" width="40" height="40">` : ''}<img src="${resolveAsset(`/images/general-home/${prefix}-${name}.svg`, options)}" width="48" height="48" alt="" loading="lazy"></picture>`;

export function renderConnectionSteps(data: GeneralHomeDataByType['home.connection_steps'], options: HomeContactRenderOptions): string {
  const keys = ['request', 'appointment', 'installation', 'confirmation'] as const;
  if (options.interactive !== false && !/^tel:\+?[0-9]{10,15}$/.test(options.phoneHref ?? '')) throw new Error('Не задан безопасный телефон подключения.');
  const phone = `<a class="home-step-phone"${options.interactive === false ? ' aria-disabled="true"' : ` href="${homeHtml(options.phoneHref)}"`}>${homeHtml(publicPhoneLabel(options.phone))}</a>`;
  const action = `<button class="home-action" type="button"${options.interactive === false ? ' disabled' : ' data-callback-trigger aria-haspopup="dialog"'}>${homeHtml(data.applyButtonText)}</button>`;
  return `<section class="home-block home-steps" data-home-block="home.connection_steps" aria-labelledby="home-steps-title"><div class="home-section-intro"><h2 id="home-steps-title">${homeHtml(data.title)}</h2><p>${homeHtml(data.intro)}</p></div><ol class="home-steps-grid">${keys.map((key, index) => `<li data-home-step="${key}"><div class="home-step-heading"><img src="${resolveAsset(`/images/general-home/step-${index + 1}.svg`, options)}" width="40" height="40" alt="" loading="lazy"><h3>${homeHtml(data.steps[key].title)}</h3></div><p>${homeHtml(data.steps[key].text)}</p>${index === 0 ? phone + action : ''}</li>`).join('')}</ol></section>`;
}

export function renderHomeFaq(data: GeneralHomeDataByType['home.faq'], options: HomeRenderOptions = {}): string {
  if (!data.items.length) throw new Error('Для FAQ необходимы реальные вопросы и ответы.');
  const plus = `<img class="home-faq-plus" src="${resolveAsset('/images/general-home/faq-plus.svg', options)}" width="20" height="20" alt="" loading="lazy">`;
  const minus = `<img class="home-faq-minus" src="${resolveAsset('/images/general-home/faq-minus.svg', options)}" width="20" height="20" alt="" loading="lazy">`;
  const phoneKey = (value: string) => value.replace(/\D/g, '').slice(-10);
  const allowed = new Set((options.faqPhoneLinks || []).map(phoneKey));
  const answer = (value: string) => options.faqAnswerRenderer ? options.faqAnswerRenderer(value) : homeHtml(publicPhoneText(value)).replace(/(?:\+7|8)[\s(−-]*\d{3}[\s)−-]*\d{3}[\s−-]*\d{2}[\s−-]*\d{2}/g, label => allowed.has(phoneKey(label)) && options.interactive !== false ? `<a href="tel:+7${phoneKey(label)}">${label}</a>` : label);
  return `<section id="faq" class="home-block home-faq" data-home-block="home.faq" aria-labelledby="home-faq-title"><h2 id="home-faq-title">${homeHtml(data.title)}</h2><div class="home-faq-stack">${data.items.map((item, index) => options.interactive === false
    ? `<div class="home-faq-item"${options.firstFaqOpen && index === 0 ? ' open' : ''}><div class="home-faq-question"><span>${homeHtml(item.question)}</span>${options.firstFaqOpen && index === 0 ? minus : plus}</div>${options.firstFaqOpen && index === 0 ? `<div class="home-faq-answer"><p>${answer(item.answer)}</p></div>` : ''}</div>`
    : `<details class="home-faq-item"${options.firstFaqOpen && index === 0 ? ' open' : ''}><summary class="home-faq-question"><span>${homeHtml(item.question)}</span>${plus}${minus}</summary><div class="home-faq-answer"><p>${answer(item.answer)}</p></div></details>`).join('')}</div></section>`;
}

export function renderCityDirectory(data: GeneralHomeDataByType['home.city_directory'], cities: HomeDirectoryCity[], options: HomeRenderOptions = {}): string {
  const sorted = [...cities].sort((a, b) => a.name.localeCompare(b.name, 'ru') || a.slug.localeCompare(b.slug));
  if (sorted.some(city => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(city.slug)) || new Set(sorted.map(city => city.slug)).size !== sorted.length) throw new Error('Некорректный опубликованный справочник городов.');
  const letters = [...new Set(sorted.map(city => city.name.trim()[0]?.toLocaleUpperCase('ru-RU')).filter(Boolean))];
  const inactive = options.interactive === false;
  const actions = inactive
    ? [24, 18, 12].map((limit, index) => cities.length > limit ? `<span class="home-directory-count-${index}"><button class="home-action home-secondary-action" type="button" disabled>${homeHtml(data.showMoreText)} · ${cities.length - limit}</button></span>` : '').join('')
    : `<button class="home-action home-secondary-action" type="button" data-home-city-more data-more-text="${homeHtml(data.showMoreText)}" hidden>${homeHtml(data.showMoreText)}</button>`;
  const counts = inactive ? [24, 18, 12].map((limit, index) => `<span class="home-directory-count-${index}">Показано ${Math.min(limit, cities.length)} из ${cities.length}</span>`).join('') : `Показано ${cities.length} из ${cities.length}`;
  return `<section class="home-block home-directory" id="cities" data-home-block="home.city_directory" data-home-directory${inactive ? ' data-directory-preview' : ''} aria-labelledby="home-directory-title"><div class="home-directory-intro"><div class="home-section-intro"><h2 id="home-directory-title">${homeHtml(data.title)}</h2><p>${homeHtml(data.intro)}</p></div><label class="home-directory-search"><span class="home-sr-only">Поиск по городу или региону</span><img src="${resolveAsset('/images/figma/search.svg', options)}" width="24" height="24" alt=""><input type="search" data-home-city-search placeholder="${homeHtml(data.searchPlaceholder)}" autocomplete="off" aria-controls="home-city-list" disabled></label></div><div class="home-directory-alphabet" role="group" aria-label="Первая буква города">${['', ...letters].map(letter => `<button type="button" data-home-city-letter="${homeHtml(letter)}" aria-pressed="${letter === ''}" disabled>${homeHtml(letter || 'Все')}</button>`).join('')}</div><p class="home-directory-status" data-home-city-status role="status" aria-live="polite">${counts}</p><ul id="home-city-list" class="home-city-list">${sorted.map(city => `<li><a${inactive ? ' aria-disabled="true"' : ` href="/${homeHtml(city.slug)}"`} data-home-city-link data-city-id="${homeHtml(city.id || city.slug)}" data-city-name="${homeHtml(city.name)}" data-city-region="${homeHtml(city.region.name)}">${homeHtml(city.name)}</a></li>`).join('')}</ul><p data-home-city-empty${sorted.length ? ' hidden' : ''}>${sorted.length ? 'Город не найден. Проверьте название или выберите другую букву.' : 'Опубликованных городов пока нет.'}</p><div class="home-directory-actions">${actions}</div></section>`;
}

export function renderConnectionHelp(data: GeneralHomeDataByType['home.connection_help'], options: HomeHelpRenderOptions): string {
  const inactive = options.interactive === false;
  if (!inactive && (!/^tel:\+?[0-9]{10,15}$/.test(options.phoneHref ?? '') || !options.apiUrl || !options.siteSlug)) throw new Error('Не заданы действия формы помощи.');
  const documentLink = (type: string, href: string, text: string) => `<a${inactive ? ' aria-disabled="true"' : ` href="${href}" data-legal-document="${type}"`}>${text}</a>`;
  const address = inactive
    ? '<div class="home-help-field"><label>Адрес подключения *</label><input disabled placeholder="Город, улица, дом" aria-label="Адрес подключения"></div>'
    : houseField('help');
  return `<section class="home-block home-help" data-home-block="home.connection_help" aria-labelledby="home-help-title">
    <div class="home-help-callback">
      <div class="home-section-intro"><h2 id="home-help-title">${homeHtml(data.title)}</h2><p>${homeHtml(data.intro)}</p></div>
      <form${inactive ? '' : ` data-home-callback-form data-api-url="${homeHtml(options.apiUrl)}" data-site-slug="${homeHtml(options.siteSlug)}"`} data-state="Default" data-consent-version="lead-form-v1-2026-09-22" aria-label="${homeHtml(data.formTitle)}" novalidate>
        <div class="home-help-fields">
          ${address}
          <div class="home-help-field"><label for="home-help-phone">${homeHtml(data.phoneLabel)}</label><input id="home-help-phone" type="tel" name="phone" inputmode="tel" autocomplete="tel" placeholder="${homeHtml(data.phonePlaceholder)}" required aria-describedby="home-help-phone-error"${inactive ? ' disabled' : ''}><p id="home-help-phone-error" class="home-help-error" data-home-phone-error role="alert" hidden></p></div>
        </div>
        <div class="home-help-actions">
          <div><div class="home-help-consent"><label><input type="checkbox" name="consent" aria-describedby="home-consent-error" required aria-label="Даю согласие на обработку персональных данных"${inactive ? ' disabled' : ''}></label><p>Даю ${documentLink('PERSONAL_DATA_CONSENT', '/soglasie-na-obrabotku-personalnyh-dannyh', 'согласие на обработку персональных данных')} и подтверждаю ознакомление с ${documentLink('PRIVACY', '/politika-konfidencialnosti', 'политикой конфиденциальности')}.</p></div><p class="home-help-error" id="home-consent-error" data-consent-hint role="alert" hidden></p></div>
          <button class="home-action" type="submit"${inactive ? ' disabled' : ''}><span>${homeHtml(data.submitButtonText)}</span><span class="flow-spinner" data-help-spinner hidden aria-hidden="true"></span></button>
        </div>
        <div class="home-help-bot" aria-hidden="true"><input name="website" tabindex="-1" autocomplete="off" aria-label="Ваш сайт"></div>
        <p class="home-help-error" data-home-callback-error role="alert" tabindex="-1" hidden></p>
      </form>
      <div class="home-help-success" data-home-callback-success role="status" tabindex="-1" hidden><h3>Заявка отправлена</h3><p>Спасибо за обращение! Специалист перезвонит и ответит на ваши вопросы.</p></div>
      <p class="home-help-footnote">${staticIcon('help-clock', options, 20)}<span>${homeHtml(options.callbackNote ?? (`Перезвоним в течение ${callbackMinutesLabel(options.callbackWithinMinutes, 'genitive')}.`))}</span></p>
    </div>
    <div class="home-help-contact">
      <a class="home-help-phone"${inactive ? ' aria-disabled="true"' : ` href="${homeHtml(options.phoneHref)}"`}>${staticIcon('help-phone', options, 40)}<span><span class="home-help-department">Отдел подключений</span><strong>${homeHtml(publicPhoneLabel(options.phone))}</strong></span></a>
      <p class="home-help-footnote">${staticIcon('help-free-call', options, 20)}<span>Звонок бесплатный</span></p>
    </div>
  </section>`;
}

/** Third argument is repository-rendered Astro slot HTML, never a CMS field. */
export function renderAddressEntry(data: GeneralHomeDataByType['home.address_check'], options: HomeContactRenderOptions, trustedAddressForm?: string): string {
  const inactive = options.interactive === false;
  if (!inactive && (!trustedAddressForm || !/^tel:\+?[0-9]{10,15}$/.test(options.phoneHref ?? ''))) throw new Error('Требуется существующая форма проверки адреса.');
  const previewForm = `<div class="preview-address"><div class="address-check-root embedded home-entry"><section class="address-entry"><form class="address-form"><label for="home-address-preview">${homeHtml(data.addressLabel)}</label><div class="address-field"><img class="address-icon" src="${resolveAsset('/images/general-home/address-pin.svg', options)}" width="20" height="20" alt=""><input id="home-address-preview" type="text" placeholder="${homeHtml(data.addressPlaceholder)}" disabled></div><button class="button" type="button" disabled>${homeHtml(data.checkButtonText)}</button></form></section></div></div>`;
  const phoneIcon = `<picture class="home-address-phone-icon"><source media="(max-width:620px)" srcset="${resolveAsset('/images/general-home/address-mobile-phone.svg', options)}"><img src="${resolveAsset('/images/general-home/help-phone.svg', options)}" width="40" height="40" alt="" loading="lazy"></picture>`;
  const shield = `<picture><source media="(max-width:620px)" srcset="${resolveAsset('/images/general-home/address-mobile-shield.svg', options)}"><img src="${resolveAsset('/images/general-home/address-shield.svg', options)}" width="24" height="24" alt="" loading="lazy"></picture>`;
  return `<section class="home-block home-address" data-home-block="home.address_check" aria-labelledby="home-address-title"><div class="home-address-primary"><div class="home-address-intro"><div class="home-address-copy"><p class="home-address-eyebrow">${homeHtml(data.eyebrow)}</p><h2 id="home-address-title">${homeHtml(data.title)}</h2><p>${homeHtml(data.intro)}</p></div><figure class="home-address-art">${renderPlacement('home.address', data.image, data.imageAlt, 320, 256, '320px', options)}<figcaption>${homeHtml(data.imageBadgeText)}</figcaption></figure></div><div class="home-address-form-area">${inactive ? previewForm : trustedAddressForm}<p class="home-address-reassurance">${shield}<span>${homeHtml(data.reassuranceText)}</span></p></div></div><aside class="home-address-specialist" aria-labelledby="home-address-help-title"><div class="home-address-specialist-copy"><p class="home-address-eyebrow">${homeHtml(data.helpEyebrow)}</p><h3 id="home-address-help-title">${homeHtml(data.helpTitle)}</h3></div><div class="home-address-contact"><a class="home-address-phone"${inactive ? ' aria-disabled="true"' : ` href="${homeHtml(options.phoneHref)}"`}>${phoneIcon}<span><span>Отдел подключений</span><strong>${homeHtml(publicPhoneLabel(options.phone))}</strong><small>Звонок бесплатный</small></span></a><button class="home-action home-secondary-action" type="button"${inactive ? ' disabled' : ' data-callback-trigger aria-haspopup="dialog"'}>${homeHtml(data.callbackButtonText)}</button><p class="home-address-response">${staticIcon('help-clock', options, 20)}<span>Перезвоним в течение ${homeHtml(callbackMinutesLabel(options.callbackWithinMinutes, 'genitive'))}</span></p></div></aside><span hidden data-address-render-complete></span></section>`;
}

/** Trusted template, escaped content. Shared verbatim by Astro and sandboxed admin preview. */
export function renderProviderAbout(data: GeneralHomeDataByType['home.provider_about'], options: HomeRenderOptions = {}): string {
  const metrics = ['brand_history', 'network_length', 'city_wifi', 'network_uptime'] as const;
  const evidence = ['infrastructure', 'development', 'research'] as const;
  const source = data.evidence.research;
  const link = options.interactive === false
    ? `<a class="home-about-source" aria-disabled="true">${homeHtml(source.sourceLabel)}</a>`
    : `<a class="home-about-source" href="${homeHtml(safeHomeUrl(source.sourceUrl, false))}" target="_blank"${linkRelAttribute(source.sourceUrl)}>${homeHtml(source.sourceLabel)}</a>`;
  return `<section class="home-block home-about" data-home-block="home.provider_about" aria-labelledby="home-about-title"><div class="home-section-intro"><h2 id="home-about-title">${homeHtml(data.title)}</h2><p>${homeHtml(data.intro)}</p></div>
    <dl class="home-about-metrics">${metrics.map(key => `<div data-about-metric="${key}"><dt>${homeHtml(data.metrics[key].label)}</dt><dd>${homeHtml(data.metrics[key].value)}</dd></div>`).join('')}</dl>
    <div class="home-about-evidence">${evidence.map(key => `<article data-about-evidence="${key}"><div class="home-about-card-copy"><div class="home-card-heading">${icon(key, options, true)}<h3>${homeHtml(data.evidence[key].title)}</h3></div><p>${homeHtml(data.evidence[key].text)}</p></div>${key === 'research' ? link : ''}</article>`).join('')}</div></section>`;
}

export function renderBenefits(data: GeneralHomeDataByType['home.benefits'], options: HomeRenderOptions = {}): string {
  const keys = ['speed', 'fiber', 'wifi6', 'movix', 'connection', 'support'] as const;
  return `<section class="home-block home-benefits" data-home-block="home.benefits" aria-labelledby="home-benefits-title"><h2 id="home-benefits-title">${homeHtml(data.title)}</h2><div class="home-benefits-carousel"><p class="home-benefits-hint">Листайте карточки →</p><ul class="home-benefits-grid" aria-label="Преимущества подключения"${options.interactive === false ? '' : ' tabindex="0"'}>${keys.map(key => `<li class="home-benefit-card" data-home-benefit="${key}"><div class="home-card-heading">${staticIcon(`benefit-${key}`, options)}<h3>${homeHtml(data.items[key].title)}</h3></div><p>${homeHtml(data.items[key].text)}</p>${data.items[key].factText ? `<span class="home-benefit-fact">${homeHtml(data.items[key].factText)}</span>` : ''}</li>`).join('')}</ul></div></section>`;
}

export function renderMorePossibilities(data: GeneralHomeDataByType['home.more_possibilities'], options: HomeRenderOptions = {}): string {
  const groups = [
    { key: 'payments', items: ['bonus', 'promised_payment', 'autopay'] },
    { key: 'management', items: ['app', 'pause', 'tariff_builder'] },
    { key: 'smart_home', items: ['intercom', 'cameras', 'city_wifi'] },
  ] as const;
  return `<section class="home-block home-more" data-home-block="home.more_possibilities" aria-labelledby="home-more-title"><div class="home-section-intro"><h2 id="home-more-title">${homeHtml(data.title)}</h2><p>${homeHtml(data.intro)}</p></div><div class="home-more-panels">${groups.map(({ key, items }) => {
    const group = data.groups[key], values = group.items as Record<string, { title: string; text: string }>;
    return `<section class="home-more-category" data-home-category="${key}" aria-labelledby="home-more-${key}"><h3 id="home-more-${key}">${homeHtml(group.title)}</h3><ul>${items.map(item => `<li data-home-opportunity="${item}"><div class="home-opportunity-copy"><div class="home-card-heading">${icon(item.replaceAll('_', '-'), options, true, 'more')}<h4>${homeHtml(values[item].title)}</h4></div><p>${homeHtml(values[item].text)}</p></div></li>`).join('')}</ul></section>`;
  }).join('')}</div></section>`;
}

export function renderMovix(data: GeneralHomeDataByType['home.movix'], options: HomeRenderOptions = {}): string {
  const features = ['television', 'search', 'devices'] as const;
  const cinemas = ['kinopoisk', 'ivi', 'okko', 'premier', 'start', 'amediateka'] as const;
  const dimensions = { kinopoisk: [88, 12.276], ivi: [41.260547638, 22], okko: [61.857952118, 22], premier: [88, 11.0866], start: [88, 13.3333], amediateka: [88, 8.1623] };
  if (options.tariffHref && !/^\/[a-z0-9]+(?:-[a-z0-9]+)*#tariffs$/.test(options.tariffHref)) throw new Error('Некорректная городская ссылка Movix.');
  const tariffAction = options.interactive === false
    ? `<a class="home-action" aria-disabled="true">${homeHtml(data.tariffButtonText)}</a>`
    : options.tariffHref ? `<a class="home-action" href="${homeHtml(options.tariffHref)}" data-city-context-anchor="tariffs">${homeHtml(data.tariffButtonText)}</a>`
      : `<button class="home-action" type="button" data-city-choice-trigger data-city-choice-anchor="tariffs" data-city-context-anchor="tariffs" aria-haspopup="dialog">${homeHtml(data.tariffButtonText)}</button>`;

  const ambient = ['blue', 'violet'].map(tone => `<picture class="home-movix-ambient" aria-hidden="true"><source media="(max-width:620px)" srcset="${resolveAsset(`/images/general-home/movix-mobile-ambient-${tone}.svg`, options)}"><source media="(max-width:1100px)" srcset="${resolveAsset(`/images/general-home/movix-tablet-ambient-${tone}.svg`, options)}"><img src="${resolveAsset(`/images/general-home/movix-desktop-ambient-${tone}.svg`, options)}" alt="" width="770" height="600" loading="lazy"></picture>`).join('');
  return `<section id="movix" class="home-block home-movix" data-home-block="home.movix" aria-labelledby="home-movix-title">${ambient}<div class="home-movix-main"><figure class="home-movix-artwork">${renderPlacement(`${options.placementScope ?? 'home'}.movix.devices`, data.image, data.imageAlt, 1586, 992, 'auto, (max-width: 620px) calc(100vw - 80px), (max-width: 1100px) min(656px, calc(100vw - 96px)), 750px', options)}</figure><div class="home-movix-content"><div class="home-section-intro"><h2 id="home-movix-title">${homeHtml(data.title)}</h2><p class="home-movix-intro">${homeHtml(data.intro)}</p></div><div class="home-movix-features">${features.map(key => `<article class="home-movix-feature" data-movix-feature="${key}"><picture class="home-movix-icon"><source media="(max-width:1100px)" srcset="${resolveAsset(`/images/general-home/movix-compact-${key}.svg`, options)}" width="48" height="48"><img src="${resolveAsset(`/images/general-home/movix-${key}.svg`, options)}" width="64" height="64" alt="" loading="lazy"></picture><div class="home-movix-feature-copy"><h3>${homeHtml(data.features[key].title)}</h3><p>${homeHtml(data.features[key].text)}</p></div></article>`).join('')}</div><div class="home-movix-actions">${tariffAction}${options.movixAvailable ? `<a class="home-movix-details"${options.interactive === false ? ' aria-disabled="true"' : ' href="/movix"'}>Подробнее о Movix</a>` : ''}</div></div></div>
    <div class="home-movix-footer"><div class="home-movix-partners"><p class="home-movix-cinemas-label">${homeHtml(data.cinemasLabel)}</p><ul class="home-movix-cinemas" aria-label="Онлайн-кинотеатры в Movix">${cinemas.map(key => {
      const cinema = data.cinemas[key], [width, height] = dimensions[key];
      const slot = `${options.placementScope ?? 'home'}.movix.cinema.${key}` as const;
      const compact = !options.mediaPlacements?.[slot] && ['premier', 'amediateka'].includes(key) && cinema.image === `/images/general-home/cinema-${key}.svg`
        ? `<source media="(max-width:1100px)" srcset="${resolveAsset(`/images/general-home/cinema-compact-${key}.svg`, options)}">` : '';
      return `<li data-movix-cinema="${key}"><picture class="home-cinema-logo${key === 'kinopoisk' || key === 'start' ? ' home-cinema-raster' : ''}">${compact}${renderPlacement(slot, cinema.image, cinema.alt, width, height, '88px', options)}</picture></li>`;
    }).join('')}</ul></div><p class="home-movix-disclaimer">${homeHtml(data.disclaimerText)}</p></div></section>`;
}
