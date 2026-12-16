const test = require('node:test');
const assert = require('node:assert/strict');
const { compareVariants, variantKey, selectGroup, windowStart } = require('../apps/api/dist/lead-group.service.js');
const { analyzeLeadComment } = require('../apps/api/dist/lead-comment-analyzer.js');

const hour = 3600000;
const t = new Date('2026-12-16T10:00:00Z');
const at = (h) => new Date(+t + hour * h);
const base = {
  siteId: 'site',
  phone: '79990000001',
  launchWindow: 'PRELAUNCH',
  houseKey: 'main-1-2',
  tariff: 'kazan/a',
  equipment: ['router/installment/12'],
  services: ['video', 'tv'],
};
const initial = { ...base, id: 'A', outcome: 'delivered', confirmedAt: t };
const incoming = (patch, prior = [initial], h = 1) => selectGroup({ ...base, ...patch }, prior, at(h));

test('D02: use acceptance time when known, otherwise confirmation. Repeats never renew an outcome', () => {
  const late = { ...initial, acceptedAt: at(0), confirmedAt: at(8) };
  assert.deepEqual(windowStart(late), t);
  assert.deepEqual(windowStart({ ...late, acceptedAt: null }), at(8));
  assert.equal(incoming({}, [late], 24 - 1 / 60).history, 'same');
  assert.equal(incoming({}, [late], 24).history, 'first');
  assert.equal(incoming({}, [{ ...late, acceptedAt: null }], 24).history, 'same');
  assert.equal(
    incoming({}, [late, { ...initial, id: 'B', outcome: 'duplicate', confirmedAt: at(23) }], 24 + 1 / 60).history,
    'first',
  );
  assert.equal(incoming({}, [{ ...late, outcome: 'pending', confirmedAt: null }], 96).history, 'pending');
});

test('D02: the key never joins phones, sites or sides of the launch boundary', () => {
  for (const patch of [{ phone: '79990000002' }, { siteId: 'another' }, { launchWindow: 'LIVE' }]) {
    assert.equal(incoming(patch).history, 'first');
  }
  assert.equal(incoming({ phone: '8 (999) 000-00-01' }).history, 'same');
  assert.equal(incoming({ houseKey: 'main-1-3' }).history, 'changed');
  assert.equal(incoming({ equipment: ['router/buy'] }).history, 'changed');
  assert.equal(incoming({ equipment: ['router/installment/24'] }).history, 'changed');
});

test('D02: compare each complete variant with one source and distinguish absence from a change', () => {
  const other = { ...initial, id: 'B', tariff: 'kazan/b', houseKey: 'other', confirmedAt: at(0.5) };
  assert.equal(incoming({}, [initial, other]).primaryId, 'A');
  assert.equal(incoming({ tariff: 'kazan/b' }, [initial, other]).history, 'changed');
  assert.equal(incoming({ tariff: null, services: [], equipment: [], page: 'another', utm: 'other' }).history, 'same');
  assert.deepEqual(compareVariants({ ...base, tariff: null }, initial).omitted, ['tariff']);
  assert.deepEqual(compareVariants({ ...base, services: ['tv', 'video'] }, initial).changed, []);
  assert.equal(variantKey(base), variantKey({ ...base, services: ['tv', 'video'] }));
  assert.notEqual(variantKey(base), variantKey({ ...base, services: ['tv', 'tv', 'video'] }));
});

test('D02: join an exact pending variant without suppressing a later A after A, B', () => {
  const b = { ...base, id: 'B', outcome: 'review', tariff: 'kazan/b' };
  const joined = incoming({ tariff: 'kazan/b' }, [initial, b]);
  assert.equal(joined.joinId, 'B');
  assert.equal(joined.primaryId, 'A');
  assert.equal(incoming({}, [initial, b]).history, 'same');
  assert.equal(incoming({ tariff: 'kazan/c' }, [initial, b]).joinId, null);
  assert.equal(incoming({ tariff: 'kazan/b' }, [{ ...initial, outcome: 'pending' }]).history, 'pending');
});

test('D02: preserve timing, negation, numeric differences and apply the formal exception only to whole phrases', () => {
  const comment = 'Позвоните после 18:00';
  const prev = { ...initial, comment };
  assert.equal(incoming({ comment: ' позвоните   после 18:00! ' }, [prev]).history, 'same');
  for (const changed of [
    'Не позвоните после 18:00',
    'Позвоните после 18:30',
    'Позвоните после 1800',
    'Позвоните после 18:00. Нужен ТВ',
  ]) {
    assert.equal(incoming({ comment: changed }, [prev]).history, 'changed');
  }
  for (const text of ['Жду звонка', 'Жду звонка, мне не перезвонили']) {
    const category = analyzeLeadComment(text, 'new_connection').category;
    assert.equal(
      incoming({ comment: text, commentCategory: category }).history,
      category === 'formal' ? 'same' : 'changed',
    );
  }
});

test('D02: unresolved, closed and blocked originals have different rules', () => {
  const prior = (outcome) => [{ ...initial, outcome, confirmedAt: null, endedAt: t }];
  assert.equal(incoming({}, prior('closed')).history, 'closed');
  assert.equal(incoming({}, prior('unconfirmed')).history, 'unconfirmed');
  assert.equal(incoming({}, prior('unconfirmed'), 24).history, 'first');
  assert.equal(incoming({ houseKey: 'other' }, prior('invalid_phone')).block, 'invalid_phone');
  assert.equal(incoming({ tariff: 'other' }, prior('active_contract')).block, 'active_contract');
  assert.equal(incoming({ houseKey: 'other' }, prior('active_contract')).block, null);
  assert.equal(incoming({}, prior('customer_refusal')).history, 'first');
});

test('D02: inherited strict blocks and unresolved reviews must not extend or bypass the original window', () => {
  const first = { ...base, id: 'a', outcome: 'active_contract', endedAt: t };
  const inherited = { ...first, id: 'b', outcome: 'inherited', endedAt: at(23) };
  assert.equal(incoming({}, [first, inherited], 24).history, 'first');
  assert.equal(
    incoming({ tariff: 'kazan/c' }, [initial, { ...base, id: 'b', outcome: 'review', tariff: 'kazan/b' }]).history,
    'pending',
  );
});

test('D02: unresolved review serializes new variants after closing or failing to confirm', () => {
  for (const outcome of ['closed', 'unconfirmed']) {
    const prior = { ...initial, outcome, endedAt: t };
    const b = { ...base, id: 'B', outcome: 'review', tariff: 'kazan/b' };
    assert.equal(incoming({ tariff: 'kazan/c' }, [prior, b]).history, 'pending');
    assert.equal(incoming({ tariff: 'kazan/b' }, [prior, b]).joinId, 'B');
  }
});
