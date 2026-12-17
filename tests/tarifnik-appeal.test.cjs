const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { classifyAppeal, sendVerifiedAppeal } = require('../apps/api/dist/tarifnik-appeal-result.js');
const { advanceChannel, maySend } = require('../apps/api/dist/lead-integration-state.js');
const now = new Date('2026-12-16T08:00:00Z');

test('V2 production requires the exact partner, the three flags and Dom.ru, with no loopback fallback', async t => {
  const {initializeLeadFlow,transferEndpoint,leadWindow}=require('../apps/api/dist/lead-launch.js');
  const before=process.env;
  t.after(()=>{process.env=before});
  const canonical='https://dealers-api.tarifnik.ru/api/v3.0/appeal/create';
  process.env={...before,NODE_ENV:'production',TARIFNIK_API_URL:canonical,TARIFNIK_API_KEY:'fixture',
    TARIFNIK_TARGET_PROVIDER_ID:'8',TARIFNIK_UTM_CAMPAIGN:'test',
    LEAD_INTAKE_V2:'true',LEAD_PROCESSING_V2:'true',LEAD_TRANSFER_V2:'true'};
  assert.equal(transferEndpoint(),canonical);
  assert.equal(leadWindow(),'PARTNER_TEST');
  for(const endpoint of ['http://127.0.0.1/appeal',canonical+'?target=other',canonical.replace('https:','http:'),
    canonical.replace('tarifnik.ru','tarifnik.ru.invalid'),canonical.replace('dealers-api','name@dealers-api')]){
    process.env.TARIFNIK_API_URL=endpoint;
    assert.equal(transferEndpoint(),null);
    await assert.rejects(initializeLeadFlow({}),/Incomplete V2/);
  }
  process.env.TARIFNIK_API_URL=canonical;
  for(const flag of ['LEAD_INTAKE_V2','LEAD_PROCESSING_V2','LEAD_TRANSFER_V2']){
    process.env[flag]='false';
    assert.equal(transferEndpoint(),null);
    await assert.rejects(initializeLeadFlow({}),/Incomplete V2/);
    process.env[flag]='true';
  }
  process.env.TARIFNIK_TARGET_PROVIDER_ID='7';
  assert.equal(transferEndpoint(),null);
  await assert.rejects(initializeLeadFlow({}),/incorrect Dom.ru provider/);
});

test('D05: audited replies, incomplete IDs and unknown errors never grant an automatic rejection', async () => {
  const id = randomUUID();
  for (const result of ['created', 'created_duplicate']) {
    assert.deepEqual(classifyAppeal(200, { result, appeal_id: id }), { kind: 'accepted', id, status: result });
    for (const appeal_id of [undefined, '', 'not-an-id', 7])
      assert.equal(classifyAppeal(200, { result, appeal_id }).kind, 'unknown');
  }
  for (const [errors, kind] of [
    [{ phone: ['Некорректный номер телефона'] }, 'review'],
    [{ phone: ['Не удалось проверить номер'] }, 'review'],
    [{ phone: ['Номер неверный'], suggestion: ['Адрес'] }, 'review'],
    [{ suggestion: ['Отклонён дом'] }, 'address'],
    [{ address: ['Адрес не найден'] }, 'address'],
    [{ utm_campaign: ['Ошибка кампании'] }, 'config'],
    [{ utm_campaign: [] }, 'review'],
    [{ other: ['Что-то ещё'] }, 'review'],
    [{}, 'review'],
  ])
    assert.equal(classifyAppeal(422, { errors }).kind, kind);
  for (const [status, kind] of [
    [403, 'config'],
    [429, 'limited'],
    [503, 'transient'],
    [400, 'review'],
    [202, 'unknown'],
  ]) {
    assert.equal(classifyAppeal(status, {}).kind, kind);
  }
  const send = (fn) => sendVerifiedAppeal('http://127.0.0.1:1', 'fixture', {}, fn, now);
  assert.equal(
    (
      await send(async () => {
        throw new TypeError('timeout');
      })
    ).kind,
    'unknown',
  );
  assert.equal(
    (
      await send(async () => {
        throw new TypeError('refused', { cause: { syscall: 'connect', code: 'ECONNREFUSED' } });
      })
    ).kind,
    'offline',
  );
  for (const value of ['120', new Date(+now + 120000).toUTCString()]) {
    const limited = await send(async () => new Response('busy', { status: 429, headers: { 'retry-after': value } }));
    assert.equal(+limited.until, +now + 120000);
  }
});

test('D07: pause, single probe, five slow transmissions, 30 queued leads, restart and retry-after', () => {
  let state = null,
    clock = now;
  for (let i = 1; i <= 3; i++) {
    state = advanceChannel(state, { kind: 'transient' }, clock);
    assert.equal(maySend(state, clock), i < 3);
  }
  for (const min of [1, 5, 10, 15]) {
    clock = new Date(+clock + min * 60000);
    assert.equal(maySend(state, new Date(+clock - 1)), false);
    assert.equal(maySend(state, clock), true);
    state = advanceChannel(state, { kind: 'transient' }, clock);
  }
  clock = new Date(+clock + 15 * 60000);
  for (let i = 0; i < 30; i++) {
    assert.equal(maySend(state, clock), true);
    state = advanceChannel(state, { kind: 'accepted' }, clock);
    if (i === 3) state = JSON.parse(JSON.stringify(state));
    clock = new Date(+clock + (i < 5 ? 5000 : 2000));
    assert.equal(maySend(state, new Date(+clock - 1)), false);
  }
  const pause = advanceChannel(state, { kind: 'limited', until: new Date(+clock + 240000) }, clock);
  assert.equal(maySend(pause, new Date(+clock + 239999)), false);
  assert.equal(maySend(pause, new Date(+clock + 240000)), true);
  assert.equal(maySend(advanceChannel(null, { kind: 'config' }, clock), new Date(+clock + 86400000)), false);
});

test('D07: late parallel results cannot lift a configuration pause or shorten Retry-After', () => {
  const config = advanceChannel(null, { kind: 'config' }, now);
  assert.equal(advanceChannel(config, { kind: 'accepted' }, now).mode, 'config');
  const limited = advanceChannel(null, { kind: 'limited', until: new Date(+now + 3600000) }, now);
  assert.equal(advanceChannel(limited, { kind: 'accepted' }, now).next, limited.next);
  assert.equal(advanceChannel(limited, { kind: 'unknown' }, now).next, limited.next);
  const two = { mode: 'open', failures: 2, probes: 0, next: 0, completed: 0 };
  assert.equal(advanceChannel(two, { kind: 'address' }, now).failures, 0);
});
