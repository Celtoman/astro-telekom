import test from 'node:test';
import assert from 'node:assert/strict';
import { bindHouseField } from '../apps/web/src/lib/house-field.mjs';

class Control extends EventTarget {
  value = '';
  dataset = {};
  hidden = true;
  children = [];
  setAttribute(name, value) { this[name] = value; }
  hasAttribute(name) { return !!this[name]; }
  removeAttribute(name) { delete this[name]; }
  replaceChildren(...items) { this.children = items; }
  focus() { document.activeElement = this; }
  select() {}
  close() { this.open = false; this.fire('close'); }
  showModal() { this.open = true; }
  fire(type) { this.dispatchEvent(new Event(type)); }
}

function setup(t, kind, connectionPhone = '+7 (800) 555-72-44') {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const controls = new Map(), goals = [], jobs = [];
  function get(name) {
    if (!controls.has(name)) controls.set(name, new Control());
    return controls.get(name);
  }
  const box = get('field');
  box.querySelector = selector => get(selector.slice(12, -1));
  const form = {
    dataset: { connectionPhone },
    querySelector: s => s === '[type=submit]' ? get('submit') : box,
    elements: { phone: get('phone-input'), comment: get('comment') },
    closest: () => null, addEventListener() {},
  };
  form.elements.phone.value = '+79990000001';
  form.elements.comment.value = 'draft';
  globalThis.document = { querySelectorAll: () => [], querySelector: () => null, createElement: () => new Control() };
  globalThis.window = Object.assign(new EventTarget(), {
    matchMedia: () => Object.assign(new EventTarget(), { matches: kind === 'help' }),
    __siteMetrika: { events: ['address_input_started','address_check_started','address_check_completed'] },
    ym: (_, __, goal, params) => goals.push([goal, params.form, params.outcome]),
  });
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  t.mock.method(globalThis, 'fetch', path => new Promise((resolve, reject) => {
    jobs.push({path, reject, resolve: (value, status = 200) => resolve(Response.json(value, {status, headers: {'Retry-After':'2'}}))});
  }));
  const house = bindHouseField(form, {apiUrl:'', siteSlug:'test', kind});
  const flush = () => new Promise(resolve => setImmediate(resolve));
  return { get, goals, jobs, house, flush, tick: ms => t.mock.timers.tick(ms) };
}

for (const kind of ['callback','help']) test(kind + ' counts only validated current outcomes and retains draft through manual retry', async t => {
  const { get, goals, jobs, house, flush, tick } = setup(t, kind);
  const mobile = kind === 'help';
  if (mobile) get('input').fire('click');
  const field = get(mobile ? 'search' : 'input'), list = get(mobile ? 'mobile-list' : 'list');
  const note = get(mobile ? 'message' : 'hint');
  const spinner = get(mobile ? 'mobile-spinner' : 'spinner');
  const retry = get(mobile ? 'mobile-retry' : 'search-retry');
  const type = value => { field.value = value; field.fire('input'); };
  type('ab'); tick(500);
  assert.equal(note.textContent, '');
  assert.equal(jobs.length, 0);
  type('abc'); tick(399);
  assert.ok(spinner.hidden);
  tick(1);
  assert.equal(spinner.hidden, false);
  jobs.shift().resolve({},429); await flush();
  assert.ok(spinner.hidden && retry.disabled);
  tick(2000);
  assert.equal(jobs.length, 0);
  assert.equal(retry.disabled, false);
  retry.fire('click'); tick(250);
  jobs.shift().resolve({suggestions:[{value:'Test 1',data:{house:'1'}}]}); await flush();
  list.children[0].fire('click');
  const receipt = { checkId:'a', citySlug:'kazan', address:'Test 1', type:'business', outcome:'TARGET_AVAILABLE' };
  const again = get('retry');
  for (const bad of [{...receipt,type:'technical_error',retryable:true,code:'ADDRESS_CHECK_FAILED',message:'bad'}, {},receipt]) {
    jobs.shift().resolve(bad); await flush();
    assert.equal(get('field').dataset.state,'failure');
    assert.equal(get('phone').textContent,'8 (800) 555-72-44');
    assert.equal(get('phone').href,'tel:+78005557244');
    assert.equal(goals.filter(([id]) => id === 'address_check_completed').length,0);
    again.fire('click');
  }
  jobs.shift().resolve({...receipt, expiresAt:new Date(Date.now()+60000).toISOString(),addressProof:'a'.repeat(64)});
  await flush(); house.refresh();
  assert.equal(house.read()?.addressCheckId,'a');
  assert.deepEqual(goals, [['address_input_started',kind,undefined], ...Array(4).fill(['address_check_started',kind,undefined]), ['address_check_completed',kind,'TARGET_AVAILABLE']]);
  if (mobile) {
    get('input').fire('click');
    get('mobile-clear').fire('click');
    get('dismiss').fire('click');
    assert.equal(house.read()?.addressCheckId,'a');
  }
  get('clear').fire('click');
  assert.equal(house.read(), null);
  assert.equal(get('comment').value,'draft');
  assert.equal(get('phone-input').value,'+79990000001');
});

for (const kind of ['callback','help']) test(kind + ' rejects late, timed-out, rate-limited and invalid checks and measures both negative outcomes', async t => {
  const { get, goals, jobs, flush, tick } = setup(t, kind, '');
  const mobile = kind === 'help';
  async function choose() {
    if (mobile) get('input').fire('click');
    const field = get(mobile ? 'search' : 'input');
    field.value = 'Test 1'; field.fire('input'); tick(250);
    jobs.shift().resolve({suggestions:[{value:'Test 1',data:{house:'1'}}]}); await flush();
    get(mobile ? 'mobile-list' : 'list').children[0].fire('click');
    return jobs.shift();
  }
  const empty = {checkId:'b', citySlug:'kazan', address:'Test 1', type:'business', outcome:'NO_PROVIDERS'};
  const late = await choose();
  const active = await choose();
  late.resolve(empty); await flush();
  assert.equal(get('field').dataset.state,'checking');
  tick(5000);
  assert.equal(get('hint').textContent,'Проверка ещё идёт. Подождите, пожалуйста.');
  active.reject(new DOMException('timeout','TimeoutError')); await flush();
  assert.equal(get('title').textContent,'Повторите проверку.');
  assert.ok(get('phone').hidden);
  get('retry').fire('click');
  jobs.shift().resolve({},429); await flush();
  assert.ok(get('retry').disabled);
  tick(2000);
  assert.equal(jobs.length,0);
  get('retry').fire('click');
  jobs.shift().resolve({},422); await flush();
  assert.equal(get('hint').textContent,'Не удалось проверить этот дом. Выберите другой вариант из списка.');
  assert.ok(get('retry').hidden);
  (await choose()).resolve(empty); await flush();
  (await choose()).resolve({...empty, outcome:'ALTERNATIVES_AVAILABLE',
    actionUrl:'https://example.test/',providers:[{id:'17',name:'Other'}]});
  await flush();
  assert.deepEqual(goals.filter(([id])=>id==='address_check_completed').map(g=>g[2]),['NO_PROVIDERS','ALTERNATIVES_AVAILABLE']);
});

test('callback and help expose a measured alternative link and keyboard order for the failure actions', async () => {
  const { houseField } = await import('../apps/web/src/lib/house-field-markup.ts');
  for (const kind of ['callback','help']) {
    const markup = houseField(kind);
    assert.ok(markup.includes('data-house-alternatives data-provider-action'));
    assert.match(markup,/data-house-title[^]*data-house-phone[^]*data-house-retry[^]*data-house-other/);
  }
});
