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

test('address funnel reports only the actions and the current visible branch; lead retries share one receipt', async (t) => {
  const document = new Element(),
    root = new Element(),
    window = new EventTarget();
  const form = root.add('[data-address-form]'),
    dialog = root.add('[data-address-result-dialog]');
  const input = form.add('input[name="address"]'),
    list = form.add('[data-address-suggestions]');
  for (const selector of ['[data-submit]', '[data-address-hint]', '[data-form-result]']) form.add(selector);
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
  for (const selector of ['[data-lead-submit]', '[data-lead-submit-label]', '[data-lead-result]'])
    lead.add(selector);
  lead.dataset.consentVersion = 'fixture';
  form.dataset = { apiUrl: 'https://fixture.invalid/api', siteSlug: 'fixture', citySlug: 'kazan' };
  form.elements = {};
  document.querySelectorAll = (selector) => (selector === '[data-address-check-root]' ? [root] : []);
  document.createElement = () => new Element();
  document.createTextNode = (text) => ({ textContent: text });
  document.body = new Element();
  const goals = [],
    leads = [],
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
    if (url.endsWith('/address-suggestions'))
      return response({ suggestions: [{ value: 'Казань 15', data: { house: '15' } }] });
    if (url.endsWith('/address-checks')) return new Promise((resolve) => checks.push(resolve));
    if (url.endsWith('/leads')) {
      leads.push(JSON.parse(options.body));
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

  submitted(form);
  submitted(lead);
  assert.deepEqual(names(), []);
  input.value = 'К';
  input.dispatchEvent(new Event('input'));
  input.value = 'Казань';
  input.dispatchEvent(new Event('input'));
  await new Promise((resolve) => setTimeout(resolve, 520));
  list.querySelectorAll('[role="option"]')[0].dispatchEvent(new Event('click'));
  submitted(form);
  const selectAgain = () => {
    input.value = 'Казань';
    input.dispatchEvent(new Event('input'));
    list.querySelectorAll('[role="option"]')[0].dispatchEvent(new Event('click'));
    submitted(form);
  };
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
