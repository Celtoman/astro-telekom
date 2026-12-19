// Shared by the API, Astro generator, build verifier and static publisher.
export const ROBOTS_LIMIT = 500_000;
export type RobotsIssue = { line: number; code: string; message: string; path?: string };
type Rule = { line: number; allow: boolean; path: string };
type Group = { name: string; line: number; rules: Rule[] };
const simpleAgent = /^[A-Za-z0-9_-]+$/;
// Legacy names may include spaces and HTTP token punctuation. Keep '*' and '#' for robots.txt syntax.
const legacyAgent = /^(?=.*[A-Za-z0-9])[A-Za-z0-9!$%&'+.^_\x60|~ -]+$/;

export function defaultRobotsRules() {
  return 'User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin/';
}

function checkGroup(group: Group, errors: RobotsIssue[], warnings: RobotsIssue[]) {
  const { name, line, rules } = group;
  const key = name.toLowerCase();
  // Some crawlers interpret only the initial token of a legacy name.
  const firstToken = /^[a-z0-9_-]+/.exec(key)?.[0] ?? key;
  const ban = rules.find(r => !r.allow && ['/', '/*', '/*$', '*', '*$'].includes(r.path));
  const allows = rules.filter(r => r.allow && r.path);
  const denied = new Set(rules.filter(r => !r.allow).map(r => r.path));
  const exception = allows.some(r => r.path.startsWith('/') && !denied.has(r.path) && r.path !== '/');
  // Keep the existing stricter build invariant for the wildcard group.
  if (ban && (key === '*' || (!exception && ['googlebot','yandex','yandexbot'].includes(firstToken)))) {
    errors.push({ line: ban.line, code: 'FULL_BLOCK', message: key === '*'
      ? 'Группа User-agent: * закрывает весь сайт от индексации. Уточните путь.'
      : 'Для ' + name + ' закрыт весь сайт. Уточните путь.' });
  }
  if (allows.some(r => denied.has(r.path)) || (ban && allows.some(r => r.path.includes('*')))) {
    warnings.push({ line, code: 'REVIEW', message: 'В группе ' + name + ' пересекаются разрешения и запреты. Проверьте исключения вручную.' });
  }
  for (const path of ['/api/', '/admin/']) {
    const restricted = ban || rules.some(r => !r.allow && r.path && !r.path.endsWith('$') && path.startsWith(r.path.replace(/\*$/, '')));
    const opened = allows.find(r => {
      const prefix = r.path.split('*', 1)[0].replace(/\$$/, '');
      return prefix.startsWith(path) || (r.path.includes('*') && path.startsWith(prefix));
    });
    if (!restricted || opened) warnings.push({ code: 'SERVICE_PATH', path, line: opened?.line ?? line,
      message: 'Группа ' + name + ' может обходить ' + path + ' полностью или частично. Если это намеренно, правило можно оставить.' });
  }
}

export function prepareRobots(input: string, origin: string) {
  const url = new URL(origin);
  if (!['https:', 'http:'].includes(url.protocol) || url.origin !== origin) throw new Error('Invalid robots origin');
  const sitemap = origin + '/sitemap.xml';
  const errors: RobotsIssue[] = [];
  const warnings: RobotsIssue[] = [];
  const fail = (line: number, code: string, message: string) => errors.push({ line, code, message });
  const groups = new Map<string,Group>();
  const current = new Set<Group>();
  const lines = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const maps: number[] = [];
  let started = false, paths = 0, associations = 0, legacyAgentLine: number | undefined;
  for (const [i, raw] of lines.entries()) {
    const line = i + 1;
    const value = raw.split('#', 1)[0].trim();
    if (!value) continue;
    const colon = value.indexOf(':');
    if (colon < 1 || !/^[a-z][a-z0-9_-]*$/i.test(value.slice(0, colon).trim())) { fail(line, 'SYNTAX', 'После названия директивы поставьте двоеточие.'); continue; }
    const key = value.slice(0, colon).trim().toLowerCase();
    const arg = value.slice(colon + 1).trim();
    if (key === 'sitemap') {
      maps.push(i);
      if ((arg !== sitemap && arg !== `[${sitemap}](${sitemap})`) || maps.length > 1)
        fail(line,'SITEMAP','Уберите лишнюю строку Sitemap. Карта сайта добавляется автоматически.');
    } else if (key === 'user-agent') {
      if (started) current.clear();
      started = false;
      if (arg !== '*' && !simpleAgent.test(arg)) {
        if (!legacyAgent.test(arg)) { fail(line, 'AGENT', 'Укажите имя робота или символ *.'); continue; }
        legacyAgentLine ??= line;
      }
      const id = arg.toLowerCase();
      const group = groups.get(id) ?? { name: arg, line, rules: [] };
      groups.set(id, group);
      current.add(group);
    } else if (key === 'allow' || key === 'disallow') {
      started = true;
      if (!current.size) { fail(line,'GROUP','Сначала укажите User-agent.'); continue; }
      if (arg && (!/^[/*]/.test(arg) || /\s/.test(arg))) { fail(line,'PATH','Начните путь с / и закодируйте пробелы.'); continue; }
      const rule = { line, allow: key === 'allow', path: arg.replace(/\*+/g,'*') };
      paths++;
      // A long list of agents followed by many paths must not expand without bound.
      associations += current.size;
      if (associations > 250_000) { fail(line,'COMPLEXITY','Слишком много сочетаний роботов и путей. Разделите группы.'); break; }
      for (const group of current) group.rules.push(rule);
    } else if (key !== 'clean-param') {
      warnings.push({ line, code:'UNKNOWN', message:'Неизвестная директива. Проверьте написание.' });
    }
  }
  if (!paths && !errors.length) fail(1, 'EMPTY', 'Добавьте группу User-agent и хотя бы одно правило обхода.');
  if (legacyAgentLine !== undefined) warnings.push({ line: legacyAgentLine, code: 'LEGACY_AGENT',
    message: 'Имена с пробелами и знаками сохранены. Проверьте, как их распознают нужные роботы.' });
  for (const group of groups.values()) checkGroup(group, errors, warnings);
  if (paths && !groups.has('*')) checkGroup({name:'*',line:1,rules:[]}, errors, warnings);
  const sitemapRemoved = maps.length === 1 && !errors.some(e => e.code === 'SITEMAP');
  if (sitemapRemoved) {
    const index = maps[0];
    const comment = lines[index].indexOf('#');
    if (comment >= 0) lines[index] = lines[index].slice(comment);
    else lines.splice(index, 1);
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  const text = lines.join('\n');
  const file = (text ? text + '\n' : '') + 'Sitemap: ' + sitemap + '\n';
  const bytes = new TextEncoder().encode(file).length;
  if (bytes > ROBOTS_LIMIT) fail(1, 'TOO_LARGE','Файл вместе с Sitemap превышает 500 000 байт.');
  return { text, file, errors, warnings, bytes, sitemapRemoved };
}

export function validateRobotsFile(file: string, origin: string) {
  const result = prepareRobots(file, origin);
  if (file !== result.file) result.errors.push({ code:'FILE', line:1,
    message:'Нужна ровно одна завершающая директива Sitemap: ' + origin + '/sitemap.xml и перевод строки LF.' });
  return result;
}
