const { test } = require('node:test');
const assert = require('node:assert/strict');
const { analyzeLeadComment } = require('../apps/api/dist/lead-comment-analyzer.js');
const { routeLead } = require('../apps/api/dist/lead-routing-policy.js');

const now = new Date('2026-12-16T10:00:00Z');
const decide = (text, changes = {}) =>
  routeLead(
    {
      comment: analyzeLeadComment(text, 'callback_consultation'),
      history: 'first',
      house: 'available',
      phone: 'valid',
      contract: 'not_found',
      ...changes,
    },
    now,
  );

test('D01: refusal is final for this request, without a manual task or delivery', () => {
  for (const history of ['first', 'pending', 'same', 'changed', 'unconfirmed']) {
    const result = decide('Я передумал, отмените заявку', { history, phone: 'pending' });
    assert.equal(result.action, 'stop');
    assert.deepEqual(result.reasons, ['customer_refusal']);
    assert.deepEqual(result.commands, []);
  }
  assert.equal(decide('Не звоните до 18:00').action, 'deliver');
  assert.equal(decide('Не отменяйте заявку').action, 'review');
  assert.equal(decide('Не звоните, но хочу подключиться').action, 'review');
});

test('D01: review does not suppress checks or override final facts', () => {
  const comment = 'Как вернуть оборудование?';
  const nextAt = new Date(now.getTime() + 1);
  const waiting = decide(comment, { phone: 'pending', nextAt });
  assert.equal(waiting.action, 'wait');
  assert.equal(waiting.resumeAt, nextAt);
  assert.deepEqual(waiting.commands, []);
  assert.equal(decide(comment, { phone: 'pending', nextAt: now }).resumeAt, null);
  const blocked = decide(comment, { contract: 'active', history: 'changed' });
  assert.equal(blocked.action, 'stop');
  assert.ok(blocked.reasons.includes('active_contract'));
  assert.ok(blocked.reasons.includes('comment'));
  assert.deepEqual(blocked.commands, []);
  const joint = decide(comment, { history: 'changed' });
  assert.equal(joint.action, 'review');
  assert.deepEqual(joint.reasons, ['comment', 'changed']);
  assert.deepEqual(joint.commands, ['approve', 'finish']);
});

test('D01: history determines how a follow-up is handled', () => {
  for (const text of [
    'Когда со мной свяжутся?',
    'Жду звонка, мне так и не перезвонили',
    'Пропустил звонок, перезвоните ещё раз',
  ]) {
    assert.equal(decide(text).action, 'deliver');
    assert.equal(decide(text, { history: 'same' }).action, 'review');
    assert.equal(decide(text, { history: 'pending' }).action, 'wait');
  }
  for (const text of [null, 'Жду звонка', 'Спасибо!']) {
    assert.equal(decide(text, { history: 'same' }).action, 'stop');
    assert.equal(decide(text, { history: 'unconfirmed' }).action, 'review');
    assert.equal(decide(text, { history: 'closed' }).action, 'review');
  }
  assert.equal(decide('Не перезванивайте до 18:00', { history: 'changed' }).action, 'review');
});

test('D01: checks fail closed and profile exception cannot bypass an outage', () => {
  for (const field of ['house', 'phone', 'contract']) {
    for (const status of ['pending', 'failed', undefined]) {
      const result = decide('Хочу подключиться', { [field]: status });
      assert.ok(['review', 'wait'].includes(result.action));
      assert.ok(!result.commands.includes('approve') && !result.commands.includes('approve_exception'));
    }
  }
  for (const contract of ['regional_not_found', 'missing_profile']) {
    assert.deepEqual(decide(null, { contract }).commands, ['recheck_contract', 'approve_exception', 'finish']);
    assert.deepEqual(decide(null, { contract, phone: 'failed' }).commands, ['recheck_phone', 'finish']);
  }
  assert.equal(decide(null, { house: 'unavailable' }).action, 'stop');
  assert.equal(decide(null, { phone: 'invalid' }).action, 'stop');
  assert.equal(decide(null, { history: undefined }).action, 'wait');
  assert.equal(decide(null).action, 'deliver');
});
