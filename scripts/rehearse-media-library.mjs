import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { importHomeMedia, defaultMediaTemplates } from './import-home-media.mjs';
import { copyEditorialMedia } from '../apps/web/scripts/publication/editorial-media.mjs';
const require = createRequire(import.meta.url);
const apiRequire = createRequire(new URL('../apps/api/package.json', import.meta.url));
const { Module } = apiRequire('@nestjs/common');
const { NestFactory } = apiRequire('@nestjs/core');
const { FastifyAdapter } = apiRequire('@nestjs/platform-fastify');
const { PrismaService } = require('../apps/api/dist/prisma.service.js');
const { PublicationWorkflowService } = require('../apps/api/dist/publication-workflow.service.js');
const { EditorialMediaService } = require('../apps/api/dist/editorial-media.service.js');
const { AdminMediaLibraryController } = require('../apps/api/dist/admin-media-library.controller.js');
const { AdminPageTemplatesController } = require('../apps/api/dist/admin-page-templates.controller.js');
const { AdminTokenGuard } = require('../apps/api/dist/admin-token.guard.js');
const { AuthService } = require('../apps/api/dist/auth.service.js');
const { captureSiteMedia } = require('../apps/api/dist/site-media-registry.js');
const { catalogDigest } = require('../apps/api/dist/serving-catalog-projection.js');
const { mediaLibraryPublicUrl } = require('../apps/api/dist/media-library-public-url.js');

async function rehearseCardPublication(db, site, placements, registry) {
  const slots = ['home.address', 'cityHome.movix.devices', 'cityHome.hero'];
  const [siteAsset, newsAsset, supportAsset] = slots.map(slot => placements[slot].assetId);
  const catalog = {
    site: { slug: site.slug, domain: site.domain, mediaPlacements: { 'home.address': registry['home.address'] } },
    editorial: { media: { [newsAsset + '|body|default']: registry[slots[1]].variants } },
    supportMedia: { [supportAsset + '|body|default']: registry[slots[2]].variants },
  };
  const validation = await db.sitePublicationValidation.create({ data: {
    siteId: site.id, siteRevision: 1, sourceSnapshot: { site: { settings: { mediaPlacements: placements } } },
    report: {}, appVersion: 'rehearsal', outcome: 'PASSED', checkedUrlCount: 1,
  } });
  const publication = await db.sitePublication.create({ data: {
    siteId: site.id, siteRevision: 1, catalog, status: 'SUCCEEDED', validationId: validation.id,
    triggerEntity: 'SITE', triggerEntityId: site.id,
  } });
  const previous = { fetch: global.fetch, env: Object.fromEntries(
    ['REBUILD_PROVIDER','STATIC_PUBLICATION_URL','PUBLIC_SITE_URL','SERVING_CATALOG_PROJECTIONS_ENABLED'].map(k => [k, process.env[k]])) };
  try {
    Object.assign(process.env, { REBUILD_PROVIDER: 'static', STATIC_PUBLICATION_URL: 'http://controller.test', PUBLIC_SITE_URL: 'https://media.example.test' });
    const active = { artifactId: 'b'.repeat(64), publicationId: publication.id, siteId: site.id,
      siteSlug: site.slug, siteRevision: 1, catalogDigest: catalogDigest(publication.catalog) };
    let staticReferenced = true;
    global.fetch = async (url, options) => {
      if (String(url) === 'http://controller.test/media/verify-static') {
        const request = JSON.parse(options.body);
        assert.equal(request.siteId, site.id);
        return Response.json({ verified: staticReferenced && request.artifactId === active.artifactId });
      }
      assert.equal(String(url), 'http://controller.test/active');
      return Response.json(active);
    };
    for (const projected of ['false', 'true']) {
      process.env.SERVING_CATALOG_PROJECTIONS_ENABLED = projected;
      for (const [i, id] of [siteAsset, newsAsset, supportAsset].entries()) {
        const sizes = registry[slots[i]].variants.map(v => ({...v, key: v.sourceKey}));
        const url = await mediaLibraryPublicUrl(db, site, id, sizes, null);
        assert.equal(url, 'https://media.example.test/__publication_assets/' + active.artifactId + sizes.at(-1).src);
        assert.equal(await mediaLibraryPublicUrl(db, site, 'unused', sizes, null), null);
      }
    }
    const sizes = registry[slots[0]].variants.map(v => ({...v, key: v.sourceKey}));
    const { sha256 } = await db.mediaAsset.findUniqueOrThrow({ where: { id: siteAsset }, select: { sha256: true } });
    const observation = { artifactId: active.artifactId, originalSha256: sha256, sha256: 'a'.repeat(64),
      bytes: 42, path: '/images/observed.png', pagePath: '/kazan' };
    const controller = new AdminMediaLibraryController(db);
    await assert.rejects(controller.registerStaticPublication(site.id, siteAsset, { ...observation, originalSha256: 'a'.repeat(64) }),
      e => e.getStatus() === 409);
    assert.deepEqual(await controller.registerStaticPublication(site.id, siteAsset, observation), observation);
    assert.deepEqual((await db.mediaAsset.findUniqueOrThrow({ where: { id: siteAsset } })).staticPublication, observation);
    const staticUrl = () => mediaLibraryPublicUrl(db, site, 'unused', sizes, observation);
    assert.equal(await staticUrl(), 'https://media.example.test/__publication_assets/' + active.artifactId + observation.path);
    active.artifactId = 'c'.repeat(64);
    assert.equal(await staticUrl(), 'https://media.example.test/__publication_assets/' + active.artifactId + observation.path);
    staticReferenced = false;
    assert.equal(await staticUrl(), null);
  } finally {
    global.fetch = previous.fetch;
    for (const [key, value] of Object.entries(previous.env)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

export async function rehearseMediaLibrary(db, workflow, providerId) {
  const root = await mkdtemp(join(tmpdir(), 'astro-media-rehearsal-'));
  const oldMedia = process.env.EDITORIAL_MEDIA_ROOT;
  const oldToken = process.env.ADMIN_API_TOKEN;
  const token = randomUUID();
  process.env.EDITORIAL_MEDIA_ROOT = root;
  process.env.ADMIN_API_TOKEN = token;
  let app;
  try {
    const site = await db.site.create({
      data: { providerId, name: 'Медиа', slug: 'test-media-library', domain: 'media.example.test' },
    });
    const templates = await defaultMediaTemplates();
    for (const template of templates)
      await db.pageTemplate.create({
        data: {
          siteId: site.id,
          kind: template.kind,
          titleTemplate: template.kind,
          blocks: { create: template.blocks.map((block, i) => ({ ...block, position: i * 10 + 10 })) },
        },
      });
    const media = new EditorialMediaService(db);
    // The parent rehearsal owns the connection and closes it after all checks.
    const controllerDb = {
      site: db.site,
      pageTemplate: db.pageTemplate,
      mediaAsset: db.mediaAsset,
      $transaction: db.$transaction.bind(db),
    };
    class Fixture {}
    Module({
      controllers: [AdminMediaLibraryController, AdminPageTemplatesController],
      providers: [
        { provide: PrismaService, useValue: controllerDb },
        { provide: EditorialMediaService, useValue: media },
        { provide: PublicationWorkflowService, useValue: workflow },
        AdminTokenGuard,
        { provide: AuthService, useValue: {} },
      ],
    })(Fixture);
    app = await NestFactory.create(Fixture, new FastifyAdapter({ bodyLimit: 12 * 1024 * 1024 }), {
      logger: false,
      abortOnError: false,
    });
    await app.register(apiRequire('@fastify/multipart'));
    await app.init();
    const server = app.getHttpAdapter().getInstance();
    const base = '/admin/sites/' + site.id + '/media-library';
    async function api(path, options = {}) {
      const headers = new Headers({ 'x-admin-token': token });
      let body = options.body;
      if (body && !(body instanceof FormData)) {
        headers.set('content-type', 'application/json');
        body = JSON.stringify(body);
      }
      const request = new Request('http://localhost' + path, { method: options.method ?? 'GET', headers, body });
      const payload = body ? Buffer.from(await request.arrayBuffer()) : undefined;
      const res = await server.inject({
        method: request.method,
        url: path,
        headers: Object.fromEntries(request.headers),
        payload,
      });
      assert.ok(res.statusCode < 300, `${request.method} ${path}: ${res.statusCode} ${res.body.slice(0, 200)}`);
      return res.json();
    }
    const before = await api(base + '/placements');
    assert.equal((await server.inject({ url: base })).statusCode, 401);
    const dry = await importHomeMedia({ api, siteId: site.id });
    assert.equal(dry.rows.filter((r) => r.status === 'ready').length, 9);
    assert.deepEqual(await api(base + '/placements'), before);
    const applied = await importHomeMedia({ api, siteId: site.id, apply: true });
    assert.equal(applied.rows.filter((r) => r.status === 'saved-draft').length, 9);
    assert.equal((await api(base)).items.length, 6);
    const repeat = await importHomeMedia({ api, siteId: site.id, apply: true });
    assert.equal(repeat.finalRevision, applied.finalRevision);
    const firstSettings = await api(base + '/placements');
    const id = firstSettings.placements['home.address'].assetId;
    const detail = await api(base + '/' + id);
    assert.ok(detail.originalFilename && detail.createdAt && detail.variants.every(v => v.bytes > 0));
    assert.equal(detail.publicUrl, null);
    assert.equal(detail.variants.length, new Set(detail.variants.map(v => v.sha256)).size);
    const metadata = { expectedRevision: detail.metadataRevision, title: 'Проверка адреса', caption: 'Изображение здания',
      description: 'Проверено в репетиции', defaultAlt: 'Дом с адресом' };
    const saved = await api(base + '/' + id, { method: 'PATCH', body: metadata });
    assert.equal(saved.metadataRevision, detail.metadataRevision + 1);
    assert.equal(saved.originalFilename, detail.originalFilename);
    for (const q of [metadata.title, metadata.caption, metadata.description, metadata.defaultAlt])
      assert.deepEqual((await api(base + '?q=' + encodeURIComponent(q.toLowerCase()))).items.map(x => x.id), [id]);
    await assert.rejects(api(base + '/' + id, { method: 'PATCH', body: metadata }), /409/);
    await assert.rejects(api(base + '/' + id, { method: 'PATCH', body: { ...metadata, originalKey: 'foreign' } }), /400/);
    await assert.rejects(api(base.replace(site.id, 'foreign-site') + '/' + id), /404/);
    assert.deepEqual((await api(base + '/placements')).placements, firstSettings.placements);
    const capture = async () =>
      captureSiteMedia(
        site.id,
        (await db.site.findUniqueOrThrow({ where: { id: site.id } })).settings,
        db.mediaAsset,
      );
    const first = await capture();
    await rehearseCardPublication(db, site, firstSettings.placements, first);
    assert.equal(
      first['home.movix.devices'].variants[0].sha256,
      first['cityHome.movix.devices'].variants[0].sha256,
    );
    async function copy(snapshot, directory) {
      const variants = Object.fromEntries(Object.entries(snapshot).map(([k, v]) => [k, v.variants]));
      await copyEditorialMedia({ media: variants }, root, join(root, directory));
    }
    await copy(first, 'first-public');
    const replacement = {
      assetId: firstSettings.placements['home.address'].assetId,
      alt: 'Новая иллюстрация на общей главной',
    };
    await api(base + '/placements/home.movix.devices', {
      method: 'PATCH',
      body: { value: replacement, expectedWorkingRevision: applied.finalRevision },
    });
    const second = await capture();
    await copy(second, 'second-public');
    assert.notEqual(
      first['home.movix.devices'].variants[0].sha256,
      second['home.movix.devices'].variants[0].sha256,
    );
    assert.deepEqual(second['cityHome.movix.devices'], first['cityHome.movix.devices']);
    await copy(first, 'restored-public');
    for (const placement of Object.values(first))
      for (const variant of placement.variants) {
        const a = await readFile(join(root, 'first-public', variant.src));
        const b = await readFile(join(root, 'restored-public', variant.src));
        assert.equal(createHash('sha256').update(b).digest('hex'), variant.sha256);
        assert.deepEqual(b, a);
      }
    const final = await db.site.findUniqueOrThrow({ where: { id: site.id } });
    assert.equal(final.publishedRevision, site.publishedRevision);
    console.log(
      'Media library rehearsal passed: 6 originals, 9 writable placements on two home templates, repeat, point replacement and byte-identical artifact restore.',
    );
  } finally {
    try {
      if (app) await app.close();
    } finally {
      if (oldMedia === undefined) delete process.env.EDITORIAL_MEDIA_ROOT;
      else process.env.EDITORIAL_MEDIA_ROOT = oldMedia;
      if (oldToken === undefined) delete process.env.ADMIN_API_TOKEN;
      else process.env.ADMIN_API_TOKEN = oldToken;
      await rm(root, { recursive: true, force: true });
    }
  }
}
