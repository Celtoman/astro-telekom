import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  attachmentFields,
  downloadOriginalFile,
  mediaFormat,
  placementAlt,
  saveAttachment,
} from '../apps/admin/src/lib/media-attachment.ts';

test('download uses the exact private original bytes and the correct extension for raster, SVG and historic uploads', async (t) => {
  const fixtures = [
    ['image/svg+xml', 'general-home/cinema-ivi.svg', 'Кинотеатр.SVG', 'svg'],
    ['image/png', 'general-home/cinema-start.png', 'Кинотеатр.png', 'png'],
    ['image/webp', 'home-variants/domru-logo-112.webp', null, 'webp'],
    ['image/jpeg', 'account/v1/app-screen-ebba0b7b3ccd1ae5.jpg', 'Экран.jpeg', 'jpg'],
  ];
  for (const [mime, source, originalFilename, suffix] of fixtures) {
    await t.test(mime, async (t) => {
      const bytes = await readFile(new URL('../apps/web/public/images/' + source, import.meta.url));
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(url, 'https://example.test/api/v1/admin/sites/s/media-library/id/original');
        assert.equal(options.credentials, 'include');
        return new Response(bytes, {
          headers: { 'content-type': mime === 'image/svg+xml' ? mime + '; charset=utf-8' : mime },
        });
      });
      for (const filename of [originalFilename, null, 'Без расширения']) {
        const { file, name } = await downloadOriginalFile(
          'https://example.test/api/v1/',
          '/admin/sites/s/media-library/id',
          {
            mimeType: mime,
            sha256,
            bytes: bytes.length,
            originalFilename: filename,
          },
        );
        assert.equal(
          name,
          filename === 'Без расширения'
            ? filename + '.' + suffix
            : filename || 'Изображение ' + sha256.slice(0, 12) + '.' + suffix,
        );
        assert.equal(file.size, bytes.length);
        assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
      }
    });
  }
});

test('a replaced response, invalid MIME or wrong size cannot become a downloaded original', async (t) => {
  const bytes = Buffer.from('Original');
  const info = {
    mimeType: 'image/png',
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    originalFilename: null,
  };
  for (const [data, type] of [
    [Buffer.from('Modified'), 'image/png'],
    [bytes, 'text/html'],
    [Buffer.from('short'), 'image/png'],
  ]) {
    const stub = t.mock.method(
      globalThis,
      'fetch',
      async () => new Response(data, { headers: { 'content-type': type } }),
    );
    await assert.rejects(downloadOriginalFile('https://example.test', '/asset', info), /не совпадает/);
    stub.mock.restore();
  }
});

test('format labels distinguish original vector and raster files', () => {
  for (const [mime, label] of [
    ['image/svg+xml', 'SVG'],
    ['image/png', 'PNG'],
    ['image/jpeg', 'JPEG'],
    ['image/webp', 'WEBP'],
  ]) {
    assert.equal(mediaFormat(mime), label);
  }
});

test('new uses inherit the default alt; existing and intentionally blank uses remain local', () => {
  const previous = { assetId: 'old', alt: 'Для шапки' };
  const blank = { assetId: 'old', alt: '' };
  assert.equal(placementAlt('new', 'Описание оригинала', previous), 'Описание оригинала');
  assert.equal(placementAlt('old', 'Новое описание оригинала', previous), 'Для шапки');
  assert.equal(placementAlt('old', 'Новое описание оригинала', blank), '');
  assert.equal(placementAlt('new', 'Описание оригинала', previous, ''), '');
  assert.equal(placementAlt('new', 'Описание оригинала', previous, 'На главной'), 'На главной');
});

test('attachment edits submit only library fields and the expected metadata revision', async (t) => {
  const detail = {
    id: 'asset',
    metadataRevision: 12,
    title: 'Оригинал',
    caption: 'Подпись',
    description: 'Описание',
    defaultAlt: 'Общий alt',
    filename: 'logo.png',
    publicUrl: null,
    variants: [],
    sha256: 'immutable',
  };
  const draft = { ...detail, title: 'Новый заголовок', placementAlt: 'Только здесь' };
  const received = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    received.push({
      url,
      method: options.method,
      credentials: options.credentials,
      body: JSON.parse(options.body),
    });
    return Response.json({ ...detail, ...attachmentFields(draft), metadataRevision: 13 });
  });
  const result = await saveAttachment(
    'https://example.test/api/v1',
    '/admin/sites/s/media-library/asset',
    detail,
    draft,
  );
  assert.equal(result.metadataRevision, 13);
  assert.deepEqual(received, [
    {
      url: 'https://example.test/api/v1/admin/sites/s/media-library/asset',
      method: 'PATCH',
      credentials: 'include',
      body: {
        expectedRevision: 12,
        title: 'Новый заголовок',
        caption: 'Подпись',
        description: 'Описание',
        defaultAlt: 'Общий alt',
      },
    },
  ]);
  assert.equal(detail.title, 'Оригинал');
});

test('stale attachment changes return the conflict and preserve the local draft', async (t) => {
  const detail = { metadataRevision: 12, title: 'Первая редакция', defaultAlt: '', description: '', caption: '' };
  const draft = { ...attachmentFields(detail), title: 'Мой черновик' };
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ message: 'Файл изменился в другой вкладке' }, { status: 409 }),
  );
  await assert.rejects(
    saveAttachment('https://example.test/api/v1', '/admin/sites/s/media-library/asset', detail, draft),
    (e) => e.status === 409 && e.message.includes('другой вкладке'),
  );
  assert.equal(draft.title, 'Мой черновик');
  assert.equal(detail.metadataRevision, 12);
});
