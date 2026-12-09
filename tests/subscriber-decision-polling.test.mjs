import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeSubscriberDecisionPolling } from '../apps/web/src/lib/subscriber-decision-polling.mjs';
import { SUBSCRIBER_MODE_EVENT, SUBSCRIBER_MODE_STORAGE_KEY } from '../apps/web/src/lib/subscriber-mode.mjs';

const keyA = '00000000-0000-4000-8000-000000000001';
const keyB = '00000000-0000-4000-8000-000000000002';
const start = Date.UTC(2026, 11, 9);
const base = 'https://test.invalid/api';
const settle = () => new Promise(resolve => setImmediate(resolve));
const reply = (complete, subscriberMode = false) => ({ ok: true, json: async () => ({ complete, subscriberMode }) });

function storage() {
  const values = new Map();
  return {
    values,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

function browser(session = storage()) {
  const win = new EventTarget(), doc = new EventTarget();
  win.sessionStorage = session;
  win.localStorage = storage();
  win.navigator = { onLine: true };
  doc.hidden = false;
  const visible = (shown) => {
    doc.hidden = !shown;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  return { win, doc, session, visible, init: () => initializeSubscriberDecisionPolling(base, win, doc) };
}

function fakeClock(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start });
  return async (ms) => { t.mock.timers.tick(ms); await settle(); };
}

test('the same tab restores only ID, key and original acceptance time and polls immediately after reload', async (t) => {
  const tick = fakeClock(t), tab = browser();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options.method, JSON.parse(options.body)]);
    return reply(true, true);
  });
  const first = tab.init();
  first.accepted('lead-a', keyA, false);
  await tick(500);
  first.accepted('lead-a', keyA, false);
  const receipts = [...tab.session.values.values()];
  assert.equal(receipts.length, 1);
  assert.deepEqual(JSON.parse(receipts[0]), [{ id: 'lead-a', submissionKey: keyA, acceptedAt: start }]);
  tab.win.dispatchEvent(new Event('pagehide'));
  const reloaded = browser(tab.session);
  let activated = 0;
  reloaded.win.addEventListener(SUBSCRIBER_MODE_EVENT, () => activated++);
  assert.equal(reloaded.init(), reloaded.init());
  await settle();
  assert.deepEqual(calls, [[base + '/leads/lead-a/decision-status', 'POST', { submissionKey: keyA }]]);
  assert.equal(reloaded.session.values.size, 0);
  assert.equal(activated, 1);
  assert.ok(Number(reloaded.win.localStorage.getItem(SUBSCRIBER_MODE_STORAGE_KEY)) > Date.now());
  await tick(60_000);
  assert.equal(calls.length, 1);
});

for (const stage of ['headers', 'body']) {
  test('status timeout during ' + stage + ' recovers once with no overlap on online and visibility events', async (t) => {
    const tick = fakeClock(t), tab = browser();
    const calls = [];
    let cancelled = 0, activated = 0;
    tab.win.addEventListener(SUBSCRIBER_MODE_EVENT, () => activated++);
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      calls.push(url);
      if (calls.length > 1) return reply(true);
      const hang = () => new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => { cancelled++; reject(options.signal.reason); }, { once: true });
      });
      return stage === 'headers' ? hang() : { ok: true, json: hang };
    });
    tab.init().accepted('lead-a', keyA, false);
    await tick(1000);
    tab.win.dispatchEvent(new Event('online'));
    tab.visible(true);
    assert.equal(calls.length, 1);
    await tick(5000);
    assert.equal(cancelled, 1);
    await tick(1000);
    assert.equal(calls.length, 2);
    assert.equal(activated, 0);
    assert.equal(tab.session.values.size, 0);
  });
}

test('hidden and offline requests pause, visible and online resume immediately and preserve each receipt', async (t) => {
  const tick = fakeClock(t), tab = browser();
  const calls = [];
  let releaseOld;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, JSON.parse(options.body).submissionKey, options.signal]);
    if (calls.length === 1) return new Promise(resolve => { releaseOld = resolve; });
    return reply(true, false);
  });
  tab.visible(false);
  const watcher = tab.init();
  watcher.accepted('lead-a', keyA, false);
  watcher.accepted('lead-b', keyB, false);
  await tick(1500);
  assert.equal(calls.length, 0);
  tab.visible(true);
  await settle();
  assert.equal(calls.length, 1);
  tab.visible(false);
  assert.equal(calls[0][2].aborted, true);
  tab.win.navigator.onLine = false;
  tab.win.dispatchEvent(new Event('offline'));
  releaseOld(reply(true, true));
  await settle();
  assert.equal(tab.win.localStorage.values.size, 0);
  tab.visible(true);
  await tick(60_000);
  assert.equal(calls.length, 1);
  tab.win.navigator.onLine = true;
  tab.win.dispatchEvent(new Event('online'));
  await settle();
  assert.deepEqual(calls.map(([url, key]) => [url, key]), [
    [base + '/leads/lead-a/decision-status', keyA],
    [base + '/leads/lead-a/decision-status', keyA],
    [base + '/leads/lead-b/decision-status', keyB],
  ]);
  assert.equal(tab.session.values.size, 0);
});

test('one hour expires in a hidden tab or across reload with no HTTP or activation', async (t) => {
  const tick = fakeClock(t), tab = browser();
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Expired receipt made a request'));
  tab.visible(false);
  tab.init().accepted('lead-a', keyA, false);
  const snapshot = [...tab.session.values][0];
  await tick(3_599_999);
  assert.equal(tab.session.values.size, 1);
  await tick(1);
  assert.equal(tab.session.values.size, 0);
  tab.session.setItem(...snapshot);
  browser(tab.session).init();
  assert.equal(tab.session.values.size, 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test('denied browser storage keeps polling in memory and activates the current document', async (t) => {
  const tick = fakeClock(t), tab = browser();
  for (const name of ['sessionStorage', 'localStorage']) {
    Object.defineProperty(tab.win, name, { get() { throw new Error('Storage disabled'); } });
  }
  let activated = 0;
  tab.win.addEventListener(SUBSCRIBER_MODE_EVENT, () => activated++);
  const fetch = t.mock.method(globalThis, 'fetch', async () => reply(true, true));
  tab.init().accepted('lead-a', keyA, false);
  await tick(1000);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(activated, 1);
});

test('a late body after timeout cannot block a retry or override its final result', async (t) => {
  const tick = fakeClock(t), tab = browser();
  let resolveBody;
  const fetch = t.mock.method(globalThis, 'fetch', async () => resolveBody
    ? reply(true, false)
    : { ok: true, json: () => new Promise(resolve => { resolveBody = resolve; }) });
  tab.init().accepted('lead-a', keyA, false);
  await tick(1000);
  await tick(5000);
  await tick(1000);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(tab.session.values.size, 0);
  resolveBody({ complete: true, subscriberMode: true });
  await settle();
  assert.equal(tab.win.localStorage.values.size, 0);
});

test('a cached document keeps its receipt when session storage reads work but writes fail', async (t) => {
  const tick = fakeClock(t), tab = browser();
  tab.session.setItem = () => { throw new Error('Storage quota'); };
  const fetch = t.mock.method(globalThis, 'fetch', async () => reply(true, true));
  tab.init().accepted('lead-a', keyA, false);
  tab.win.dispatchEvent(new Event('pagehide'));
  await tick(500);
  const event = new Event('pageshow');
  Object.defineProperty(event, 'persisted', { value: true });
  tab.win.dispatchEvent(event);
  await settle();
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(tab.win.localStorage.values.size, 1);
});
