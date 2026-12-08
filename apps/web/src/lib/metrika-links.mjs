import { goalPlacement, trackGoal } from './metrika-events.mjs';

const channels = new Map([['vk.com', 'vk'], ['vk.me', 'vk'], ['ok.ru', 'ok'], ['t.me', 'telegram'], ['telegram.me', 'telegram']]);
const stores = new Map([['play.google.com', 'google_play'], ['rustore.ru', 'rustore'], ['appgallery.huawei.com', 'appgallery']]);
const phone = value => String(value ?? '').replace(/\D/g, '').replace(/^8(?=\d{10}$)/, '7');

export function goalForLink(link, pageUrl, contacts) {
  const url = new URL(link.href, pageUrl);
  const placement = goalPlacement(link);
  if (url.protocol === 'tel:') {
    const number = phone(url.pathname);
    if (!number) return;
    if (number === phone(contacts.supportPhone)) return ['phone_support_click', { placement }];
    if (number === phone(contacts.connectionPhone)) return ['phone_connect_click', { placement }];
    return;
  }
  if (!['https:', 'http:'].includes(url.protocol)) return;
  if (link.dataset.legalDocument) {
    const form = link.closest('[data-callback-form]') ? 'callback' : link.closest('[data-home-callback-form]') ? 'help'
      : link.closest('[data-lead-form]') ? 'address' : null;
    if (form && ['PRIVACY', 'PERSONAL_DATA_CONSENT'].includes(link.dataset.legalDocument)) {
      return ['legal_document_open', { form, document_type: link.dataset.legalDocument }];
    }
    return;
  }
  if (url.origin === new URL(pageUrl).origin) {
    if (link.dataset.metrikaTariff) return ['tariff_details_click', { tariff_slug: link.dataset.metrikaTariff, placement }];
    const allTariffsSection = url.hash === '#tariffs' && !url.searchParams.has('category');
    if (link.dataset.cityContextCatalog === 'all' || link.dataset.metrikaCatalog === 'all' || allTariffsSection) {
      return ['tariff_catalog_click', { placement, destination: url.hash === '#tariffs' ? 'section' : 'page' }];
    }
    if (/\/tehpodderzhka\/?$/.test(url.pathname)) return ['support_page_click', { placement }];
    if (url.pathname === '/proverit-skorost-interneta') return ['speed_test_click', { placement }];
    return;
  }
  if (link.matches('[data-provider-action]')) return ['alternative_offers_click', { placement }];
  if (link.dataset.accountType) return ['account_outbound_click', { placement, account_type: link.dataset.accountType }];
  const host = url.hostname.replace(/^www\./, '');
  if (channels.has(host)) return ['social_channel_click', { placement, channel: channels.get(host) }];
  if (stores.has(host) && link.closest('[data-support-block], [data-account-block]')) {
    return ['app_store_click', { placement, store: stores.get(host) }];
  }
}

export function initializeMetrikaLinks() {
  if (!window.__siteMetrika) return;
  document.addEventListener('click', event => {
    const link = event.target instanceof Element && event.target.closest('a[href]');
    if (!link || link.getAttribute('aria-disabled') === 'true') return;
    const goal = goalForLink(link, location.href, document.body.dataset);
    if (goal) trackGoal(goal[0], goal[1]);
  }, { capture: true });
}
