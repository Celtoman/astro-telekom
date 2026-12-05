import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderHomeFooter } from '../apps/web/src/lib/general-home-shell.ts';
import { buildPreviewDocument } from '../apps/admin/src/lib/preview-document.mjs';

const site = { name: 'Дом.ру', slug: 'domru-site', connectionPhone: '78005557244', supportPhone: '78002507777' };
const city = { slug: 'moscow', name: 'Москва' };
const paths = ['/goroda-obsluzhivaniya', '/lichnyy-kabinet-dom-ru', '/news', '/official-site-domru', '/faq', '/movix', '/wifi-router', '/proverit-skorost-interneta'];
const routes = [...paths, '/politika-obrabotki-faylov-cookie'].map(path => ({ path }));
const labels = ['Все тарифы', 'Домашний интернет', 'Интернет + ТВ', 'Movix', 'Wi-Fi-роутеры', 'Проверить адрес', 'Техническая поддержка', 'Вопросы и ответы', 'Проверить скорость', 'Личный кабинет', 'Города обслуживания', 'Новости', 'Официальный сайт Дом.ру'];
const navigation = html => html.match(/<nav class="gh-footer-links"[^>]*>(.*?)<\/nav>/s)[1];

test('the responsive Release 1 footer provides canonical city actions and global destinations on every page', () => {
  const options = { city, routes, addressPageSlug: 'proverka-podklyucheniya-k-domru-po-adresu', supportPageSlug: 'tehpodderzhka' };
  const footer = renderHomeFooter(site, options), menu = navigation(footer);
  assert.deepEqual([...menu.matchAll(/>([^<>]+)<\/a>/g)].map(match => match[1]), labels);
  for (const localSections of [[], ['faq'], ['tariffs', 'movix', 'faq', 'contacts', 'address-check']]) {
    assert.equal(renderHomeFooter(site, { ...options, localSections }), footer);
  }
  for (const path of paths) assert.ok(menu.includes(`href="${path}"`));
  for (const suffix of ['?category=INTERNET#tariffs', '?category=INTERNET_TV#tariffs', '#tariffs', '/proverka-podklyucheniya-k-domru-po-adresu', '/tehpodderzhka']) {
    assert.ok(menu.includes(`href="/moscow${suffix}"`), suffix);
  }
  assert.match(footer, /href="\/politika-obrabotki-faylov-cookie"/);
  assert.doesNotMatch(footer, /official-site-footer|Карта покрытия|category=ALL|faylov-kuki/);
});

test('historical snapshots expose only their available global routes and keep their legal URL', () => {
  const historicalRoutes = ['/goroda-obsluzhivaniya', '/karta-pokrytiya-provaydera', '/politika-obrabotki-faylov-kuki'].map(path => ({ path }));
  const footer = renderHomeFooter(site, { routes: historicalRoutes });
  const historical = navigation(footer);
  assert.match(historical, /Города обслуживания/);
  assert.match(historical, /href="\/karta-pokrytiya-provaydera"/);
  assert.match(footer, /href="\/politika-obrabotki-faylov-kuki"/);
  for (const label of ['Новости', 'Официальный сайт', 'Личный кабинет', 'Проверить скорость', 'Wi-Fi-роутеры']) assert.ok(!historical.includes(label));
  assert.match(historical, /data-city-choice-service="internet"/);
  assert.match(historical, /data-city-choice-anchor="tariffs"/);
  assert.doesNotMatch(historical, /href="\/(?:moscow|kazan)/);
  const changed = navigation(renderHomeFooter(site, { city: { slug: 'samara', name: 'Самара' }, routes: historicalRoutes }));
  assert.match(changed, /href="\/samara#faq" data-city-context-anchor="faq"/);
  assert.match(changed, /href="tel:78002507777">Техническая поддержка/);
  assert.doesNotMatch(changed, /\/moscow/);
});

test('CMS preview uses the same shared menu and inventory, with all actions inert', () => {
  const catalog = { site, cities: [], routes: [{ kind: 'HOME', path: '/' }, ...routes], globalPages: [] };
  const html = buildPreviewDocument(catalog, '/', '', {}, { title: 'Test', body: '<p>Content</p>' });
  const expected = renderHomeFooter(site, { interactive: false, routes });
  assert.equal(navigation(html), navigation(expected));
  assert.doesNotMatch(navigation(html), /\shref=|data-city-choice-trigger/);
  assert.equal((navigation(html).match(/aria-disabled="true"|disabled/g) || []).length, labels.length);
});
