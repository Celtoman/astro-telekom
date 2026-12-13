import assert from 'node:assert/strict';
import { test } from 'node:test';
import routers from '../apps/api/src/assets/router-page-v1.json' with { type: 'json' };
import movix from '../apps/api/src/assets/movix-page-v1.json' with { type: 'json' };
import { equipmentProducts } from '../apps/web/src/lib/schema-equipment.ts';
import { renderRouterIntro } from '../apps/web/src/lib/router-page-render.ts';
import { renderMovixIntro } from '../apps/web/src/lib/movix-page-render.ts';

const origin = 'https://catalog.example.org';
const image = path => new URL(path, origin).href;
const routerUrl = origin + '/wifi-router';
const movixUrl = origin + '/movix';
const tvProducts = (content, url = movixUrl) => equipmentProducts('EQUIPMENT_TV_BOX', content, url, image);

test('one product per visible equipment card, stable numbers, actual photos, full prices and properties', () => {
  const routerProducts = equipmentProducts('EQUIPMENT_ROUTER', routers, routerUrl, image);
  const boxes = tvProducts(movix);
  const all = [...routerProducts, ...boxes];
  assert.deepEqual(all.map(item => item.sku), ['10001', '10002', '10003', '10004', '10005', '10006']);
  assert.deepEqual(all.map(item => item.offers.price), [3990, 4990, 9990, 4950, 4950, 5600]);
  assert.equal(new Set(all.map(item => item.image)).size, 6);
  const ids = ['wave', 'wave-plus', 'wave-mesh', 'movix', 'movix-go', 'movix-pro'];
  const routerHtml = renderRouterIntro(routers, { asset: image });
  const movixHtml = renderMovixIntro(movix, { asset: image });
  for (const [i, item] of all.entries()) {
    const url = i < 3 ? routerUrl : movixUrl;
    const html = i < 3 ? routerHtml : movixHtml;
    assert.equal(item['@type'], 'Product');
    assert.equal(item['@id'], url + '#product-' + ids[i]);
    assert.equal(item.url, url);
    assert.equal(item.offers['@id'], url + '#offer-' + ids[i]);
    assert.equal(item.offers['@type'], 'Offer');
    assert.equal(item.offers.priceCurrency, 'RUB');
    assert.equal(item.offers.availability, 'https://schema.org/InStock');
    assert.equal(item.offers.url, url);
    assert.equal('manufacturer' in item, false);
    assert.ok(html.includes('<h3>' + item.name + '</h3>'));
    assert.ok(html.includes(item.description));
    assert.ok(html.includes('src="' + item.image + '"'));
    assert.ok(item.image.startsWith(origin + '/images/'));
    assert.ok(item.additionalProperty.every(p => p['@type'] === 'PropertyValue' && p.name && p.value));
  }
  assert.deepEqual(routerProducts[2].additionalProperty.map(p => p.value),
    ['Wi-Fi 6', 'до 3000 Мбит/с', '2,4 и 5 ГГц', 'до 200 м²', 'до 100']);
  assert.deepEqual(boxes[1].additionalProperty.map(p => p.value),
    ['4K', '2 ГБ', '8 ГБ', 'Wi-Fi', 'HDR10, HDR10+, HLG']);
  assert.deepEqual(boxes[2].additionalProperty.map(p => p.value),
    ['4K', '4 ГБ', '16 ГБ', 'Wi-Fi, Ethernet', 'HDR10, HDR10+, HLG']);
  assert.deepEqual(equipmentProducts('HOME', {}, origin + '/', image), []);
});

test('Movix uses published purchase prices and copy while SKU survives key reordering, price and URL changes', () => {
  const content = structuredClone(movix);
  content.offers = Object.fromEntries(Object.entries(content.offers).reverse());
  content.offers.movix.body = 'Опубликованное описание';
  content.offers.movix.price = '4\u00a0999,50 руб.';
  content.offers['movix-go'].price = '5\u202f100 рублей';
  content.offers['movix-pro'].price = '6000₽';
  const result = tvProducts(content, origin + '/new-path');
  assert.equal(result[0].description, 'Опубликованное описание');
  assert.equal(result[0]['@id'], origin + '/new-path#product-movix');
  assert.deepEqual(result.map(p => p.sku), ['10004', '10005', '10006']);
  assert.deepEqual(result.map(p => p.offers.price), [4999.5, 5100, 6000]);
});

test('no offer for intervals, monthly instalments, foreign currency, missing or ambiguous price', () => {
  const content = structuredClone(movix);
  for (const price of ['от 4 950 ₽', '4 950–5 500 ₽', '825 ₽/мес.', '825 ₽ × 6 мес.', '5 600 ₽ при покупке',
    '0 ₽', '1 23 ₽', '-50 ₽', '1,234 ₽', '4 950 $', 'нет в продаже', '', undefined]) {
    content.offers.movix.price = price;
    const [item, second] = tvProducts(content);
    assert.equal(item.sku, '10004');
    assert.equal('offers' in item, false, String(price));
    assert.equal(second.offers.price, 4950);
  }
  delete content.offers.movix;
  assert.throws(() => tvProducts(content), /Movix/);
});
