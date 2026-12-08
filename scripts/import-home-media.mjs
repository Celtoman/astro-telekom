import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const rasterHashes = {
  '/images/figma/domru-logo.png': '6513a291f1b65495c13e0b7dee25793c6ec994bce57166b543c6dad06f4b126f',
  '/images/figma/home-hero.png': 'ca91ea509844d4997a0a3fbd6e54ec3b8370bdda865aaf1bbc755a49507b1773',
  '/images/general-home/address-house.png': 'bd7ccee43505d77bf0e763fa635a21d447f17c0ba21fc4a1f1003e544a85f6eb',
  '/images/general-home/movix-devices.png': '985d75fa32de125810f921d041b390dcb25b42be1184a58d2560e40cc604e832',
  '/images/general-home/cinema-kinopoisk.png': '80597bc0722eb13e1f2e064ca8bb1346b5a42a482acf3ab0ed31cd34e19d6981',
  '/images/general-home/cinema-start.png': 'c679d8a4a24fc345b348c980dc0385e4b7fdf1730cc12b1659d4463e448e16b0',
};
const cinemas = ['kinopoisk', 'ivi', 'okko', 'premier', 'start', 'amediateka'];
const publicRoot = new URL('../apps/web/public/', import.meta.url);

export async function defaultMediaTemplates() {
  const home = JSON.parse(
    await readFile(new URL('../apps/api/src/assets/general-home-v1.json', import.meta.url), 'utf8'),
  );
  return [
    { kind: 'HOME', blocks: Object.entries(home).map(([blockType, data]) => ({ blockType, data })) },
    {
      kind: 'CITY_HOME',
      blocks: [
        {
          blockType: 'hero',
          data: {
            image: '/images/figma/home-hero.png',
            imageAlt: 'Wi-Fi-роутер, ТВ-приставка и пульт для домашнего подключения',
          },
        },
        { blockType: 'city.movix', data: home['home.movix'] },
      ],
    },
  ];
}

function sourceRows(templates) {
  function block(kind, type) {
    return templates.find((t) => t.kind === kind)?.blocks?.find((b) => b.blockType === type)?.data;
  }
  const hero = block('CITY_HOME', 'hero'),
    address = block('HOME', 'home.address_check');
  const rows = [
    { slot: 'logo', src: '/images/figma/domru-logo.png', alt: '' },
    { slot: 'cityHome.hero', src: hero?.image, alt: hero?.imageAlt },
    { slot: 'home.address', src: address?.image, alt: address?.imageAlt },
  ];
  for (const [prefix, kind, type] of [
    ['home', 'HOME', 'home.movix'],
    ['cityHome', 'CITY_HOME', 'city.movix'],
  ]) {
    const movix = block(kind, type);
    rows.push({ slot: prefix + '.movix.devices', src: movix?.image, alt: movix?.imageAlt });
    for (const key of cinemas)
      rows.push({
        slot: prefix + '.movix.cinema.' + key,
        src: movix?.cinemas?.[key]?.image,
        alt: movix?.cinemas?.[key]?.alt,
      });
  }
  return rows;
}

// The API view is read before and after the raw templates. A later edit must
// conflict with the revision passed to PATCH, including between two slots.
export async function importHomeMedia({ api, siteId, apply = false } = {}) {
  if (apply && !api) throw Error('Для записи укажите API и сайт');
  const defaults = await defaultMediaTemplates();
  const base = '/admin/sites/' + encodeURIComponent(siteId || '') + '/media-library';
  const state = api ? await api(base + '/placements') : { workingRevision: null, placements: {} };
  const working = api ? await api('/admin/sites/' + encodeURIComponent(siteId) + '/page-templates') : defaults;
  if (api && (await api(base + '/placements')).workingRevision !== state.workingRevision) {
    throw Error('Рабочий каталог изменился во время проверки. Повторите запуск.');
  }
  const expected = new Map(sourceRows(defaults).map((row) => [row.slot, row.src]));
  const report = {
    source: api ? 'working' : 'repository-defaults',
    mode: apply ? 'apply' : 'dry-run',
    siteId: siteId || null,
    originalRevision: state.workingRevision,
    finalRevision: state.workingRevision,
    rows: [],
  };
  const inputs = new Map();
  for (const row of sourceRows(working)) {
    const entry = { slot: row.slot, src: row.src ?? null, alt: row.alt ?? null };
    if (state.placements[row.slot]) entry.status = 'occupied';
    else if (!row.src || typeof row.alt !== 'string') entry.status = 'missing-field';
    else if (row.src !== expected.get(row.slot)) entry.status = 'changed-source';
    else if (!rasterHashes[row.src]) entry.status = 'keep-vector';
    else {
      const file = await readFile(new URL(row.src.slice(1), publicRoot));
      entry.sha256 = createHash('sha256').update(file).digest('hex');
      entry.bytes = file.length;
      entry.status = entry.sha256 === rasterHashes[row.src] ? 'ready' : 'changed-bytes';
      if (entry.status === 'ready') inputs.set(entry.sha256, file);
    }
    report.rows.push(entry);
  }
  if (!apply) return report;
  const uploaded = new Map();
  for (const entry of report.rows) {
    if (entry.status !== 'ready') continue;
    let asset = uploaded.get(entry.sha256);
    if (!asset) {
      const form = new FormData();
      form.append('file', new Blob([inputs.get(entry.sha256)], { type: 'image/png' }), basename(entry.src));
      asset = await api(base + '?purpose=site', { method: 'POST', body: form });
      if (!asset?.id || asset.sha256 !== entry.sha256) throw Error('Не удалось подтвердить оригинал ' + entry.slot);
      uploaded.set(entry.sha256, asset);
    }
    const next = await api(base + '/placements/' + encodeURIComponent(entry.slot), {
      method: 'PATCH',
      body: { value: { assetId: asset.id, alt: entry.alt }, expectedWorkingRevision: report.finalRevision },
    });
    if (
      next.placements?.[entry.slot]?.assetId !== asset.id ||
      !Number.isSafeInteger(next.workingRevision) ||
      next.workingRevision <= report.finalRevision
    )
      throw Error('Не удалось подтвердить размещение ' + entry.slot);
    report.finalRevision = next.workingRevision;
    entry.status = 'saved-draft';
    entry.assetId = asset.id;
  }
  return report;
}

export function authenticatedApi(endpoint) {
  const url = new URL(endpoint);
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
  )
    throw Error('Используйте HTTPS API или локальный HTTP');
  const cookie = process.env.MEDIA_IMPORT_ADMIN_COOKIE;
  const token = process.env.MEDIA_IMPORT_ADMIN_TOKEN;
  if (!cookie && !token) throw Error('Требуется MEDIA_IMPORT_ADMIN_COOKIE или MEDIA_IMPORT_ADMIN_TOKEN');
  return async (path, options = {}) => {
    const headers = token ? { 'x-admin-token': token } : { cookie };
    if (process.env.MEDIA_IMPORT_BASIC_AUTH) headers.authorization = 'Basic ' + process.env.MEDIA_IMPORT_BASIC_AUTH;
    let body = options.body;
    if (body && !(body instanceof FormData)) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const res = await fetch(endpoint.replace(/\/$/, '') + path, {
      method: options.method ?? 'GET',
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw Error(`API ${options.method ?? 'GET'} ${path}: HTTP ${res.status}`);
    return res.json();
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      'api-url': { type: 'string' },
      'site-id': { type: 'string' },
      apply: { type: 'boolean', default: false },
    },
  });
  if (!!values['site-id'] !== !!values['api-url']) throw Error('Передайте вместе --site-id и --api-url');
  const api = values['api-url'] ? authenticatedApi(values['api-url']) : undefined;
  const result = await importHomeMedia({ api, siteId: values['site-id'], apply: values.apply });
  console.log(JSON.stringify(result, null, 2));
}
