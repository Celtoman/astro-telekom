import { createSubmissionKey, hasHouseNumber, readAddressCheckResponse } from './address-check-flow.mjs';

function confirmed(value, now) {
  const end = Date.parse(value?.expiresAt);
  if (!Number.isFinite(end) || end <= now || end > now + 3660000 || !/^[a-f0-9]{64}$/.test(value.addressProof)) return null;
  const check = readAddressCheckResponse(value);
  return check?.outcome === 'TARGET_AVAILABLE' ? { ...check, expiresAt: value.expiresAt, addressProof: value.addressProof } : null;
}

export function createHouseSession(storage, site, city) {
  const key = 'provider:address:v2:' + site;
  let cache;
  const readStored = () => {
    try { return storage ? JSON.parse(storage.getItem(key) || 'null') : cache; }
    catch { storage = null; return cache; }
  };
  const existing = readStored();
  const id = existing?.city === city && /^[a-f0-9-]{36}$/i.test(existing.id) ? existing.id : createSubmissionKey();
  function write(value) {
    cache = { city, id, result: value };
    try { storage?.setItem(key, JSON.stringify(cache)); } catch { storage = null; }
  }
  if (existing?.id !== id) write(null);
  return {
    id,
    read(now = Date.now()) {
      const current = readStored();
      if (current?.id !== id) return null;
      const result = confirmed(current.result, now);
      if (current.result && !result) write(null);
      return result;
    },
    save(value, requestedAt = Date.now()) {
      if (readStored()?.id !== id) return null;
      const now = Date.now();
      // Project the server's validity interval onto this device only once.
      // Starting at request time conservatively includes all network latency.
      if (value?.checkedAt !== undefined) {
        const duration = Date.parse(value.expiresAt) - Date.parse(value.checkedAt);
        value = Number.isFinite(duration) && duration > 0 && duration <= 3600000 &&
          Number.isFinite(requestedAt) && requestedAt <= now && requestedAt + duration > now
          ? { ...value, expiresAt: new Date(requestedAt + duration).toISOString() } : null;
      }
      const result = confirmed(value, now);
      write(result);
      return result;
    },
    clear() { if (readStored()?.id === id) write(null); },
  };
}

export function tabHouse(site, city) {
  let storage;
  try { storage = window.sessionStorage; } catch { /* One form can still finish. */ }
  return createHouseSession(storage, site, city || '');
}

export function createHouseCheck(session, request, show) {
  let active, timer;
  function cancel() {
    clearTimeout(timer);
    active?.abort();
    active = null;
  }
  async function choose(suggestion) {
    cancel();
    session.clear();
    if (!hasHouseNumber(suggestion)) return show({ state: 'street' });
    const controller = active = new AbortController();
    show({ state: 'checking' });
    timer = setTimeout(() => {
      if (active === controller) show({ state: 'slow' });
    }, 5000);
    try {
      const requestedAt = Date.now();
      const raw = await request(suggestion, controller.signal);
      if (controller !== active) return;
      const result = readAddressCheckResponse(raw);
      if (result?.outcome === 'TARGET_AVAILABLE') {
        const receipt = session.save(raw, requestedAt);
        if (receipt) return show({ state: 'available', result: receipt });
      }
      const state = result?.outcome === 'NO_PROVIDERS' ? 'empty'
        : result?.outcome === 'ALTERNATIVES_AVAILABLE' ? 'alternatives' : 'failure';
      show({ state, result });
    } catch (error) {
      if (controller !== active) return;
      if (error?.status === 422) show({ state: 'select', rejected: true });
      else if (error?.status === 429) show({ state: 'limited', retryAfter: error.retryAfter, until: error.until });
      else show({ state: 'failure' });
    } finally {
      if (controller === active) { clearTimeout(timer); active = null; }
    }
  }
  return { choose, cancel, reset() { cancel(); session.clear(); show({ state: 'idle' }); } };
}
