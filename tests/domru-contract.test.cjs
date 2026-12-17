const { test } = require('node:test');
const assert = require('node:assert/strict');
const { defaultDomruProfileCatalog, profileKey } = require('../apps/api/dist/domru-profile-catalog.js');
const { DomruContractService } = require('../apps/api/dist/domru-contract.service.js');
const verifiedProviderIds = require('./fixtures/domru-provider-ids-2026-12-09.json');

const contractVariables = [
  'DOMRU_CONTRACT_API_URL',
  'DOMRU_CONTRACT_CITY',
  'DOMRU_CONTRACT_ORIGIN',
  'DOMRU_CONTRACT_PROVIDER_ID',
  'DOMRU_CONTRACT_REFERER',
];

async function withEnvironment(values, callback) {
  const previous = Object.fromEntries(contractVariables.map((name) => [name, process.env[name]]));
  const originalFetch = global.fetch;
  try {
    for (const name of contractVariables) {
      if (values[name] === undefined) delete process.env[name];
      else process.env[name] = values[name];
    }
    await callback();
  } finally {
    global.fetch = originalFetch;
    for (const name of contractVariables) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
}

const kazanProfile = {
  DOMRU_CONTRACT_API_URL: 'https://web-api.dom.ru/api-profile/v1/unauth/contract-asterisked',
};

const kazanLocation = { city: 'Казань', region: 'Татарстан' };
const chelnyLocation = { city: 'Набережные Челны', region: 'Татарстан' };

test('Dom.ru contract check uses the city profile from the working bot without an API key', async () => {
  await withEnvironment(kazanProfile, async () => {
    let request;
    global.fetch = async (input, options) => {
      request = { input: String(input), options };
      return new Response(JSON.stringify({ contacts: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const service = new DomruContractService();
    service.logger = { error() {} };
    const result = await service.check('8 (927) 000-00-00', kazanLocation);

    assert.equal(result.status, 'NOT_FOUND');
    assert.equal(result.active, false);
    const url = new URL(request.input);
    assert.equal(url.searchParams.get('contact'), '79270000000');
    assert.equal(url.searchParams.get('isActive'), '1');
    assert.equal(url.searchParams.has('city'), false);
    assert.equal(request.options.headers.origin, 'https://kazan.dom.ru');
    assert.equal(request.options.headers.providerid, '5');
    assert.equal(request.options.headers.referer, 'https://kazan.dom.ru/');
    assert.equal(request.options.headers.authorization, undefined);
    assert.match(request.options.headers['user-agent'], /Mozilla\/5\.0/u);
    assert.ok(request.options.signal instanceof AbortSignal);
  });
});

test('Dom.ru contract check selects the Naberezhnye Chelny profile from normalized address data', async () => {
  await withEnvironment(kazanProfile, async () => {
    let request;
    global.fetch = async (input, options) => {
      request = { input: String(input), options };
      return new Response(JSON.stringify({ contacts: [{ contact: 'masked' }] }), { status: 200 });
    };
    const service = new DomruContractService();
    service.logger = { error() {} };

    const result = await service.check('79274985704', chelnyLocation);

    assert.equal(result.status, 'ACTIVE');
    assert.equal(request.options.headers.origin, 'https://chelny.dom.ru');
    assert.equal(request.options.headers.providerid, '35');
    assert.equal(request.options.headers.referer, 'https://chelny.dom.ru/');
  });
});

test('Dom.ru contract check classifies a non-empty contacts array as an active subscriber', async () => {
  await withEnvironment(kazanProfile, async () => {
    global.fetch = async () => new Response(JSON.stringify({ contacts: [{ contact: 'masked' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    const service = new DomruContractService();
    service.logger = { error() {} };
    const result = await service.check('79270000000', kazanLocation);
    assert.equal(result.status, 'ACTIVE');
    assert.equal(result.active, true);
  });
});

test('Dom.ru contract check rejects HTML and ambiguous JSON instead of reporting no subscriber', async () => {
  await withEnvironment(kazanProfile, async () => {
    const service = new DomruContractService();
    service.logger = { error() {} };
    for (const body of ['<!DOCTYPE html><html></html>', '{}', '{"contacts":"unknown"}', 'not-json']) {
      global.fetch = async () => new Response(body, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
      const result = await service.check('79270000000', kazanLocation);
      assert.equal(result.status, 'ERROR');
      assert.equal(result.active, null);
    }
  });
});

const bryanskLocalityIds = new Map([
  ['Выгоничи', '255'], ['Городец', '206'], ['Житня', '212'], ['Сельцо', '233'],
]);
const saintPetersburgLocalities = new Set([
  'Санкт-Петербург', 'Колпино', 'Комарово', 'Красное Село', 'Кронштадт', 'Ломоносов',
  'Металлострой', 'Павловск', 'Парголово', 'Петергоф', 'Пушкин', 'Сестрорецк',
  'Солнечное', 'Стрельна', 'Тярлево', 'Шушары',
]);

function addressFromOfficialEntry(officialName, region) {
  const [city, qualifier] = officialName.split(', ');
  if (qualifier === 'с. Лопатино') return { settlement: 'Южный город (с Лопатино)', area: 'Волжский', region };
  if (city === 'Южный город') return { settlement: 'Южный город (п Придорожный)', area_with_type: qualifier, region };
  if (qualifier) return { settlement: city, area_with_type: qualifier, region };
  if (city === 'Москва') return { city, region: 'Москва' };
  if (region === 'Ленинградская область' && saintPetersburgLocalities.has(city)) return { city, region: 'Санкт-Петербург' };
  return { city, region };
}

test('Dom.ru contract check sends the official domains and IDs for the entire catalog', async () => {
  assert.equal(verifiedProviderIds.length, 555);
  assert.equal(new Set(verifiedProviderIds.map(([, region]) => region)).size, 39);
  const routes = new Set();
  const duplicateIds = new Map();
  await withEnvironment(kazanProfile, async () => {
    const service = new DomruContractService();
    for (const [city, region, host, providerId] of verifiedProviderIds) {
      const row = `${region} / ${city}`;
      const key = profileKey(region, city);
      if (region === 'Брянская область' && providerId === '2' && bryanskLocalityIds.has(city)) {
        duplicateIds.set(city, providerId);
        assert.equal(defaultDomruProfileCatalog.resolveByKey(key)?.providerId, bryanskLocalityIds.get(city), row);
        continue;
      }
      routes.add(key);
      const address = addressFromOfficialEntry(city, region);
      for (const [contacts, expectedStatus] of [[[], 'NOT_FOUND'], [[{ contact: 'masked' }], 'ACTIVE']]) {
        let headers;
        global.fetch = async (_, options) => { headers = options.headers; return Response.json({ contacts }); };
        const result = await service.check('79000000000', address);
        assert.equal(result.status, expectedStatus, row);
        assert.equal(headers.origin, 'https://' + host, row);
        assert.equal(headers.referer, 'https://' + host + '/', row);
        assert.equal(headers.providerid, providerId, row);
      }
    }
  });
  assert.equal(duplicateIds.size, 4);
  assert.equal(routes.size, 551);
  assert.deepEqual(new Set(defaultDomruProfileCatalog.options().map(({ key }) => key)), routes);
});

test('Dom.ru contract check sends the approved profile of the supported locality', async () => {
  await withEnvironment(kazanProfile, async () => {
    for (const [location, origin, providerId] of [
      [{ city: 'Бердск', region: 'Новосибирская область' }, 'https://nsk.dom.ru', '24'],
      [{ city: 'Заводоуковск', region: 'Тюменская область' }, 'https://tmn.dom.ru', '50'],
    ]) {
      let headers;
      global.fetch = async (_, options) => { headers = options.headers; return Response.json({ contacts: [] }); };
      const result = await new DomruContractService().check('79270000000', location);
      assert.equal(result.status, 'NOT_FOUND');
      assert.equal(headers.origin, origin);
      assert.equal(headers.providerid, providerId);
      assert.equal(headers.referer, origin + '/');
    }
  });
});

test('Dom.ru classifies an empty regional response as inconclusive', async () => {
  await withEnvironment(kazanProfile, async () => {
    const service = new DomruContractService();
    for (const [region, city, domain, providerId] of [
      ['Татарстан', 'Казань', 'kazan.dom.ru', '5'],
      ['Челябинская', 'Челябинск', 'chel.dom.ru', '53'],
    ]) {
      let calls = 0;
      global.fetch = async (_, { headers }) => {
        calls++;
        assert.equal(headers.origin, 'https://' + domain);
        assert.equal(headers.referer, 'https://' + domain + '/');
        assert.equal(headers.providerid, providerId);
        return Response.json({ contacts: [] });
      };
      const result = await service.check('79000000000', { settlement: 'Неизвестный посёлок', region });
      assert.equal(calls, 1);
      assert.equal(result.status, 'REGIONAL_NOT_FOUND');
      assert.equal(result.active, null);
      assert.ok(result.message.includes(city));
      assert.ok(result.message.includes('Требуется ручная проверка'));
    }
  });
});

test('Dom.ru keeps an active match and technical errors distinct on a regional profile', async () => {
  await withEnvironment(kazanProfile, async () => {
    const service = new DomruContractService();
    service.logger = { error() {} };
    for (const [apiResponse, status, active] of [
      [Response.json({ contacts: [{ contact: 'masked' }] }), 'ACTIVE', true],
      [new Response('blocked', { status: 403 }), 'ERROR', null],
      [new Response('limited', { status: 429, headers:{'retry-after':'120'} }), 'ERROR', null],
    ]) {
      let calls = 0;
      global.fetch = async (_, { headers }) => {
        calls++;
        assert.equal(headers.providerid, '5');
        return apiResponse;
      };
      const result = await service.check('79000000000', { city: 'Неизвестный город', region: 'Татарстан' });
      assert.equal(calls, 1);
      assert.equal(result.status, status);
      assert.equal(result.active, active);
      if (status === 'ERROR') assert.equal(result.failure, 'HTTP_' + apiResponse.status);
      if (apiResponse.status === 429) assert.equal(result.retryAfter, 120);
      assert.ok(result.message.includes('Казань'));
    }
  });
});

test('city-typed DaData area selects the confirmed routes for five public addresses', async () => {
  await withEnvironment(kazanProfile, async () => {
    const service = new DomruContractService();
    for (const [area, region, providerId, status] of [
      ['Дмитров', 'Московская', '556', 'REGIONAL_NOT_FOUND'],
      ['Люберцы', 'Московская', '556', 'REGIONAL_NOT_FOUND'],
      ['Одинцово', 'Московская', '556', 'REGIONAL_NOT_FOUND'],
      ['Пушкино', 'Московская', '556', 'REGIONAL_NOT_FOUND'],
      ['Нижний Новгород', 'Нижегородская', '10', 'NOT_FOUND'],
    ]) {
      let calls = 0;
      global.fetch = async (_, { headers }) => {
        calls++;
        assert.equal(headers.providerid, providerId, area);
        return Response.json({ contacts: [] });
      };
      const address = { area, area_type: 'г', area_with_type: `г ${area}`, city: null, settlement: null, region };
      const result = await service.check('79000000000', address);
      assert.equal(calls, 1, area);
      assert.equal(result.status, status, area);
      assert.equal(result.active, status === 'NOT_FOUND' ? false : null, area);
    }
    global.fetch = async () => assert.fail('an administrative district is not a locality');
    const district = await service.check('79000000000', {
      area: 'Дмитровский', area_type: 'р-н', area_with_type: 'Дмитровский р-н', region: 'Московская',
    });
    assert.equal(district.status, 'NOT_CONFIGURED');
  });
});

test('a FIAS match checks the local profile and keeps the exact result semantics', async () => {
  await withEnvironment(kazanProfile, async () => {
    const service = new DomruContractService();
    const address = { region: 'Ярославская', city: 'Ростов Великий' };
    const providerIds = [];
    global.fetch = async (_, { headers }) => {
      assert.equal(headers.origin, 'https://yar.dom.ru');
      assert.equal(headers.referer, 'https://yar.dom.ru/');
      providerIds.push(headers.providerid);
      return Response.json({ contacts: [] });
    };
    const exact = await service.check('79000000000', {
      ...address, city_fias_id: 'ab242d02-4d6c-4a1a-a9ce-ed9db691fc31',
    });
    const reserve = await service.check('79000000000', address);
    assert.deepEqual(providerIds, ['423', '16']);
    assert.equal(exact.status, 'NOT_FOUND');
    assert.equal(exact.active, false);
    assert.equal(reserve.status, 'REGIONAL_NOT_FOUND');
    assert.equal(reserve.active, null);
  });
});

test('eleven DaData settlements with their own profiles are checked under those profiles', async () => {
  await withEnvironment(kazanProfile, async () => {
    const service = new DomruContractService();
    for (const [region, city, origin, settlements] of [
      ['Кировская', 'Киров', 'https://kirov.dom.ru', [
        ['Богородская', '481'], ['Большая Гора', '486'], ['Большая Субботиха', '482'],
        ['Верещагино', '484'], ['Гнусино', '485'], ['Малая Гора', '483'],
        ['Радужный', '110'], ['Сергеево', '475'], ['Хабаровы', '477'],
      ]],
      ['Пермский', 'Добрянка', 'https://perm.dom.ru', [['Полазна', '115']]],
      ['Самарская', 'Кинель', 'https://samara.dom.ru', [['Усть-Кинельский', '123']]],
    ]) {
      for (const [settlement, providerId] of settlements) {
        const requests = [];
        global.fetch = async (_, { headers }) => {
          requests.push([headers.providerid, headers.origin, headers.referer]);
          return Response.json({ contacts: [] });
        };
        const result = await service.check('79000000000', { region, city, settlement });
        assert.deepEqual(requests, [[providerId, origin, origin + '/']], settlement);
        assert.equal(result.status, 'NOT_FOUND', settlement);
      }
    }
  });
});

test('an empty exact result stays definitive and does not trigger a regional query', async () => {
  await withEnvironment(kazanProfile, async () => {
    let calls = 0;
    global.fetch = async (_, { headers }) => {
      calls++;
      assert.equal(headers.providerid, '35');
      return Response.json({ contacts: [] });
    };
    const result = await new DomruContractService().check('79000000000', chelnyLocation);
    assert.equal(calls, 1);
    assert.equal(result.status, 'NOT_FOUND');
    assert.equal(result.active, false);
  });
});

test('Dom.ru contract check distinguishes a missing endpoint from a missing profile without calling fetch', async () => {
  for (const [configuration, location, message] of [
    [{}, kazanLocation, 'Не настроен адрес API проверки договора Дом.ру'],
    [kazanProfile, { city: 'Неподтверждённый город', region: 'Белгородская область' }, 'Для адреса заявки не найден профиль проверки договора Дом.ру'],
    [kazanProfile, { city: 'Неподтверждённый город', region: 'Тамбовская область' }, 'Для адреса заявки не найден профиль проверки договора Дом.ру'],
    [kazanProfile, { settlement: 'Южный город', area: 'Волжский', region: 'Самарская' }, 'Для адреса заявки не найден профиль проверки договора Дом.ру'],
  ]) {
    await withEnvironment(configuration, async () => {
      global.fetch = async () => assert.fail('fetch must not be called');
      const result = await new DomruContractService().check('79270000000', location);
      assert.equal(result.status, 'NOT_CONFIGURED');
      assert.equal(result.active, null);
      assert.equal(result.message, message);
    });
  }
});

test('Dom.ru contract check rejects an invalid phone without calling the external API', async () => {
  await withEnvironment(kazanProfile, async () => {
    let fetchCalls = 0;
    global.fetch = async () => {
      fetchCalls += 1;
      throw new Error('fetch must not be called');
    };
    const service = new DomruContractService();
    service.logger = { error() {} };
    for (const phone of ['123', '78001234567']) {
      const result = await service.check(phone, kazanLocation);
      assert.equal(result.status, 'ERROR');
      assert.equal(result.active, null);
    }
    assert.equal(fetchCalls, 0);
  });
});

test('Dom.ru contract check converts HTTP and network failures to an explicit error', async () => {
  await withEnvironment(kazanProfile, async () => {
    const service = new DomruContractService();
    service.logger = { error() {} };
    global.fetch = async () => new Response('blocked', { status: 403 });
    assert.equal((await service.check('79270000000', kazanLocation)).status, 'ERROR');
    global.fetch = async () => { throw new Error('network failure'); };
    assert.equal((await service.check('79270000000', kazanLocation)).status, 'ERROR');
  });
});
