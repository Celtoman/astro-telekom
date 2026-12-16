export const checkFailed = 'Пожалуйста, повторите попытку через несколько минут.';
export const quoteChanged = 'Условия тарифа изменились. Проверьте стоимость и отправьте заявку ещё раз.';
export const quoteFailed = 'Не удалось рассчитать стоимость.';
export const sendFailed = 'Не удалось отправить заявку. Пожалуйста, попробуйте ещё раз.';
export const unconfirmed = 'Не удалось подтвердить отправку заявки. Пожалуйста, попробуйте ещё раз.';

export function submissionError(failure) {
  if (['TimeoutError', 'AbortError'].includes(failure?.name) || failure instanceof TypeError) return unconfirmed;
  return [quoteChanged, quoteFailed, unconfirmed].includes(failure?.message) ? failure.message : sendFailed;
}

export async function readReceipt(response) {
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    if (result?.code === 'ADDRESS_RECHECK_REQUIRED') throw Object.assign(new Error('Проверьте адрес ещё раз.'), { code: result.code });
    const message = Array.isArray(result?.message) ? result.message[0] : result?.message;
    if (message === 'Условия тарифа изменились. Повторите расчёт') throw new Error(quoteChanged);
    throw new Error(sendFailed);
  }
  if (typeof result?.id !== 'string' || !result.id.trim()) throw new Error(unconfirmed);
  return result;
}

export function retryMessage(seconds) {
  if (!(seconds > 0)) return 'Попробуйте ещё раз чуть позже.';
  const last = seconds % 10, teen = seconds % 100;
  const unit = teen >= 11 && teen <= 14 ? 'секунд' : last === 1 ? 'секунду' : last >= 2 && last <= 4 ? 'секунды' : 'секунд';
  return `Попробуйте ещё раз через ${seconds} ${unit}.`;
}
