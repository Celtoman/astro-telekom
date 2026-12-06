import { homeHtml, type HomeRenderOptions } from './general-home-render.ts';
import { publicDisplayForCatalog, publicPhoneLabel, compactConnectionHours } from './public-display.ts';
import type { SitePublicDisplay } from '../../../api/src/site-public-display-model.ts';
import { cityCatalogPath, cityServicePath } from './city-context.mjs';
import { siteFooterGroups } from './site-footer-navigation.ts';
import { COOKIE_POLICY_SLUG, LEGACY_COOKIE_POLICY_SLUG } from '../../../api/src/global-page-paths.ts';

interface ShellSite {
  name: string;
  slug: string;
  connectionPhone: string;
  supportPhone: string;
  connectionHours?: string;
  callbackWithinMinutes?: number;
  publicDisplay?: SitePublicDisplay;
}

export interface HomeShellOptions extends HomeRenderOptions {
  city?: { slug: string; name: string };
  routeCity?: string;
  localSections?: string[];
  addressPageSlug?: string;
  supportPageSlug?: string;
  citySwitchPath?: string;
  menuSupportContact?: boolean;
  routes?: readonly { path: string }[];
}

const phoneHref = (phone: string) => {
  const href = `tel:${phone.replace(/[^+\d]/g, '')}`;
  if (!/^tel:\+?[0-9]{10,15}$/.test(href)) throw new Error('Некорректный телефон сайта.');
  return href;
};
const image = (path: string, options: HomeRenderOptions, width: number, height = width, className = '') =>
  `<img${className ? ` class="${className}"` : ''} src="${homeHtml((options.asset ?? (value => value))(path))}" width="${width}" height="${height}" alt="">`;
const icon = (name: string, options: HomeRenderOptions, size: number, className = '') =>
  image(`/images/navigation/${name}.svg`, options, size, size, className);
const responsiveIcon = (name: string, mobileName: string, options: HomeRenderOptions, size: number) => {
  const mobileSrc = (options.asset ?? (value => value))(`/images/navigation/${mobileName}.svg`);
  return `<picture><source media="(max-width: 620px)" srcset="${homeHtml(mobileSrc)}">${icon(name, options, size)}</picture>`;
};
const link = (label: string, href: string, options: HomeShellOptions, attrs = '', className = '') =>
  `<a${className ? ` class="${className}"` : ''}${options.interactive === false ? ' aria-disabled="true"' : ` href="${homeHtml(href)}"${attrs}`}>${label}</a>`;
const button = (label: string, options: HomeShellOptions, attrs: string, className = '') =>
  `<button type="button"${className ? ` class="${className}"` : ''}${options.interactive === false ? ' disabled' : attrs}>${label}</button>`;
const hasRoute = (options: HomeShellOptions, path: string) => options.routes?.some(route => route.path === path);
const service = (label: string, key: 'internet' | 'internet_tv', options: HomeShellOptions, className = '') => options.city
  ? link(label, cityServicePath(options.city.slug, key), options, ` data-city-context-service="${key}"`, className)
  : button(label, options, ` data-city-choice-trigger data-city-choice-service="${key}" data-city-context-service="${key}" aria-haspopup="dialog"`, className);

function catalogLink(label: string, key: 'all' | 'internet' | 'internet_tv', options: HomeShellOptions) {
  const attrs = ` data-city-context-catalog="${key}"`;
  return options.city
    ? link(label, cityCatalogPath(options.city.slug, key), options, attrs)
    : button(label, options, ` data-city-choice-trigger data-city-choice-catalog="${key}"${attrs} aria-haspopup="dialog"`);
}

function cityPageLink(label: string, slug: string, options: HomeShellOptions, className = '') {
  const attrs = ` data-city-context-address="${homeHtml(slug)}"`;
  return options.city
    ? link(label, `/${options.city.slug}/${slug}`, options, attrs, className)
    : button(label, options, ` data-city-choice-trigger data-city-choice-path="${homeHtml(slug)}"${attrs} aria-haspopup="dialog"`, className);
}

function anchor(label: string, key: string, options: HomeShellOptions, className = '') {
  if (key === 'movix') {
    const href = hasRoute(options, '/movix') ? '/movix' : options.localSections?.includes(key) ? '#movix' : '/#movix';
    return link(label, href, options, '', className);
  }
  if (key === 'faq' && hasRoute(options, '/faq')) return link(label, '/faq', options, '', className);
  if (key === 'address-check' && options.addressPageSlug) {
    return cityPageLink(label, options.addressPageSlug, options, className);
  }
  const attrs = ` data-city-context-anchor="${key}"${key === 'address-check' ? ' data-address-focus' : ''}`;
  // A full path clears an existing category query, including on the city's own page.
  if (key !== 'tariffs' && options.localSections?.includes(key)) {
    return link(label, `#${key}`, options, ` data-current-section${attrs}`, className);
  }
  return options.city
    ? link(label, `/${options.city.slug}#${key}`, options, attrs, className)
    : button(label, options, ` data-city-choice-trigger data-city-choice-anchor="${key}"${attrs} aria-haspopup="dialog"`, className);
}

function supportLink(label: string, site: ShellSite, options: HomeShellOptions, className = '') {
  if (options.interactive !== false && options.supportPageSlug) {
    return cityPageLink(label, options.supportPageSlug, options, className);
  }
  return link(label, phoneHref(site.supportPhone), options, '', className);
}
const callback = (options: HomeShellOptions) =>
  button('Заказать звонок', options, ' data-callback-trigger aria-haspopup="dialog" aria-controls="site-callback"', 'gh-callback');
const brand = (options: HomeShellOptions) =>
  link(image('/images/figma/domru-logo.png', options, 2071, 682), '/', options, ' aria-label="Дом.ру — главная"', 'gh-brand');

function cityButton(options: HomeShellOptions, className: string) {
  const name = homeHtml(options.city?.name || 'Выберите город');
  const content = `${icon('pin', options, 16)}<span data-current-city-label>${name}</span>${icon('chevron', options, 14, 'gh-city-chevron')}<span class="gh-sr-only"> — выбрать город</span>`;
  return button(content, options, ' data-city-choice-trigger aria-haspopup="dialog" aria-controls="site-city-picker"', className);
}

function subscriberPhoneAttributes(site: ShellSite, caption: string) {
  return ` data-support-phone="${homeHtml(publicPhoneLabel(site.supportPhone))}" data-support-phone-href="${homeHtml(phoneHref(site.supportPhone))}" data-support-phone-caption="${homeHtml(caption)}"`;
}

function headerPhone(site: ShellSite, display: SitePublicDisplay, options: HomeShellOptions, support = false, className = '') {
  const phone = support ? site.supportPhone : site.connectionPhone;
  const number = homeHtml(publicPhoneLabel(phone));
  const supportCaption = `Техподдержка, ${compactConnectionHours(display.supportHours)}`;
  const caption = support ? compactConnectionHours(display.supportHours) : `Звонки ${compactConnectionHours(display.connectionHours)}`;
  const content = `${icon('phone', options, 22, 'gh-phone-icon gh-phone-icon-desktop')}${icon('mobile-phone', options, 18, 'gh-phone-icon gh-phone-icon-mobile')}
    <span class="gh-phone-copy"><span data-phone-value>${number}</span><span class="gh-phone-caption" data-phone-caption>${homeHtml(caption)}</span></span>`;
  const attrs = support ? ` aria-label="Техническая поддержка: ${number}"` : subscriberPhoneAttributes(site, supportCaption);
  return link(content, phoneHref(phone), options, attrs, `gh-phone${support ? '' : ' subscriber-phone'}${className ? ` ${className}` : ''}`);
}

function compactMenuPhone(site: ShellSite, display: SitePublicDisplay, options: HomeShellOptions) {
  const support = options.menuSupportContact === true;
  const phone = support ? site.supportPhone : site.connectionPhone;
  const number = homeHtml(publicPhoneLabel(phone));
  const caption = homeHtml(support ? display.supportHours : display.connectionHours);
  const handset = icon('menu-support-phone', options, 20, 'gh-menu-handset');
  const content = `${handset}<span class="gh-phone-copy">
    <span class="gh-menu-phone-label">Подключение:</span><span data-phone-value>${number}</span><span data-phone-caption>${caption}</span>
  </span>`;
  const attrs = ` data-menu-contact="${support ? 'support' : 'connection'}"${support ? ` aria-label="Техническая поддержка: ${number}"` : subscriberPhoneAttributes(site, display.supportHours)}`;
  return link(content, phoneHref(phone), options, attrs, support ? 'gh-menu-phone gh-menu-phone-compact' : 'gh-menu-phone gh-menu-phone-compact subscriber-phone');
}

function mobileSupportPhone(site: ShellSite, display: SitePublicDisplay, options: HomeShellOptions) {
  const number = homeHtml(publicPhoneLabel(site.supportPhone));
  const content = `<span class="gh-phone-copy">
    <span class="gh-menu-phone-label">Поддержка:</span><span data-phone-value>${number}</span><span data-phone-caption>${homeHtml(display.supportHours)}</span>
  </span>`;
  return link(content, phoneHref(site.supportPhone), options, ` aria-label="Техническая поддержка: ${number}"`, 'gh-menu-phone gh-menu-phone-mobile');
}

function information(site: ShellSite, options: HomeShellOptions, mobile = false) {
  const row = (label: string, glyph: string) => mobile
    ? `<span>${label}</span>${responsiveIcon('arrow', 'mobile-chevron-right', options, 16)}`
    : `${icon(glyph, options, 16, 'gh-information-leading')}<span>${label}</span>${icon('arrow', options, 16, 'gh-information-compact-arrow')}`;
  const label = `Информация${icon('chevron', options, 14, 'gh-information-chevron')}`;
  if (options.interactive === false) return button(label, options, '', 'gh-info-preview');
  const speed = hasRoute(options, '/proverit-skorost-interneta') ? link(row('Проверить скорость', 'information-speed'), '/proverit-skorost-interneta', options) : '';
  const account = hasRoute(options, '/lichnyy-kabinet-dom-ru') ? link(row('Личный кабинет', 'information-account'), '/lichnyy-kabinet-dom-ru', options) : '';
  return `<details class="gh-information${mobile ? ' gh-information-mobile' : ''}">
    <summary>${label}</summary>
    <div class="gh-information-links">
      ${mobile ? '' : supportLink(row('Техническая поддержка', 'support'), site, options)}
      ${anchor(row('Вопросы и ответы', 'information-faq'), 'faq', options)}
      ${speed}${account}
    </div>
  </details>`;
}

function renderMobileMenu(site: ShellSite, display: SitePublicDisplay, options: HomeShellOptions) {
  const row = (label: string) => `<span>${label}</span>${responsiveIcon('arrow', 'mobile-chevron-right', options, 16)}`;
  const address = anchor(`<span class="gh-menu-card-copy"><strong>Проверить подключение</strong><span>Покажем, есть ли Дом.ру по вашему адресу.</span></span>${responsiveIcon('arrow', 'mobile-chevron-right', options, 18)}`, 'address-check', options, 'gh-menu-card');
  return `<dialog id="site-menu" class="gh-menu" data-header-menu aria-labelledby="site-menu-title">
    <h2 class="gh-sr-only" id="site-menu-title">Меню</h2>
    <div class="gh-menu-mobile-header">
      <div class="gh-utility">${cityButton(options, 'gh-city-trigger')}</div>
      <div class="gh-main-row">
        ${brand(options)}
        <div class="gh-actions">
          ${headerPhone(site, display, options, options.menuSupportContact === true)}
          <button type="button" class="gh-menu-close gh-menu-trigger" data-header-dialog-close aria-label="Закрыть меню">${icon('mobile-close', options, 22)}</button>
        </div>
      </div>
    </div>
    <div class="gh-menu-top">
      ${brand(options)}
      <button type="button" class="gh-menu-close" data-header-dialog-close aria-label="Закрыть меню">${icon('close', options, 22)}</button>
    </div>
    <div class="gh-menu-body">
      ${cityButton(options, 'gh-menu-city')}
      ${address}
      <nav class="gh-menu-nav" aria-label="Мобильная навигация">
        ${catalogLink(row('Все тарифы'), 'all', options)}
        ${catalogLink(row('Домашний интернет'), 'internet', options)}
        ${catalogLink(row('Интернет + ТВ'), 'internet_tv', options)}
        ${supportLink(row('Техническая поддержка'), site, options)}
        ${anchor(row('Movix'), 'movix', options)}
        ${information(site, options, true)}
      </nav>
      ${compactMenuPhone(site, display, options)}
      ${mobileSupportPhone(site, display, options)}
      <div class="gh-menu-action">${callback(options)}</div>
    </div>
  </dialog>`;
}

function checkSite(site: ShellSite, options: HomeShellOptions) {
  phoneHref(site.connectionPhone);
  phoneHref(site.supportPhone);
  if (options.city) cityServicePath(options.city.slug, 'internet');
  return publicDisplayForCatalog(site);
}

export function renderHomeHeader(site: ShellSite, options: HomeShellOptions = {}): string {
  const display = checkSite(site, options);
  const mobileSupport = options.menuSupportContact === true;
  return `<header class="gh-header" data-site-header data-route-city="${homeHtml(options.routeCity || '')}" data-site-slug="${homeHtml(site.slug)}" data-city-switch-path="${homeHtml(options.citySwitchPath || '')}">
    <div class="gh-utility">
      ${cityButton(options, 'gh-city-trigger')}
      <div class="gh-utility-links">
        ${anchor(`${icon('search', options, 16)}Проверка подключения`, 'address-check', options)}
        ${supportLink(`${icon('support', options, 16)}Техническая поддержка`, site, options)}
      </div>
    </div>
    <div class="gh-main-row">
      ${brand(options)}
      <nav class="gh-navigation" aria-label="Основная навигация">
        ${catalogLink('Все тарифы', 'all', options)}
        ${catalogLink('Домашний интернет', 'internet', options)}
        ${catalogLink('Интернет + ТВ', 'internet_tv', options)}
        ${anchor('Movix', 'movix', options)}
        ${information(site, options)}
      </nav>
      <div class="gh-actions">
        ${headerPhone(site, display, options, false, mobileSupport ? 'gh-phone-wide-only' : '')}
        ${mobileSupport ? headerPhone(site, display, options, true, 'gh-phone-mobile-only') : ''}
        ${callback(options)}
        ${button(responsiveIcon('menu', 'mobile-menu', options, 24), options, ' data-menu-trigger aria-haspopup="dialog" aria-controls="site-menu" aria-expanded="false" aria-label="Открыть меню"', 'gh-menu-trigger')}
      </div>
    </div>
    ${options.interactive === false ? '' : renderMobileMenu(site, display, options)}
  </header>`;
}

export function renderHomeFooter(site: ShellSite, options: HomeShellOptions = {}): string {
  const display = checkSite(site, options);
  const footerOptions = { ...options, localSections: [] };
  const columns = siteFooterGroups.map(group => {
    const links = group.items
      .filter(item => !('path' in item) || (options.routes ? hasRoute(options, item.path) : 'required' in item))
      .map(item => {
        if ('service' in item) return service(item.label, item.service, footerOptions);
        if ('anchor' in item) return anchor(item.label, item.anchor, footerOptions);
        if ('path' in item) return link(item.label, item.path, footerOptions);
        return supportLink(item.label, site, footerOptions);
      }).join('');
    return links ? `<div class="gh-footer-column"><strong>${group.title}</strong>${links}</div>` : '';
  }).join('');
  const connection = link(homeHtml(publicPhoneLabel(site.connectionPhone)), phoneHref(site.connectionPhone), options);
  const supportPhone = link(homeHtml(publicPhoneLabel(site.supportPhone)), phoneHref(site.supportPhone), options);
  const apply = button(homeHtml(display.footerCtaText), options, ' data-callback-trigger aria-haspopup="dialog"', 'gh-footer-apply');
  const cookiePolicyPath = hasRoute(options, '/' + COOKIE_POLICY_SLUG) ? '/' + COOKIE_POLICY_SLUG : '/' + LEGACY_COOKIE_POLICY_SLUG;
  const documents = [
    ['Политика конфиденциальности', '/politika-konfidencialnosti'],
    ['Согласие на обработку персональных данных', '/soglasie-na-obrabotku-personalnyh-dannyh'],
    ['Политика cookie', cookiePolicyPath],
  ].map(([label, href]) => link(label, href, options)).join('');
  const legalCopy = homeHtml(display.footerLegalText).replace(/(^|[\s(:])dom\.ru(?=$|[\s),;!?]|\.(?=$|[\s),;!?]))/g, `$1${link('dom.ru', 'https://dom.ru/', options, ' target="_blank" rel="noopener noreferrer"')}`);
  return `<footer class="gh-footer" data-general-home-footer>
    <div class="gh-contact-strip">
      <div><span>Подключение</span>${connection}<span>${homeHtml(display.connectionHours)}</span></div>
      <div><span>Техническая поддержка</span>${supportPhone}<span>${homeHtml(display.supportHours)}</span></div>
      ${apply}
    </div>
    <div class="gh-footer-divider"></div>
    <div class="gh-footer-content">
      ${brand(options)}
      <nav class="gh-footer-links" aria-label="Навигация в подвале">${columns}</nav>
    </div>
    <div class="gh-footer-divider"></div>
    <div class="gh-footer-legal">
      <nav aria-label="Юридические документы">${documents}</nav>
      <div class="gh-footer-information">
        <p>Материалы сайта носят информационный характер и не являются публичной офертой (ст. 437 ГК РФ).</p>
        <p>${legalCopy}</p>
      </div>
    </div>
  </footer>`;
}
