import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { METRIKA_EVENT_IDS, defaultMetrikaConfig } from '../apps/api/src/metrika-model.ts';
import { resolveMetrikaConfig, metrikaBootstrap } from '../apps/web/src/lib/metrika-bootstrap.mjs';
import { trackGoal, formEpisode } from '../apps/web/src/lib/metrika-events.mjs';
import { goalForLink } from '../apps/web/src/lib/metrika-links.mjs';

const page = { pageType: 'CITY_HOME', path: '/kazan', city: 'kazan' };

test('only the published configuration can override historical counter settings', () => {
  const draft = defaultMetrikaConfig();
  assert.equal(resolveMetrikaConfig(draft, '111', METRIKA_EVENT_IDS), null);
  assert.equal(resolveMetrikaConfig(undefined, '', METRIKA_EVENT_IDS), null);
  assert.equal(resolveMetrikaConfig(undefined, 'x', METRIKA_EVENT_IDS), null);
  assert.equal(resolveMetrikaConfig(undefined, '111', METRIKA_EVENT_IDS).events.length, 20);
  draft.enabled = true;
  draft.counterId = '123';
  draft.events.city_selected = false;
  const config = resolveMetrikaConfig(draft, '111', METRIKA_EVENT_IDS);
  assert.equal(config.counterId, 123);
  assert.equal(config.events.includes('city_selected'), false);
  assert.equal(metrikaBootstrap(null, page), undefined);
});

test('bootstrap loads once, queues bounded calls and initializes one page view with sanitized attribution', () => {
  const scripts = [], timers = [];
  const doc = { createElement: () => ({}), head: { appendChild: script => scripts.push(script) }, referrer: 'https://other.invalid/private?phone=123' };
  const ctx = { window: {}, document: doc, location: { origin: 'https://test.invalid' }, URL, setTimeout: fn => timers.push(fn) };
  const source = metrikaBootstrap({ counterId: 123, events: ['lead_created'] }, page);
  runInNewContext(source, ctx);
  runInNewContext(source, ctx);
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].async, true);
  assert.equal(ctx.window.ym.a[0][2].webvisor, false);
  const opts = ctx.window.ym.a[0][2];
  assert.equal(ctx.window.ym.a.length, 1);
  assert.equal(ctx.window.ym.a[0][1], 'init');
  assert.equal(opts.url, 'https://test.invalid/kazan');
  assert.equal(opts.referrer, 'https://other.invalid/');
  assert.equal(opts.ecommerce, 'dataLayer');
  assert.equal(opts.clickmap && opts.accurateTrackBounce && opts.trackLinks, true);
  assert.equal(opts.defer, undefined);
  assert.ok(Array.isArray(ctx.window.dataLayer));
  for (let i = 0; i < 100; ++i) ctx.window.ym(123, 'reachGoal', 'lead_created');
  assert.equal(ctx.window.ym.a.length, 65);
  scripts[0].onerror();
  assert.equal(ctx.window.__siteMetrika.failed, true);
  assert.equal(ctx.window.ym.a.length, 0);
});

test('Metrika reuses the loaded tag, keeps the data layer and strips private URL fields', () => {
  const calls = [], layer = [{ ready:true }];
  const window = { dataLayer: layer, ym: (...args) => calls.push(args) };
  const document = { scripts: [{src:'https://mc.yandex.ru/metrika/tag.js'}],
    referrer:'https://example.test/other?email=private#address' };
  const location = { origin:'https://test.invalid', href:'https://test.invalid/kazan?utm_source=ads&phone=secret&yclid=123#private' };
  runInNewContext(metrikaBootstrap({counterId:123,events:[]},page), { window, document, location, URL });
  assert.equal(window.dataLayer,layer);
  assert.equal(calls.length,1);
  assert.equal(calls[0][2].url,'https://test.invalid/kazan?utm_source=ads&yclid=123');
  assert.equal(calls[0][2].referrer,'https://example.test/');
  assert.doesNotMatch(JSON.stringify(calls),/private|secret|address/);
});

function useCounter(t, counterId = 123) {
  const calls = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const win = { __siteMetrika: { ...page, events: [...METRIKA_EVENT_IDS], counterId }, ym: (...args) => calls.push(args) };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
  t.after(() => previous ? Object.defineProperty(globalThis, 'window', previous) : delete globalThis.window);
  return { win, calls };
}

test('each of the 20 approved IDs dispatches individually, honors its toggle, and removes extra parameters', t => {
  const { win, calls } = useCounter(t);
  for (const id of METRIKA_EVENT_IDS) {
    win.__siteMetrika.events = [];
    trackGoal(id, { phone: 'secret' }, 'local-receipt');
    assert.equal(calls.length, 0);
    win.__siteMetrika.events = [id];
    trackGoal(id, { phone: 'secret', website: 'untrusted', referrer: 'example.com', address: 'private' }, 'local-receipt');
    assert.deepEqual(calls.splice(0), [[123, 'reachGoal', id, { page_type: 'CITY_HOME', path: '/kazan', source_city: 'kazan' }]]);
  }
  trackGoal('lead_form_submit');
  trackGoal('phone_click');
  assert.equal(calls.length, 0);
});

test('one form episode opens once, validates once and counts one nonblank confirmed lead ID per counter', t => {
  const { win, calls } = useCounter(t, 222);
  Object.defineProperty(win, 'sessionStorage', { get() { throw new Error('disabled'); } });
  const episode = formEpisode('callback', () => ({ tariff_slug: 'internet-500', placement: 'header' }));
  episode.open(); episode.open(); episode.phone(false); episode.phone(true); episode.phone(true);
  for (const id of [null, '', '  ', 1, 'db-id', 'db-id']) episode.saved(id, 'callback_consultation');
  assert.deepEqual(calls.map(c => c[2]), ['lead_form_open', 'lead_phone_completed', 'lead_created']);
  assert.doesNotMatch(JSON.stringify(calls), /db-id/);
  episode.reset(); episode.open(); episode.phone(true);
  assert.equal(calls.length, 5);
  win.ym = () => { throw new Error('SDK unavailable'); };
  assert.doesNotThrow(() => episode.saved('second', 'callback_consultation'));
});

test('links emit by their actual public action and preserve only catalog context', () => {
  const contacts = { supportPhone: '8 (800) 100-10-10', connectionPhone: '8 (800) 200-20-20' };
  const classify = (href, dataset = {}, matchedSelectors = []) => {
    const link = { href, dataset, matches: s => matchedSelectors.includes(s), closest: s => matchedSelectors.includes(s) ? link : null };
    return goalForLink(link, 'https://test.invalid/kazan', contacts);
  };
  const cases = [
    ['tel:+78001001010', {}, [], 'phone_support_click'], ['tel:+78002002020', {}, [], 'phone_connect_click'],
    ['https://newlkb2b.dom.ru/lk', { accountType: 'business' }, [], 'account_outbound_click'],
    ['https://tarifnik.ru/?address=private', {}, ['[data-provider-action]'], 'alternative_offers_click'],
    ['/kazan/internet', { metrikaTariff: 'internet' }, ['[data-collection-card]'], 'tariff_details_click'],
    ['/kazan', { cityContextCatalog: 'all' }, [], 'tariff_catalog_click'], ['/#tariffs', {}, [], 'tariff_catalog_click'],
    ['/kazan', { metrikaCatalog: 'all' }, [], 'tariff_catalog_click'],
    ['/privacy', { legalDocument: 'PRIVACY' }, ['[data-callback-form]'], 'legal_document_open'],
    ['/kazan/tehpodderzhka', {}, [], 'support_page_click'], ['https://vk.me/domru', {}, [], 'social_channel_click'],
    ['https://www.rustore.ru/catalog/app/example', {}, ['[data-support-block], [data-account-block]'], 'app_store_click'], ['/proverit-skorost-interneta', {}, [], 'speed_test_click'],
  ];
  for (const [href, dataset, selectors, expected] of cases) {
    const [event, params] = classify(href, dataset, selectors);
    assert.equal(event, expected);
    assert.doesNotMatch(JSON.stringify(params), /https|private|7800/);
  }
  for (const href of ['/kazan/internet', '/kazan?category=INTERNET#tariffs', '/lichnyy-kabinet-dom-ru', 'https://unknown.invalid/#tariffs', 'https://www.rustore.ru/catalog/app/example', 'tel:+79997776655']) {
    assert.equal(classify(href), undefined);
  }
  assert.equal(classify('/privacy', { legalDocument: 'PRIVACY' }), undefined);
});
