const test = require('node:test');
const assert = require('node:assert/strict');
const {prepareRobots, validateRobotsFile, defaultRobotsRules} = require('../apps/api/dist/robots-policy.js');
const origin = 'https://partner.example.test';
const base = 'User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin/';
const map = 'Sitemap: ' + origin + '/sitemap.xml';
const check = text => prepareRobots(text, origin);
test('default, paste and byte validation', () => {
  const file = base + '\n' + map + '\n';
  assert.equal(check(defaultRobotsRules()).file, file);
  assert.deepEqual(validateRobotsFile(file, origin).errors, []);
  assert.deepEqual(check(base).warnings, []);
  assert.equal(check(file.replaceAll('\n', '\r\n')).text, base);
  assert.equal(check(file).file, file);
  assert.equal(check(file).sitemapRemoved, true);
  for (const bad of [base, file.trim(), file + map, file.replace('partner','other'), file.replaceAll('\n','\r\n')]) {
    assert.ok(validateRobotsFile(bad, origin).errors.length, bad);
  }
  assert.throws(() => prepareRobots(base, 'https://example.test/other'));
});
test('unfinished drafts, syntax and comments', () => {
  for (const bad of ['', '# hi', 'User-agent: ', 'Disallow: /abc','User-agent: *\nAllow: xyz',base+'\nDisallow /',base+'\nSitemap: https://other.test/x', base+'\n'+map+'\n'+map]) {
    assert.ok(check(bad).errors[0]?.line, bad);
  }
  const doc = '# Тест\n'+base+'\nClean-param: city\nDisallow:\nAllow: /новости/*$ # Пример';
  assert.equal(check(doc).text,doc);
  assert.deepEqual(check(doc).errors,[]);
  assert.equal(check(base+'\nUnknown: xyz').warnings[0].line,5);
});
test('independent groups, repeated agents and exceptions', () => {
  for(const name of ['*','Googlebot','YANDEX','YandexBot','GPTBot']) {
    for(const path of ['/','/*','/**$']) {
      const result = check('User-agent: '+name+'\nDisallow: '+path);
      assert.equal(result.errors.some(i => i.code==='FULL_BLOCK'),name!=='GPTBot');
    }
  }
  const doc = base+'\nUser-agent: Googlebot\nUser-agent: GPTBot\nDisallow: /';
  assert.equal(check(doc).errors[0].line,7);
  assert.deepEqual(check(doc+'\nUser-agent: googlebot\nAllow: /news/').errors,[]);
  assert.ok(check(base+'\nDisallow: /').errors.length);
  assert.ok(check(doc+'\nAllow: /news/\nDisallow: /news/').warnings.length);
  assert.equal(check('User-agent: *\nDisallow: /$').errors.length,0);
});
test('service warnings are non-blocking and point at the group', () => {
  const result=check(base+'\nUser-agent: Yandex\nAllow: /');
  assert.deepEqual(result.errors,[]);
  assert.deepEqual(result.warnings.map(x=>[x.line,x.path]),[[5,'/api/'],[5,'/admin/']]);
  assert.ok(check(base+'\nAllow: /admin/health').warnings.some(x=>x.path==='/admin/'));
  assert.ok(check('User-agent: *\nDisallow: /admin/$').warnings.some(x=>x.path==='/admin/'));
});
test('budget counts UTF-8 bytes including automatic directive', () => {
  const text = base + '\n# Я';
  const limit = text + 'x'.repeat(500000-check(text).bytes);
  assert.equal(check(limit).bytes,500000);
  assert.deepEqual(check(limit).errors,[]);
  assert.ok(check(limit+'я').errors.some(x=>x.code==='TOO_LARGE'));
});
