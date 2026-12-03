import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildSpeedTestFixture } from '../scripts/rehearse-speed-test-web.mjs';
import { buildPreviewDocument } from '../apps/admin/src/lib/preview-document.mjs';
import { readPreviewPublicStyles } from '../scripts/preview-public-styles.mjs';

const require = createRequire(import.meta.url);
const { speedTestSource } = require('./helpers/speed-test-source.cjs');
const { SiteCatalogService } = require('../apps/api/dist/site-catalog.service.js');
const { globalPageType } = require('../apps/api/dist/serving-publication-context.js');
const { validateMovixPage } = require('../apps/api/dist/movix-page.js');
const content = require('../apps/api/src/assets/movix-page-v1.json');

function renderCatalog(includeMovix = true) {
  const source = speedTestSource();
  if (includeMovix) {
    source.globalPages.push({ id: 'page-movix', siteId: source.site.id, type: 'EQUIPMENT_TV_BOX', cityId: null,
      slug: 'movix', title: 'ТВ-приставки Movix', status: 'PUBLISHED', blocks: [], content: structuredClone(content) });
    source.seoTemplates.push({ id: 'seo-movix', kind: 'EQUIPMENT_TV_BOX', titleTemplate: 'ТВ-приставки Movix от Дом.ру',
      descriptionTemplate: 'Модели ТВ-приставок Movix, характеристики, сравнение и заказ.', indexState: 'INDEX' });
  }
  return new SiteCatalogService({}).renderSource(source);
}

test('Movix preserves historical inventories and one global owner for the live route', () => {
  const previous = renderCatalog(false);
  const published = renderCatalog();
  assert.deepEqual(published.routes.filter(route => !previous.routes.some(item => item.path === route.path)), [
    { kind: 'GLOBAL_PAGE', id: 'EQUIPMENT_TV_BOX', path: '/movix', pageType: 'EQUIPMENT_TV_BOX' },
  ]);
  assert.equal(globalPageType('movix'), 'EQUIPMENT_TV_BOX');
  assert.equal(globalPageType('kazan/movix'), null);
  assert.deepEqual(validateMovixPage(content), []);
  assert.throws(() => validateMovixPage({ ...content, offers: { ...content.offers, other: content.offers.movix } }));
});

test('Movix published Astro HTML and CMS preview share the approved models, comparison and prices', { timeout: 180_000 }, async () => {
  const catalog = renderCatalog();
  const { dist } = await buildSpeedTestFixture({ catalog, root: join(import.meta.dirname, '../.codex-tmp/movix-page-test') });
  const html = await readFile(join(dist, 'movix/index.html'), 'utf8');
  const preview = buildPreviewDocument(catalog, '/movix', readPreviewPublicStyles());
  for (const result of [html, preview]) {
    assert.match(result, /4[\s\u00a0]950 ₽/);
    assert.match(result, /5[\s\u00a0]600 ₽/);
    assert.match(result, /Micro-USB у MVX02A, USB-C у MVX02B/);
    assert.match(result, /От USB телевизора или розетки через блок питания/);
    assert.equal((result.match(/<tr role="row" data-movix-compare-row/g) ?? []).length, 19);
  }
  const keys = ['movix', 'movix-go', 'movix-pro'];
  assert.deepEqual([...html.matchAll(/data-movix-details="([^\"]+)"/g)].map(match => match[1]), keys);
  assert.deepEqual([...html.matchAll(/data-callback-movix-key="([^\"]+)"/g)].map(match => match[1]), [...keys, ...keys]);
  assert.equal((html.match(/data-page-scope="GLOBAL"/g) ?? []).length, 1);
  assert.match(html, /href="http:\/\/localhost:4321\/movix"/);
  assert.match(html, /href="#movix-models"/);
  assert.match(html, /href="#movix-comparison"/);
  assert.equal(new Set([...html.matchAll(/href="(https:\/\/movix\.ru\/television\/[^\"]+)"/g)].map(match => match[1])).size, 15);
  assert.match(await readFile(join(dist, 'index.html'), 'utf8'), /href="\/movix"/);
});
