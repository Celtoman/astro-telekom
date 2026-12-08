import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { defaultMediaTemplates, importHomeMedia } from '../scripts/import-home-media.mjs';

test('repository rehearsal validates six distinct original rasters and retains existing vectors', async () => {
  const report = await importHomeMedia();
  const ready = report.rows.filter((x) => x.status === 'ready');
  assert.equal(ready.length, 9);
  assert.equal(new Set(ready.map((x) => x.sha256)).size, 6);
  assert.equal(report.rows.filter((x) => x.status === 'keep-vector').length, 8);
  assert.equal(report.source, 'repository-defaults');
  await assert.rejects(importHomeMedia({ apply: true }), /API/);
});

test('working import keeps occupied slots, custom paths and HTML text; saves only verified draft placements and tolerates repeat', async () => {
  const templates = await defaultMediaTemplates();
  templates.find((t) => t.kind === 'CITY_HOME').blocks.find((b) => b.blockType === 'hero').data.image =
    '/images/owner-hero.png';
  const movix = templates[0].blocks.find((b) => b.blockType === 'home.movix');
  movix.data.imageAlt = 'Коллекция приставок';
  const old = { 'home.address': { assetId: 'existing', alt: 'Старое' } };
  const state = { placements: structuredClone(old), workingRevision: 10 };
  const writes = [];
  const files = new Map();
  const api = async (path, options = {}) => {
    if (path.endsWith('/page-templates')) return templates;
    if (path.endsWith('/placements') && !options.method) return structuredClone(state);
    writes.push(path);
    if (options.method === 'POST') {
      const file = options.body.get('file');
      const hash = createHash('sha256')
        .update(Buffer.from(await file.arrayBuffer()))
        .digest('hex');
      if (!files.has(hash)) files.set(hash, 'id-' + files.size);
      return { id: files.get(hash), sha256: hash };
    }
    const slot = path.split('/').at(-1);
    assert.equal(options.body.expectedWorkingRevision, state.workingRevision);
    assert.equal(state.placements[slot], undefined);
    state.placements[slot] = options.body.value;
    state.workingRevision++;
    return structuredClone(state);
  };
  const initial = await importHomeMedia({ api, siteId: 'a' });
  assert.equal(writes.length, 0);
  assert.equal(initial.rows.find((r) => r.slot === 'cityHome.hero').status, 'changed-source');
  assert.equal(initial.rows.find((r) => r.slot === 'home.address').status, 'occupied');
  const first = await importHomeMedia({ api, siteId: 'a', apply: true });
  assert.equal(first.rows.filter((r) => r.status === 'saved-draft').length, 7);
  assert.equal(first.finalRevision, 17);
  assert.equal(files.size, 4);
  assert.deepEqual(state.placements['home.address'], old['home.address']);
  assert.equal(state.placements['cityHome.hero'], undefined);
  assert.equal(state.placements['home.movix.devices'].assetId, state.placements['cityHome.movix.devices'].assetId);
  assert.equal(state.placements['home.movix.devices'].alt, 'Коллекция приставок');
  const count = writes.length;
  await importHomeMedia({ api, siteId: 'a', apply: true });
  assert.equal(writes.length, count);
  assert.equal(old.logo, undefined);
});

test('catalog change during initial read aborts before any upload', async () => {
  const templates = await defaultMediaTemplates();
  let rev = 9;
  const api = async (path, options) => {
    assert.equal(options, undefined);
    return path.endsWith('page-templates') ? templates : { placements: {}, workingRevision: rev++ };
  };
  await assert.rejects(importHomeMedia({ api, siteId: 's', apply: true }), /изменился/);
});
