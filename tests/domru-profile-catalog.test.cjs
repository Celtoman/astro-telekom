const { test } = require('node:test');
const assert = require('node:assert/strict');
const officialEntries = require('./fixtures/domru-provider-ids-2026-12-09.json');
const {
  defaultDomruProfileCatalog,
  extractDomruLocation,
} = require('../apps/api/dist/domru-profile-catalog.js');

test('Dom.ru profile catalog includes every unique official entry', () => {
  assert.equal(defaultDomruProfileCatalog.profileCount, 551);
  assert.equal(defaultDomruProfileCatalog.resolve({ city: 'Казань', region: 'Татарстан' }).providerId, '5');
  assert.equal(defaultDomruProfileCatalog.resolve({ city: 'Набережные Челны', region: 'Татарстан' }).providerId, '35');
});

test('Dom.ru profile catalog disambiguates repeated locality names by region', () => {
  assert.equal(defaultDomruProfileCatalog.resolve({ city: 'Алексеевка', region: 'Алтайский край' }).providerId, '45');
  assert.equal(defaultDomruProfileCatalog.resolve({ city: 'Алексеевка', region: 'Самарская область' }).providerId, '128');
  assert.equal(defaultDomruProfileCatalog.resolve({ city: 'Алексеевка' }), null);
});

test('Dom.ru profile catalog requires both actual locality and region', () => {
  for (const address of [
    { city: 'Казань' },
    { region: 'Татарстан' },
    { area: 'Казанский', area_type: 'р-н', region: 'Татарстан' },
    { city: 'Неподтверждённый город', region: 'Курская область' },
    { city: 'Неподтверждённый город', region: 'Белгородская область' },
    { city: 'Сарапул', region: 'Удмуртия' },
  ]) assert.equal(defaultDomruProfileCatalog.resolve(address), null);
});

test('Dom.ru chooses the city first and uses the settlement when the city is missing', () => {
  const profile = defaultDomruProfileCatalog.resolve({
    city: 'Казань', settlement: 'Набережные Челны', area: 'Альметьевск', area_type: 'г', region: 'Татарстан',
  });
  assert.equal(profile?.providerId, '5');
  const settlement = defaultDomruProfileCatalog.resolve({
    settlement: 'Набережные Челны', area: 'Казань', area_type: 'г', region: 'Татарстан',
  });
  assert.equal(settlement?.providerId, '35');
  for (const [settlement, providerId] of [
    ['Южный город (с Лопатино)', '430'],
    ['Южный город (п Придорожный)', '303'],
  ]) {
    assert.equal(defaultDomruProfileCatalog.resolve({ settlement, area: 'Волжский', region: 'Самарская' })?.providerId, providerId);
  }
  assert.equal(defaultDomruProfileCatalog.resolve({
    city: 'Самара', settlement: 'Южный город (с Лопатино)', area: 'Волжский', region: 'Самарская область',
  })?.providerId, '25');
  assert.equal(defaultDomruProfileCatalog.resolve({
    settlement: 'Южный город', area_with_type: 'Волжский р-н', region: 'Самарская область',
  }), null);
  assert.equal(defaultDomruProfileCatalog.resolve({
    settlement: 'Южный город (с Другое)', area: 'Волжский', region: 'Самарская',
  }), null);
  assert.equal(defaultDomruProfileCatalog.resolve({
    settlement: 'Городище', area: 'Другой', region: 'Белгородская область',
  }), null);
});

test('Dom.ru profile catalog recognizes the published names of Udmurtia and Chuvashia', () => {
  for (const [region, city, expectedCity, providerId] of [
    ['Удмуртия', 'Ижевск', 'Ижевск', '32'],
    ['Удмуртия', 'Воткинск', 'Воткинск', '42'],
    ['Чувашия', 'Чебоксары', 'Чебоксары', '39'],
    ['Чувашия', 'Новочебоксарск', 'Новочебоксарск', '149'],
  ]) {
    const profile = defaultDomruProfileCatalog.resolve({ city, region });
    assert.equal(profile?.city, expectedCity, city);
    assert.equal(profile.providerId, providerId);
    assert.equal(profile.fallbackUsed, city !== expectedCity);
    assert.equal(defaultDomruProfileCatalog.resolveByKey(profile.key)?.providerId, providerId);
  }
});

test('Dom.ru profile catalog selects approved profiles for the five additional localities', () => {
  for (const [region, cities, profileCity, providerId] of [
    ['Новосибирская область', ['Бердск', 'Искитим', 'Кольцово', 'Обь'], 'Новосибирск', '24'],
    ['Тюменская область', ['Заводоуковск'], 'Тюмень', '50'],
  ]) {
    for (const city of cities) {
      const profile = defaultDomruProfileCatalog.resolve({ city, region });
      assert.equal(profile?.city, profileCity, city);
      assert.equal(profile.providerId, providerId);
      assert.equal(profile.fallbackUsed, true);
    }
  }
  assert.equal(defaultDomruProfileCatalog.resolve({ settlement: 'Кольцово', region: 'Новосибирская' })?.providerId, '24');
});

test('Dom.ru profile catalog does not extrapolate the approvals to another locality or region', () => {
  assert.equal(defaultDomruProfileCatalog.resolve({ city: 'Неподтверждённый город', region: 'Новосибирская область' }), null);
  assert.equal(defaultDomruProfileCatalog.resolve({ city: 'Неподтверждённый город', region: 'Тюменская область' }), null);
  assert.equal(defaultDomruProfileCatalog.resolve({ city: 'Кольцово', region: 'Неизвестный регион' }), null);
  assert.equal(defaultDomruProfileCatalog.resolve({ city: 'Заводоуковск' }), null);
});

test('Dom.ru uses a regional fallback only for known regions with a missing locality profile', () => {
  const regions = new Set(officialEntries.map(([, region]) => region));
  const missing = [];
  for (const region of regions) {
    const address = { settlement: 'Неизвестный посёлок', region };
    const profile = defaultDomruProfileCatalog.resolve(address, { regionalFallback: true });
    if (!profile) {
      missing.push(region);
      continue;
    }
    assert.equal(profile.regionalFallback, true, region);
    assert.ok(officialEntries.some(([city, group, domain, id]) =>
      group === region && city === profile.city && 'https://' + domain === profile.origin && id === profile.providerId,
    ), region);
    assert.equal(defaultDomruProfileCatalog.resolve(address), null, region);
  }
  assert.equal(regions.size, 39);
  assert.deepEqual(missing.sort(), ['Белгородская область', 'Тамбовская область']);

  for (const [region, locality, providerId] of [
    ['Татарстан', 'Неизвестный посёлок', '5'],
    ['Челябинская', 'Неизвестный посёлок', '53'],
    ['Московская область', 'Неизвестный посёлок', '556'],
    ['Ленинградская область', 'Неизвестный посёлок', '59'],
    ['Новосибирская', 'Неизвестный посёлок', '24'],
    ['Тюменская', 'Неизвестный посёлок', '50'],
  ]) assert.equal(defaultDomruProfileCatalog.resolve({ region, settlement: locality }, { regionalFallback: true })?.providerId, providerId);
});

test('Dom.ru preserves exact and approved profiles and asks for address clarification on ambiguity', () => {
  const options = { regionalFallback: true };
  const exact = defaultDomruProfileCatalog.resolve({ city: 'Набережные Челны', region: 'Татарстан' }, options);
  assert.equal(exact?.providerId, '35');
  assert.equal(exact.regionalFallback, undefined);
  const approved = defaultDomruProfileCatalog.resolve({ city: 'Бердск', region: 'Новосибирская' }, options);
  assert.equal(approved?.providerId, '24');
  assert.equal(approved.regionalFallback, undefined);
  for (const address of [
    { settlement: 'Южный город', area: 'Волжский', region: 'Самарская' },
    { settlement: 'Неизвестный посёлок' },
    { region: 'Татарстан' },
    { settlement: 'Неизвестный посёлок', region: 'Неизвестный регион' },
  ]) assert.equal(defaultDomruProfileCatalog.resolve(address, options), null);
});

test('Dom.ru maps the approved Saint Petersburg localities to their own provider profiles', () => {
  for (const [city, providerId] of [['Красное Село', '536'], ['Пушкин', '545'], ['Сестрорецк', '537']]) {
    const profile = defaultDomruProfileCatalog.resolve({ city, region: 'Санкт-Петербург' });
    assert.equal(profile?.city, city);
    assert.equal(profile.region, 'Санкт-Петербург');
    assert.equal(profile.providerId, providerId);
    assert.equal(defaultDomruProfileCatalog.resolveByKey(profile.key)?.providerId, providerId);
    assert.equal(defaultDomruProfileCatalog.resolve({ city, region: 'Неизвестный регион' }), null);
  }
});

test('Dom.ru uses the actual federal subject for localities grouped with an oblast', () => {
  for (const [region, city, providerId] of [
    ['Москва', null, '556'],
    ['Санкт-Петербург', null, '59'],
    ['Санкт-Петербург', 'Колпино', '535'],
  ]) assert.equal(defaultDomruProfileCatalog.resolve({ city, region })?.providerId, providerId);
  assert.equal(defaultDomruProfileCatalog.resolve({ city: 'Москва', region: 'Московская область' }), null);
  assert.equal(defaultDomruProfileCatalog.resolve({ city: 'Колпино', region: 'Ленинградская область' }), null);
  assert.equal(defaultDomruProfileCatalog.resolveByKey('москва|москва')?.providerId, '556');
  assert.equal(defaultDomruProfileCatalog.resolveByKey('санкт-петербург|санкт-петербург')?.providerId, '59');
});

test('Dom.ru location extraction follows city, settlement, city-typed area and federal region order', () => {
  assert.deepEqual(extractDomruLocation({ city: 'Казань', settlement: 'Лишнее', region: 'Татарстан' }), {
    locality: 'Казань', region: 'Татарстан', source: 'city',
  });
  assert.deepEqual(extractDomruLocation({ city: null, settlement: 'Иннополис', region: 'Татарстан' }), {
    locality: 'Иннополис', region: 'Татарстан', source: 'settlement',
  });
  for (const fields of [{area_type: 'г'}, {area_with_type: 'г. Нижний Новгород'}]) {
    assert.deepEqual(extractDomruLocation({ area: 'Нижний Новгород', region: 'Нижегородская', ...fields }), {
      locality: 'Нижний Новгород', region: 'Нижегородская', source: 'area',
    });
  }
  assert.equal(extractDomruLocation({ area: 'Дмитровский', area_type: 'р-н', region: 'Московская' }), null);
  assert.equal(extractDomruLocation({ area: 'Дмитров', region: 'Московская' }), null);
  assert.deepEqual(extractDomruLocation({ city: null, settlement: null, region: 'Москва' }), {
    locality: 'Москва', region: 'Москва', source: 'region',
  });
});
