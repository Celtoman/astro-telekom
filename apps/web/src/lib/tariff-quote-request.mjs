const QUOTE_TIMEOUT_MS = 20_000;

/** @param {string} url @param {object} selection @param {AbortSignal} lifecycleSignal */
export async function fetchTariffQuote(url, selection, lifecycleSignal) {
  if (lifecycleSignal.aborted) throw lifecycleSignal.reason;
  const controller = new AbortController();
  const cancel = () => controller.abort(lifecycleSignal.reason);
  lifecycleSignal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException('Tariff quote deadline exceeded', 'TimeoutError')), QUOTE_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(selection),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('Tariff quote request failed');
    const quote = await response.json();
    if (controller.signal.aborted) throw controller.signal.reason;
    if (!quote?.selection || typeof quote.fingerprint !== 'string' || !quote.fingerprint.trim()) {
      throw new Error('Invalid tariff quote');
    }
    return quote;
  } catch (error) {
    if (lifecycleSignal.aborted) throw lifecycleSignal.reason;
    throw new Error('Не удалось проверить стоимость тарифа. Заявка не отправлена. Повторите попытку.', { cause: error });
  } finally {
    clearTimeout(timer);
    lifecycleSignal.removeEventListener('abort', cancel);
  }
}
