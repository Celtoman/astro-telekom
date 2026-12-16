const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CoverageService } = require('../apps/api/dist/coverage.service.js');
const { AddressChecksController } = require('../apps/api/dist/address-checks.controller.js');
const { mapAddressCheckPublicResult } = require('../apps/api/dist/address-check-result.js');

test('empty or invalid address never invokes coverage', async () => {
  const controller = new AddressChecksController({ check: () => assert.fail('coverage invoked') }, {});
  for (const address of ['', '  ', 123, null]) {
    await assert.rejects(controller.check({ address }), /Адрес обязателен/);
  }
});

test('unpublished site never invokes the external API', async () => {
  const controller = new AddressChecksController({ check: () => assert.fail('coverage invoked') }, {
    site: { findUnique: async () => ({ status: 'DRAFT' }) },
  });
  await assert.rejects(controller.check({ address: 'Улица, 1' }), /Сайт недоступен/);
});

test('normalized address from another city is checked and persisted with the page source context', async () => {
  const normalizedSuggestion = {
    value: 'г Набережные Челны, пр-кт Тестовый, д 1',
    unrestricted_value: 'Республика Татарстан, г Набережные Челны, пр-кт Тестовый, д 1',
    data: { city: 'Набережные Челны', region: 'Татарстан', house: '1', result: 'г Набережные Челны, пр-кт Тестовый, д 1' },
  };
  let persisted;
  const controller = new AddressChecksController(
    { check: async (input) => {
      assert.equal(input.address, normalizedSuggestion.data.result);
      assert.equal(input.citySlug, 'kazan');
      assert.deepEqual(input.suggestion, normalizedSuggestion);
      return {
        status: 'UNAVAILABLE',
        available: false,
        providers: [],
        alternatives: [{ id: '17', name: 'Альтернативный провайдер', url: 'https://tarifnik.ru/' }],
        providerResponse: {
          integration: 'tarifnik',
          suggestion: normalizedSuggestion,
          providers: { 17: 'Альтернативный провайдер' },
          targetProviderId: '8',
          hasAnyProvider: true,
          hasTargetProvider: false,
        },
      };
    } },
    {
      site: { findUnique: async () => ({ id: 'site', status: 'PUBLISHED' }) },
      city: { findFirst: async () => ({ id: 'city', slug: 'kazan', name: 'Казань', region: { name: 'Республика Татарстан' } }) },
      addressCheck: { create: async ({ data }) => {
        persisted = data;
        return { id: 'check' };
      } },
    },
    {
      clean: async () => normalizedSuggestion,
    },
  );

  const result = await controller.check({
    siteSlug: 'domru-site',
    citySlug: 'kazan',
    address: 'Набережные Челны, Тестовый, 1',
    suggestion: { value: 'Набережные Челны, Тестовый, 1', unrestricted_value: 'Набережные Челны, Тестовый, 1', data: {} },
  });

  assert.equal(result.type, 'business');
  assert.equal(result.outcome, 'ALTERNATIVES_AVAILABLE');
  assert.equal(result.checkId, 'check');
  assert.equal(result.address, normalizedSuggestion.data.result);
  assert.equal(result.citySlug, 'kazan');
  assert.deepEqual(result.providers, [{ id: '17', name: 'Альтернативный провайдер' }]);
  assert.equal(result.actionUrl, 'https://tarifnik.ru/');
  assert.equal(persisted.cityId, 'city');
  assert.equal(persisted.address, normalizedSuggestion.data.result);
  assert.deepEqual(persisted.response.suggestion.data, normalizedSuggestion.data);
});

test('selected address without a house never invokes coverage or creates an address check', async () => {
  const controller = new AddressChecksController(
    { check: () => assert.fail('coverage invoked') },
    {
      site: { findUnique: async () => ({ id: 'site', status: 'PUBLISHED' }) },
      city: { findFirst: async () => ({ id: 'city', status: 'PUBLISHED' }) },
      addressCheck: { create: () => assert.fail('address check persisted') },
    },
    {
      clean: async () => ({
        value: 'г Казань, ул Тестовая',
        unrestricted_value: 'Республика Татарстан, г Казань, ул Тестовая',
        data: { city: 'Казань', street: 'Тестовая' },
      }),
    },
  );

  await assert.rejects(
    controller.check({
      siteSlug: 'domru-site',
      citySlug: 'kazan',
      address: 'Казань, Тестовая',
      suggestion: {
        value: 'г Казань, ул Тестовая',
        unrestricted_value: 'Республика Татарстан, г Казань, ул Тестовая',
        data: { city: 'Казань', street: 'Тестовая' },
      },
    }),
    /Выберите адрес с номером дома/,
  );
});

function prepareTarifnikService(t) {
  const names = ['TARIFNIK_ADDRESS_CHECK_API_URL', 'TARIFNIK_API_KEY', 'TARIFNIK_TARGET_PROVIDER_ID'];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  });
  process.env.TARIFNIK_ADDRESS_CHECK_API_URL = 'https://dealers-api.tarifnik.test/api/v3.0/address/check';
  process.env.TARIFNIK_API_KEY = 'test-token';
  process.env.TARIFNIK_TARGET_PROVIDER_ID = '8';
  const service = new CoverageService();
  service.logger = { error() {} };
  return service;
}

test('Tarifnik coverage sends the selected DaData suggestion and maps the provider dictionary', async (t) => {
  const service = prepareTarifnikService(t);
  const suggestion = {
    value: 'г Казань, ул Тестовая, д 1',
    unrestricted_value: '420000, Республика Татарстан, г Казань, ул Тестовая, д 1',
    data: { city: 'Казань', house: '1', fias_id: 'test-house-fias' },
  };
  global.fetch = async (url, options) => {
    assert.equal(String(url), process.env.TARIFNIK_ADDRESS_CHECK_API_URL);
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.authorization, 'Bearer test-token');
    assert.deepEqual(JSON.parse(options.body), { suggestion });
    return new Response(JSON.stringify({ 8: 'Дом.ру', 17: 'Альтернативный провайдер' }), { status: 200 });
  };
  const result = await service.check({ suggestion, citySlug: 'kazan', objectType: 'apartment' });

  assert.equal(result.status, 'AVAILABLE');
  assert.equal(result.available, true);
  assert.deepEqual(result.alternatives, [{ id: '17', name: 'Альтернативный провайдер', url: 'https://tarifnik.ru/' }]);
  assert.deepEqual(result.providerResponse, {
    integration: 'tarifnik',
    suggestion,
    providers: { 8: 'Дом.ру', 17: 'Альтернативный провайдер' },
    targetProviderId: '8',
    hasAnyProvider: true,
    hasTargetProvider: true,
  });
});

const suggestion = { value: 'Адрес', unrestricted_value: 'Адрес', data: { city: 'Казань', house: '1' } };
const context = { checkId: 'check-1', address: suggestion.value, citySlug: 'kazan' };

function assertTechnicalError(result) {
  assert.equal(result.status, 'ERROR');
  assert.equal(result.available, null);
  const mapped = mapAddressCheckPublicResult(result, context);
  assert.equal(mapped.type, 'technical_error');
  assert.equal(mapped.retryable, true);
  assert.equal('outcome' in mapped, false);
}

test('Tarifnik coverage distinguishes no providers, alternatives only and integration errors', async (t) => {
  const service = prepareTarifnikService(t);
  global.fetch = async () => new Response(JSON.stringify({ message: 'Провайдеры не найдены' }), { status: 404 });
  const empty = await service.check({ suggestion, citySlug: 'kazan' });
  assert.equal(empty.status, 'UNAVAILABLE');
  assert.deepEqual(empty.providerResponse.providers, {});
  assert.equal(empty.providerResponse.hasAnyProvider, false);
  assert.equal(mapAddressCheckPublicResult(empty, context).outcome, 'NO_PROVIDERS');

  global.fetch = async () => new Response(JSON.stringify({ 17: 'Альтернативный провайдер' }), { status: 200 });
  const alternatives = await service.check({ suggestion, citySlug: 'kazan' });
  assert.equal(alternatives.status, 'UNAVAILABLE');
  assert.equal(alternatives.providerResponse.hasAnyProvider, true);
  assert.equal(alternatives.providerResponse.hasTargetProvider, false);
  assert.equal(alternatives.alternatives.length, 1);
  assert.equal(mapAddressCheckPublicResult(alternatives, context).outcome, 'ALTERNATIVES_AVAILABLE');

  for (const response of [
    new Response('{}', { status: 403 }),
    new Response('{}', { status: 503 }),
    new Response('{', { status: 200 }),
    new Response('[]', { status: 200 }),
    new Response('{"8":42}', { status: 200 }),
  ]) {
    global.fetch = async () => response;
    const failed = await service.check({ suggestion, citySlug: 'kazan' });
    assertTechnicalError(failed);
  }
});

for (const { phase, delay, timesOut } of [
  { phase: 'headers', delay: 9_000, timesOut: false },
  { phase: 'body', delay: 17_000, timesOut: false },
  { phase: 'headers', delay: 30_000, timesOut: true },
  { phase: 'body', delay: 30_000, timesOut: true },
]) {
  test(`Tarifnik coverage ${timesOut ? 'aborts' : 'accepts'} ${phase} after ${delay} ms without retrying`, async (t) => {
    const service = prepareTarifnikService(t);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    // Native AbortSignal.timeout uses internal timers outside the test clock.
    const deadline = new AbortController();
    const timeout = t.mock.method(AbortSignal, 'timeout', (ms) => {
      setTimeout(() => deadline.abort(new DOMException('Timed out', 'TimeoutError')), ms);
      return deadline.signal;
    });
    let waitingFor;
    const fetch = t.mock.method(global, 'fetch', async (_url, { signal }) => {
      const wait = (part) => new Promise((resolve, reject) => {
        waitingFor = part;
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        if (!timesOut) setTimeout(resolve, delay);
      });
      if (phase === 'headers') await wait('headers');
      return {
        status: 200, ok: true,
        async text() {
          if (phase === 'body') await wait('body');
          return JSON.stringify({ 8: 'Дом.ру' });
        },
      };
    });
    const pending = service.check({ suggestion, citySlug: 'kazan' });
    await new Promise(setImmediate);
    assert.equal(waitingFor, phase);
    assert.deepEqual(timeout.mock.calls.map(call => call.arguments[0]), [30_000]);
    assert.equal(fetch.mock.calls[0].arguments[1].signal, deadline.signal);
    t.mock.timers.tick(delay - 1);
    assert.equal(deadline.signal.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(deadline.signal.aborted, timesOut);
    const result = await pending;
    assert.equal(fetch.mock.callCount(), 1);
    if (timesOut) assertTechnicalError(result);
    else assert.equal(mapAddressCheckPublicResult(result, context).outcome, 'TARGET_AVAILABLE');
  });
}

test('coverage preserves a validated throttle interval without leaking upstream data', async t => {
  const service = prepareTarifnikService(t);
  for (const [header, expected] of [['45',45],['bad',null],['-1',null]]) {
    global.fetch = async () => new Response('private', {status:429, headers:{'Retry-After':header}});
    const result = await service.check({ citySlug:'kazan', suggestion });
    assert.equal(result.status, 'ERROR');
    assert.equal(result.retryAfter, expected);
    assert.ok(!JSON.stringify(result).includes('private'));
  }
});
