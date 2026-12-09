import { formatRussianPhone, hasInvalidRussianMobilePrefix, normalizeRussianPhone } from './address-check-flow.mjs';

const countryCode = '+7';
const digitLimit = 10;
const digitsOnly = value => String(value ?? '').replace(/\D/g, '');

function nationalDigits(value) {
  const digits = digitsOnly(value);
  return value.trimStart().startsWith(countryCode) || /^[78]\d{10,}$/.test(digits)
    ? digits.slice(1) : digits;
}

function positionAfterDigits(value, count) {
  if (!value) return 0;
  let index = value.indexOf('(') + 1;
  while (count > 0 && index < value.length) {
    if (/\d/.test(value[index])) count--;
    index++;
  }
  return index;
}

function showPhoneError(input, error, attempted = false) {
  const value = input.value.trim();
  const message = hasInvalidRussianMobilePrefix(value) ? 'После +7 номер должен начинаться с 9'
    : attempted && !normalizeRussianPhone(value) ? 'Введите все 10 цифр после +7' : '';
  input.setAttribute('aria-invalid', String(Boolean(message)));
  if (message && error.textContent !== message) error.textContent = message;
  error.hidden = !message;
  if (message && input.closest?.('dialog[open]')) error.scrollIntoView({ block: 'nearest' });
}

export function bindContactPhone(input, error, onEdit) {
  const refresh = () => showPhoneError(input, error);
  const changed = () => {
    refresh();
    onEdit(normalizeRussianPhone(input.value));
  };

  function edit(type, text = '') {
    const value = input.value;
    if (input.selectionStart == null || input.selectionEnd == null) return false;
    if (value && !value.startsWith('+7 (')) return false;
    const digits = nationalDigits(value);
    const start = input.selectionStart;
    const end = input.selectionEnd;
    let left = Math.max(0, digitsOnly(value.slice(0, start)).length - 1);
    let right = Math.max(0, digitsOnly(value.slice(0, end)).length - 1);
    const deleting = type.startsWith('delete');

    if (deleting && left === right && start === end) {
      if (type === 'deleteContentBackward') left = Math.max(0, left - 1);
      else right = Math.min(digits.length, right + 1);
    }
    const fullNumber = !digits || (left === 0 && right === digits.length);
    if (!deleting && fullNumber && /^\s*\+(?!7)/.test(text)) return false;
    const rawDigits = digitsOnly(text);
    if (!deleting && !rawDigits) return true;
    const wholeContact = fullNumber && (type === 'insertFromPaste' || text.trimStart().startsWith('+') || rawDigits.length > digitLimit);
    const available = digitLimit - digits.length + right - left;
    const inserted = (wholeContact ? nationalDigits(text) : rawDigits).slice(0, available);
    const next = digits.slice(0, left) + inserted + digits.slice(right);
    input.value = next ? formatRussianPhone(countryCode + next) : '';
    const caret = positionAfterDigits(input.value, left + inserted.length);
    input.setSelectionRange(caret, caret);
    changed();
    return true;
  }

  input.addEventListener('beforeinput', event => {
    if (event.isComposing || !event.cancelable) return;
    if ((event.inputType === 'insertText' && event.data != null)
      || ['deleteContentBackward', 'deleteContentForward'].includes(event.inputType)) {
      if (edit(event.inputType, event.data ?? '')) event.preventDefault();
    }
  });
  input.addEventListener('paste', event => {
    const text = event.clipboardData?.getData('text/plain');
    if (text && edit('insertFromPaste', text)) event.preventDefault();
  });
  input.addEventListener('input', event => {
    if (event.isComposing) return;
    const value = input.value;
    const caret = input.selectionStart;
    const digits = nationalDigits(value).slice(0, digitLimit);
    const foreign = /^\s*\+(?!7)/.test(value);
    input.value = foreign ? formatRussianPhone(value) : digits ? formatRussianPhone(countryCode + digits) : '';
    if (!foreign && caret != null && value.startsWith('+7 (')) {
      const index = positionAfterDigits(input.value, Math.max(0, digitsOnly(value.slice(0, caret)).length - 1));
      input.setSelectionRange(index, index);
    }
    changed();
  });
  return refresh;
}

export function readLeadPhone(input, error, consent) {
  const normalized = normalizeRussianPhone(input.value);
  showPhoneError(input, error, true);
  if (!normalized) {
    input.focus();
    return null;
  }
  if (!consent.checked) {
    consent.focus();
    consent.reportValidity?.();
    return null;
  }
  return normalized;
}
