import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderHomeHeader, renderHomeFooter } from '../apps/web/src/lib/general-home-shell.ts';
import { cityServicePath } from '../apps/web/src/lib/city-context.mjs';
const site = { name: 'Дом.ру', slug: 'site', connectionPhone: '8-800-555-72-44', supportPhone: '8-800-250-25-25', connectionHours: 'Ежедневно, 24/7', callbackWithinMinutes: 15 };
const options = { city: { slug: 'moscow', name: 'Москва' }, localSections: ['tariffs'] };

test('HOME shell links use the canonical selected city and approved callback and catalog destinations', () => {
  const header = renderHomeHeader(site, options), footer = renderHomeFooter(site, options);
  assert.match(header, /data-callback-trigger/);
  assert.match(header, /href="\/moscow#faq"/);
  assert.match(header, /href="\/moscow\?category=INTERNET#tariffs"/);
  assert.match(header, /href="tel:88005557244"/);
  assert.match(header, /Звонки 8:00–22:00/);
  assert.match(footer, /Ежедневно с 8:00 до 22:00/);
  assert.match(footer, /href="\/moscow#tariffs"/);
  assert.match(footer, /href="\/politika-konfidencialnosti"/);
  assert.match(footer, /href="https:\/\/dom.ru\/" target="_blank" rel="noopener noreferrer"/);
  assert.match(renderHomeHeader(site, { ...options, localSections: ['faq'] }), /href="#faq" data-current-section/);
  assert.match(footer, /Согласие на обработку персональных данных/);
  assert.doesNotMatch(header + footer, /Цифровое ТВ|Оборудование|href="\/contacts"|href="\/faq"/);
  assert.doesNotMatch(footer, /href="[^"]*(?:agreement|soglashenie|\/policy)/);
  assert.equal(cityServicePath('samara', 'internet_tv'), '/samara?category=INTERNET_TV#tariffs');
  assert.throws(() => cityServicePath('../admin', 'internet'));
  assert.throws(() => cityServicePath('moscow', 'javascript:alert(1)'));
});

test('HOME shell has no fabricated city fallback and preview cannot navigate or open dialogs', () => {
  const header = renderHomeHeader(site, {}), footer = renderHomeFooter(site, {});
  assert.match(header, /data-city-choice-service="internet"/);
  assert.match(header, /data-city-choice-anchor="address-check"/);
  assert.match(header, /data-current-city-label>Выберите город<\/span>/);
  assert.doesNotMatch(header + footer, /href="\/(?:moskva|moscow|kazan)/);
  const inactive = renderHomeHeader(site, { ...options, interactive: false }) + renderHomeFooter(site, { ...options, interactive: false });
  assert.doesNotMatch(inactive, /\shref=|data-callback-trigger|data-address-dialog-trigger|data-city-choice-trigger|<dialog/);
  assert.match(inactive, /aria-disabled="true"/);
});

test('the compact and fullscreen menu share a single address action and show the contextual phone', () => {
  const routes = ['/faq', '/movix', '/proverit-skorost-interneta', '/lichnyy-kabinet-dom-ru'].map(path => ({ path }));
  const addressPageSlug = 'proverka-podklyucheniya-k-domru-po-adresu';
  const supportPageSlug = 'tehpodderzhka';
  const render = menuSupportContact => renderHomeHeader(site, { ...options, routes, addressPageSlug, supportPageSlug, menuSupportContact });
  const regular = render(false).split('<dialog')[1];
  const support = render(true).split('<dialog')[1];
  assert.equal((regular.match(/Проверить подключение/g) || []).length, 1);
  assert.match(regular, /Все тарифы.*Домашний интернет.*Интернет \+ ТВ.*Техническая поддержка.*Movix.*Информация/s);
  assert.match(regular, /class="gh-information gh-information-mobile">/);
  assert.doesNotMatch(regular.split('class="gh-information-links"')[1].split('</details>')[0], /Техническая поддержка/);
  assert.match(regular, /data-menu-contact="connection"/);
  assert.match(support, /href="tel:88002502525" data-menu-contact="support"/);
  assert.match(render(true).split('<dialog')[0], /href="tel:88005557244"/);
});
