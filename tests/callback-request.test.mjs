import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readReceipt, retryMessage, submissionError } from '../apps/web/src/lib/public-form-messages.mjs';
import { sendCallbackRequest } from '../apps/web/src/lib/callback-request.mjs';

test('callback adapter sends only a manual consultation and requires an API receipt', async t => {
  const oldFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = oldFetch; });
  const requests = [];
  globalThis.fetch = async (url, options) => { requests.push({ url, options, body: JSON.parse(options.body) }); return { ok: true, json: async () => ({ id: 'receipt' }) }; };
  const payload = { siteSlug: 'site', phone: '79991234567', submissionKey: 'fixed-key', consentVersion: 'lead-form-v1-2026-09-22', consentAccepted: true, formName: 'home-connection-help', website: '', session: {}, timeOnSiteSeconds: 0 };
  assert.deepEqual(await sendCallbackRequest('https://api.example.test/api/v1', payload), { id: 'receipt' });
  assert.equal(requests[0].url, 'https://api.example.test/api/v1/leads');
  assert.equal(requests[0].body.reasonCode, 'callback_consultation');
  assert.equal(requests[0].body.addressCheckId, undefined);
  assert.equal(requests[0].body.citySlug, undefined);
  assert.equal(requests[0].body.submissionKey, 'fixed-key');
  assert.equal(requests[0].options.signal instanceof AbortSignal, true);
  await sendCallbackRequest('https://api.example.test/api/v1', { ...payload, citySlug: 'kazan', tariffSlug: 'internet-500', configuration: { ignored: true }, equipment: ['ignored'] });
  assert.equal(requests[1].body.tariffSlug, 'internet-500');
  assert.equal(requests[1].body.citySlug, 'kazan');
  assert.equal(requests[1].body.configuration, undefined);
  assert.equal(requests[1].body.equipment, undefined);
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ accepted: true }) });
  await assert.rejects(sendCallbackRequest('https://api.example.test/api/v1', payload), /Не удалось подтвердить отправку/);
  for (const id of [true, 22, '  ']) {
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ id }) });
    await assert.rejects(sendCallbackRequest('https://api.example.test/api/v1', payload), /Не удалось подтвердить отправку/);
  }
  globalThis.fetch = async () => ({ ok: false, json: async () => ({ message: ['Временная ошибка'] }) });
  await assert.rejects(sendCallbackRequest('https://api.example.test/api/v1', payload), /Не удалось отправить заявку/);
});

test('public errors separate rejection, missing confirmation and changed tariff without exposing payloads', async () => {
  for (const status of [400, 429, 500, 503]) {
    const response = Response.json({message:'private detail'}, { status });
    await assert.rejects(readReceipt(response), { message: 'Не удалось отправить заявку. Пожалуйста, попробуйте ещё раз.' });
  }
  const unknown = 'Не удалось подтвердить отправку заявки. Пожалуйста, попробуйте ещё раз.';
  await assert.rejects(readReceipt(new Response('{')), {message: unknown});
  for (const error of [new TypeError('fetch failed'), new DOMException('timeout', 'TimeoutError')]) {
    assert.equal(submissionError(error), unknown);
  }
  const changed = Response.json({message:['Условия тарифа изменились. Повторите расчёт']}, {status:400});
  await assert.rejects(readReceipt(changed), /Проверьте стоимость и отправьте заявку ещё раз/);
});

test('retry delay uses Russian plural forms and does not invent an unknown wait time', () => {
  for (const [seconds, noun] of [[1,'секунду'], [2,'секунды'], [5,'секунд'], [11,'секунд'], [21,'секунду'], [22,'секунды']]) {
    assert.equal(retryMessage(seconds), 'Попробуйте ещё раз через ' + seconds + ' ' + noun + '.');
  }
  assert.equal(retryMessage(null), 'Попробуйте ещё раз чуть позже.');
});
