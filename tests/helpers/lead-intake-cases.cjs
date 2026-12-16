// Synthetic A01 contracts. No live campaign, transport, credentials or customer data.
const { configurationSnapshot, quoteFingerprint, quoteTariffConfiguration } = require('../../apps/api/dist/tariff-configuration.service.js');
const { LEAD_CONSENT_VERSION } = require('../../apps/api/dist/lead-consent.js');

const now = '2026-12-16T08:00:00.000Z';
const tariff = {
  id: 'fixture-tariff', slug: 'giga-1000', name: 'Гига+ 1000', standardPrice: '1550', connectionFee: '1000',
  attributes: { router_installment_price: 486, router_installment_months: 12, srv_video_status: 'OPTIONAL',
    srv_video_price: 100, cctv_buyout_price: 1000, cctv_connection_price: 500 },
};
const configuration = configurationSnapshot(quoteTariffConfiguration(tariff, { router: 'INSTALLMENT', services: ['video'] }));
const fingerprint = quoteFingerprint(configuration);
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const suggestion = {
  value: 'г Казань, ул Учебная, д 1, к 2',
  unrestricted_value: 'Респ Татарстан, г Казань, ул Учебная, д 1, к 2',
  data: {
    region_fias_id: uuid(101), region_with_type: 'Респ Татарстан', region: 'Татарстан',
    city_fias_id: uuid(102), city: 'Казань', city_with_type: 'г Казань', street_fias_id: uuid(103), street: 'Учебная',
    fias_id: uuid(104), house_fias_id: uuid(104), house: '1', house_type: 'д', block: '2', block_type: 'к',
    stead: '', stead_fias_id: '', stead_type: '', settlement_fias_id: '', settlement: '', settlement_with_type: '',
    area_fias_id: '', area: '', area_with_type: '',
  },
};

const examples = [
  {
    type: 'connect_tariff', category: 'connection', form: 'address', placement: 'address_result', path: '/kazan/giga-1000',
    fields: { tariffSlug: tariff.slug, configuration: { selection: configuration.selection, fingerprint } },
    interest: { configuration: { ...configuration, fingerprint } },
    description: 'Подключение Дом.ру. Тариф «Гига+ 1000». Wi-Fi-роутер — 1 шт., рассрочка на 12 месяцев. Видеонаблюдение.',
  },
  {
    type: 'connect_open', category: 'connection', form: 'address', placement: 'address_result', path: '/kazan',
    description: 'Подключение Дом.ру. Нужно подобрать тариф.',
  },
  {
    type: 'callback', category: 'consultation', form: 'callback', placement: 'header', path: '/',
    fields: { comment: 'Можно вечером?\nПосле 18 часов.' },
    description: 'Консультация по подключению Дом.ру.',
  },
  {
    type: 'help', category: 'consultation', form: 'help', placement: 'inline', path: '/kazan',
    description: 'Помощь с подбором тарифа и подключением Дом.ру.',
  },
  {
    type: 'callback_tariff', category: 'consultation', form: 'callback', placement: 'tariff_card', path: '/sankt-peterburg',
    fields: { interestCitySlug: 'sankt-peterburg', interestTariffSlug: 'giga-1000', comment: 'Какая скорость доступна?' },
    interest: { tariffName: 'Гига+ 1000', offerCity: 'Санкт-Петербург', connectionCity: 'Казань', otherCity: true },
    description: 'Консультация по тарифу «Гига+ 1000». Город предложения — Санкт-Петербург. Город подключения — Казань. Уточнить местные условия.',
  },
  {
    type: 'router', category: 'equipment', form: 'callback', placement: 'page', path: '/wifi-router',
    fields: { routerModelKey: 'wave-plus', pageScope: 'GLOBAL', pageSlug: 'wifi-router', comment: 'Возможна рассрочка?' },
    interest: { modelKey: 'wave-plus', modelName: 'Wave Plus AX3000' },
    description: 'Консультация по покупке роутера Wave Plus AX3000.',
  },
  {
    type: 'movix', category: 'equipment', form: 'callback', placement: 'page', path: '/movix',
    fields: { movixModelKey: 'movix-pro', pageScope: 'GLOBAL', pageSlug: 'movix' }, interest: { modelKey: 'movix-pro', modelName: 'Movix Pro' },
    description: 'Заказ ТВ-приставки Movix Pro.',
  },
];

function intakeCases() {
  return examples.map(({ type, category, form, placement, path, fields = {}, interest = {}, description }, i) => {
    const formName = { address: 'address-result-dialog', callback: 'callback-dialog', help: 'home-connection-help' }[form];
    const reasonCode = form === 'address' ? 'new_connection' : 'callback_consultation';
    const check = {
      id: 'fixture-check-' + i, status: 'AVAILABLE', siteId: 'site-1', cityId: 'city-1',
      completedAt: '2026-12-16T07:59:00.000Z', address: suggestion.value,
      objectType: type === 'connect_open' ? 'house' : 'apartment',
      response: { integration: 'tarifnik', targetProviderId: '8', hasTargetProvider: true,
        hasAnyProvider: true, providers: { 8: 'Дом.ру' }, suggestion: structuredClone(suggestion) },
    };
    const input = {
      siteSlug: 'domru-site', citySlug: 'kazan', addressCheckId: check.id, phone: '+7 (900) 000-00-00',
      consentVersion: LEAD_CONSENT_VERSION, consentAccepted: true, submissionKey: uuid(i + 1),
      formName: type === 'movix' ? 'movix-order' : formName, placement, reasonCode, ...structuredClone(fields),
      session: {
        startedAt: '2026-12-16T07:58:00.000Z', viewedPages: ['/', path],
        firstTouch: { url: 'https://site.test/', utm: { utm_campaign: 'ad-first' } },
        lastTouch: { url: 'https://site.test' + path, utm: { utm_campaign: 'ad-last' } },
      },
    };
    return {
      type, now, check, input,
      expected: {
        record: { type, category, cityId: 'city-1', addressCheckId: check.id, phone: '79000000000',
          address: suggestion.value, formName: input.formName, placement, pageUrl: 'https://site.test' + path,
          subject: { type, ...structuredClone(interest) }, comment: fields.comment ?? null },
        checks: { coverage: 'AVAILABLE', phone: 'VALID', contract: 'NOT_FOUND', duplicate: false },
        event: { form, placement, lead_kind: reasonCode, ...(fields.tariffSlug ? { tariff_slug: fields.tariffSlug } : {}) },
        appeal: { utm_campaign: 'test', phone: '79000000000', belong_type: type === 'connect_open' ? 'house' : 'apartments',
          suggestion: structuredClone(suggestion), comment: description + (fields.comment ? '\n' + fields.comment : '') },
      },
    };
  });
}

module.exports = { intakeCases, tariff };
