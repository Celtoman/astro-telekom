import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sealArtifact } from '../apps/web/scripts/publication/artifact-store.mjs';
import { verifyStaticMedia } from '../apps/web/scripts/publication/static-media-reference.mjs';

test('static media links require active site, seal, matching bytes and HTML or linked CSS in that release', async () => {
  const root = await mkdtemp(join(tmpdir(), 'media-ref-'));
  try {
    const source = join(root, 'source');
    await mkdir(join(source, 'images'), { recursive: true });
    await mkdir(join(source, 'assets'));
    const file = Buffer.from('static image fixture');
    const sha256 = createHash('sha256').update(file).digest('hex');
    const artifactId = 'c'.repeat(64);
    for (const name of ['direct', 'styled', 'unused']) await writeFile(join(source, 'images', name + '.png'), file);
    await writeFile(join(source, 'index.html'), `<link rel="stylesheet" href="/__publication_assets/${artifactId}/assets/theme.css">
      <img srcset="/__publication_assets/${artifactId}/images/direct.png 260w"><img src="https://elsewhere.test/images/unused.png">`);
    await writeFile(join(source, '404.html'), '<p>404</p>');
    await writeFile(join(source, 'assets', 'theme.css'), 'body{background-image:url(../images/styled.png)}');
    const active = await sealArtifact({ publicationRoot: root, sourceDirectory: source, identity: {
      artifactId, rendererId: 'd'.repeat(64), catalogDigest: 'e'.repeat(64), siteId: 'site', siteSlug: 'demo',
      publicationId: 'pub', rebuildId: 'job', rebuildRevision: 1, siteRevision: 1, redirects: [],
    } });
    const body = { artifactId, siteId: 'site', pagePath: '/', origin: 'https://site.test', bytes: file.length, sha256 };
    const check = (name, override = {}) => verifyStaticMedia(root, active, { ...body, path: '/images/' + name + '.png', ...override });
    assert.equal(await check('direct'), true);
    assert.equal(await check('styled'), true);
    assert.equal(await check('unused'), false);
    assert.equal(await check('direct', { siteId: 'foreign' }), false);
    assert.equal(await check('direct', { artifactId: 'f'.repeat(64) }), false);
    assert.equal(await check('direct', { pagePath: '/404' }), false);
    assert.equal(await check('direct', { sha256: 'a'.repeat(64) }), false);
    assert.equal(await check('direct', { bytes: 42 }), false);
    assert.equal(await check('direct', { path: '/images/../images/direct.png' }), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
