import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { siteSchema } from '../apps/web/src/lib/site-schema.ts';
import { verifyPublication } from '../apps/web/scripts/verify-publication.mjs';

const publicSiteUrl = 'https://partner.example.ru';

function iconLinks(prefix = '') {
  return `<link rel="icon" type="image/vnd.microsoft.icon" sizes="16x16 32x32 48x48" href="${prefix}/favicon.ico"><link rel="icon" type="image/png" sizes="96x96" href="/favicon-96x96.png"><link rel="apple-touch-icon" type="image/png" sizes="180x180" href="${prefix}/apple-touch-icon.png"><link rel="manifest" href="/site.webmanifest" crossorigin="use-credentials">`;
}

function indexableHtml(url, overrides = {}) {
  const canonical = new URL(url);
  const schema = siteSchema({
    catalog: { site: { connectionPhone: '88000000000', supportPhone: '88000000001' }, globalPages: [] },
    route: { id: 'TEST', kind: canonical.pathname === '/' ? 'HOME' : 'GLOBAL_PAGE', path: canonical.pathname },
    canonical, asset: path => path, title: 'Заголовок', description: 'Описание страницы',
  });
  const ld = overrides.head?.includes('noindex') ? '' : '<script type="application/ld+json">' + JSON.stringify(schema) + '</script>';
  return `<!doctype html><html lang="ru"><head>${ld}${overrides.favicon ?? iconLinks()}<title>${overrides.title ?? 'Заголовок'}</title><meta name="description" content="${overrides.description ?? 'Описание страницы'}">${overrides.head ?? ''}<link rel="canonical" href="${overrides.canonical ?? url}"></head><body>${overrides.body ?? '<h1>Заголовок страницы</h1>'}</body></html>`;
}

function notFoundHtml(overrides = {}) {
  return `<!doctype html><html lang="ru"><head>${overrides.favicon ?? iconLinks()}<title>Страница не найдена</title><meta name="description" content="Запрошенная страница не найдена.">${overrides.robots ?? '<meta name="robots" content="noindex, follow">'}${overrides.canonical ?? ''}</head><body><h1>Страница не найдена</h1></body></html>`;
}

async function createFixture(overrides = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'publication-seo-'));
  await mkdir(join(directory, 'kazan'), { recursive: true });
  if (overrides.faviconAsset !== false) await copyFile(fileURLToPath(new URL('../apps/web/public/favicon.ico', import.meta.url)), join(directory, 'favicon.ico'));
  for (const name of ['favicon-96x96.png', 'apple-touch-icon.png', 'web-app-manifest-192x192.png', 'web-app-manifest-512x512.png']) {
    await copyFile(fileURLToPath(new URL(`../apps/web/public/${name}`, import.meta.url)), join(directory, name));
  }
  const prefix = overrides.artifactId ? `/__publication_assets/${overrides.artifactId}` : '';
  await writeFile(join(directory, 'site.webmanifest'), JSON.stringify({
    name: 'Партнёрский сайт', lang: 'ru', id: '/', start_url: '/', scope: '/', display: 'browser',
    icons: [
      { src: `${prefix}/web-app-manifest-192x192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `${prefix}/web-app-manifest-512x512.png`, sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
    ],
    ...overrides.manifest,
  }));
  await writeFile(join(directory, 'index.html'), overrides.root ?? indexableHtml(`${publicSiteUrl}/`));
  await writeFile(join(directory, 'kazan', 'index.html'), overrides.kazan ?? indexableHtml(`${publicSiteUrl}/kazan`));
  if (overrides.extra !== undefined) {
    await mkdir(join(directory, 'extra'), { recursive: true });
    await writeFile(join(directory, 'extra', 'index.html'), overrides.extra);
  }
  if (overrides.flatHtml !== undefined) {
    await writeFile(join(directory, 'landing.html'), overrides.flatHtml);
  }
  await writeFile(join(directory, '404.html'), overrides.notFound ?? notFoundHtml());
  await writeFile(
    join(directory, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${publicSiteUrl}/sitemap-pages.xml</loc></sitemap><sitemap><loc>${publicSiteUrl}/sitemap-cities.xml</loc></sitemap><sitemap><loc>${publicSiteUrl}/sitemap-tariffs.xml</loc></sitemap></sitemapindex>`,
  );
  await writeFile(join(directory, 'sitemap-pages.xml'), overrides.sitemap ?? `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${publicSiteUrl}/</loc></url></urlset>`);
  await writeFile(join(directory, 'sitemap-cities.xml'), overrides.citySitemap ?? `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${publicSiteUrl}/kazan</loc></url></urlset>`);
  await writeFile(join(directory, 'sitemap-tariffs.xml'), `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>`);
  await writeFile(
    join(directory, 'robots.txt'),
    overrides.robots ?? `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin/\nSitemap: ${publicSiteUrl}/sitemap.xml\n`,
  );
  return directory;
}

async function withFixture(overrides, callback) {
  const directory = await createFixture(overrides);
  try {
    await callback(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('publication SEO verifier accepts a complete sitemap and valid raw HTML', async () => {
  await withFixture({
    root: indexableHtml(`${publicSiteUrl}/`, { body: '<h1>Заголовок страницы</h1><a href="/assets/styles.css/">Asset path</a><a href="/api/status/">API path</a>' }),
  }, async (distDirectory) => {
    assert.deepEqual(
      await verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      { indexablePages: 2, htmlPages: 3 },
    );
  });
});

test('publication SEO verifier rejects a build without a root favicon asset', async () => {
  await withFixture({ faviconAsset: false }, async (distDirectory) => {
    await assert.rejects(
      verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      /favicon\.ico/i,
    );
  });
});

test('publication SEO verifier rejects an icon link that points to a city route', async () => {
  await withFixture({
    root: indexableHtml(`${publicSiteUrl}/`, { favicon: '<link rel="icon" href="/kazan">' }),
  }, async (distDirectory) => {
    await assert.rejects(
      verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      /favicon\.ico/i,
    );
  });
});

test('publication icons keep discovery URLs stable and bind other assets to the exact artifact', async () => {
  const artifactId = 'a'.repeat(64), prefix = `/__publication_assets/${artifactId}`;
  await withFixture({ artifactId,
    root: indexableHtml(`${publicSiteUrl}/`, { favicon: iconLinks(prefix) }),
    kazan: indexableHtml(`${publicSiteUrl}/kazan`, { favicon: iconLinks(prefix) }),
    notFound: notFoundHtml({ favicon: iconLinks(prefix) }),
  }, async distDirectory => {
    assert.deepEqual(await verifyPublication({ distDirectory, publicSiteUrl, artifactId }), { indexablePages: 2, htmlPages: 3 });
    const manifest = JSON.parse(await readFile(join(distDirectory, 'site.webmanifest'), 'utf8'));
    manifest.icons[1].src = `/__publication_assets/${'b'.repeat(64)}/web-app-manifest-512x512.png`;
    await writeFile(join(distDirectory, 'site.webmanifest'), JSON.stringify(manifest));
    await assert.rejects(verifyPublication({ distDirectory, publicSiteUrl, artifactId }), /site\.webmanifest/);
  });
});

test('combined HTML and asset checks reject foreign, missing and escaped resources', async () => {
  const artifactId='a'.repeat(64),prefix=`/__publication_assets/${artifactId}`;
  for(const src of [`/__publication_assets/${'b'.repeat(64)}/favicon.ico`,`${prefix}/missing.webp`,`${prefix}/%2e%2e/private.webp`]){
    await withFixture({artifactId,root:indexableHtml(`${publicSiteUrl}/`,{favicon:iconLinks(prefix),body:`<h1>Новость</h1><img src="${src}">`}),kazan:indexableHtml(`${publicSiteUrl}/kazan`,{favicon:iconLinks(prefix)}),notFound:notFoundHtml({favicon:iconLinks(prefix)})},async distDirectory=>{
      await assert.rejects(verifyPublication({distDirectory,publicSiteUrl,artifactId}),/different artifact|invalid or missing/);
    });
  }
});

test('publication verifier rejects duplicate icons, wrong sizes and missing Apple icon on 404', async () => {
  for (const favicon of [
    iconLinks() + '<link rel="icon" href="/unrelated.png">',
    iconLinks().replace('sizes="96x96"', 'sizes="192x192"'),
    iconLinks().replace('href="/favicon-96x96.png"', `href="/__publication_assets/${'a'.repeat(64)}/favicon-96x96.png"`),
  ]) {
    await withFixture({ root: indexableHtml(`${publicSiteUrl}/`, { favicon }) }, async distDirectory => {
      await assert.rejects(verifyPublication({ distDirectory, publicSiteUrl }), /набор icon/);
    });
  }
  await withFixture({ notFound: notFoundHtml({ favicon: iconLinks().replace(/<link rel="apple-touch-icon"[^>]+>/, '') }) }, async distDirectory => {
    await assert.rejects(verifyPublication({ distDirectory, publicSiteUrl }), /404\.html.*apple-touch-icon/);
  });
});

test('publication verifier rejects missing, corrupted or incorrectly sized icon files', async () => {
  for (const name of ['favicon-96x96.png', 'apple-touch-icon.png', 'web-app-manifest-512x512.png', 'site.webmanifest']) {
    await withFixture({}, async distDirectory => {
      await rm(join(distDirectory, name));
      await assert.rejects(verifyPublication({ distDirectory, publicSiteUrl }), new RegExp(name.replaceAll('.', '\\.')));
    });
  }
  await withFixture({}, async distDirectory => {
    await copyFile(join(distDirectory, 'favicon-96x96.png'), join(distDirectory, 'apple-touch-icon.png'));
    await writeFile(join(distDirectory, 'web-app-manifest-192x192.png'), Buffer.from('not a PNG'));
    const ico = await readFile(join(distDirectory, 'favicon.ico'));
    ico.writeUInt32LE(ico.length, 6 + 12);
    await writeFile(join(distDirectory, 'favicon.ico'), ico);
    await assert.rejects(verifyPublication({ distDirectory, publicSiteUrl }), error => {
      assert.match(error.message, /favicon\.ico/);
      assert.match(error.message, /apple-touch-icon\.png/);
      assert.match(error.message, /web-app-manifest-192x192\.png/);
      return true;
    });
  });
});

test('publication verifier requires credentials mode on the manifest link', async () => {
  for (const favicon of [iconLinks().replace(' crossorigin="use-credentials"', ''), iconLinks().replace('crossorigin="use-credentials"', 'crossorigin="anonymous"')]) {
    await withFixture({ root: indexableHtml(`${publicSiteUrl}/`, { favicon }) }, async distDirectory => {
      await assert.rejects(verifyPublication({ distDirectory, publicSiteUrl }), /набор manifest/);
    });
  }
});

test('publication verifier rejects manifest launch URLs, installation mode and incomplete icon sets', async () => {
  for (const manifest of [
    { name: '' }, { id: '/new-id' }, { scope: '/kazan' }, { start_url: '/__publication_assets/artifact/' },
    { display: 'standalone' }, { icons: [] },
  ]) {
    await withFixture({ manifest }, async distDirectory => {
      await assert.rejects(verifyPublication({ distDirectory, publicSiteUrl }), /site\.webmanifest/);
    });
  }
});

test('publication SEO verifier accepts noindex only when the HTML URL is absent from sitemap', async () => {
  const noindexCity = indexableHtml(`${publicSiteUrl}/kazan`, { head: '<meta name="robots" content="noindex, follow">', canonical: `${publicSiteUrl}/kazan` })
    .replace(`<link rel="canonical" href="${publicSiteUrl}/kazan">`, '');
  await withFixture({
    kazan: noindexCity,
    citySitemap: '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>',
  }, async (distDirectory) => {
    assert.deepEqual(await verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }), { indexablePages: 1, htmlPages: 3 });
  });
  await withFixture({ kazan: noindexCity }, async (distDirectory) => {
    await assert.rejects(verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }), /noindex/);
  });
});

test('publication SEO verifier rejects sitemap URLs without HTML but permits intentional HTML omissions', async () => {
  await withFixture({
    sitemap: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${publicSiteUrl}/kazan/</loc></url></urlset>`,
  }, async (distDirectory) => {
    await assert.rejects(
      verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      /sitemap-pages\.xml.*\//i,
    );
  });

  await withFixture({ extra: indexableHtml(`${publicSiteUrl}/extra`, { canonical: `${publicSiteUrl}/extra` }) }, async (distDirectory) => {
    assert.deepEqual(
      await verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      { indexablePages: 2, htmlPages: 4 },
    );
  });

  await withFixture({ flatHtml: indexableHtml(`${publicSiteUrl}/landing.html`) }, async (distDirectory) => {
    await assert.rejects(
      verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      /landing\.html.*route-формат/i,
    );
  });
});

test('publication SEO verifier rejects invalid canonical and raw HTML metadata', async () => {
  await withFixture({
    kazan: indexableHtml(`${publicSiteUrl}/kazan`, { canonical: `${publicSiteUrl}/wrong` }),
  }, async (distDirectory) => {
    await assert.rejects(
      verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      /canonical.*\/kazan/i,
    );
  });

  await withFixture({
    root: indexableHtml(`${publicSiteUrl}/`, { description: '' }),
  }, async (distDirectory) => {
    await assert.rejects(
      verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      /description/i,
    );
  });

  await withFixture({
    root: indexableHtml(`${publicSiteUrl}/`, { title: '' }),
  }, async (distDirectory) => {
    await assert.rejects(
      verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      /title/i,
    );
  });

  await withFixture({
    root: indexableHtml(`${publicSiteUrl}/`, { body: '<h1>Первый</h1><h1>Второй</h1>' }),
  }, async (distDirectory) => {
    await assert.rejects(
      verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      /H1/i,
    );
  });

  await withFixture({
    root: indexableHtml(`${publicSiteUrl}/`, { head: '<meta name="robots" content="noindex, follow">' }),
  }, async (distDirectory) => {
    await assert.rejects(
      verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      /публичный HTML Release 1.*noindex/i,
    );
  });
});

test('publication checks rendered anchors, including templates, dialogs and the dynamic provider button', async () => {
  const valid = '<h1>Ссылки</h1><a href="/news" rel="prev">Назад</a><a href="#faq">FAQ</a><a href="mailto:x@test.test">Почта</a><a href="tel:+78000000000">Звонок</a>'
    + '<a href="//partner.example.ru/kazan">Город</a><a href="https://partner.example.ru:443/kazan">Город</a>'
    + '<a href="//shop.example.ru/" rel="ugc NOFOLLOW noreferrer noopener">Магазин</a>'
    + '<dialog><a data-provider-action rel="nofollow sponsored noopener noreferrer">Тарифы</a></dialog>'
    + '<script type="application/json">{"href":"<a href=//example.test>"}</script>';
  await withFixture({ root: indexableHtml(publicSiteUrl + '/', { body: valid }) }, async distDirectory => {
    await verifyPublication({ distDirectory, publicSiteUrl });
    for (const [anchor, message] of [
      ['<a href="//partner.example.ru:8443/news" rel="noopener noreferrer">Другой порт</a>', /nofollow/],
      ['<a href="http://partner.example.ru" rel="nofollow">Другой протокол</a>', /noopener/],
      ['<a data-title="x > y" href="https:&#47;&#47;sub.partner.example.ru/">Поддомен</a>', /nofollow/],
      ['<a href="/kazan" rel="nofollow">Город</a>', /внутренняя.*nofollow/],
      ['<template><a href="https://shop.example.ru/">Подробнее</a></template>', /nofollow/],
      ['<dialog><a data-provider-action rel="nofollow noopener noreferrer">Тарифы</a></dialog>', /sponsored/],
      ['<a data-partner-link href="https://shop.example.ru/" rel="nofollow noopener noreferrer">Заказ</a>', /sponsored/],
    ]) {
      const path = join(distDirectory, 'index.html');
      const broken = indexableHtml(publicSiteUrl + '/', { body: valid + anchor });
      await writeFile(path, broken);
      await assert.rejects(verifyPublication({ distDirectory, publicSiteUrl }), message);
      assert.equal(await readFile(path, 'utf8'), broken);
    }
  });
  await withFixture({ notFound: notFoundHtml().replace('</body>', '<a href="//example.org">Помощь</a></body>') }, async distDirectory => {
    await assert.rejects(verifyPublication({ distDirectory, publicSiteUrl }), /404.*nofollow/);
  });
});

test('publication checks main heading levels and unexpanded text independently of dialogs and templates', async () => {
  const valid = '<h1>Город</h1><dialog><h1>Диалог</h1><h4>Раздел</h4></dialog>'
    + '<template><h1>Копия</h1><h5></h5></template><script>"{CITY_NAME}"</script>'
    + '<h2>Подключение</h2><h3>Цена</h3><h2>Скорость</h2>';
  await withFixture({ root: indexableHtml(publicSiteUrl + '/', { body: valid }) }, async distDirectory => {
    await verifyPublication({ distDirectory, publicSiteUrl });
    for (const [body, message] of [
      ['<dialog><h1>Диалог</h1></dialog>', /H1/],
      ['<h1>&#160;</h1>', /H1/],
      [valid + '<h3><span>&nbsp;</span></h3>', /пустой H3/],
      [valid + '<h4>Текст</h4>', /H2.*H4/],
      [valid + '<p>Тариф &#123;CITY_NAME}</p>', /CITY_NAME/],
      [valid + '<details class="home-faq-item"><summary>Тестовый вопрос</summary><p>Тестовый ответ</p></details>', /FAQ/],
      [valid + '<details class="faq-question"><summary>222</summary><p>2222</p></details>', /FAQ/],
      [valid + '<section data-block-type="faq"><details><summary>Вопрос 1?</summary><p>Ответ 1.</p></details></section>', /FAQ/],
    ]) {
      await writeFile(join(distDirectory, 'index.html'), indexableHtml(publicSiteUrl + '/', { body }));
      await assert.rejects(verifyPublication({ distDirectory, publicSiteUrl }), message);
    }
  });
});

test('publication reports duplicate H1, possible test numbers, large outlines and similar FAQ without blocking', async () => {
  const content = '<h1>Заголовок страницы</h1><details class="home-faq-item"><summary>Где тариф 100?</summary><p>12345</p></details>';
  await withFixture({
    root: indexableHtml(publicSiteUrl + '/', { body: content }),
    kazan: indexableHtml(publicSiteUrl + '/kazan', { body: content.replace('100?', '500!') + '<h2>Раздел</h2>'.repeat(100) }),
  }, async distDirectory => {
    const warnings = [];
    await verifyPublication({ distDirectory, publicSiteUrl, onWarnings: items => warnings.push(...items) });
    for (const pattern of [/Повтор H1/, /тестовые цифры/, /число заголовков/, /Похожий вопрос FAQ/]) {
      assert.ok(warnings.some(item => pattern.test(item.message) && item.routes.includes('/kazan')), String(pattern));
    }
  });
});

test('publication SEO verifier rejects a trailing slash in an internal HTML link', async () => {
  await withFixture({
    root: indexableHtml(`${publicSiteUrl}/`, { body: '<h1>Главная</h1><a href="/kazan/">Казань</a>' }),
  }, async (distDirectory) => {
    await assert.rejects(
      verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      /внутренняя HTML-ссылка.*\/kazan\//i,
    );
  });
});

test('publication SEO verifier rejects invalid robots, indexable 404 and local URL leaks', async () => {
  await withFixture({ robots: 'User-agent: Googlebot\nDisallow: /\nSitemap: ' + publicSiteUrl + '/sitemap.xml\n' }, async (distDirectory) => {
    await assert.rejects(verifyPublication({ distDirectory, publicSiteUrl }), /robots\.txt.*Googlebot/i);
  });
  await withFixture({ robots: 'User-agent: *\nAllow: /\n' }, async (distDirectory) => {
    await assert.rejects(
      verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      /robots\.txt.*Sitemap/i,
    );
  });

  await withFixture({
    robots: `User-agent: *\nDisallow: /\nSitemap: ${publicSiteUrl}/sitemap.xml\n`,
  }, async (distDirectory) => {
    await assert.rejects(
      verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      /robots\.txt.*закрывает.*индексац/i,
    );
  });

  for (const disallow of ['/**', '/*$']) {
    await withFixture({
      robots: `User-agent: *\nDisallow: ${disallow}\nSitemap: ${publicSiteUrl}/sitemap.xml\n`,
    }, async (distDirectory) => {
      await assert.rejects(
        verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
        /robots\.txt.*закрывает.*индексац/i,
      );
    });
  }

  await withFixture({ notFound: notFoundHtml({ robots: '' }) }, async (distDirectory) => {
    await assert.rejects(
      verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      /404\.html.*noindex/i,
    );
  });

  await withFixture({
    root: indexableHtml(`${publicSiteUrl}/`, { body: '<h1>Главная</h1><a href="http://localhost:3000/debug">debug</a>' }),
  }, async (distDirectory) => {
    await assert.rejects(
      verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      /localhost.*index\.html/i,
    );
  });

  await withFixture({
    root: indexableHtml(`${publicSiteUrl}/`, { body: '<h1>Главная</h1><a href="http://127.0.0.2:3000/debug">debug</a>' }),
  }, async (distDirectory) => {
    await assert.rejects(
      verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
      /127\.0\.0\.2.*index\.html/i,
    );
  });

  for (const loopbackUrl of [
    'http://127.1/debug',
    'http://0177.0.0.1/debug',
    'http://0x7f000001/debug',
    'http://[0:0:0:0:0:0:0:1]/debug',
    'http://[::ffff:127.0.0.1]/debug',
  ]) {
    await withFixture({
      root: indexableHtml(`${publicSiteUrl}/`, { body: `<h1>Главная</h1><a href="${loopbackUrl}">debug</a>` }),
    }, async (distDirectory) => {
      await assert.rejects(
        verifyPublication({ distDirectory, publicSiteUrl, allowDemoData: false }),
        /loopback.*index\.html/i,
      );
    });
  }
});
