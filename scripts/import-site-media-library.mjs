import { readFile, writeFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { authenticatedApi } from './import-home-media.mjs';
import { digest, inventorySiteMedia, publicRoot, sourceBytes } from './site-media-inventory.mjs';

const mimeTypes = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

async function readLibrary(api, base) {
  const assets = new Map(),
    cursors = new Set();
  let after = null;
  do {
    const page = await api(base + (after ? '?after=' + encodeURIComponent(after) : ''));
    if (!Array.isArray(page.items)) throw Error('Некорректный ответ списка изображений');
    for (const asset of page.items) {
      if (!asset.id || !/^[a-f0-9]{64}$/.test(asset.sha256)) throw Error('Файл без ID или контрольной суммы');
      if (assets.has(asset.sha256)) throw Error('Повтор оригинала при постраничном чтении библиотеки');
      assets.set(asset.sha256, asset);
    }
    after = page.nextCursor;
    if (after && cursors.has(after)) throw Error('Повтор курсора списка изображений');
    cursors.add(after);
  } while (after);
  return assets;
}

async function revision(api, sitePath) {
  const { workingRevision, placements } = await api(sitePath + '/media-library/placements');
  const state = await api(sitePath + '/publication-state');
  return {
    workingRevision,
    placements,
    publishedRevision: state.publishedRevision,
    publicationId: state.rebuild?.publishedPublicationId ?? null,
  };
}

export async function importSiteMedia({ inventory, api, siteId, apply = false, root = publicRoot }) {
  if (apply && !api) throw Error('Для импорта требуется авторизованный API');
  const sitePath = '/admin/sites/' + encodeURIComponent(siteId ?? '');
  const base = sitePath + '/media-library';
  if (api) {
    const sites = await api('/admin/sites?summary=true');
    if (!sites.some((s) => s.id === siteId && s.slug === inventory.siteSlug))
      throw Error('Сайт назначения не соответствует каталогу');
  }
  const before = api ? await revision(api, sitePath) : null;
  const assets = api ? await readLibrary(api, base) : new Map();
  const ids = new Set([...assets.values()].map((asset) => asset.id));
  const editorialMissing = api ? inventory.editorialAssetIds.filter((id) => !ids.has(id)) : null;
  const report = {
    mode: apply ? 'apply' : 'dry-run',
    siteId: siteId ?? null,
    before,
    after: null,
    libraryBefore: api ? assets.size : null,
    libraryAfter: null,
    editorialMissing,
    uploads: 0,
    existing: 0,
    pending: 0,
    proofWrites: 0,
    rows: [],
  };
  if (apply && (editorialMissing.length || inventory.missing.length || inventory.counts.unclassified))
    throw Error(
      'В источниках есть неучтённые файлы или отсутствующие редакционные оригиналы. Проверьте dry-run.',
    );
  for (const original of inventory.originals) {
    const path = original.paths[0],
      row = { path, sha256: original.sha256, paths: original.paths };
    const existing = assets.get(original.sha256);
    if (existing) {
      row.status = 'existing';
      row.assetId = existing.id;
      report.existing++;
    } else if (apply) {
      const file = await sourceBytes(root, path);
      if (file.length !== original.bytes || digest(file) !== original.sha256)
        throw Error('Оригинал изменился после инвентаризации: ' + path);
      const mimeType = mimeTypes[extname(path)];
      const form = new FormData();
      form.append('file', new Blob([file], { type: mimeType }), basename(path));
      const purpose = path.startsWith('/images/support/') ? 'support' : 'site';
      const query = new URLSearchParams({ purpose });
      if (original.title) query.set('title', original.title);
      if (original.defaultAlt) query.set('defaultAlt', original.defaultAlt);
      const endpoint = base + (original.role === 'content-vector' ? '/import-vector' : '') + '?' + query;
      const asset = await api(endpoint, { method: 'POST', body: form });
      if (
        !asset.id ||
        asset.sha256 !== row.sha256 ||
        asset.bytes !== original.bytes ||
        asset.mimeType !== mimeType
      )
        throw Error('API не подтвердил точный оригинал: ' + path);
      row.assetId = asset.id;
      row.status = 'uploaded';
      report.uploads++;
    } else {
      row.status = api ? 'pending' : 'local-original';
      report.pending++;
    }
    if (apply && original.staticPublication) {
      const assetPath = base + '/' + encodeURIComponent(row.assetId);
      const details = await api(assetPath);
      if (!isDeepStrictEqual(details.staticPublication, original.staticPublication)) {
        const verified = await api(assetPath + '/static-publication', {
          method: 'PATCH',
          body: original.staticPublication,
        });
        if (!isDeepStrictEqual(verified, original.staticPublication))
          throw Error('API не подтвердил публичную ссылку: ' + path);
        report.proofWrites++;
      }
    }
    report.rows.push(row);
  }
  if (api) {
    const final = apply ? await readLibrary(api, base) : assets;
    report.libraryAfter = final.size;
    for (const row of report.rows) {
      if (row.assetId && final.get(row.sha256)?.id !== row.assetId)
        throw Error('Не удалось подтвердить ID по контрольной сумме: ' + row.path);
    }
    report.after = await revision(api, sitePath);
    if (!isDeepStrictEqual(before, report.after))
      throw Error('Во время сверки изменились размещения или ревизия сайта. Повторите dry-run.');
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      catalog: { type: 'string' },
      'catalog-digest': { type: 'string' },
      pages: { type: 'string' },
      'api-url': { type: 'string' },
      'site-id': { type: 'string' },
      report: { type: 'string' },
      apply: { type: 'boolean' },
    },
  });
  if (!values.catalog || !!values['site-id'] !== !!values['api-url'])
    throw Error('Требуется --catalog; для доступа к библиотеке укажите --api-url и --site-id вместе.');
  const raw = await readFile(values.catalog),
    catalogDigest = digest(raw);
  if (values['catalog-digest'] && values['catalog-digest'] !== catalogDigest)
    throw Error('Изменился SHA-256 каталога');
  if (values.apply && !values['catalog-digest'])
    throw Error('Для записи подтвердите SHA-256 через --catalog-digest');
  const pages = values.pages ? JSON.parse(await readFile(values.pages, 'utf8')) : null;
  if (
    pages &&
    (pages.catalogDigest !== catalogDigest ||
      !Array.isArray(pages.pages) ||
      !/^[a-f0-9]{64}$/.test(pages.artifactId))
  )
    throw Error('HTML-срез собран для другого каталога или не содержит ID артефакта');
  if (pages && values.apply && !process.env.MEDIA_IMPORT_ADMIN_TOKEN)
    throw Error('Для подтверждения публичных ссылок нужен MEDIA_IMPORT_ADMIN_TOKEN');
  const inventory = await inventorySiteMedia({ catalog: JSON.parse(raw.toString('utf8')), pages });
  const result = await importSiteMedia({
    inventory,
    api: values['api-url'] ? authenticatedApi(values['api-url']) : null,
    siteId: values['site-id'],
    apply: values.apply,
  });
  const output = JSON.stringify(
    { catalogDigest, artifactId: pages?.artifactId ?? null, inventory, result },
    null,
    2,
  );
  if (values.report) {
    await writeFile(values.report, output + '\n', 'utf8');
    console.log(
      JSON.stringify({
        report: values.report,
        originals: inventory.originals.length,
        uploads: result.uploads,
        existing: result.existing,
        pending: result.pending,
        proofWrites: result.proofWrites,
        missing: inventory.missing.length,
        editorialMissing: result.editorialMissing,
      }),
    );
  } else console.log(output);
}
