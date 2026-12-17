import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeAddressChecks } from '../apps/web/src/lib/address-check-client.mjs';
import { initializeMetrikaLinks } from '../apps/web/src/lib/metrika-links.mjs';
import { METRIKA_EVENT_IDS } from '../apps/api/src/metrika-model.ts';

class Element extends EventTarget {
  children = [];
  dataset = {};
  nodes = new Map();
  attributes = new Map();
  classList = { toggle() {} };
  value = '';
  hidden = true;
  querySelector(selector) {
    return this.nodes.get(selector) ?? null;
  }
  querySelectorAll(selector) {
    return selector === '[role="option"]'
      ? this.children.filter((child) => child.getAttribute('role') === 'option')
      : (this.nodes.get(selector) ?? []);
  }
  add(selector) {
    const element = new Element();
    this.nodes.set(selector, element);
    return element;
  }
  setAttribute(key, value) {
    this.attributes.set(key, value);
  }
  getAttribute(key) {
    return this.attributes.get(key);
  }
  removeAttribute(key) {
    this.attributes.delete(key);
  }
  append(child) {
    this.children.push(child);
  }
  replaceChildren(...children) {
    this.children = children;
  }
  matches(selector) {
    return selector === '[data-provider-action]' && !!this.href;
  }
  closest(selector) {
    return this.href && ['a[href]', '[data-address-result-dialog]'].includes(selector) ? this : null;
  }
  focus() {}
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  }
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const submitted = (element) => element.dispatchEvent(new Event('submit', { cancelable: true }));
const response = (payload) => ({ ok: true, json: async () => payload });
const waiting = 'Проверка ещё идёт. Подождите, пожалуйста.';

async function fixture(t, routes = {}) {
  const document = new Element(),
    root = new Element(),
    window = new EventTarget();
  const form = root.add('[data-address-form]'),
    dialog = root.add('[data-address-result-dialog]');
  const input = form.add('input[name="address"]'),
    list = form.add('[data-address-suggestions]');
  const submit = form.add('[data-submit]'), hint = form.add('[data-address-hint]');
  form.add('[data-suggest-spinner]').hidden = true;
  const suggestRetry = form.add('[data-suggest-retry]');
  hint.parentElement = new Element();
  form.add('[data-form-result]');
  for (const selector of ['[data-result-heading]', '[data-lead-content]', '[data-lead-success]'])
    dialog.add(selector);
  dialog.add('[data-result-icon]').add('img');
  dialog.add('[data-technical-error]').add('[data-technical-message]');
  const panels = Object.fromEntries(
    ['TARGET_AVAILABLE', 'ALTERNATIVES_AVAILABLE', 'NO_PROVIDERS'].map((outcome) => [
      outcome,
      dialog.add('[data-business-outcome="' + outcome + '"]'),
    ]),
  );
  panels.ALTERNATIVES_AVAILABLE.add('[data-provider-list]');
  const alternative = panels.ALTERNATIVES_AVAILABLE.add('[data-provider-action]');
  dialog.nodes.set('[data-business-outcome], [data-technical-error]', [
    ...Object.values(panels),
    dialog.querySelector('[data-technical-error]'),
  ]);
  const retry = root.add('[data-retry-check]'),
    change = new Element();
  root.nodes.set('[data-change-address]', [change]);
  const lead = dialog.add('[data-lead-form]'),
    phone = lead.add('[data-phone-input]'),
    consent = lead.add('[data-lead-consent]');
  for (const selector of ['[data-phone-error]', '[data-lead-submit]', '[data-lead-submit-label]', '[data-lead-result]'])
    lead.add(selector);
  consent.form = lead;
  lead.add('[data-consent-hint]').hidden = true;
  lead.dataset.consentVersion = 'fixture';
  form.dataset = { apiUrl: 'https://fixture.invalid/api', siteSlug: 'fixture', citySlug: 'kazan', ...routes.pageContext };
  if (routes.quoteContextId) root.dataset.quoteContextId = routes.quoteContextId;
  form.elements = {};
  document.nodes.set('[data-address-check-root]', [root]);
  const trigger = new Element();
  let entryDialog, selection, external, other;
  if (routes.mobile) {
    window.matchMedia = () => ({ matches: true });
    selection = root.add('[data-address-selection]');
    external = selection.add('[data-selection-check]');
    selection.add('[data-selection-status]');
    selection.add('[data-selection-value]');
    selection.add('[data-selection-edit]');
    other = new Element();
    other.dataset.citySlug = 'perm';
    form.dataset.serviceType = 'INTERNET';
    trigger.dataset.serviceType = 'INTERNET_TV';
    trigger.after = other.after = function (node) { node.owner = this; };
  }
  if (routes.modal) {
    root.dataset.entryDialogId = 'address-entry';
    document.nodes.set('[data-address-dialog-trigger="address-entry"]', other ? [trigger, other] : [trigger]);
    entryDialog = root.add('[data-address-entry-dialog]');
    // A native dialog loses its open state before the close event is dispatched.
    entryDialog.close = () => {
      entryDialog.open = false;
      setImmediate(() => entryDialog.dispatchEvent(new Event('close')));
    };
  }
  document.createElement = () => new Element();
  document.createTextNode = (text) => ({ textContent: text });
  document.body = new Element();
  document.hidden = false;
  const goals = [],
    leads = [],
    addressRequests = [],
    checkSignals = [],
    checks = [];
  window.__siteMetrika = { counterId: 555, events: METRIKA_EVENT_IDS, pageType: 'CITY_HOME', path: '/kazan' };
  window.ym = (_id, _method, event, params) => goals.push({ event, params });
  const names = () => goals.map((g) => g.event);
  let observed = 0;
  const expectEvents = (...expected) => {
    assert.deepEqual(names().slice(observed), expected);
    observed = goals.length;
  };
  const records = {};
  async function fetch(url, options) {
    if (url.endsWith('/address-suggestions') && routes.suggest) return routes.suggest(JSON.parse(options.body));
    if (url.endsWith('/address-suggestions'))
      return response({ suggestions: routes.suggestions ?? [{ value: 'Казань 15', data: { house: '15' } }] });
    if (url.endsWith('/address-checks')) {
      addressRequests.push(JSON.parse(options.body));
      checkSignals.push(options.signal);
      return new Promise((resolve) => checks.push(resolve));
    }
    if (url.endsWith('/quote') && routes.quote) return routes.quote(options);
    if (url.endsWith('/decision-status') && routes.poll) return routes.poll(url, options);
    if (url.endsWith('/leads')) {
      leads.push(JSON.parse(options.body));
      if (routes.lead) return routes.lead(leads.length);
      if (leads.length === 1) throw new DOMException('response lost', 'TimeoutError');
      if (leads.length === 2) return response({});
      return response({ id: 'private-receipt', subscriberMode: true });
    }
    assert.fail('Unexpected request ' + url);
  }
  for (const [key, value] of Object.entries({
    document,
    window,
    Element,
    location: { href: 'https://fixture.invalid/kazan' },
    fetch,
  })) {
    records[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  t.after(() => {
    for (const [key, descriptor] of Object.entries(records)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  initializeMetrikaLinks();
  initializeAddressChecks();
  if (routes.modal) trigger.dispatchEvent(new Event('click'));
  const finish = async (index, outcome, extra = {}) => {
    checks[index](
      response({
        type: 'business',
        outcome,
        checkId: 'private-check',
        address: 'Казань 15',
        citySlug: 'kazan',
        ...extra,
      }),
    );
    await settle();
  };

  if (routes.manual) return { entryDialog, input, list, selection, external, form, trigger, other, dialog,
    checkSignals, addressRequests, checks, finish, leads, hint, names, retry, change, suggestRetry };
  submitted(form);
  submitted(lead);
  assert.deepEqual(names(), []);
  input.value = 'К';
  input.dispatchEvent(new Event('input'));
  input.value = 'Казань';
  input.dispatchEvent(new Event('input'));
  if (routes.clock) {
    routes.clock.tick(250);
    await settle();
  } else await new Promise((resolve) => setTimeout(resolve, 520));
  list.querySelectorAll('[role="option"]')[0].dispatchEvent(new Event('click'));
  submitted(form);
  const selectAgain = () => {
    input.value = 'Казань';
    input.dispatchEvent(new Event('input'));
    list.querySelectorAll('[role="option"]')[0].dispatchEvent(new Event('click'));
    submitted(form);
  };
  return {
    selectAgain, form, lead, finish, addressRequests, input, list, dialog, phone, consent, names, expectEvents,
    checks, leads, goals, retry, panels, change, alternative, document, window, submit, hint, checkSignals, trigger, entryDialog,
  };
}

async function timedFixture(t, routes = {}) {
  const clock = t.mock.timers;
  clock.enable({ apis: ['setTimeout'] });
  return { ...await fixture(t, { ...routes, clock }), clock };
}

test('slow address lookup shows a hint at five seconds only for the current attempt', async t => {
  const { clock, selectAgain, finish, hint, input, submit, dialog, checkSignals, expectEvents, leads } = await timedFixture(t);
  clock.tick(2000);
  selectAgain();
  const focus = t.mock.method(input, 'focus');
  assert.equal(checkSignals[0].aborted, true);
  assert.equal(submit.disabled, true);
  assert.equal(submit.textContent, 'Проверяем…');
  clock.tick(4999);
  assert.equal(hint.textContent, 'Адрес выбран.');
  clock.tick(1);
  assert.equal(hint.textContent, waiting);
  assert.equal(hint.parentElement.dataset.state, 'loading');
  await finish(0, 'NO_PROVIDERS');
  clock.tick(30_000);
  assert.equal(focus.mock.callCount(), 0);
  assert.equal(checkSignals.length, 2);
  assert.equal(hint.textContent, waiting);
  assert.equal(dialog.open, undefined);
  assert.equal(submit.disabled, true);
  expectEvents('address_input_started', 'address_check_started', 'address_input_started', 'address_check_started');
  await finish(1, 'TARGET_AVAILABLE');
  assert.equal(dialog.open, true);
  assert.equal(hint.textContent, 'Адрес выбран.');
  assert.equal(hint.parentElement.dataset.state, 'success');
  assert.equal(submit.disabled, false);
  expectEvents('address_check_completed');
  assert.equal(leads.length, 0);
});

test('a second submit neither restarts the pending check nor leaves a hint after a fast result', async t => {
  const { clock, form, finish, hint, checkSignals, expectEvents } = await timedFixture(t);
  submitted(form);
  assert.equal(checkSignals.length, 1);
  assert.equal(checkSignals[0].aborted, false);
  await finish(0, 'NO_PROVIDERS');
  clock.tick(5000);
  assert.equal(hint.textContent, 'Адрес выбран.');
  expectEvents('address_input_started', 'address_check_started', 'address_check_completed');
});

test('editing a slow address cancels the check and keeps the new hint despite a late response', async t => {
  const { clock, input, finish, hint, submit, dialog, checkSignals, expectEvents } = await timedFixture(t);
  clock.tick(5000);
  input.value = 'К';
  input.dispatchEvent(new Event('input'));
  assert.equal(checkSignals[0].aborted, true);
  await finish(0, 'TARGET_AVAILABLE');
  assert.equal(hint.textContent, '');
  assert.equal(submit.disabled, true);
  assert.equal(dialog.open, undefined);
  expectEvents('address_input_started', 'address_check_started', 'address_input_started');
});

test('closing or switching cities cancels the dialog check and clears the waiting hint', async t => {
  const { clock, form, input, entryDialog, trigger, finish, hint, submit, dialog, checkSignals, expectEvents } =
    await timedFixture(t, { modal: true });
  clock.tick(5000);
  assert.equal(hint.textContent, waiting);
  entryDialog.close();
  await settle();
  assert.equal(checkSignals[0].aborted, true);
  trigger.dispatchEvent(new Event('click'));
  assert.equal(hint.textContent, 'Адрес выбран.');
  assert.equal(submit.disabled, false);
  submitted(form);
  await finish(0, 'TARGET_AVAILABLE');
  clock.tick(5000);
  assert.equal(hint.textContent, waiting);
  trigger.dataset.citySlug = 'perm';
  trigger.dispatchEvent(new Event('click'));
  assert.equal(checkSignals[1].aborted, true);
  await finish(1, 'NO_PROVIDERS');
  assert.equal(input.value, '');
  assert.equal(submit.disabled, true);
  assert.equal(hint.textContent, 'Начните вводить город и адрес, затем выберите подходящий вариант.');
  assert.equal(dialog.open, undefined);
  expectEvents('address_input_started', 'address_check_started', 'address_check_started');
});

test('a late response cannot reopen a closed dialog or replace a new check before the close event', async t => {
  const { clock, form, entryDialog, trigger, finish, hint, dialog, checkSignals, expectEvents } =
    await timedFixture(t, { modal: true });
  entryDialog.close();
  await finish(0, 'TARGET_AVAILABLE');
  assert.equal(dialog.open, undefined);
  trigger.dispatchEvent(new Event('click'));
  submitted(form);
  clock.tick(5000);
  entryDialog.close();
  trigger.dispatchEvent(new Event('click'));
  assert.equal(hint.textContent, 'Адрес выбран.');
  assert.equal(checkSignals[1].aborted, true);
  submitted(form);
  await finish(1, 'NO_PROVIDERS');
  assert.equal(dialog.open, undefined);
  await finish(2, 'TARGET_AVAILABLE');
  assert.equal(dialog.open, true);
  expectEvents('address_input_started', 'address_check_started', 'address_check_started', 'address_check_started', 'address_check_completed');
});

test('a technical error waits for a manual retry and shows its progress in the entry dialog', async t => {
  const { clock, entryDialog, dialog, retry, finish, hint, checkSignals, expectEvents, leads } =
    await timedFixture(t, { modal: true });
  clock.tick(5000);
  await finish(0, undefined, { type: 'technical_error', code: 'ADDRESS_CHECK_FAILED', message: 'Повторите проверку.', retryable: true });
  clock.tick(30_000);
  assert.equal(checkSignals.length, 1);
  assert.equal(dialog.open, true);
  assert.equal(dialog.querySelector('[data-technical-error]').hidden, false);
  assert.equal(hint.textContent, 'Адрес выбран.');
  expectEvents('address_input_started', 'address_check_started');
  retry.dispatchEvent(new Event('click'));
  retry.dispatchEvent(new Event('click'));
  assert.equal(entryDialog.open, true);
  assert.equal(dialog.open, false);
  assert.equal(checkSignals.length, 2);
  clock.tick(5000);
  assert.equal(hint.textContent, waiting);
  await finish(1, 'TARGET_AVAILABLE');
  await settle();
  assert.equal(entryDialog.open, false);
  assert.equal(dialog.open, true);
  assert.equal(dialog.querySelector('[data-result-heading]').textContent, 'Дом.ру доступен');
  assert.equal(hint.textContent, 'Адрес выбран.');
  expectEvents('address_check_started', 'address_check_completed');
  assert.equal(leads.length, 0);
});

test('a rejected house preserves the text and requires choosing another suggestion', async t => {
  const { clock, addressRequests, checks, dialog, finish, form, input, list, hint } = await timedFixture(t, {
    suggestions: ['15', '16'].map(house => ({ value: 'Казань ' + house, data: { house } })),
  });
  clock.tick(5000);
  assert.equal(hint.textContent, waiting);
  checks[0]({ ok: false, status: 422 });
  await settle();
  assert.equal(hint.textContent, 'Не удалось проверить этот дом. Выберите другой вариант из списка.');
  assert.equal(input.value, 'Казань 15');
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.equal(form.querySelector('[data-submit]').disabled, true);
  assert.equal(dialog.open, undefined);
  submitted(form);
  assert.equal(addressRequests.length, 1);
  input.value = 'Казань';
  input.dispatchEvent(new Event('input'));
  const options = list.querySelectorAll('[role="option"]');
  assert.deepEqual(options.map(option => option.getAttribute('aria-label')), ['Казань 16']);
  options[0].dispatchEvent(new Event('click'));
  assert.equal(input.getAttribute('aria-invalid'), 'false');
  submitted(form);
  assert.equal(addressRequests[1].address, 'Казань 16');
  await finish(1, 'NO_PROVIDERS');
  assert.equal(dialog.querySelector('[data-result-heading]').textContent, 'Провайдеры не найдены');
});

test('address funnel reports only the actions and the current visible branch; lead retries share one receipt', async (t) => {
  const { selectAgain, lead, finish, dialog, phone, consent, names, expectEvents, checks, leads, goals, retry, panels, change, alternative, document } = await fixture(t);
  selectAgain();
  expectEvents('address_input_started', 'address_check_started', 'address_input_started', 'address_check_started');
  await finish(0, 'TARGET_AVAILABLE');
  assert.equal(dialog.open, undefined);
  checks[1]({ ok: false });
  await settle();
  assert.equal(dialog.open, true);
  expectEvents();
  submitted(lead);
  assert.equal(leads.length, 0);

  retry.dispatchEvent(new Event('click'));
  await finish(2, 'NO_PROVIDERS');
  assert.equal(panels.NO_PROVIDERS.hidden, false);
  assert.equal(goals.at(-1).params.outcome, 'NO_PROVIDERS');
  expectEvents('address_check_started', 'address_check_completed');

  change.dispatchEvent(new Event('click'));
  selectAgain();
  await finish(3, 'ALTERNATIVES_AVAILABLE', {
    actionUrl: 'https://tarifnik.ru/',
    providers: [{ id: 'p', name: 'Провайдер' }],
  });
  assert.equal(panels.ALTERNATIVES_AVAILABLE.hidden, false);
  assert.equal(alternative.href, 'https://tarifnik.ru/');
  assert.equal(alternative.rel, 'nofollow sponsored noopener noreferrer');
  assert.equal(panels.NO_PROVIDERS.hidden, true);
  assert.equal(goals.at(-1).params.outcome, 'ALTERNATIVES_AVAILABLE');
  const click = new Event('click');
  Object.defineProperty(click, 'target', { value: alternative });
  document.dispatchEvent(click);
  expectEvents(
    'address_input_started',
    'address_check_started',
    'address_check_completed',
    'alternative_offers_click',
  );

  change.dispatchEvent(new Event('click'));
  selectAgain();
  await finish(4, 'TARGET_AVAILABLE');
  assert.equal(panels.TARGET_AVAILABLE.hidden, false);
  assert.equal(goals.at(-1).params.outcome, 'TARGET_AVAILABLE');
  expectEvents('address_input_started', 'address_check_started', 'address_check_completed');
  phone.dispatchEvent(new Event('focus'));
  phone.value = '123';
  phone.dispatchEvent(new Event('input'));
  submitted(lead);
  expectEvents('lead_form_open');
  phone.value = '79991234567';
  phone.dispatchEvent(new Event('input'));
  phone.dispatchEvent(new Event('input'));
  consent.checked = true;
  consent.dispatchEvent(new Event('change'));
  for (let attempt = 0; attempt < 3; attempt++) {
    submitted(lead);
    await settle();
    assert.equal(names().includes('lead_created'), attempt === 2);
  }
  expectEvents('lead_phone_completed', 'lead_created');
  assert.equal(new Set(leads.map((l) => l.submissionKey)).size, 1);
  assert.equal(goals.at(-1).params.form, 'address');
  assert.equal(goals.at(-1).params.lead_kind, 'new_connection');
  assert.doesNotMatch(JSON.stringify(goals), /Казань|79991234567|private-(check|receipt)/);
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function submitPhone({ lead, phone, consent }) {
  phone.value = '79991234567';
  phone.dispatchEvent(new Event('input'));
  consent.checked = true;
  consent.dispatchEvent(new Event('change'));
  submitted(lead);
}

for (const outcome of ['success', 'failure']) {
  test('late lead ' + outcome + ' keeps the second address submission active', async (t) => {
    const first = deferred(), second = deferred(), polls = [];
    const view = await fixture(t, {
      lead: (count) => count === 1 ? first.promise : second.promise,
      poll: (url, options) => { polls.push([url, JSON.parse(options.body)]); return response({ complete: true }); },
    });
    const { lead, form, dialog, finish, selectAgain, phone, consent, leads, goals } = view;
    await finish(0, 'TARGET_AVAILABLE', { checkId: 'check-a' });
    submitPhone(view);
    assert.equal(leads.length, 1);
    dialog.close();
    selectAgain();
    await finish(1, 'TARGET_AVAILABLE', { checkId: 'check-b' });
    submitPhone(view);
    assert.equal(leads.length, 2);
    assert.notEqual(leads[0].submissionKey, leads[1].submissionKey);
    form.dataset.tariffSlug = 'second-tariff';
    if (outcome === 'success') first.resolve(response({ id: 'receipt-a' }));
    else first.reject(new Error('Ошибка первой заявки'));
    await settle();
    assert.equal(dialog.querySelector('[data-result-heading]').textContent, 'Дом.ру доступен');
    assert.equal(lead.querySelector('[data-lead-result]').textContent, '');
    assert.equal(phone.disabled, true);
    assert.equal(consent.disabled, true);
    assert.equal(lead.querySelector('[data-lead-submit]').disabled, true);
    submitted(lead);
    assert.equal(leads.length, 2);
    if (outcome === 'success') {
      assert.equal(goals.filter((g) => g.event === 'lead_created').at(-1).params.tariff_slug, undefined);
      await new Promise((resolve) => setTimeout(resolve, 1010));
      assert.deepEqual(polls, [['https://fixture.invalid/api/leads/receipt-a/decision-status', { submissionKey: leads[0].submissionKey }]]);
    }
    second.resolve(response({ id: 'receipt-b', subscriberMode: true }));
    await settle();
    assert.equal(dialog.querySelector('[data-result-heading]').textContent, 'Заявка отправлена');
  });
}

test('address check and lead POST preserve their original page context and selected service', async (t) => {
  const firstQuote = deferred();
  let quotes = 0;
  const view = await fixture(t, {
    pageContext: { pageSlug: 'address-a', pageScope: 'CITY' },
    quote: () => ++quotes === 1 ? firstQuote.promise : response({ selection: {}, fingerprint: 'quote-b' }),
    lead: (count) => response({ id: 'service-type-' + count, subscriberMode: true }),
  });
  const { form, dialog, finish, selectAgain, leads, addressRequests } = view;
  form.dataset.tariffSlug = 'tariff-a';
  form.dataset.serviceType = 'INTERNET_TV';
  await finish(0, 'TARGET_AVAILABLE', { checkId: 'check-a' });
  submitPhone(view);
  assert.equal(quotes, 1);
  assert.equal(leads.length, 0);
  form.dataset.serviceType = 'INTERNET';
  form.dataset.pageSlug = 'address-b';
  form.dataset.pageScope = 'GLOBAL';
  firstQuote.resolve(response({ selection: {}, fingerprint: 'quote-a' }));
  await settle();
  assert.equal(leads.length, 1);
  assert.equal(leads[0].serviceType, 'INTERNET_TV');

  dialog.close();
  form.dataset.tariffSlug = 'tariff-b';
  selectAgain();
  await finish(1, 'TARGET_AVAILABLE', { checkId: 'check-b' });
  submitPhone(view);
  await settle();
  const pageContext = ({ pageSlug, pageScope }) => [pageSlug, pageScope];
  const expectedPages = [['address-a', 'CITY'], ['address-b', 'GLOBAL']];
  assert.deepEqual(addressRequests.map(pageContext), expectedPages);
  assert.deepEqual(leads.map(pageContext), expectedPages);
  assert.deepEqual(leads.map(({ addressCheckId, tariffSlug, serviceType }) => [addressCheckId, tariffSlug, serviceType]), [
    ['check-a', 'tariff-a', 'INTERNET_TV'],
    ['check-b', 'tariff-b', 'INTERNET'],
  ]);
});

test('quote of a closed address form cannot submit the next checked address', async (t) => {
  const quote = deferred();
  let quoteSignal;
  const view = await fixture(t, { quote: ({ signal }) => { quoteSignal = signal; return quote.promise; } });
  const { form, dialog, finish, selectAgain, leads } = view;
  form.dataset.tariffSlug = 'tariff-a';
  await finish(0, 'TARGET_AVAILABLE', { checkId: 'check-a' });
  submitPhone(view);
  dialog.close();
  assert.equal(quoteSignal.aborted, true);
  form.dataset.tariffSlug = 'tariff-b';
  selectAgain();
  await finish(1, 'TARGET_AVAILABLE', { checkId: 'check-b' });
  quote.resolve(response({ selection: {}, fingerprint: 'quote-a' }));
  await settle();
  assert.equal(leads.length, 0);
  assert.equal(dialog.querySelector('[data-result-heading]').textContent, 'Дом.ру доступен');
});

for (const stage of ['headers', 'body']) {
  test('address quote deadline during ' + stage + ' keeps the selection and allows retry', async (t) => {
    const deadlines = [], requests = [];
    let bodyStarted = false;
    const nativeTimer = globalThis.setTimeout;
    t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
      const timer = nativeTimer(callback, ms, ...args);
      if (ms === 20000) deadlines.push({ ms, expire: callback, timer });
      return timer;
    });
    const clear = t.mock.method(globalThis, 'clearTimeout');
    const view = await fixture(t, {
      quote: (options) => {
        requests.push(options);
        if (requests.length > 1) return response({ selection: {}, fingerprint: 'recovered' });
        const pending = () => new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
        });
        if (stage === 'headers') return pending();
        return { ok: true, json: () => { bodyStarted = true; return pending(); } };
      },
      lead: () => response({ id: 'recovered-receipt', subscriberMode: true }),
    });
    const { lead, form, dialog, finish, leads, phone, consent } = view;
    await finish(0, 'TARGET_AVAILABLE', { checkId: 'original-check' });
    form.dataset.tariffSlug = 'original-tariff';
    submitPhone(view);
    await settle();
    assert.equal(bodyStarted, stage === 'body');
    assert.equal(deadlines.length, 1);
    assert.equal(deadlines[0].ms, 20000);
    deadlines[0].expire();
    await settle();
    assert.equal(leads.length, 0);
    assert.match(lead.querySelector('[data-lead-result]').textContent, /Не удалось рассчитать стоимость/);
    assert.equal(lead.querySelector('[data-lead-submit]').disabled, false);
    assert.equal(phone.disabled, false);
    assert.equal(phone.value.replace(/\D/g, ''), '79991234567');
    assert.equal(consent.checked, true);
    assert.equal(form.dataset.tariffSlug, 'original-tariff');
    assert.equal(dialog.open, true);
    submitted(lead);
    await settle();
    assert.equal(requests.length, 2);
    assert.ok(deadlines.every(({ timer }) => clear.mock.calls.some((call) => call.arguments[0] === timer)));
    assert.equal(leads.length, 1);
    assert.deepEqual(leads[0].configuration, { selection: {}, fingerprint: 'recovered' });
    assert.equal(leads[0].tariffSlug, 'original-tariff');
    assert.equal(leads[0].addressCheckId, 'original-check');
  });
}

test('configuration change during address quote cancels preparation and retries with the new selection', async (t) => {
  const view = await fixture(t, {
    quoteContextId: 'tariff-selection',
    quote: ({ signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
    lead: () => response({ id: 'selection-receipt', subscriberMode: true }),
  });
  const { window, form, lead, finish, leads, phone, consent } = view;
  await finish(0, 'TARGET_AVAILABLE', { checkId: 'same-address' });
  form.dataset.tariffSlug = 'demo-tariff';
  submitPhone(view);
  const updated = (configuration) => window.dispatchEvent(new CustomEvent('tariff-quote-updated', {
    detail: { dialogId: 'tariff-selection', tariffSlug: 'demo-tariff', configuration },
  }));
  updated(null);
  await settle();
  assert.equal(leads.length, 0);
  assert.match(lead.querySelector('[data-lead-result]').textContent, /Условия тарифа изменились/);
  assert.equal(phone.disabled, false);
  assert.equal(consent.checked, true);
  const configuration = { selection: { router: 'BUYOUT' }, fingerprint: 'new-selection' };
  updated(configuration);
  submitted(lead);
  await settle();
  assert.deepEqual(leads[0].configuration, configuration);
});

test('timeout while reading lead receipt keeps unknown confirmation and retries the same key', async (t) => {
  const view = await fixture(t, {
    lead: (count) => count === 1
      ? { ok: true, json: () => Promise.reject(new DOMException('late receipt', 'AbortError')) }
      : response({ id: 'stable-receipt', subscriberMode: true }),
  });
  const { finish, lead, leads } = view;
  await finish(0, 'TARGET_AVAILABLE');
  submitPhone(view);
  await settle();
  assert.match(lead.querySelector('[data-lead-result]').textContent, /Не удалось подтвердить отправку/);
  submitted(lead);
  await settle();
  assert.equal(leads.length, 2);
  assert.equal(leads[0].submissionKey, leads[1].submissionKey);
});

test('receipt is shown immediately while subscriber detection recovers after a transient error and 30 seconds', async (t) => {
  let polls = 0, activations = 0;
  const view = await fixture(t, {
    lead: () => response({ id: 'later-active' }),
    poll: (_url, options) => {
      polls++;
      assert.equal(JSON.parse(options.body).submissionKey, view.leads[0].submissionKey);
      if (polls === 1) return { ok: false, status: 503 };
      return response({ complete: polls === 31, subscriberMode: polls === 31 });
    },
  });
  await view.finish(0, 'TARGET_AVAILABLE');
  view.window.addEventListener('domru:subscriber-mode', () => activations++);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  submitPhone(view);
  await settle();
  assert.equal(view.dialog.querySelector('[data-result-heading]').textContent, 'Заявка отправлена');
  assert.equal(polls, 0);
  for (let second = 0; second < 30; second++) {
    t.mock.timers.tick(1000);
    await settle();
  }
  assert.equal(polls, 30);
  t.mock.timers.tick(59_999);
  await settle();
  assert.equal(polls, 30);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(polls, 31);
  assert.equal(activations, 1);
  assert.equal(view.leads.length, 1);
});

test('mobile address stays in the picker until a house, then checks only next to the initiating card', async t => {
  const street = { value: 'Казань, ул Баумана', data: { street_with_type: 'ул Баумана' } };
  const house = { value: 'Казань, ул Баумана, 12, корп. 2', data: { house: '12', block: '2' } };
  const ctx = await timedFixture(t, { manual: true, modal: true, mobile: true,
    suggest: ({ query }) => response({ suggestions: [query.includes('12') ? house : street] }) });
  const click = node => node.dispatchEvent(new Event('click'));
  assert.equal(ctx.form.dataset.serviceType, 'INTERNET_TV');
  const select = async value => {
    ctx.input.value = value;
    ctx.input.dispatchEvent(new Event('input'));
    ctx.clock.tick(250);
    await settle();
    assert.equal(ctx.list.children.length, 1);
    click(ctx.list.querySelectorAll('[role="option"]')[0]);
  };
  await select('Баумана');
  assert.equal(ctx.entryDialog.open, true);
  assert.equal(ctx.hint.parentElement.dataset.state, 'info');
  assert.equal(ctx.input.dataset.confirmed, 'false');
  submitted(ctx.form);
  assert.equal(ctx.checkSignals.length, 0);
  await select('Баумана 12');
  assert.equal(ctx.entryDialog.open, false);
  assert.equal(ctx.selection.owner, ctx.trigger);
  assert.equal(ctx.selection.querySelector('[data-selection-value]').textContent, house.value);
  assert.equal(ctx.checkSignals.length, 0);
  click(ctx.external);
  click(ctx.external);
  await settle();
  assert.equal(ctx.checkSignals.length, 1);
  assert.equal(ctx.checkSignals[0].aborted, false);
  assert.deepEqual(ctx.addressRequests[0].suggestion, house);
  ctx.clock.tick(5000);
  assert.equal(ctx.selection.querySelector('[data-selection-status]').textContent, waiting);
  await ctx.finish(0, 'NO_PROVIDERS');
  assert.equal(ctx.dialog.open, true);
  ctx.dialog.close();
  click(ctx.selection.querySelector('[data-selection-edit]'));
  ctx.input.value = 'Каз';
  ctx.input.dispatchEvent(new Event('input'));
  ctx.entryDialog.close();
  await settle();
  assert.equal(ctx.input.value, house.value);
  assert.equal(ctx.external.disabled, false);
  click(ctx.external);
  click(ctx.other);
  assert.equal(ctx.form.dataset.serviceType, 'INTERNET');
  assert.equal(ctx.selection.hidden, true);
  assert.equal(ctx.checkSignals[1].aborted, true);
  assert.equal(ctx.input.value, '');
  await ctx.finish(1, 'TARGET_AVAILABLE');
  assert.equal(ctx.dialog.open, false);
  assert.equal(ctx.entryDialog.open, true);
  await select('Баумана 12');
  assert.equal(ctx.selection.owner, ctx.other);
  click(ctx.external);
  assert.equal(ctx.addressRequests[2].citySlug, 'perm');
  ctx.checks[2]({ ok: false, status: 422 });
  await settle();
  assert.equal(ctx.entryDialog.open, true);
  assert.equal(ctx.input.dataset.confirmed, 'false');
  assert.equal(ctx.input.value, house.value);
  assert.equal(ctx.selection.hidden, true);
  assert.equal(ctx.leads.length, 0);
  assert.equal(ctx.names().filter(e => e === 'address_check_started').length, 3);
});

test('a failed suggestion request can be retried without retyping and respects Retry-After', async t => {
  const calls = [];
  const ctx = await timedFixture(t, { manual: true, modal: true, mobile: true, suggest: ({ query }) => {
    calls.push(query);
    if (calls.length === 1) return { ok: false, status: 429, headers: { get: () => '2' } };
    if (calls.length === 2) return { ok: false, status: 503 };
    return response({ suggestions: [] });
  } });
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  const advance = async ms => { now += ms; ctx.clock.tick(ms); await settle(); };
  ctx.input.value = 'Казань 15';
  ctx.input.dispatchEvent(new Event('input'));
  await advance(250);
  assert.equal(ctx.suggestRetry.hidden, false);
  assert.equal(ctx.suggestRetry.disabled, true);
  ctx.input.dispatchEvent(new Event('input'));
  await advance(1999);
  assert.equal(calls.length, 1);
  assert.equal(ctx.suggestRetry.disabled, true);
  await advance(1);
  assert.equal(ctx.suggestRetry.disabled, false);
  ctx.suggestRetry.dispatchEvent(new Event('click'));
  await advance(250);
  assert.equal(ctx.hint.parentElement.dataset.state, 'error');
  assert.equal(ctx.suggestRetry.hidden, false);
  ctx.suggestRetry.dispatchEvent(new Event('click'));
  await advance(250);
  assert.deepEqual(calls, ['Казань 15', 'Казань 15', 'Казань 15']);
  assert.equal(ctx.suggestRetry.hidden, true);
  assert.equal(ctx.hint.parentElement.dataset.state, 'info');
  assert.match(ctx.hint.textContent, /не найден/);
  assert.equal(ctx.addressRequests.length, 0);
});

test('malformed suggestion data shows a retry instead of a false empty list', async t => {
  const view = await timedFixture(t, { manual: true, suggest: () => response({}) });
  view.input.value = 'Казань';
  view.input.dispatchEvent(new Event('input'));
  view.clock.tick(250);
  await settle();
  assert.equal(view.hint.textContent, 'Не удалось загрузить подсказки.');
  assert.equal(view.form.querySelector('[data-suggest-retry]').hidden, false);
});

test('delayed suggestion spinner is tied to one query, never reappears after reset', async t => {
  const request = deferred();
  const view = await timedFixture(t, { manual: true, suggest: () => request.promise });
  const {input, clock, form, hint} = view;
  const spinner = form.querySelector('[data-suggest-spinner]');
  const change = value => { input.value = value; input.dispatchEvent(new Event('input')); };
  change('Ка');
  assert.equal(hint.textContent, '');
  change('Казань');
  clock.tick(399);
  assert.equal(spinner.hidden, true);
  clock.tick(1);
  assert.equal(spinner.hidden, false);
  change('');
  assert.equal(spinner.hidden, true);
  request.resolve(response({suggestions: []}));
  await settle();
  assert.equal(hint.textContent, '');
  change('Казань 15');
  clock.tick(250); await settle(); clock.tick(200);
  assert.equal(spinner.hidden, true);
  assert.equal(hint.textContent, 'Адрес не найден. Проверьте город, улицу и номер дома.');
});
test('pending quote and failed quote cannot submit stale data, recovery needs an explicit submit', async t => {
  const v = await timedFixture(t, {quoteContextId:'options', lead: () => response({ id:'receipt', subscriberMode:true })});
  const {form, lead, finish, leads, window} = v;
  form.dataset.tariffSlug = 'demo';
  const update = (status,configuration = null) => window.dispatchEvent(new CustomEvent('tariff-quote-updated',{
    detail:{dialogId:'options',tariffSlug:'demo',status,configuration},
  }));
  const label = lead.querySelector('[data-lead-submit-label]'), button = lead.querySelector('[data-lead-submit]');
  let retries = 0;
  window.addEventListener('tariff-quote-retry',()=>{retries++;update('loading');});
  update('loading');
  await finish(0,'TARGET_AVAILABLE');
  assert.equal(label.textContent,'Пересчитываем…');
  assert.equal(button.disabled,true);
  submitPhone(v);
  assert.equal(leads.length,0);
  update('error');
  assert.equal(button.disabled,false);
  assert.equal(label.textContent,'Повторить расчёт');
  submitted(lead);
  assert.equal(retries,1);
  assert.equal(leads.length,0);
  update('ready',{selection:{},fingerprint:'new'});
  assert.equal(button.disabled,false);
  assert.equal(label.textContent,'Оставить заявку');
  assert.equal(leads.length,0);
  submitted(lead);submitted(lead);
  await settle();
  assert.equal(leads.length,1);
  assert.equal(leads[0].configuration.fingerprint,'new');
});
test('consent hint appears only on submit, changing phone clears old rejection', async t => {
  const v = await timedFixture(t,{lead:()=>({ok:false,json:async()=>({message:'internal server error'})})});
  await v.finish(0,'TARGET_AVAILABLE');
  const {phone,lead,consent,leads}=v;
  const hint = lead.querySelector('[data-consent-hint]');
  const actions = [];
  consent.focus = options => actions.push(['focus', options?.preventScroll]);
  consent.scrollIntoView = options => actions.push(['scroll', options.block]);
  const result = lead.querySelector('[data-lead-result]');
  assert.equal(hint.hidden,true);
  phone.value='9123456789';phone.dispatchEvent(new Event('input'));
  submitted(lead);
  assert.equal(leads.length,0);
  assert.equal(hint.hidden,false);
  assert.equal(hint.textContent,'Пожалуйста, подтвердите согласие.');
  assert.equal(consent.getAttribute('aria-invalid'), 'true');
  assert.deepEqual(actions, [['focus', true], ['scroll', 'nearest']]);
  consent.checked=true;consent.dispatchEvent(new Event('change'));
  assert.equal(hint.hidden,true);
  assert.equal(consent.getAttribute('aria-invalid'), 'false');
  submitted(lead);await settle();
  assert.equal(result.textContent,'Не удалось отправить заявку. Пожалуйста, попробуйте ещё раз.');
  phone.value='912345678';phone.dispatchEvent(new Event('input'));
  assert.equal(result.textContent,'');
  submitted(lead);
  assert.equal(leads.length,1);
});
