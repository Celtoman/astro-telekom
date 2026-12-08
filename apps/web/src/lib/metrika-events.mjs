// Event parameters come only from application-owned categories and catalog slugs.
const allowed = {
  tariff_connect_click: ['tariff_slug', 'placement'], address_check_started: ['form', 'tariff_slug'],
  address_check_completed: ['form', 'tariff_slug', 'outcome'], alternative_offers_click: ['placement'],
  lead_form_open: ['form', 'tariff_slug', 'placement'], lead_created: ['form', 'tariff_slug', 'lead_kind', 'placement'],
  phone_connect_click: ['placement'], phone_support_click: ['placement'], account_outbound_click: ['account_type', 'placement'],
  city_selected: ['city', 'placement', 'selection'], tariff_details_click: ['tariff_slug', 'placement'],
  tariff_catalog_click: ['placement', 'destination'], address_input_started: ['form'], lead_phone_completed: ['form', 'tariff_slug', 'placement'],
  legal_document_open: ['form', 'document_type'], support_page_click: ['placement'], social_channel_click: ['placement', 'channel'],
  app_store_click: ['placement', 'store'], speed_test_click: ['placement'], tariff_configuration_changed: ['tariff_slug', 'option'],
};
const seenByCounter = new Map();

export function trackGoal(id, params = {}, leadId) {
  try {
    const win = globalThis.window;
    const cfg = win?.__siteMetrika;
    if (!cfg || cfg.failed || !cfg.events.includes(id) || !Object.hasOwn(allowed, id) || typeof win.ym !== 'function') return;
    if (id === 'lead_created') {
      if (typeof leadId !== 'string' || !leadId.trim()) return;
      const key = 'provider:metrika:leads:' + cfg.counterId;
      let seen = seenByCounter.get(key);
      if (!seen) {
        seen = new Set();
        try {
          const values = JSON.parse(win.sessionStorage.getItem(key) || '[]');
          if (Array.isArray(values)) for (const value of values.slice(-128)) if (typeof value === 'string') seen.add(value);
        } catch { /* Memory still covers the active page. */ }
        seenByCounter.set(key, seen);
      }
      if (seen.has(leadId)) return;
      seen.add(leadId);
      if (seen.size > 128) seen.delete(seen.values().next().value);
      try { win.sessionStorage.setItem(key, JSON.stringify([...seen])); } catch { /* optional storage */ }
    }
    const clean = { page_type: cfg.pageType, path: cfg.path };
    if (cfg.city) clean.source_city = cfg.city;
    for (const name of allowed[id]) {
      const value = params[name];
      if (typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,159}$/i.test(value)) clean[name] = value;
    }
    win.ym(cfg.counterId, 'reachGoal', id, clean);
  } catch { /* Measurement must not interrupt navigation, forms or payment calculation. */ }
}

export function goalPlacement(element) {
  for (const [selector, value] of [
    ['[data-tariff-fixed-quote]', 'sticky_panel'], ['[data-tariff-quote-panel]', 'configurator'],
    ['[data-tariff-payments]', 'tariff_payments'], ['#contacts', 'contacts'], ['[data-comparison-row]', 'comparison'], ['[data-collection-card]', 'tariff_card'],
    ['[data-header-menu]', 'menu'], ['[data-site-header]', 'header'], ['[data-general-home-footer]', 'footer'],
    ['[data-address-result-dialog]', 'address_result'], ['[data-callback-dialog]', 'callback'],
    ['[data-support-block]', 'support'], ['[data-account-block]', 'account'],
  ]) if (element?.closest?.(selector)) return value;
  return 'page';
}

export function formEpisode(form, params) {
  let opened = false, completed = false;
  return {
    reset() { opened = false; completed = false; },
    open() { if (!opened) { opened = true; trackGoal('lead_form_open', { ...params(), form }); } },
    phone(valid) { if (valid && !completed) { completed = true; trackGoal('lead_phone_completed', { ...params(), form }); } },
    saved(id, lead_kind) { trackGoal('lead_created', { ...params(), form, lead_kind }, id); },
  };
}
