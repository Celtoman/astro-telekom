const { test } = require('node:test');
const assert = require('node:assert/strict');
const { selectRelatedTariffs } = require('../apps/web/src/data/related-tariffs.ts');
const { defaultTariffDetailContent, tariffDetailContent, resolveTariffDetailFaq } = require('../apps/api/dist/tariff-detail-content.js');

test('related tariffs prioritize game, speed and effective price within the published city and service set', () => {
  const tariff = (slug, speedMbps, priceAmount, game, extra = {}) => ({
    slug, speedMbps, priceAmount, game: game ? { code: game } : null,
    availability: true, serviceType: 'INTERNET_TV', ...extra,
  });
  const current = tariff('current', 300, 1000, 'lesta');
  const nearest = tariff('nearest', 300, 950);
  const close = tariff('close', 400, 800);
  const expensive = tariff('expensive', 400, 500);
  const sameGame = tariff('same-game', 600, 1500, 'lesta');
  const candidates = [
    current, expensive, close, nearest, sameGame,
    tariff('same-plan-archived', 300, 1000, 'lesta', { availability: false }),
    tariff('different-service', 300, 1000, 'lesta', { serviceType: 'INTERNET' }),
  ];
  assert.deepEqual(selectRelatedTariffs(current, candidates).map(item => item.slug), ['same-game', 'nearest', 'close']);
  assert.equal(candidates[1], expensive);
  assert.deepEqual(selectRelatedTariffs(current, [current, nearest]), [nearest]);
  assert.deepEqual(selectRelatedTariffs(current, [current]), []);
});

test('tariff copy uses eight editable pairs and substitutes the current tariff without dropping questions', () => {
  const content = structuredClone(defaultTariffDetailContent);
  assert.equal(tariffDetailContent(null).faq.length, 8);
  assert.equal(tariffDetailContent(content), content);
  const resolved = resolveTariffDetailFaq(content.faq, {
    TARIFF_NAME: 'Гига+ 500', CITY_NAME_PREPOSITIONAL: 'Перми', PROVIDER_NAME: 'Дом.ру',
    TARIFF_PRICE: '1 100', CONNECTION_PHONE: '8-800-555-72-44', PRICE_MONTH_YEAR: 'декабрь 2026 года',
  });
  assert.equal(resolved.length, 8);
  assert.match(resolved[0].question, /Гига\+ 500 в Перми/);
  assert.match(resolved[0].answer, /1 100 ₽ в месяц/);
  assert.doesNotMatch(JSON.stringify(resolved), /\{[A-Z_]+\}/);
  content.faq[0].question = '{NOT_DEFINED}';
  assert.throws(() => tariffDetailContent(content), /вопросе FAQ №1/);
  content.faq.pop();
  assert.throws(() => tariffDetailContent(content), /восемь пар/);
});
