const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  defaultDomruProfileCatalog,
  extractDomruLocation,
} = require('../apps/api/dist/domru-profile-catalog.js');

test('Dom.ru profile catalog loads every source row and validated fallback', () => {
  assert.equal(defaultDomruProfileCatalog.rowCount, 556);
  assert.equal(defaultDomruProfileCatalog.profileCount, 552);
  assert.equal(defaultDomruProfileCatalog.fallbackCount, 37);
  assert.equal(defaultDomruProfileCatalog.resolve({ city: 'Казань', region: 'Татарстан' }).providerId, '5');
  assert.equal(defaultDomruProfileCatalog.resolve({ city: 'Набережные Челны', region: 'Татарстан' }).providerId, '35');
});

test('Dom.ru profile catalog disambiguates repeated locality names by region', () => {
  assert.equal(defaultDomruProfileCatalog.resolve({ city: 'Алексеевка', region: 'Алтайский край' }).providerId, '45');
  assert.equal(defaultDomruProfileCatalog.resolve({ city: 'Алексеевка', region: 'Самарская область' }).providerId, '128');
  assert.equal(defaultDomruProfileCatalog.resolve({ city: 'Алексеевка' }), null);
});

test('Dom.ru profile catalog uses only an explicit fallback for an unknown locality', () => {
  const fallback = defaultDomruProfileCatalog.resolve({ settlement: 'Неизвестный поселок', region: 'Татарстан' });
  assert.equal(fallback.city, 'Казань');
  assert.equal(fallback.providerId, '5');
  assert.equal(fallback.fallbackUsed, true);
  assert.equal(defaultDomruProfileCatalog.resolve({ settlement: 'Неизвестный поселок', region: 'Неизвестный регион' }), null);
});

test('Dom.ru profile catalog recognizes the published names of Udmurtia and Chuvashia', () => {
  for (const [region, city, expectedCity, providerId] of [
    ['Удмуртия', 'Ижевск', 'Ижевск', '32'],
    ['Удмуртия', 'Воткинск', 'Воткинск', '42'],
    ['Удмуртия', 'Сарапул', 'Ижевск', '32'],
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

test('Dom.ru maps the approved Saint Petersburg localities to their own provider profiles', () => {
  for (const [city, providerId] of [['Красное Село', '536'], ['Пушкин', '545'], ['Сестрорецк', '537']]) {
    const profile = defaultDomruProfileCatalog.resolve({ city, region: 'Санкт-Петербург' });
    assert.equal(profile?.city, city);
    assert.equal(profile.region, 'Ленинградская область');
    assert.equal(profile.providerId, providerId);
    assert.equal(defaultDomruProfileCatalog.resolveByKey(profile.key)?.providerId, providerId);
    assert.equal(defaultDomruProfileCatalog.resolve({ city, region: 'Неизвестный регион' }), null);
  }
});

test('regional fallbacks use the official Kursk profile and retain the Belgorod provider ID', () => {
  const kursk = defaultDomruProfileCatalog.resolve({ city: 'Неподтверждённый город', region: 'Курская область' });
  assert.equal(kursk.city, 'Курск');
  assert.equal(kursk.providerId, '20');
  assert.equal(kursk.fallbackUsed, true);
  const belgorod = defaultDomruProfileCatalog.resolve({ city: 'Неподтверждённый город', region: 'Белгородская область' });
  assert.equal(belgorod.city, 'Дмитриевка');
  assert.equal(belgorod.providerId, '80');
  assert.equal(belgorod.fallbackUsed, true);
  assert.equal(defaultDomruProfileCatalog.resolveByKey(belgorod.key)?.providerId, '80');
});

test('Dom.ru location extraction follows city, federal region, settlement priority', () => {
  assert.deepEqual(extractDomruLocation({ city: 'Казань', settlement: 'Лишнее', region: 'Татарстан' }), {
    locality: 'Казань', region: 'Татарстан', source: 'city',
  });
  assert.deepEqual(extractDomruLocation({ city: null, settlement: 'Иннополис', region: 'Татарстан' }), {
    locality: 'Иннополис', region: 'Татарстан', source: 'settlement',
  });
  assert.deepEqual(extractDomruLocation({ city: null, settlement: null, region: 'Москва' }), {
    locality: 'Москва', region: 'Москва', source: 'region',
  });
});
