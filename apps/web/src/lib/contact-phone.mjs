import { normalizeRussianPhone } from './address-check-flow.mjs';
import { mask, emptyPhone, displayPhone, caretAt, editPhone } from './contact-phone-model.mjs';

const phones = new WeakMap();

// The remaining underscores are decorative. They never enter copied text or a request.
function attachMask(input, clear, leave) {
  if (!input.parentElement) return;
  const wrap = document.createElement('div');
  wrap.className = 'phone-control';
  const suffix = document.createElement('span');
  suffix.className = 'phone-mask';
  suffix.setAttribute('aria-hidden', 'true');
  const filled = document.createElement('span');
  const tail = document.createTextNode('');
  suffix.append(filled, tail);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'phone-clear';
  button.setAttribute('aria-label', 'Очистить телефон');
  button.addEventListener('pointerdown', event => event.preventDefault());
  button.addEventListener('click', () => {
    input.focus({ preventScroll: true });
    clear();
  });
  button.addEventListener('blur', leave);
  input.before(wrap);
  wrap.append(input, suffix, button);
  input.placeholder = mask;
  return () => {
    filled.textContent = input.value;
    tail.data = mask.slice(input.value.length);
    button.hidden = !input.value || input.disabled;
  };
}

function showError(input, error, message) {
  input.setAttribute('aria-invalid', String(Boolean(message)));
  if (message && error.textContent !== message) error.textContent = message;
  error.hidden = !message;
  if (message && input.type !== 'checkbox' && input.closest?.('dialog[open]')) error.scrollIntoView?.({block:'nearest'});
}

export function bindContactPhone(input, error, onEdit) {
  let state = emptyPhone, rejected = '', pending, composing = false;
  const history = [], redo = [];
  const draw = attachMask(input, () => {
    change({ ...emptyPhone, cursor: 0 });
  }, leave);
  const validate = (checkLength = false) => {
    const normalized = normalizeRussianPhone(input.value);
    const message = rejected || (state.digits && state.digits[0] !== '9' ? 'После +7 введите 9.'
      : checkLength && !normalized ? 'Введите номер телефона полностью.' : '');
    showError(input, error, message);
    return message ? null : normalized;
  };
  function render(cursor) {
    input.value = displayPhone(state);
    draw?.();
    if (cursor != null && input.setSelectionRange) {
      const index = caretAt(input.value, cursor);
      input.setSelectionRange(index, index);
    }
  }
  function change(next, remember = true) {
    if (!next || next.error) {
      render();
      if (next?.error) { rejected = next.error; validate(); }
      return;
    }
    if (remember) {
      history.push(state);
      if (history.length > 50) history.shift();
      redo.length = 0;
    }
    state = next;
    rejected = '';
    render(next.cursor);
    onEdit(validate());
  }
  function step(back) {
    const stack = back ? history : redo;
    if (!stack.length) return render();
    (back ? redo : history).push(state);
    change(stack.pop(), false);
  }
  function apply(action) {
    if (action.type === 'historyUndo' || action.type === 'historyRedo') {
      step(action.type === 'historyUndo');
      return;
    }
    const next = editPhone(state, action);
    change(next);
    if (!next || next.error) input.setSelectionRange?.(action.start, action.end);
  }
  function replace() {
    apply({type:'replace', text:input.value, start:0, end:displayPhone(state).length});
  }
  function refresh() {
    if (input.value !== displayPhone(state)) replace();
    else { draw?.(); validate(); }
  }
  refresh.reset = () => {
    state = emptyPhone;
    rejected = '';
    pending = undefined;
    history.length = redo.length = 0;
    render();
    validate();
  };
  phones.set(input, () => {
    if (input.value !== displayPhone(state)) replace();
    return validate(true);
  });

  const selection = () => ({start:input.selectionStart ?? 0, end:input.selectionEnd ?? 0});
  input.addEventListener('keydown', event => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    event.preventDefault();
    step(key === 'z' && !event.shiftKey);
  });
  input.addEventListener('paste', event => {
    if (!event.clipboardData || !event.cancelable) return;
    event.preventDefault();
    pending = undefined;
    apply({...selection(), type:'insertFromPaste', text:event.clipboardData.getData('text/plain')});
  });
  input.addEventListener('beforeinput', event => {
    pending = undefined;
    if (event.isComposing || composing) return;
    const type = event.inputType;
    if (!['insertText','deleteContentBackward','deleteContentForward','historyUndo','historyRedo'].includes(type)) return;
    const action = {...selection(), type, text:event.data ?? ''};
    if (!event.cancelable || (type === 'insertText' && event.data == null)) {
      pending = action;
      return;
    }
    event.preventDefault();
    apply(action);
  });
  input.addEventListener('compositionstart', () => { composing = true; pending = undefined; });
  input.addEventListener('compositionend', () => {
    composing = false;
    if (input.value !== displayPhone(state)) replace();
  });
  input.addEventListener('input', event => {
    if (event.isComposing || composing) return;
    const action = pending;
    pending = undefined;
    if (action && (!event.inputType || action.type === event.inputType)) {
      if (action.type === 'insertText' && !action.text) {
        const length = input.value.length - displayPhone(state).length + action.end - action.start;
        action.text = input.value.slice(action.start, action.start + Math.max(0, length));
      }
      apply(action);
    } else if (input.value !== displayPhone(state)) replace();
  });
  function leave(event) {
    if (event.relatedTarget && input.parentElement?.contains(event.relatedTarget)) return;
    if (input.value !== displayPhone(state)) replace();
    if (input.value || rejected) validate(true);
  }
  input.addEventListener('blur', leave);
  if (input.value) replace();
  else draw?.();
  return refresh;
}

export function bindConsent(consent) {
  const hint = consent?.form?.querySelector('[data-consent-hint]');
  if (!hint) return;
  const clear = () => showError(consent, hint, '');
  consent.addEventListener('change', clear);
  consent.form.addEventListener('reset', clear);
  return clear;
}

export function readLeadPhone(input, error, consent) {
  const normalized = phones.get(input)?.();
  if (!normalized) {
    input.focus();
    return null;
  }
  if (!consent.checked) {
    const hint = consent.form?.querySelector('[data-consent-hint]');
    if (hint) showError(consent, hint, 'Пожалуйста, подтвердите согласие.');
    consent.focus({ preventScroll: true });
    consent.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    return null;
  }
  return normalized;
}
