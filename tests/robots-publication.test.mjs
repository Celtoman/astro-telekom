import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sealArtifact, readArtifact } from '../apps/web/scripts/publication/artifact-store.mjs';
import { createServingConfig } from '../apps/web/scripts/publication/serving-config.mjs';
import { CaddyActivation } from '../apps/web/scripts/publication/caddy-activation.mjs';
import { PublicationController, createPublicationServer } from '../apps/web/scripts/publication/publication-controller.mjs';
import { robotsKey } from '../apps/web/scripts/publication/robots-file.mjs';

const origin = 'https://partner.example.test';
const siteId = 'site-1';
const initial = 'User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin/\nSitemap: ' + origin + '/sitemap.xml\n';
const digest = value => createHash('sha256').update(value).digest('hex');
const token = randomUUID();
const options = { publicationToken: token, adminListen: ':2019', robotsOrigin: origin };
async function artifact(root, name, revision, rendererId) {
  const source = join(root, name);
  await mkdir(source);
  await Promise.all(Object.entries({
    'robots.txt': initial, 'index.html': 'HTML ' + name, 'sitemap.xml': 'Sitemap ' + name, '404.html': 'Not found',
  }).map(([file, value]) => writeFile(join(source, file), value)));
  return sealArtifact({ publicationRoot: root, sourceDirectory: source, identity: {
    artifactId: digest(name), rendererId: digest(rendererId), catalogDigest: digest(String(revision)),
    siteId, siteSlug: 'domru-site', siteRevision: revision, publicationId: 'pub-' + revision,
    rebuildId: 'build-' + name, rebuildRevision: revision, redirects: [{ id: 'legacy', sourcePath: '/robots.txt' }],
  } });
}

test('pre-launch autosave restricts the old proxy without changing active publication or robots policy', async t => {
  const { initialServing } = await import('../apps/web/scripts/publication/runtime.mjs');
  const root = await mkdtemp(join(tmpdir(), 'api-upgrade-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const a = await artifact(root, 'a', 1, 'a');
  const config = createServingConfig(a, options);
  const routes = config.apps.http.servers.public.routes[0].handle.find(h => h.handler === 'subroute').routes;
  const proxy = routes[0].handle[0];
  const expected = structuredClone(config);
  proxy.headers.request.delete = ['X-Telegram-Key'];
  routes.splice(0, 2, { match: [{ path: ['/api/*'] }], handle: [proxy], terminal: true });
  const dir = join(root, 'state', 'caddy');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'autosave.json'), JSON.stringify(config));
  const input = { root, environment: {}, options: { ...options, testMode: false, apiUpstream: 'new:3000' } };
  const init = await initialServing(input);
  assert.equal(init.resume, false);
  const upgraded = JSON.parse(await readFile(init.path, 'utf8'));
  assert.deepEqual(upgraded, JSON.parse(JSON.stringify(expected)));
  await writeFile(join(dir, 'autosave.json'), JSON.stringify(upgraded));
  assert.deepEqual(await initialServing(input), { resume: true });
});

test('robots: exact private operation, verified Caddy fallback and independent activation survive CMS, CODE and restart', { timeout: 180000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'robots-publication-'));
  const name = 'robots-pub-' + randomUUID();
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', windowsHide: true, timeout: 90000 }).trim();
  let running = false;
  t.after(async () => {
    if (running) docker('rm', '-f', name);
    await rm(root, { force: true, recursive: true });
  });
  const a = await artifact(root, 'a', 1, 'a');
  const b = await artifact(root, 'b', 2, 'a');
  const c = await artifact(root, 'c', 2, 'c');
  const previous = await artifact(root, 'old', 1, 'old');
  await writeFile(join(root, 'initial.json'), JSON.stringify(createServingConfig(previous, { ...options, robotsOrigin: undefined })));
  const start = () => {
    docker('run', '-d', '--name', name, '-v', root + ':/publication', '-p', '127.0.0.1::80', '-p', '127.0.0.1::2019',
      ...(process.platform === 'linux' ? ['--user', process.getuid() + ':' + process.getgid()] : []),
      '-e', 'XDG_CONFIG_HOME=/publication/state', '-e', 'XDG_DATA_HOME=/publication/data',
      'caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0',
      'caddy', 'run', '--resume', '--config', '/publication/initial.json');
    running = true;
  };
  start();
  let base;
  const activation = new CaddyActivation({ publicationRoot: root, servingOptions: options });
  async function ready() {
    base = 'http://' + docker('port', name, '80/tcp');
    activation.adminUrl = 'http://' + docker('port', name, '2019/tcp');
    for (let i = 0; i < 80; i++) {
      if (await activation.current().catch(() => null)) return;
      await new Promise(resolve => setTimeout(resolve, 125));
    }
    throw new Error(docker('logs', name));
  }
  await ready();
  const controller = new PublicationController({ publicationRoot: root, activation, robotsFetch: (_, init) => fetch(base + '/robots.txt', init) });
  const server = createPublicationServer({ adminToken: token, controller });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const call = (body, headers) => fetch('http://127.0.0.1:' + server.address().port + '/robots', {
    method: body === undefined ? 'GET' : 'PUT', body, headers: {
      'x-admin-token': token, 'x-site-id': siteId, 'x-site-origin': origin, 'content-type': 'text/plain; charset=utf-8',
      'x-expected-digest': digest(initial), 'x-operation-id': randomUUID(), ...headers,
    },
  });
  const read = async path => (await fetch(base + path, { headers: { connection: 'close' } })).text();
  // A resumed config created before this feature must not accept writes until CODE installs the route.
  assert.equal((await call()).status, 503);
  assert.equal((await call(initial)).status, 503);
  await activation.activate({ artifactId: a.artifactId, expectedActiveArtifactId: previous.artifactId, kind: 'CODE' });
  const before = await Promise.all(['/', '/sitemap.xml', '/robots.txt'].map(read));
  assert.deepEqual(before, ['HTML a', 'Sitemap a', initial]);
  assert.equal((await call(undefined, { 'x-admin-token': 'invalid' })).status, 401);
  assert.equal((await call(undefined, { 'x-site-id': 'other' })).status, 409);
  assert.equal((await call(undefined, { 'x-site-origin': 'https://another.example.test' })).status, 409);
  assert.deepEqual(await (await call()).json(), { file: initial, digest: digest(initial), fallback: true, testMode: true });
  assert.equal((await call('x'.repeat(500001))).status, 413);
  assert.equal((await call(Buffer.from([0xff]))).status, 400);
  assert.equal((await call(initial.replace('Allow: /', 'Disallow: /'))).status, 422);
  assert.equal((await call(initial, { 'x-operation-id': '../bad' })).status, 400);
  const sample = await readFile(new URL('./fixtures/robots-domru-original.txt', import.meta.url), 'utf8');
  const file = '# ' + 'Карта '.repeat(4000) + '\n' + sample.replaceAll('\r\n', '\n').replace('https://tarify-dom.ru/sitemap.xml', origin + '/sitemap.xml');
  assert.equal((await call(file, { 'x-expected-digest': digest('stale') })).status, 409);
  assert.equal(await read('/robots.txt'), initial);
  const operation = { 'x-operation-id': randomUUID() };
  let probes = 0;
  const originalFetch = controller.robotsFetch;
  controller.robotsFetch = async (...args) => {
    if (++probes === 2) throw new Error('Synthetic loss of HTTP readback after atomic rename');
    return originalFetch(...args);
  };
  assert.equal((await call(file, operation)).status, 202);
  controller.robotsFetch = originalFetch;
  const result = await call();
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { file, digest: digest(file), fallback: false, testMode: true });
  const dir = join(root, 'robots', robotsKey(siteId, origin));
  const path = join(dir, 'robots.txt');
  const stamp = (await stat(path)).mtimeMs;
  assert.equal((await call(file, operation)).status, 200);
  assert.equal((await stat(path)).mtimeMs, stamp);
  assert.equal((await call('# stale\n' + initial)).status, 409);
  await writeFile(join(dir, 'private.txt'), 'private');
  assert.equal((await fetch(base + '/private.txt')).status, 404);
  assert.equal((await fetch(base + '/robots.txt/private.txt')).status, 404);
  const head = await fetch(base + '/robots.txt', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(head.headers.get('cache-control'), 'no-cache');
  assert.equal(head.headers.get('content-type'), 'text/plain; charset=utf-8');
  const revalidated = await fetch(base + '/robots.txt', { headers: { 'if-modified-since': head.headers.get('last-modified') } });
  assert.equal(revalidated.status, 200);
  assert.equal(await revalidated.text(), file);
  assert.deepEqual(await Promise.all(['/', '/sitemap.xml', '/robots.txt'].map(read)), [before[0], before[1], file]);
  assert.deepEqual(await readArtifact(root, a.artifactId), a);
  assert.equal((await controller.active()).artifactId, a.artifactId);
  await activation.activate({ artifactId: b.artifactId, expectedActiveArtifactId: a.artifactId, kind: 'CMS' });
  assert.equal(await read('/robots.txt'), file);
  await activation.activate({ artifactId: c.artifactId, expectedActiveArtifactId: b.artifactId, kind: 'CODE' });
  assert.equal(await read('/robots.txt'), file);
  docker('restart', name);
  await ready();
  assert.equal(await read('/robots.txt'), file);
  assert.equal((await controller.active()).artifactId, c.artifactId);
  activation.servingOptions = { ...options, robotsOrigin: 'https://other.example.test' };
  assert.equal((await call(undefined, { 'x-site-origin': activation.servingOptions.robotsOrigin })).status, 503);
  activation.servingOptions = options;
  assert.equal(await readFile(join(root, 'releases', c.artifactId, 'robots.txt'), 'utf8'), initial);
  await rm(path);
  assert.equal((await (await call()).json()).fallback, true);
  assert.equal((await call(file)).status, 200);
  assert.equal(await read('/robots.txt'), file);
});
