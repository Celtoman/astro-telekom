import { readFile } from 'node:fs/promises';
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
  for (const [key, path] of [['all', '/moscow'], ['internet', '/moscow?category=INTERNET'], ['internet_tv', '/moscow?category=INTERNET_TV']]) {
    assert.equal(header.split(`href="${path}" data-city-context-catalog="${key}"`).length - 1, 2);
  }
  assert.doesNotMatch(header, /#tariffs/);
  assert.match(header, /href="tel:88005557244"/);
  assert.match(header, /Звонки 8:00–22:00/);
  assert.match(footer, /Ежедневно с 8:00 до 22:00/);
  assert.match(footer, /href="\/moscow#tariffs"/);
  assert.match(footer, /href="\/politika-konfidencialnosti"/);
  assert.match(footer, /dom\.ru/);
  assert.doesNotMatch(footer, /href="https?:\/\/dom\.ru/);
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
  assert.match(header, /data-city-choice-catalog="internet"/);
  assert.match(header, /data-city-choice-anchor="address-check"/);
  assert.match(header, /data-current-city-label>Выберите город<\/span>/);
  assert.doesNotMatch(header + footer, /href="\/(?:moskva|moscow|kazan)/);
  const inactive = renderHomeHeader(site, { ...options, interactive: false }) + renderHomeFooter(site, { ...options, interactive: false });
  assert.doesNotMatch(inactive, /\shref=|data-callback-trigger|data-address-dialog-trigger|data-city-choice-trigger|<dialog/);
  assert.match(inactive, /aria-disabled="true"/);
});

test('the mobile header retains its phone in the dialog and the fullscreen menu links to support', () => {
  const routes = ['/faq', '/movix', '/proverit-skorost-interneta', '/lichnyy-kabinet-dom-ru'].map(path => ({ path }));
  const addressPageSlug = 'proverka-podklyucheniya-k-domru-po-adresu';
  const supportPageSlug = 'tehpodderzhka';
  const render = menuSupportContact => renderHomeHeader(site, { ...options, routes, addressPageSlug, supportPageSlug, menuSupportContact });
  const [regularHeader, regular] = render(false).split('<dialog');
  const [supportHeader, support] = render(true).split('<dialog');
  assert.equal((regular.match(/Проверить подключение/g) || []).length, 1);
  assert.match(regular, /Все тарифы.*Домашний интернет.*Интернет \+ ТВ.*Техническая поддержка.*Movix.*Информация/s);
  assert.match(regular, /class="gh-information gh-information-mobile">/);
  assert.doesNotMatch(regular.split('class="gh-information-links"')[1].split('</details>')[0], /Техническая поддержка/);
  assert.equal((regular.match(/data-header-dialog-close/g) || []).length, 1);
  assert.equal((regular.match(/data-city-choice-trigger aria-haspopup="dialog" aria-controls="site-city-picker"/g) || []).length, 1);
  const fixedHeader = html => html.split('class="gh-menu-mobile-header"')[1].split('class="gh-menu-body"')[0];
  assert.match(fixedHeader(regular), /data-current-city-label>Москва<\/span>.*class="gh-brand".*href="tel:88005557244".*mobile-close\.svg/s);
  assert.match(fixedHeader(support), /href="tel:88002502525"/);
  assert.doesNotMatch(fixedHeader(support), /href="tel:88005557244"/);
  assert.match(supportHeader, /gh-phone-wide-only" href="tel:88005557244"/);
  assert.match(supportHeader, /gh-phone-mobile-only" href="tel:88002502525"/);
  assert.doesNotMatch(regularHeader, /gh-phone-mobile-only/);
  assert.match(regularHeader, /data-menu-trigger.*src="\/images\/navigation\/mobile-menu\.svg"/);
  const body = regular.split('class="gh-menu-body">')[1];
  assert.match(body, /<a class="gh-menu-card".*Проверить подключение/);
  assert.match(body, /mobile-chevron-right\.svg/);
  assert.match(body, /gh-menu-phone-mobile" href="tel:88002502525".*Поддержка:.*Круглосуточно/s);
  assert.doesNotMatch(body.split('gh-menu-phone-mobile"')[1], /menu-support-phone\.svg/);
});

test('desktop information links have contextual leading icons and preserve available destinations', () => {
  const routes = ['/faq', '/proverit-skorost-interneta', '/lichnyy-kabinet-dom-ru'].map(path => ({ path }));
  const header = renderHomeHeader(site, { ...options, routes, supportPageSlug: 'tehpodderzhka' });
  const navigation = header.split('class="gh-navigation"')[1].split('</nav>')[0];
  for (const [href, glyph, label] of [
    ['/moscow/tehpodderzhka', 'support', 'Техническая поддержка'],
    ['/faq', 'information-faq', 'Вопросы и ответы'],
    ['/proverit-skorost-interneta', 'information-speed', 'Проверить скорость'],
    ['/lichnyy-kabinet-dom-ru', 'information-account', 'Личный кабинет'],
  ]) {
    const row = navigation.split(`href="${href}"`)[1].split('</a>')[0];
    assert.ok(row.indexOf(`class="gh-information-leading" src="/images/navigation/${glyph}.svg"`) >= 0);
    assert.ok(row.indexOf(`${glyph}.svg`) < row.indexOf(`<span>${label}</span>`));
  }
});

test('mobile and desktop city entry points share one picker, with a separate link outside listbox', async () => {
  const component = name => readFile(new URL('../apps/web/src/components/' + name + '.astro', import.meta.url), 'utf8');
  const [hero, picker] = await Promise.all([component('GeneralHomeHero'), component('CityPicker')]);
  assert.match(hero, /data-mobile-city-field[^>]*aria-controls="site-city-picker"/);
  assert.match(hero, /<ul id="hero-city-results" role="listbox"[\s\S]*?<\/ul>\s*<a [^>]*data-search-directory/);
  assert.match(picker, /<dialog id="site-city-picker"/);
  assert.match(picker, /data-picker-current[^>]*>[\s\S]*data-current-city-label/);
  assert.match(picker, /aria-label="Поиск города" placeholder="Найти город"/);
  assert.doesNotMatch(picker, /Текущий город|Название города|Результаты поиска|>Enter</);
});
