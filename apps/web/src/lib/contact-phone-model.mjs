import { formatRussianPhone, normalizeRussianPhone } from './address-check-flow.mjs';

export const mask = '+7 (___) ___-__-__';
export const emptyPhone = { digits: '', prefix: '' };
const malformed = 'Вставьте один мобильный номер без добавочного.';
const foreign = 'Введите российский мобильный номер.';
const digitsOf = value => value.replace(/\D/g, '');
export const displayPhone = state => state.digits
  ? formatRussianPhone('+7' + state.digits)
  : state.prefix ? '+7 (' : '';

export function caretAt(value, count) {
  if (!value) return 0;
  let index = 4;
  while (count && index < value.length) {
    if (/\d/.test(value[index])) count--;
    index++;
  }
  return index;
}

function parseText(text) {
  const clean = text.trim();
  if (!/^\+?[0-9()\p{Zs}\t\u2010-\u2015-]+$/u.test(clean) || !/\d/.test(clean)) return { error: malformed };
  const raw = digitsOf(clean);
  if (clean.startsWith('+') && raw[0] !== '7') return { error: foreign };
  const prefix = clean.startsWith('+') || /^[78]/.test(raw);
  const digits = prefix ? raw.slice(1) : raw;
  if (digits.length > 10) return { error: malformed };
  return { digits, prefix: prefix ? '7' : '' };
}

// Work in national digit offsets, never in the punctuation of the rendered mask.
export function editPhone(state, { start, end, type, text = '' }) {
  const value = displayPhone(state);
  const offset = index => Math.max(0, digitsOf(value.slice(0, index)).length - 1);
  let left = offset(start), right = offset(end);
  const deleting = type.startsWith('delete');
  const replacing = type === 'replace';
  const bulk = replacing || type === 'insertFromPaste' || text.length > 1;
  const { digits } = state;
  const whole = replacing || !digits || (left === 0 && right === digits.length);
  if (deleting) {
    if (!digits && state.prefix) return { ...emptyPhone, cursor: 0 };
    if (start === end) {
      if (type === 'deleteContentBackward') left = Math.max(0, left - 1);
      else if (start >= 4) right = Math.min(digits.length, right + 1);
    }
    if (left === right) return null;
    const next = digits.slice(0, left) + digits.slice(right);
    return { digits: next, prefix: next ? state.prefix : '', cursor: left };
  }

  if (bulk) {
    if (replacing && text === '') return { ...emptyPhone, cursor: 0 };
    const contact = parseText(text);
    if (contact.error) return contact;
    if (whole || normalizeRussianPhone('+7' + contact.digits)) {
      return { ...contact, cursor: contact.digits.length };
    }
    if (text.trimStart().startsWith('+') || digitsOf(text).length >= 10) return {error: malformed};
    text = digitsOf(text);
  } else {
    if (whole && !state.prefix && text === '+') return { digits: '', prefix: '+', cursor: 0 };
    if (!/^\d$/.test(text)) return null;
    const prefix = digits && whole ? '' : state.prefix;
    if (whole && prefix === '+' && text !== '7') return { error: foreign };
    if (whole && prefix !== '7' && /^[78]$/.test(text)) return { digits: '', prefix: '7', cursor: 0 };
  }
  const next = digits.slice(0, left) + text + digits.slice(right);
  if (next.length > 10) return bulk ? {error: malformed} : null;
  return { digits: next, prefix: whole && digits ? '' : state.prefix, cursor: left + text.length };
}
