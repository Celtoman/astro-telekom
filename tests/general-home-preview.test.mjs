import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { buildPreviewDocument } from '../apps/admin/src/lib/preview-document.mjs';
import { privatePreviewVariants } from '../apps/admin/src/lib/working-preview-media.mjs';
import { previewPublicStylesPlugin } from '../scripts/preview-public-styles.mjs';
import { readPreviewPublicStyles } from '../scripts/preview-public-styles.mjs';
const require=createRequire(import.meta.url);
const { generalHomeDefaultBlocks }=require('../apps/api/dist/general-home-defaults.js');
const { homeHeroDefaults }=require('../apps/api/dist/home-hero-model.js');

test('working preview loads only route placement variants through authenticated reads and preserves data URLs in srcset', () => {
  const { SiteCatalogService } = require('../apps/api/dist/site-catalog.service.js');
  const { officialSiteSource } = require('./helpers/official-site-source.cjs');
  const { prepareWorkingPreviewCatalog, workingPreviewPage } = require('../apps/api/dist/working-preview-model.js');
  const source = officialSiteSource();
  const slots = ['logo', 'home.address', 'home.movix.devices', 'cityHome.hero', 'cityHome.movix.devices'];
  const data = {};
  source.site.settings.mediaPlacements = {};
  source.mediaPlacements = {};
  slots.forEach((slot, index) => {
    const alt = 'Image ' + slot, assetId = 'private-asset-' + index;
    source.site.settings.mediaPlacements[slot] = { assetId, alt };
    const variants = [160, 320].map((width, size) => {
      const sha256 = (index * 2 + size).toString(16).padStart(64, '0');
      const sourceKey = 'a'.repeat(64) + '/' + sha256 + '.webp';
      const src = '/media/editorial/' + sourceKey;
      data[src] = 'data:image/webp;base64,' + Buffer.from(slot + width).toString('base64');
      return { src, sourceKey, sha256, width, height: width, bytes: 42 };
    });
    source.mediaPlacements[slot] = { variants, alt };
  });
  const publicCatalog = new SiteCatalogService({}).renderSource(source);
  publicCatalog.generalHome = catalog().generalHome;
  assert.doesNotMatch(JSON.stringify(publicCatalog), /private-asset-|previewPlacementIds/);
  const prepared = prepareWorkingPreviewCatalog(publicCatalog, source.site.settings);
  for (const [path, names] of [['/', slots.slice(0, 3)], ['/kazan', [slots[0], ...slots.slice(3)]], ['/lichnyy-kabinet-dom-ru', [slots[0]]]]) {
    const page = workingPreviewPage(prepared, path);
    assert.deepEqual(Object.keys(page.previewPlacementIds).sort(), [...names].sort());
    const files = privatePreviewVariants(page);
    assert.equal(files.length, names.length * 2);
    const html = buildPreviewDocument(page, path, '', Object.fromEntries(files.map(({ src }) => [src, data[src]])));
    assert.doesNotMatch(html, /\/media\/editorial\/|private-asset-/);
    for (const slot of names) {
      const [small, large] = source.mediaPlacements[slot].variants;
      assert.ok(html.includes('srcset="' + data[small.src] + ' 160w, ' + data[large.src] + ' 320w"'), path + ' ' + slot);
    }
    assert.equal(html.split('alt="Image logo"').length - 1, 2);
  }
  const watched = [];
  const plugin = previewPublicStylesPlugin();
  plugin.load.call({ addWatchFile: file => watched.push(file) }, plugin.resolveId('virtual:preview-public-styles'));
  const bundled = watched.map(file => file.replaceAll('\\', '/'));
  const variants = require('../apps/web/src/data/home-image-variants.json');
  for (const variant of Object.values(variants).flat()) assert.ok(bundled.some(file => file.endsWith(variant.src)));
});
const catalog=()=>({site:{name:'Дом.ру',slug:'site',domain:'example.test',connectionPhone:'8-800-555-72-44',supportPhone:'8-800-250-25-25',connectionHours:'Ежедневно, 24/7',callbackWithinMinutes:15},routes:[{path:'/',kind:'HOME'}],cities:[],globalPages:[],generalHome:{version:'1.0.0',implementationVersion:'general-home-v1',blocks:[{blockType:'home.hero',data:homeHeroDefaults()},...generalHomeDefaultBlocks()].map((block,index)=>({...block,id:`block-${index}`,...(block.blockType==='home.faq'?{data:{title:'Настоящий FAQ',items:[{question:'Вопрос проверки',answer:'Ответ проверки'}]}}:{})}))}});

test('full HOME preview uses all shared blocks and the new shell in fixed order without live controls',()=>{
  const value=catalog(),original=structuredClone(value),html=buildPreviewDocument(value,'/',readPreviewPublicStyles());
  const blocks=[...html.matchAll(/data-home-block="([^"]+)"/g)].map(match=>match[1]);
  assert.deepEqual(blocks,value.generalHome.blocks.map(block=>block.blockType));
  assert.match(html,/class="full-general-home"/);
  assert.match(html,/class="gh-header"/);
  assert.match(html,/data-general-home-footer/);
  assert.match(html,/Настоящий FAQ/);
  const steps = html.split('<ol class="city-steps">')[1].split('</ol>')[0];
  assert.equal((steps.match(/<strong class="step-title">/g) ?? []).length, 3);
  assert.doesNotMatch(steps, /<h[1-6]\b/);
  assert.doesNotMatch(html,/<script\b|\shref=|data-callback-trigger|data-address-dialog-trigger|data-home-callback-form/);
  assert.deepEqual(value,original);
  const invalid=catalog();invalid.generalHome.blocks.reverse();assert.throws(()=>buildPreviewDocument(invalid,'/'));
});
