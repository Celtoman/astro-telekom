import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindContactPhone, readLeadPhone } from '../apps/web/src/lib/contact-phone.mjs';

function field() {
  const input = Object.assign(new EventTarget(), {
    value: '', selectionStart: 0, selectionEnd: 0,
    setSelectionRange(start, end = start) { this.selectionStart = start; this.selectionEnd = end; },
    setAttribute() {}, focus() {},
  });
  const error = { hidden: true };
  const consent = {checked: true};
  const refresh = bindContactPhone(input, error, () => {});
  function dispatch(type, data = '', cancelable = true) {
    const event = new Event(type === 'paste' ? type : 'beforeinput', { cancelable });
    Object.assign(event, { inputType: type, data, clipboardData: {getData: () => data} });
    if (!input.dispatchEvent(event)) return;
    let {selectionStart: a, selectionEnd: b} = input;
    if (a === b && type === 'deleteContentBackward') a = Math.max(0, a-1);
    if (a === b && type === 'deleteContentForward') b++;
    input.value = input.value.slice(0,a) + data + input.value.slice(b);
    input.setSelectionRange(a + data.length);
    input.dispatchEvent(Object.assign(new Event('input'), cancelable ? {inputType:type, data} : {}));
  }
  return {
    input, error, refresh, dispatch, type(s, cancelable = true) { for (const ch of s) dispatch('insertText',ch,cancelable); },
    paste(s) { dispatch('paste',s); },
    fill(s) { input.value = s; input.setSelectionRange(s.length); input.dispatchEvent(new Event('input')); },
    submit: () => readLeadPhone(input,error,consent),
  };
}
const valid = '79123456789';
for (const value of ['9123456789','89123456789','79123456789','+79123456789','+7 (912) 345-67-89','8 912 345 67 89']) {
  test('phone entry and replacement agree for '+value, () => {
    for (const method of ['type','noncancelable','paste','fill']) {
      const t=field();
      if (method === 'noncancelable') t.type(value,false);
      else t[method](value);
      assert.equal(t.submit(), valid, method);
      assert.equal(t.input.value, '+7 (912) 345-67-89');
    }
  });
}
test('whole numbers replace partial and complete entries, fragments replace only the selection', () => {
  for (const prefix of ['9','91','9999999999']) {
    const t=field(); t.type(prefix); t.paste('8 (912) 345-67-89');
    assert.equal(t.submit(), valid);
    t.paste('+ 7 923 456 78 90');
    assert.equal(t.submit(), '79234567890');
  }
  const t=field(); t.type('912');t.paste('3456789');assert.equal(t.submit(),valid);
  t.input.setSelectionRange(5,6);t.paste('0');assert.equal(t.submit(),'79023456789');
});
test('reject whole ambiguous input, keep but never submit the old number', () => {
  for (const invalid of ['+7912345678999','91234567890','9123456789 / 9234567890','+7912345678 доб. 3','тел. 9123456789','+1 9123456789','+89123456789','+998912345678','9123456789\n9234567890']) {
    for (const method of ['paste','fill']) {
      const t=field();t.type('9123456789');t[method](invalid);
      assert.equal(t.input.value,'+7 (912) 345-67-89');
      t.refresh();t.input.dispatchEvent(new Event('blur'));assert.equal(t.submit(),null,invalid);
      assert.match(t.error.textContent,/Вставьте один|российский/);
      t.type('1');assert.equal(t.submit(),null);
      t.paste('+79123456789');assert.equal(t.submit(),valid);
    }
  }
});
test('manual overflow, deletion, history and protected prefix', () => {
  for (const cancelable of [true,false]) {
    const t=field();t.type('9123456789');
    t.input.setSelectionRange(5);t.type('0',cancelable);assert.equal(t.submit(),valid);
    t.input.setSelectionRange(0);t.dispatch('deleteContentForward','',cancelable);assert.equal(t.submit(),valid);
    t.input.setSelectionRange(8);t.dispatch('deleteContentBackward','',cancelable);
    assert.equal(t.input.value,'+7 (913) 456-78-9');
    t.dispatch('historyUndo');assert.equal(t.submit(),valid);
    t.dispatch('historyRedo');assert.equal(t.submit(),null);
  }
});
test('blur, submit, and correction show distinct validation states', () => {
  const t=field(), blur=()=>t.input.dispatchEvent(new Event('blur'));
  blur();assert.equal(t.error.hidden,true);
  assert.equal(t.submit(),null);assert.equal(t.error.textContent,'Введите номер телефона полностью.');
  t.type('8');assert.equal(t.error.hidden,true);
  t.type('4');assert.equal(t.error.textContent,'После +7 введите 9.');
  t.dispatch('deleteContentBackward');t.type('91');blur();assert.equal(t.error.hidden,false);
  t.input.dispatchEvent(new Event('focus'));assert.equal(t.error.hidden,false);
  t.type('2');assert.equal(t.error.hidden,true);
  t.input.setSelectionRange(0,t.input.value.length);t.dispatch('deleteContentBackward');blur();assert.equal(t.error.hidden,true);
});

test('audit matrix: 39 examples × cancelable typing, IME without inputType, paste and autofill', () => {
  // A sequence of keypresses ignores non-digits and manual overflow. A single
  // clipboard or autofill value must be accepted in full or rejected as a unit.
  const cases = [
    ...['9123456789', '79123456789', '89123456789', '+79123456789', '+7 (912) 345-67-89',
      '8 (912) 345-67-89', '7 912 345 67 89', '8\u00a0912‑345‑67‑89', ' +7 (912) 345-67-89 ',
      '+ 7 912 345 67 89'].map(s => [s, valid, valid]),
    ['9000000000', '79000000000', '79000000000'], ['9999999999', '79999999999', '79999999999'],
    ...['+7','8','7','9','','0','912345678','8912345678','+7 (912) 345-67-8','8001234567',
      '84951234567','+1 912 345 6789','+8 912 345 6789','+7 700 123 4567',
      '+7 912 345-67-8О','+998912345678'].map(s => [s, null, null]),
    ...['91234567890', '+791234567890', '891234567890', '+7 912 345-67-89 доб. 321',
      '9123456789 / 9234567890', 'тел. +7 (912) 345-67-89', 'abc9123456789',
      '9О123456789'].map(s => [s, valid, null]),
    ['912345678 доб. 1','79123456781', null], ['+7912345678 доб. 3','79123456783', null],
    ['+7 999 123 45 67, 8 800 200 11 22', '79991234567', null],
  ];
  assert.equal(cases.length, 39);
  for (const [value, typed, pasted] of cases) {
    for (const mode of ['type', 'ime', 'paste', 'fill']) {
      const t = field();
      if (mode === 'ime') t.type(value, false);
      else t[mode](value);
      assert.equal(t.submit(), mode === 'type' || mode === 'ime' ? typed : pasted, mode + ' ' + value);
    }
  }
});

test('audit matrix: 26 edits across separators, selection, partial and full replacements', () => {
  const full = '+7 (912) 345-67-89';
  for (const cancelable of [true, false]) {
    for (const [at, type, text, expected] of [
      [8,'deleteContentBackward','', '+7 (913) 456-78-9'],
      [7,'deleteContentForward','', '+7 (912) 456-78-9'],
      [9,'deleteContentBackward','', '+7 (913) 456-78-9'],
      [13,'deleteContentBackward','', '+7 (912) 346-78-9'],
      [16,'deleteContentBackward','', '+7 (912) 345-68-9'],
      [5,'insertText','0',full], [0,'deleteContentForward','',full],
      [2,'deleteContentBackward','',full], [0,'insertText','9',full],
    ]) {
      const t = field();
      t.paste(full);
      t.input.setSelectionRange(at);
      t.dispatch(type, text, cancelable);
      assert.equal(t.input.value, expected);
      assert.equal(t.submit(), expected === full ? valid : null);
    }
  }
  for (const [initial, replacement, expected, start, end] of [
    ['9', '89123456789', valid], ['91','+79123456789',valid], ['912','3456789',valid],
    [full,'9234567890','79234567890'], [full,'89234567890','79234567890',0,18],
    [full,'89234567890','79234567890',4,18],
  ]) {
    const t = field();
    t.paste(initial);
    if (start !== undefined) t.input.setSelectionRange(start, end);
    t.paste(replacement);
    assert.equal(t.submit(), expected);
  }
  const t = field();
  t.paste(full);
  t.input.setSelectionRange(5,6);
  t.type('0');
  assert.equal(t.submit(), '79023456789');
  const short = field();
  short.paste('91');
  assert.equal(short.submit(), null);
  short.type('2');
  assert.equal(short.error.hidden, true);
});
