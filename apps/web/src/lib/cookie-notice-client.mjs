export const COOKIE_NOTICE_DURATION = 30 * 24 * 60 * 60 * 1000;

export function cookieNoticeClosed(value, now, duration = COOKIE_NOTICE_DURATION) {
  if (!value || !/^\d+$/.test(value)) return false;
  const closedAt = Number(value);
  return Number.isSafeInteger(closedAt) && closedAt <= now && now - closedAt < duration;
}

export function initializeCookieNotice(document, window, isClosed = cookieNoticeClosed, duration = COOKIE_NOTICE_DURATION) {
  const notice = document.querySelector('[data-cookie-notice]');
  if (!notice) return;
  const key = 'cookie-notice:' + notice.dataset.cookieNotice;
  let closedInPage = false;
  function saved() {
    for (const store of ['localStorage', 'sessionStorage']) {
      try {
        const value = window[store].getItem(key);
        if (value) return value;
      } catch { /* This browser may block storage. */ }
    }
    return null;
  }
  function sync() { notice.hidden = closedInPage || isClosed(saved(), Date.now(), duration); }
  notice.querySelector('[data-close-cookie]')?.addEventListener('click', () => {
    closedInPage = true;
    for (const store of ['localStorage', 'sessionStorage']) {
      try {
        window[store].setItem(key, String(Date.now()));
        break;
      } catch { /* Keep the current page usable. */ }
    }
    sync();
  });
  window.addEventListener('pageshow', sync);
  window.addEventListener('storage', event => { if (event.key === key || event.key === null) sync(); });
  sync();
}

// The parser runs this beside the notice. Pass the module dependencies into the isolated script.
export const cookieNoticeScript = `(${initializeCookieNotice.toString()})(document,window,${cookieNoticeClosed.toString()},${COOKIE_NOTICE_DURATION});`;
