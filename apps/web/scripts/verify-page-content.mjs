import { EXTERNAL_REL, PARTNER_REL } from '../src/lib/link-policy.mjs';

export const getAttribute = (node, name) => node.attrs?.find(attr => attr.name === name)?.value;
const normalize = value => value.replace(/[\u200B\uFEFF]/gu, '').replace(/\s+/gu, ' ').trim();
const excluded = new Set(['script', 'style', 'template', 'dialog', 'noscript']);
function rawText(node) {
  if (node.nodeName === '#text') return node.value;
  if (excluded.has(node.tagName)) return '';
  return (node.childNodes ?? []).map(rawText).join('');
}
export const textContent = node => normalize(rawText(node));

function checkAnchor(node, route, origin, errors) {
  const href = getAttribute(node, 'href');
  const providerAction = getAttribute(node, 'data-provider-action') !== undefined;
  const partner = providerAction || getAttribute(node, 'data-partner-link') !== undefined;
  if (!href && !providerAction) return;
  const rel = new Set((getAttribute(node, 'rel') ?? '').toLowerCase().split(/\s+/));
  if (href) {
    const url = URL.parse(href, origin + route);
    if (!url || !['http:', 'https:'].includes(url.protocol)) return;
    if (url.origin === origin) {
      if (rel.has('nofollow')) errors.push(`${route}: внутренняя ссылка содержит nofollow: ${href}`);
      const leaf = url.pathname.replace(/\/+$/, '').split('/').at(-1) || '';
      if (!url.pathname.startsWith('/api/') && !leaf.includes('.') && url.pathname !== '/' && url.pathname.endsWith('/')) {
        errors.push(`${route}: внутренняя HTML-ссылка содержит завершающий /: ${href}`);
      }
      return;
    }
  }
  const missing = (partner ? PARTNER_REL : EXTERNAL_REL).split(' ').filter(token => !rel.has(token));
  if (missing.length) errors.push(`${route}: у ссылки ${href || '[data-provider-action]'} отсутствуют rel: ${missing.join(' ')}`);
}

function checkSubstitutions(value, route, errors) {
  const token = value?.match(/\{\s*[A-Z][A-Z0-9_]*\s*\}/)?.[0];
  if (token) errors.push(`${route}: незаполненная подстановка ${token}`);
}

function readFaq(details, route, errors) {
  const summary = details.childNodes.find(node => node.tagName === 'summary');
  if (!summary) return;
  const question = textContent(summary);
  const answer = normalize(details.childNodes.filter(node => node !== summary).map(rawText).join(' '));
  const q = question.toLowerCase().replace(/[.?!…]+$/, '').trim();
  const a = answer.toLowerCase().replace(/[.?!…]+$/, '').trim();
  if ((/^(?:тестовый )?вопрос(?:\s*№?\s*\d+)?$/.test(q) && /^(?:тестовый )?ответ(?:\s*№?\s*\d+)?$/.test(a))
    || (q === 'тест' && a === 'тест') || (q[0] === a[0] && /^(\d)\1{2,}$/.test(q) && /^(\d)\1{2,}$/.test(a))) {
    errors.push(`${route}: тестовая пара FAQ «${question}»`);
  }
  return { question, answer };
}

// Keep links from the entire document, even in templates that are activated
// later. Only the main reading order contributes to the heading outline.
export function verifyPageContent({ document, route, origin, errors }) {
  const html = document.childNodes.find(node => node.tagName === 'html');
  const head = html.childNodes.find(node => node.tagName === 'head').childNodes;
  const body = html.childNodes.find(node => node.tagName === 'body');
  const main = body.childNodes.find(node => node.tagName === 'main') ?? body;
  const headings = [], faq = [];
  const template = getAttribute(body, 'data-page-kind') || route;
  for (const node of head) {
    if (node.tagName === 'title') checkSubstitutions(textContent(node), route, errors);
    if (node.tagName === 'meta') checkSubstitutions(getAttribute(node, 'content'), route, errors);
  }
  function visit(node, inMain = false, inFaq = false) {
    const tag = node.tagName;
    if (tag === 'a' || tag === 'area') checkAnchor(node, route, origin, errors);
    if (node === main) inMain = true;
    if (excluded.has(tag)) inMain = false;
    if (inMain) {
      if (node.nodeName === '#text') checkSubstitutions(node.value, route, errors);
      if (tag && /^h[1-6]$/.test(tag)) {
        const level = Number(tag[1]), title = textContent(node);
        const prior = headings.at(-1)?.level ?? 0;
        if (!title) errors.push(`${route}: пустой H${level}`);
        if (level > prior + 1) errors.push(`${route}: пропущен уровень заголовка ${prior ? 'H' + prior : 'в начале страницы'} → H${level}`);
        headings.push({ level, title });
      }
      if (node.attrs?.length) {
        for (const attr of node.attrs) {
          if (['alt', 'title', 'aria-label', 'placeholder'].includes(attr.name)) checkSubstitutions(attr.value, route, errors);
          if (attr.name === 'data-block-type' && attr.value === 'faq') inFaq = true;
        }
      }
      if (tag === 'details' && (inFaq || /(?:^|\s)(?:home-faq-item|faq-question)(?:\s|$)/.test(getAttribute(node, 'class')))) {
        const pair = readFaq(node, route, errors);
        if (pair) faq.push(pair);
      }
    }
    for (const child of node.childNodes ?? []) visit(child, inMain, inFaq);
    if (node.content) visit(node.content);
  }
  visit(body);
  const titles = headings.filter(heading => heading.level === 1);
  if (titles.length !== 1 || !titles[0].title) errors.push(`${route}: нужен ровно один непустой H1`);
  return { head, summary: { route, template, headings, faq } };
}

function groupBy(items, key) {
  const groups = new Map();
  for (const item of items) {
    const value = key(item);
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(item);
  }
  return groups;
}

export function contentWarnings(pages) {
  const warnings = [];
  const warn = (message, group) => warnings.push({ message, routes: group.map(page => page.route) });
  for (const [title, group] of groupBy(pages, page => page.headings.find(item => item.level === 1)?.title.toLowerCase())) {
    if (title && group.length > 1) warn(`Повтор H1 «${title}»`, group);
  }
  for (const group of groupBy(pages, page => page.template).values()) {
    const counts = group.map(page => page.headings.length).sort((a, b) => a - b);
    const median = counts[Math.floor(counts.length / 2)];
    for (const page of group) {
      const count = page.headings.length;
      if (count > 100 || (group.length >= 3 && (count > median * 2 || count * 2 < median))) {
        warn(`Необычное число заголовков: ${count}, медиана шаблона ${median}`, [page]);
      }
    }
  }
  const faqGroups = new Map();
  for (const page of pages) {
    const values = [...page.headings.map(item => item.title), ...page.faq.flatMap(item => [item.question, item.answer])];
    if (values.some(value => /^\d+[.?!]?$/.test(value) || /(?:^|\D)(\d)\1{3,}(?:\D|$)/.test(value))) {
      warn('Возможные тестовые цифры в заголовке или FAQ', [page]);
    }
    for (const { question } of page.faq) {
      const key = question.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}]+/gu, ' ').trim();
      if (!key) continue;
      if (!faqGroups.has(key)) faqGroups.set(key, new Map());
      faqGroups.get(key).set(page.route, page);
    }
  }
  for (const [key, matches] of faqGroups) {
    const group = [...matches.values()];
    if (new Set(group.map(page => page.template)).size > 1) warn(`Похожий вопрос FAQ на страницах разных типов «${key}»`, group);
  }
  return warnings;
}
