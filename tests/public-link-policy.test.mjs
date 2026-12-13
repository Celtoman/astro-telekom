import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publicLinkRel } from '../apps/web/src/lib/link-policy.mjs';
import { renderFaqAnswer } from '../apps/web/src/lib/faq-render.ts';
import { renderNewsArticle } from '../apps/web/src/lib/news-render.ts';
import { newsDraft, newsSettingsDefaults } from '../apps/api/src/news-types.ts';

const site = 'https://partner.example.ru';
const external = 'nofollow noopener noreferrer';
const partner = 'nofollow sponsored noopener noreferrer';

test('public links use the build origin and retain unrelated rel tokens', () => {
  for (const href of ['/', '/news', 'cities', '../help', '?x=2', '#faq', 'mailto:help@test.ru', 'tel:+78000000000',
    site + '/faq', '//partner.example.ru/kazan', 'https://PARTNER.example.ru:443/news']) {
    assert.equal(publicLinkRel(href, { site }), undefined, href);
    assert.equal(publicLinkRel(href, { site, rel: 'prev' }), 'prev', href);
  }
  for (const href of ['//example.org/', 'http://partner.example.ru/', site + ':8443/', 'https://sub.partner.example.ru/', site + '.other.org/']) {
    assert.equal(publicLinkRel(href, { site }), external);
    assert.equal(publicLinkRel(href, { site, rel: 'UGC NoOpener ugc' }), external + ' ugc');
    assert.equal(publicLinkRel(href, { site, sponsored: true }), partner);
    assert.equal(publicLinkRel(href, { site, rel: 'sponsored' }), partner);
  }
});

test('CMS FAQ and news apply rel to visible external links, preserving HTML escaping and JSON-LD input', () => {
  const href = 'https://outside.example.org/a?x=1&y=2';
  const link = { type: 'text', text: 'Условия', marks: [{ type: 'link', attrs: { href } }] };
  const body = { type: 'doc', content: [{ type: 'paragraph', content: [link] }] };
  assert.equal(renderFaqAnswer(body), `<p><a href="https://outside.example.org/a?x=1&amp;y=2" rel="${external}">Условия</a></p>`);
  assert.doesNotMatch(renderFaqAnswer(body, { canonical: new URL('/faq', site) }), / rel=/);
  assert.doesNotMatch(renderFaqAnswer(body, { interactive: false }), /href=| rel=/);
  const article = {
    ...newsDraft(), categoryId: 'c', title: 'Статья', publishedDate: '2024-10-01', body,
    author: { name: 'Автор', url: 'https://author.example.org/' }, source: { label: 'Первоисточник', url: 'https://source.example.org/' },
  };
  const editorial = { categories: [{ id: 'c', slug: 'news', name: 'Категория' }], settings: newsSettingsDefaults() };
  const html = renderNewsArticle({ kind: 'article', editorial, article, related: [] });
  assert.equal(html.split(`rel="${external}"`).length - 1, 3);
  assert.ok(html.includes('href="https://outside.example.org/a?x=1&amp;y=2"'));
  assert.ok(html.includes('href="/news">Все новости'));
});
