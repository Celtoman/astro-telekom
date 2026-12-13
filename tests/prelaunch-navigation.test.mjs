import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import Module, { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseFragment } from 'parse5';
import support from '../apps/api/src/assets/support-page-v1.json' with { type: 'json' };
import { homeHeroDefaults } from '../apps/api/src/home-hero-model.ts';
import { newsSettingsDefaults } from '../apps/api/src/news-types.ts';
import { renderTariffCollection } from '../apps/api/src/tariff-collection-model.ts';
import { renderNewsList } from '../apps/web/src/lib/news-render.ts';
import { renderSupportBody, renderSupportIntro } from '../apps/web/src/lib/support-page-render.ts';

const web = createRequire(new URL('../apps/web/package.json', import.meta.url));
const astro = createRequire(web.resolve('astro'));
const compiler = astro('@astrojs/compiler');
const postcss = astro('postcss');
const component = name => new URL('../apps/web/src/components/' + name, import.meta.url);
const children = node => node.childNodes ?? node.children ?? [];
const all = node => [node, ...children(node).flatMap(all)];
const attr = (node, name) => (node.attrs ?? node.attributes ?? []).find(item => item.name === name)?.value;
const byClass = (node, name) => all(node).filter(item => attr(item, 'class')?.split(/\s+/).includes(name));
const text = node => node.value ?? children(node).map(text).join('');

async function loadComponent(name) {
  const { ast } = await compiler.parse(await readFile(component(name + '.astro'), 'utf8'), { position: false });
  const styles = postcss.parse(ast.children.filter(node => node.name === 'style').map(text).join('\n'));
  const selectorKey = selector => selector.replace(/\s*>\s*/g, '>').replace(/\s+/g, ' ').trim();
  function declarations(selector, mobile = false) {
    const result = {};
    styles.walkRules(rule => {
      if (rule.parent.type !== 'root' && !(mobile && rule.parent.params?.replace(/\s+/g, '') === '(max-width:620px)')) return;
      if (!rule.selectors.map(selectorKey).includes(selectorKey(selector))) return;
      rule.walkDecls(({ prop, value }) => { result[prop] = value.trim().replace(/\s+/g, ' '); });
    });
    return result;
  }
  return { ast, declarations };
}

test('home steps are ordered text under the page H1, with compact city links only on phones', async () => {
  const { ast, declarations } = await loadComponent('GeneralHomeHero');
  const [steps] = byClass(ast, 'city-steps');
  assert.equal(steps.name, 'ol');
  assert.equal(homeHeroDefaults().steps.length, 3);
  assert.equal(all(ast).filter(node => node.name === 'h1').length, 1);
  assert.ok(!all(steps).some(node => /^h[1-6]$/.test(node.name)));
  const [title] = byClass(steps, 'step-title');
  assert.equal(title.name, 'strong');
  assert.equal(text(title).trim(), 'step.title');
  assert.equal(declarations('.step-title')['font-size'], '20px');
  assert.equal(declarations('.popular-city')['min-height'], '44px');
  assert.equal(declarations('.chip-surface')['min-height'], '36px');
  assert.equal(declarations('.chip-surface').padding, '7px 12px');
  assert.equal(declarations('.chip-surface', true)['padding-inline'], '8px');
  assert.equal(declarations('.popular-cities', true).gap, '4px 6px');
});

test('compact chips keep 36px surfaces, 44px targets, wrapping gaps and matching contents styles', async () => {
  const groups = [
    ['CityPicker', '.city-chips', '.city-chips a'],
    ['account/AccountPageStyles', '.account-toc', '.account-toc a'],
    ['official-site/OfficialSiteStyles', '.official-toc', '.official-toc a'],
    ['news/NewsStyles', '.news-topics', '.news-topics a'],
    ['support/SupportPageStyles', '.support-chip-viewport', '.support-page .support-chip'],
    ['TariffCollectionStyles', '.collection-filter-track', '.collection-filter-track button'],
  ];
  const components = await Promise.all(groups.map(([name]) => loadComponent(name)));
  const contents = [];
  for (const [index, [name, group, selector]] of groups.entries()) {
    const { declarations: css } = components[index];
    assert.equal(css(group).gap, group === '.collection-filter-track' ? '6px' : '8px 6px', group);
    for (const mobile of [false, true]) {
      const chip = css(selector, mobile), hit = css(selector + '::before', mobile);
      const [top, side = top] = chip.padding.split(' ').map(value => parseFloat(value));
      const border = parseFloat(chip.border) || 0;
      assert.equal(chip['min-height'], '36px', selector);
      assert.equal(chip['font-size'], '14px', selector);
      assert.equal(chip['border-radius'] ?? css('.city-picker a')['border-radius'], '10px', selector);
      assert.equal(side, 8, selector);
      assert.equal(parseFloat(chip['line-height']) + 2 * (top + border), 36, selector);
      assert.equal(chip.position, 'relative', name);
      assert.equal(hit.position, 'absolute', name);
      assert.ok(hit.content && hit.content !== 'none', selector);
      const [y, x] = hit.inset.split(' ').map(value => parseFloat(value));
      assert.equal(36 - 2 * (y + border), 44, selector);
      assert.equal(x + border, 0, selector);
    }
    if (group.endsWith('-toc')) {
      const { color, background, border } = css(selector);
      contents.push({ color, background, border });
    }
  }
  assert.deepEqual(contents[0], contents[1]);
  assert.equal(contents[0].color, '#18202a');
  const { ast, declarations: picker } = components[0];
  assert.equal(byClass(ast, 'city-chips').length, 2);
  assert.ok(byClass(ast, 'city-chips').every(group => all(group).some(node => attr(node, 'data-city-choice-link') !== undefined)));
  assert.equal(picker('.city-options a')['min-height'], '48px');
});

test('support preserves two mobile rows and every anchor, while tariff filters scroll in one row with a separate reset', async () => {
  const [{ declarations: help }, { declarations: filters }] = await Promise.all([
    loadComponent('support/SupportPageStyles'), loadComponent('TariffCollectionStyles'),
  ]);
  const site = { connectionPhone: '88005557244', supportPhone: '88002507777' };
  const city = { name: 'Казань', slug: 'kazan' };
  const page = parseFragment(renderSupportIntro(support, site, city) + renderSupportBody(support, site, city));
  const [track] = byClass(page, 'support-chip-track');
  const rows = children(track).filter(node => node.tagName === 'div');
  assert.deepEqual(rows.map(row => byClass(row, 'support-chip').length), [4, 3]);
  for (const link of byClass(track, 'support-chip')) {
    assert.equal(all(page).filter(item => '#' + attr(item, 'id') === attr(link, 'href')).length, 1);
  }
  assert.equal(help('.support-chip-viewport', true)['overflow-x'], 'auto');
  assert.equal(help('.support-chip-track', true)['flex-direction'], 'column');
  assert.equal(help('.support-chip-track', true).gap, '8px');
  assert.equal(help('.support-chip-track > div', true).gap, '6px');
  const collection = parseFragment(renderTariffCollection({}, [], { interactive: true }));
  const [row] = byClass(collection, 'collection-filter-row');
  const [strip] = byClass(row, 'collection-filter-track');
  const buttons = all(strip).filter(node => node.tagName === 'button');
  assert.equal(buttons.length, 6);
  assert.deepEqual(buttons.filter(button => attr(button, 'aria-pressed') === 'true').map(button => attr(button, 'data-collection-category')), ['ALL']);
  assert.equal(byClass(strip, 'collection-reset').length, 0);
  assert.equal(byClass(row, 'collection-reset').length, 1);
  assert.equal(filters('.collection-filter-track', true)['overflow-x'], 'auto');
  assert.equal(filters('.collection-filter-track', true)['flex-wrap'] ?? 'nowrap', 'nowrap');
  assert.equal(filters('.collection-filter-track button', true)['flex-shrink'], '0');
});

test('news marks exactly the current category without shrinking ordinary actions', async () => {
  const { declarations: css } = await loadComponent('news/NewsStyles');
  const category = { id: 'a', name: 'Акции', slug: 'akcii' };
  for (const current of [null, category]) {
    const page = parseFragment(renderNewsList({
      editorial: { settings: newsSettingsDefaults() }, category: current, categories: [category], totalPages: 1, articles: [],
    }));
    const active = all(byClass(page, 'news-topics')[0]).filter(item => attr(item, 'aria-current') === 'page');
    assert.deepEqual(active.map(item => attr(item, 'href')), [current ? '/news/category/akcii' : '/news']);
  }
  assert.equal(css('.news-primary-button')['min-height'], '44px');
  assert.equal(css('.news-secondary-button')['min-height'], '44px');
});

test('both rendered tariff payment breakdowns use unique labels for monthly and one-time charge lists', async () => {
  const ts = web('typescript');
  const filename = fileURLToPath(component('TariffConfigurator.tsx'));
  const source = await readFile(filename, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = new Module(filename);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(dirname(filename));
  loaded._compile(compiled, filename);
  const { renderToStaticMarkup } = web('react-dom/server');
  const html = renderToStaticMarkup(web('react').createElement(loaded.exports.default, {
    texts: { monthlyTitle: 'В месяц', oneTimeTitle: 'Разово', quoteTitle: 'Стоимость', paymentsTitle: 'Платежи' },
    baseline: {
      charges: { monthly: [{ code: 'tariff', title: 'Тариф', amount: 600 }], oneTime: [{ code: 'install', title: 'Подключение', amount: 100 }] },
      totals: { monthly: 600, oneTime: 100, knownOneTime: 100 },
    },
  }));
  const tree = parseFragment(html);
  const ids = all(tree).map(node => attr(node, 'id')).filter(Boolean);
  assert.equal(new Set(ids).size, ids.length);
  for (const container of ['tariff-quote-panel', 'tariff-payments-dialog']) {
    const [region] = byClass(tree, container);
    const lists = byClass(region, 'tariff-charge-list');
    assert.equal(lists.length, 2);
    const labels = lists.map(list => {
      assert.equal(list.tagName, 'dl');
      const labelledBy = attr(list, 'aria-labelledby');
      assert.ok(labelledBy);
      const label = all(region).find(node => attr(node, 'id') === labelledBy);
      assert.equal(label.tagName, 'span');
      return text(label);
    });
    assert.deepEqual(labels, ['В месяц', 'Разово']);
    assert.match(text(lists[0]), /Тариф600 ₽/);
    assert.match(text(lists[1]), /Подключение100 ₽/);
  }
});
