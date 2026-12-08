import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'parse5';
import { readManifest } from './artifact-store.mjs';

function localPath(value, base, origin, artifactId) {
  try {
    const url = new URL(value, base);
    if (url.origin !== origin) return null;
    const prefix = '/__publication_assets/' + artifactId + '/';
    const path = url.pathname;
    if (path.startsWith('/__publication_assets/')) return path.startsWith(prefix) ? path.slice(prefix.length - 1) : null;
    return path;
  } catch { return null; }
}

function cssUrls(css) {
  return [...css.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^\s)'"]+))\s*\)/gi)].map(match => match[1] ?? match[2] ?? match[3]);
}

function imageReferences(html) {
  const images = [], stylesheets = [];
  function visit(node) {
    const attrs = Object.fromEntries((node.attrs ?? []).map(a => [a.name, a.value]));
    const tag = node.tagName;
    if (tag === 'img' || tag === 'source') {
      if (attrs.src) images.push(attrs.src);
      if (attrs.srcset) for (const entry of attrs.srcset.split(',')) images.push(entry.trim().split(/\s+/)[0]);
    }
    if (tag === 'image' && attrs.href) images.push(attrs.href);
    if (tag === 'video' && attrs.poster) images.push(attrs.poster);
    if (tag === 'meta' && ['og:image', 'twitter:image'].includes(attrs.property ?? attrs.name)) images.push(attrs.content);
    if (tag === 'link' && attrs.href) {
      const rel = (attrs.rel ?? '').toLowerCase().split(/\s+/);
      if (rel.includes('stylesheet')) stylesheets.push(attrs.href);
      if (rel.includes('icon') || rel.includes('apple-touch-icon') || attrs.as === 'image') images.push(attrs.href);
    }
    if (attrs.style) images.push(...cssUrls(attrs.style));
    if (tag === 'style') images.push(...cssUrls(node.childNodes.map(child => child.value ?? '').join('')));
    for (const child of node.childNodes ?? []) visit(child);
  }
  visit(parse(html));
  return { images, stylesheets };
}

export async function verifyStaticMedia(root, active, input) {
  if (!input || !active || active.siteId !== input.siteId || active.artifactId !== input.artifactId ||
      typeof input.path !== 'string' || input.path.length > 1024 ||
      !/^\/(?:images|assets|_astro)\/(?:[\w-]+\/)*[\w.-]+\.(?:png|jpe?g|gif|webp|svg|avif)$/i.test(input.path) ||
      typeof input.pagePath !== 'string' || input.pagePath.length > 1024 ||
      !/^(?:\/|(?:\/[a-z0-9_-]+)+)$/.test(input.pagePath)) return false;
  const origin = new URL(input.origin).origin;
  const dir = join(root, 'releases', active.artifactId);
  const manifest = await readManifest(root, active.artifactId);
  if (manifest.manifestDigest !== active.manifestDigest || manifest.siteId !== active.siteId) return false;
  const files = new Map(manifest.files.map(f => ['/' + f.path, f]));
  const image = files.get(input.path);
  if (!image || image.sha256 !== input.sha256 || image.size !== input.bytes) return false;

  async function verifiedText(path) {
    const entry = files.get(path);
    if (!entry || entry.size > 12 * 1024 * 1024) return '';
    const file = await open(join(dir, entry.path), constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size !== entry.size) return '';
      const data = await file.readFile();
      return createHash('sha256').update(data).digest('hex') === entry.sha256 ? data.toString('utf8') : '';
    } finally { await file.close(); }
  }
  const route = input.pagePath === '/' ? '' : input.pagePath;
  const html = await verifiedText(route + '/index.html') || (route === '/404' ? await verifiedText('/404.html') : '');
  if (!html) return false;
  const { images, stylesheets } = imageReferences(html);
  const pageUrl = new URL(input.pagePath, origin);
  const pointsToImage = (url, base) => localPath(url, base, origin, active.artifactId) === input.path;
  if (images.some(src => pointsToImage(src, pageUrl))) return true;
  for (const href of new Set(stylesheets)) {
    const path = localPath(href, pageUrl, origin, active.artifactId);
    if (!path?.endsWith('.css')) continue;
    const css = await verifiedText(path);
    if (cssUrls(css).some(src => pointsToImage(src, new URL(href, pageUrl)))) return true;
  }
  return false;
}
