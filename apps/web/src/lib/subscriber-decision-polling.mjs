import { SUBSCRIBER_MODE_STORAGE_KEY, SUBSCRIBER_MODE_EVENT, subscriberModeExpiresAt } from './subscriber-mode.mjs';

const RECEIPTS_KEY = 'provider_pending_subscriber_decisions';
const FAST_PERIOD = 30_000;
const RECEIPT_TTL = 60 * 60_000;
const REQUEST_TIMEOUT = 5_000;
const instances = new WeakMap();

export function initializeSubscriberDecisionPolling(apiUrl, win = window, doc = document) {
  if (instances.has(win)) return instances.get(win);

  const pending = new Map();
  let active;
  let timer;
  let suspended = false;
  let unsaved = false;
  const paused = () => suspended || doc.hidden || win.navigator?.onLine === false;

  function persist() {
    try {
      if (pending.size) {
        const receipts = Array.from(pending.values(), ({ id, submissionKey, acceptedAt }) => ({ id, submissionKey, acceptedAt }));
        win.sessionStorage.setItem(RECEIPTS_KEY, JSON.stringify(receipts));
      } else win.sessionStorage.removeItem(RECEIPTS_KEY);
      unsaved = false;
    } catch { unsaved = true; }
  }

  function restore() {
    if (unsaved) return; // A cached document can still own receipts that exceeded the storage quota.
    let stored;
    try { stored = win.sessionStorage.getItem(RECEIPTS_KEY); } catch { return; }
    pending.clear();
    if (!stored) return;
    try {
      const now = Date.now();
      for (const { id, submissionKey, acceptedAt } of JSON.parse(stored)) {
        if (typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)
          && typeof submissionKey === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(submissionKey)
          && Number.isSafeInteger(acceptedAt) && acceptedAt <= now && acceptedAt + RECEIPT_TTL > now) {
          pending.set(id, { id, submissionKey, acceptedAt, nextAt: now });
        }
      }
    } catch { /* Discard malformed session data. */ }
    persist();
  }

  function schedule() {
    clearTimeout(timer);
    const now = Date.now();
    let wakeAt = Infinity, next;
    let expired = false;
    for (const item of pending.values()) {
      const expiresAt = item.acceptedAt + RECEIPT_TTL;
      if (expiresAt <= now) {
        pending.delete(item.id);
        expired = true;
        if (active?.item === item) active.controller.abort();
        continue;
      }
      wakeAt = Math.min(wakeAt, expiresAt);
      if (!next || item.nextAt < next.nextAt) next = item;
    }
    if (expired) persist();
    if (next && !active && !paused()) {
      if (next.nextAt <= now) { void poll(next); return; }
      wakeAt = Math.min(wakeAt, next.nextAt);
    }
    if (Number.isFinite(wakeAt)) timer = setTimeout(schedule, wakeAt - now);
  }

  async function poll(item) {
    const controller = new AbortController();
    active = { item, controller };
    item.nextAt = Infinity;
    schedule(); // Keep expiry active even while waiting for headers or the response body.
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
    // Release the scheduler even if an interrupted response body settles late.
    const interrupted = new Promise(resolve => {
      controller.signal.addEventListener('abort', () => resolve(null), { once: true });
    });
    async function readDecision() {
      const response = await fetch(apiUrl + '/leads/' + encodeURIComponent(item.id) + '/decision-status', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionKey: item.submissionKey }), signal: controller.signal,
      });
      return response.ok && !controller.signal.aborted ? response.json() : null;
    }
    try {
      const decision = await Promise.race([readDecision(), interrupted]);
      if (controller.signal.aborted || pending.get(item.id) !== item || Date.now() >= item.acceptedAt + RECEIPT_TTL) return;
      if (decision?.complete === true) {
        pending.delete(item.id);
        persist();
        if (decision.subscriberMode === true) activateSubscriberMode(win);
      }
    } catch { /* A temporary HTTP, network or body error can be retried until the receipt expires. */ }
    finally {
      clearTimeout(timeout);
      active = null;
      if (item.nextAt === Infinity) {
        const now = Date.now();
        item.nextAt = now + (now - item.acceptedAt < FAST_PERIOD ? 1000 : 60_000);
      }
      schedule();
    }
  }

  function refresh() {
    if (paused()) active?.controller.abort();
    else {
      for (const item of pending.values()) {
        if (active?.item !== item || active.controller.signal.aborted) item.nextAt = Date.now();
      }
    }
    schedule();
  }

  const watcher = {
    accepted(id, submissionKey, subscriberMode) {
      if (subscriberMode) {
        if (pending.delete(id)) {
          if (active?.item.id === id) active.controller.abort();
          persist();
          schedule();
        }
        activateSubscriberMode(win);
      } else if (!pending.has(id)) {
        const acceptedAt = Date.now();
        pending.set(id, { id, submissionKey, acceptedAt, nextAt: acceptedAt + 1000 });
        persist();
        schedule();
      }
    },
  };
  instances.set(win, watcher);
  doc.addEventListener('visibilitychange', refresh);
  win.addEventListener('online', refresh);
  win.addEventListener('offline', refresh);
  win.addEventListener('pagehide', () => { suspended = true; refresh(); });
  win.addEventListener('pageshow', (event) => {
    if (event.persisted) { suspended = false; restore(); refresh(); }
  });
  restore();
  schedule();
  return watcher;
}

function activateSubscriberMode(win) {
  try { win.localStorage.setItem(SUBSCRIBER_MODE_STORAGE_KEY, String(subscriberModeExpiresAt())); } catch { /* Optional storage. */ }
  win.dispatchEvent(new Event(SUBSCRIBER_MODE_EVENT));
}
