import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { rehearseMediaLibrary } from './rehearse-media-library.mjs';
const require = createRequire(import.meta.url);
const { PrismaService } = require('../apps/api/dist/prisma.service');
const { FaqCookieService } = require('../apps/api/dist/faq-cookie.service');
const { MetrikaSettingsService } = require('../apps/api/dist/metrika-settings.service');
const { PublicationWorkflowService } = require('../apps/api/dist/publication-workflow.service');
const { SiteCatalogService } = require('../apps/api/dist/site-catalog.service');
const { RebuildQueueService } = require('../apps/api/dist/rebuild-queue.service');
const { EditorialStoreService } = require('../apps/api/dist/editorial-store.service');
const { EditorialPublicationService } = require('../apps/api/dist/editorial-publication.service');
const { EditorialMediaRegistryService } = require('../apps/api/dist/editorial-media-registry.service');
const { EditorialMediaService } = require('../apps/api/dist/editorial-media.service');
const { newsDraft } = require('../apps/api/dist/news-types');
const { publicationSource } = require('../tests/helpers/publication-source.cjs');
const { faqDemoContent } = require('../apps/api/dist/faq-demo');
const { cookieNoticeDefaults } = require('../apps/api/dist/cookie-notice-model');
const { officialSiteSource } = require('../tests/helpers/official-site-source.cjs');
const container = 'faq-cookie-rehearsal-' + randomUUID().slice(0, 8);
const docker = args => spawnSync('docker', args, { encoding: 'utf8', timeout: 120000, windowsHide: true });
const checked = result => { assert.equal(result.status, 0, result.stderr || result.stdout || result.error?.message); return result.stdout.trim(); };
const queue = { enqueue: async data => ({ id: 'queue-' + data.publicationId, status: 'PENDING' }) };
let db, owned = false;
try {
  checked(docker(['run', '--rm', '-d', '--name', container, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD=postgres', '-e', 'POSTGRES_DB=provider', 'postgres:18.7-alpine']));
  owned = true;
  for (let i = 0; i < 60; i++) {
    if (docker(['exec', container, 'pg_isready', '-U', 'postgres', '-d', 'provider']).status === 0) break;
    if (i === 59) throw Error('PostgreSQL did not start');
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  const port = checked(docker(['port', container, '5432/tcp'])).match(/:(\d+)$/)[1];
  process.env.DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:' + port + '/provider';
  delete process.env.REBUILD_PROVIDER;
  delete process.env.REDIS_URL;
  checked(spawnSync('pnpm', ['--filter', '@provider/database', 'migrate:deploy'], {
    shell: process.platform === 'win32', env: process.env, encoding: 'utf8', timeout: 120000, windowsHide: true,
  }));
  db = new PrismaService();
  await db.onModuleInit();
  const source = officialSiteSource();
  const provider = await db.provider.create({ data: { name: source.site.provider.name, slug: 'demo-provider' } });
  const site = await db.site.create({ data: {
    name: source.site.name, slug: 'rehearsal-site', domain: source.site.domain, providerId: provider.id, status: 'PUBLISHED',
    connectionPhone: source.site.connectionPhone, supportPhone: source.site.supportPhone, settings: source.site.settings,
    workingRevision: 2, publishedRevision: 2,
  } });
  source.site.id = site.id;
  source.site.slug = site.slug;
  const renderer = new SiteCatalogService(db);
  const catalog = renderer.renderSource(source);
  const json = value => JSON.parse(JSON.stringify(value));
  const validation = await db.sitePublicationValidation.create({ data: {
    siteId: site.id, siteRevision: 2, sourceSnapshot: json(source), report: {}, appVersion: 'rehearsal', outcome: 'PASSED', checkedUrlCount: catalog.routes.length,
  } });
  const baseline = await db.sitePublication.create({ data: {
    siteId: site.id, siteRevision: 2, catalog: json(catalog), triggerEntity: 'site', triggerEntityId: site.id, status: 'SUCCEEDED', validationId: validation.id,
  } });
  const workflow = new PublicationWorkflowService(db, renderer);
  const service = new FaqCookieService(db, workflow, renderer, queue);
  const faq = faqDemoContent();
  const cookie = cookieNoticeDefaults();
  const faqSave = await service.save(site.id, 'FAQ', faq, 2);
  assert.equal(faqSave.workingRevision, 3);
  await assert.rejects(service.save(site.id, 'COOKIE_NOTICE', cookie, 2), error => error.getStatus() === 409);
  await service.save(site.id, 'COOKIE_NOTICE', cookie, 3);
  await db.site.update({ where: { id: site.id }, data: { settings: { ...source.site.settings, newDraft: 'must-be-absent', cookieNotice: cookie } } });
  const first = await service.review(site.id, ['FAQ']);
  assert.equal(first.basePublicationId, baseline.id);
  assert.ok(first.ready, JSON.stringify(first.report.issues));
  const updated = { ...faq, intro: 'Изменённое вступление для повторной проверки.' };
  await service.save(site.id, 'FAQ', updated, 4);
  await assert.rejects(service.publish(site.id, ['FAQ'], first.reviewDigest, 'stale'), error => error.getStatus() === 409);
  const ready = await service.review(site.id, ['FAQ', 'COOKIE_NOTICE']);
  assert.ok(ready.ready);
  const result = await service.publish(site.id, ['COOKIE_NOTICE', 'FAQ'], ready.reviewDigest, 'op-release');
  const duplicate = await service.publish(site.id, ['COOKIE_NOTICE', 'FAQ'], ready.reviewDigest, 'op-release');
  assert.equal(result.publicationId, duplicate.publicationId);
  const row = await db.sitePublication.findUniqueOrThrow({ where: { id: result.publicationId }, include: { validation: true } });
  assert.equal(row.basePublicationId, baseline.id);
  assert.equal(row.validation.sourceSnapshot.site.settings.newDraft, undefined);
  assert.deepEqual(row.validation.sourceSnapshot.site.settings.cookieNotice, cookie);
  assert.equal(row.validation.sourceSnapshot.globalPages.find(page => page.type === 'FAQ').content.intro, updated.intro);
  await workflow.markSucceeded(row.id, {});
  assert.equal((await db.site.findUniqueOrThrow({ where: { id: site.id } })).publishedRevision, 2);
  const noop = await service.review(site.id, ['FAQ','COOKIE_NOTICE']);
  assert.equal(noop.changed, false);
  // Start with a published FAQ and unrelated working edits from this same fixture.
  const metrika = new MetrikaSettingsService(db, renderer, new RebuildQueueService(db, workflow));
  const empty = await metrika.workspace(site.id);
  assert.equal(empty.publishedAvailable, true);
  assert.equal(empty.published, null);
  const configured = { ...empty.config, enabled: true, counterId: '123456' };
  const draft = await metrika.save(site.id, 0, configured);
  assert.equal(draft.revision, 1);
  assert.deepEqual(await metrika.save(site.id, 1, configured), draft);
  const review = await metrika.review(site.id, 1);
  assert.ok(review.ready, JSON.stringify(review.report.issues));
  const results = await Promise.allSettled([
    metrika.save(site.id, 1, { ...configured, counterId: '22222' }),
    metrika.save(site.id, 1, { ...configured, counterId: '33333' }),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.getStatus(), 409);
  await assert.rejects(metrika.publish(site.id, 1, review.digest, 'obsolete'), error => error.getStatus() === 409);
  const restored = await metrika.restore(site.id, 2, 1);
  assert.deepEqual(restored.config, draft.config);
  assert.equal(restored.revision, 3);
  const approval = await metrika.review(site.id, 3);
  const [firstPublish, ...retries] = await Promise.all(Array.from({ length: 3 }, () => metrika.publish(site.id, 3, approval.digest, 'launch')));
  assert.ok(retries.every(item => item.publicationId === firstPublish.publicationId));
  assert.equal((await db.siteRebuild.findUniqueOrThrow({ where: { dedupeKey: 'site:' + site.id } })).requestedRevision, 1);
  await assert.rejects(metrika.publish(site.id, 3, 'a'.repeat(64), 'launch'), error => error.getStatus() === 409);
  const pending = await metrika.workspace(site.id);
  assert.equal(pending.pending.operationId, 'launch');
  assert.equal(pending.published, null);
  const managed = await db.sitePublication.findUniqueOrThrow({ where: { id: firstPublish.publicationId }, include: { validation: true } });
  assert.equal(managed.basePublicationId, row.id);
  assert.deepEqual(managed.catalog.metrika, configured);
  assert.equal(managed.validation.sourceSnapshot.site.settings.newDraft, undefined);
  const changedLater = await metrika.save(site.id, 3, { ...configured, enabled: false });
  await workflow.markSucceeded(managed.id, {});
  const active = await metrika.workspace(site.id);
  assert.equal(active.pending, null);
  assert.deepEqual(active.published, restored);
  assert.equal(active.revision, changedLater.revision);
  assert.equal((await metrika.history(site.id)).items.length, 4);
  const general = await renderer.captureSourceBySiteId(site.id);
  assert.deepEqual(general.metrika, configured);
  assert.equal(general.metrikaRevision, restored.revision);
  const rebuilt = renderer.renderSource(managed.validation.sourceSnapshot);
  assert.deepEqual(rebuilt.metrika, managed.catalog.metrika);
  const old = renderer.renderSource(validation.sourceSnapshot);
  assert.equal(old.metrika, undefined);
  const after = await db.site.findUniqueOrThrow({ where: { id: site.id } });
  assert.equal(after.publishedRevision, 2);
  const store = new EditorialStoreService(db);
  const news = new EditorialPublicationService(db, store, renderer, new EditorialMediaRegistryService(new EditorialMediaService(db)), queue);
  const category = await store.create(site.id, 'CATEGORY', 'mixed-category', { version: '1.0.0', slug: 'news', name: 'Новости', description: '', seo: {}, social: {} });
  const article = await store.create(site.id, 'ARTICLE', 'mixed-article', { ...newsDraft(), title: 'Проверка публикации', slug: 'mixed-article',
    categoryId: category.id, summary: 'Новость', publishedDate: '2024-09-19T08:47:18Z',
    body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Текст новости' }] }] } });
  const input = { kind: 'ARTICLE', entityId: article.id, expectedRevision: article.revision, action: 'PUBLISH' };
  const newsReview = await news.review(site.id, input);
  assert.ok(newsReview.ready, JSON.stringify(newsReview.report.issues));
  const newsRelease = await news.publish(site.id, input, newsReview.reviewDigest, 'mixed-news');
  await workflow.markSucceeded(newsRelease.publicationId, {});
  const newsCatalog = await workflow.getPublishedCatalog(site.slug);
  assert.deepEqual(newsCatalog.metrika, configured);
  assert.equal(newsCatalog.editorial.articles[0].id, article.id);
  assert.deepEqual((await metrika.workspace(site.id)).published, restored);

  const basic = publicationSource();
  await db.page.createMany({ data: basic.globalPages.map(({ type, slug, title, content }) => ({ siteId: site.id, type, slug, title, content, status: 'PUBLISHED' })) });
  await db.seoTemplate.createMany({ data: basic.seoTemplates.map(template => ({ siteId: site.id, ...template })), skipDuplicates: true });
  const wholeSite = await workflow.preparePublication({ siteId: site.id, expectedWorkingRevision: after.workingRevision, triggerEntity: 'site', triggerEntityId: site.id });
  await workflow.markSucceeded(wholeSite.id, {});
  const siteCatalog = await workflow.getPublishedCatalog(site.slug);
  assert.deepEqual(siteCatalog.metrika, configured);
  assert.equal(siteCatalog.editorial.articles[0].id, article.id);
  assert.deepEqual((await metrika.workspace(site.id)).published, restored);
  const last = await metrika.review(site.id, changedLater.revision);
  assert.ok(last.ready, JSON.stringify(last.report.issues));
  const switchOff = await metrika.publish(site.id, changedLater.revision, last.digest, 'switch-off');
  await workflow.markSucceeded(switchOff.publicationId, {});
  const finalCatalog = await workflow.getPublishedCatalog(site.slug);
  assert.deepEqual(finalCatalog.metrika, changedLater.config);
  assert.equal(finalCatalog.editorial.articles[0].id, article.id);
  assert.deepEqual((await metrika.workspace(site.id)).published, changedLater);
  await rehearseMediaLibrary(db,workflow,provider.id);
  console.log('Isolated FAQ, cookie, NEWS, SITE and Metrika releases, revision conflicts, retries, immutable catalogs and working drafts passed.');
} finally {
  try { if (db) await db.onModuleDestroy(); }
  finally { if (owned) checked(docker(['stop', container])); }
}
