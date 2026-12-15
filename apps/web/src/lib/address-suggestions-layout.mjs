// Keep the input below any fixed header. A short list needs less room than five houses.
export function suggestionLayout({ above, below, remaining, height, firstOpen, moving }) {
  const preferred = Math.min(334, height);
  const minimum = Math.min(preferred, 2 * 64 + 14);
  const room = Math.max(0, Math.min(remaining, above));
  const scroll = firstOpen ? Math.max(0, Math.min(preferred - below, room)) : 0;
  const up = !moving && below + scroll < minimum && above > below;
  return { up, scroll: up ? 0 : scroll, maxHeight: Math.max(48, Math.min(334, up ? above : below)) };
}

export function bindSuggestionLayout(input, list) {
  let positioned = false;
  let moving = false;
  let stopTimer;
  const viewport = window.visualViewport;
  const stop = () => {
    moving = false;
    fit();
  };
  function fit() {
    if (list.hidden || !list.style || input.closest('dialog')) return;
    const top = viewport?.offsetTop ?? 0;
    const bottom = top + (viewport?.height ?? window.innerHeight);
    const field = input.getBoundingClientRect();
    const header = document.querySelector('[data-site-header]');
    const fixed = header && ['fixed', 'sticky'].includes(getComputedStyle(header).position);
    const layout = suggestionLayout({
      above: field.top - Math.max(top, fixed ? header.getBoundingClientRect().bottom : top) - 16,
      below: bottom - field.bottom - 16,
      remaining: document.documentElement.scrollHeight - window.innerHeight - window.scrollY,
      height: list.scrollHeight + 2, firstOpen: !positioned, moving,
    });
    positioned = true;
    list.toggleAttribute('data-above', layout.up);
    list.style.setProperty('--suggestions-height', layout.maxHeight + 'px');
    if (layout.scroll > 0) {
      moving = true;
      window.scrollBy({ top: layout.scroll, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    }
    if (moving) {
      clearTimeout(stopTimer);
      stopTimer = setTimeout(stop, 180);
    }
  }
  viewport?.addEventListener('resize', fit);
  viewport?.addEventListener('scroll', fit);
  window.addEventListener('resize', fit);
  window.addEventListener('scroll', fit, { passive: true });
  return { fit, reset() { positioned = false; moving = false; clearTimeout(stopTimer); } };
}
