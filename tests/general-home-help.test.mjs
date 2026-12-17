import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeConnectionHelp } from '../apps/web/src/lib/general-home-help.mjs';

class Node extends EventTarget {
  dataset = {}; hidden = false; disabled = false; value = ''; checked = false; textContent = ''; nodes = new Map();
  querySelector(selector) { return this.nodes.get(selector) ?? null; }
  querySelectorAll(selector) { return this.nodes.get(selector) || []; }
  setAttribute(name, value) { this[name] = value; }
  focus() { document.activeElement = this; }
}
test('embedded consultation preserves consent and phone through failure, blocks double submit and retries one submission', async t => {
  const previous = Object.fromEntries(['document', 'location', 'fetch', 'window'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => { for (const [key, descriptor] of Object.entries(previous)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; } });
  const document = new Node(), form = new Node(), phone = new Node(), consent = new Node(), submit = new Node(), label = new Node(), error = new Node(), phoneError = new Node(), success = new Node(), wrapper = new Node();
  document.referrer = ''; document.nodes.set('[data-home-callback-form]', [form]);
  const header = new Node(); header.dataset = { siteSlug: 'fixture', routeCity: '' }; document.nodes.set('[data-site-header]', header);
  const defaultCity = { dataset: { cityId: 'm', citySlug: 'moscow', cityName: 'Москва' }, href: 'https://fixture.invalid/moscow' };
  document.nodes.set('[data-city-choice-link][data-city-id]', [defaultCity]);
  form.dataset = { apiUrl: 'https://fixture.invalid/api/v1', siteSlug: 'fixture', consentVersion: 'lead-form-v1-2026-09-22' };
  form.elements = { phone, consent, website: new Node() }; form.parentElement = wrapper;
  form.nodes.set('[type=submit]', submit); submit.nodes.set('span', label); label.textContent = 'Заказать звонок';
  form.nodes.set('[data-home-callback-error]', error); form.nodes.set('[data-home-phone-error]', phoneError); wrapper.nodes.set('[data-home-callback-success]', success);
  success.hidden = error.hidden = phoneError.hidden = true;
  const goals = [], contexts = [];
  globalThis.window = { __siteMetrika: { counterId: 322, events: ['lead_form_open','lead_phone_completed','lead_created'], pageType: 'HOME', path: '/' }, ym: (_id, _method, event, context) => { goals.push(event); contexts.push(context); } };
  const requests = []; let finishFirst;
  Object.assign(globalThis, { document, location: { href: 'https://fixture.invalid/' }, fetch: async (_url, options) => {
    requests.push(JSON.parse(options.body));
    if (requests.length === 1) return new Promise(resolve => { finishFirst = () => resolve({ ok: false, json: async () => ({ message: 'Временная ошибка' }) }); });
    return { ok: true, json: async () => ({ id: 'fixture-receipt' }) };
  } });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  consent.form = form;
  const consentHint = new Node();
  consentHint.hidden = true;
  form.nodes.set('[data-consent-hint]', consentHint);
  initializeConnectionHelp(document); assert.equal(submit.disabled, false); assert.equal(consent.checked, false);
  phone.value = '9123'; phone.dispatchEvent(new Event('input')); assert.equal(phoneError.hidden, true);
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.equal(requests.length, 0); assert.equal(document.activeElement, phone);
  assert.equal(phoneError.textContent, 'Введите номер телефона полностью.');
  phone.value = '+7 (800) 123-45-67'; phone.dispatchEvent(new Event('input')); assert.equal(phoneError.hidden, false);
  phone.value = '+7 (999) 123-45-67'; phone.dispatchEvent(new Event('input'));
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.equal(requests.length, 0);
  assert.equal(document.activeElement, consent);
  assert.equal(consentHint.hidden, false);
  assert.ok(!goals.includes('lead_created'));
  consent.checked = true; consent.dispatchEvent(new Event('change')); assert.equal(submit.disabled, false);
  form.dispatchEvent(new Event('submit', { cancelable: true })); form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.equal(requests.length, 1); assert.equal(phone.disabled, true); assert.equal(success.hidden, true);
  assert.deepEqual(goals, ['lead_form_open','lead_phone_completed']);
  finishFirst(); await settle(); assert.equal(error.hidden, false); assert.equal(document.activeElement, error); assert.equal(phone.value, '+7 (999) 123-45-67'); assert.equal(consent.checked, true); assert.equal(phone.disabled, false);
  form.dispatchEvent(new Event('submit', { cancelable: true })); await settle();
  assert.deepEqual(goals, ['lead_form_open','lead_phone_completed','lead_created']);
  assert.ok(contexts.every(context => context.form === 'help' && context.placement === 'inline' && context.tariff_slug === undefined));
  assert.equal(requests.length, 2); assert.equal(requests[0].submissionKey, requests[1].submissionKey); assert.equal(requests[0].phone, '79991234567');
  for (const payload of requests) { assert.equal(payload.reasonCode, 'callback_consultation'); assert.equal(payload.formName, 'home-connection-help'); assert.equal(payload.consentAccepted, true); assert.equal(payload.citySlug, undefined); assert.equal(payload.addressCheckId, undefined); assert.equal(payload.comment, undefined); }
  assert.equal(form.hidden, true); assert.equal(success.hidden, false); assert.equal(document.activeElement, success);
});
