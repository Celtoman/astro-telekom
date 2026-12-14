import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ROBOTS_LIMIT, validateRobotsFile } from '../../../api/src/robots-policy.ts';
import { ensureDirectory, requireArtifactId, syncDirectory } from './artifact-store.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
export const robotsKey = (siteId, origin) => digest(JSON.stringify([siteId, origin]));

export class RobotsFileError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function exists(path, directory) {
  const stat = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!stat) return false;
  if (directory ? !stat.isDirectory() : !stat.isFile() || stat.size > ROBOTS_LIMIT) {
    throw new RobotsFileError(409, 'Unexpected robots storage entry');
  }
  return true;
}

async function replaceFile(root, directory, file) {
  const parent = join(root, 'robots');
  await ensureDirectory(parent);
  await syncDirectory(root);
  await ensureDirectory(directory);
  await syncDirectory(parent);
  const temporary = join(directory, '.pending-' + randomUUID());
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try { await handle.writeFile(file); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, join(directory, 'robots.txt'));
    await syncDirectory(directory);
  } finally { await rm(temporary, { force: true }); }
}

// Called only inside the same serial section as CMS/CODE. A matching digest
// alone is not proof: a pre-upgrade autosave still serves the sealed release.
export async function serveRobots({ root, activation, headers, body, fetchImpl = fetch }) {
  const { active, config } = await activation.current();
  const origin = activation.servingOptions.robotsOrigin;
  if (!active || !origin) throw new RobotsFileError(503, 'Robots serving is not initialized');
  if (headers['x-site-id'] !== active.siteId || headers['x-site-origin'] !== origin) {
    throw new RobotsFileError(409, 'Robots site or origin mismatch');
  }
  const key = robotsKey(active.siteId, origin);
  const handlers = config.apps.http.servers.public.routes[0].handle;
  const routes = handlers.find(item => item.handler === 'subroute').routes;
  if (!routes.some(route => route.handle?.some(item =>
    item['@id'] === 'site-robots' && item.handler === 'file_server' && item.root === '/publication/robots/' + key))) {
    throw new RobotsFileError(503, 'Robots route is waiting for CODE activation');
  }
  const directory = join(root, 'robots', key);
  const path = join(directory, 'robots.txt');
  const overridden = await exists(join(root, 'robots'), true) && await exists(directory, true) && await exists(path, false);
  const source = overridden ? path : join(root, 'releases', requireArtifactId(active.artifactId), 'robots.txt');
  const current = await readFile(source);
  const verify = async (expected, fallback) => {
    const response = await fetchImpl('http://127.0.0.1/robots.txt', {
      headers: { 'accept-encoding': 'identity', connection: 'close' }, redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (response.status !== 200 || !/^text\/plain;\s*charset=utf-8$/i.test(response.headers.get('content-type') || '')
      || !(Buffer.from(await response.arrayBuffer())).equals(expected)) throw new Error('Robots HTTP verification failed');
    const file = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(expected);
    if (validateRobotsFile(file, origin).errors.length) throw new RobotsFileError(409, 'Unexpected served robots file');
    return { file, digest: digest(expected), testMode: response.headers.has('x-robots-tag'), fallback };
  };
  const actual = await verify(current, !overridden);
  if (body === undefined) return actual;
  const expected = headers['x-expected-digest'];
  if (!/^[a-f0-9]{64}$/.test(expected || '') ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(headers['x-operation-id'] || '')) {
    throw new RobotsFileError(400, 'Invalid robots precondition or operation ID');
  }
  if (validateRobotsFile(body, origin).errors.length) throw new RobotsFileError(422, 'Invalid robots file');
  if (!actual.fallback && actual.file === body) return actual;
  if (expected !== actual.digest) throw new RobotsFileError(409, 'Published robots file changed');
  await replaceFile(root, directory, body);
  return verify(Buffer.from(body), false);
}
