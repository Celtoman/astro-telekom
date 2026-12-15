import { applyCityContext, selectCity, cityCatalogPath, cityServicePath, CITY_SERVICE_SLUGS } from './city-context.mjs';
import { createCitySearch } from './city-search.mjs';

function initializeNavigationMenu(menu) {
  const closeButton = menu.querySelector('[data-header-dialog-close]');
  const body = menu.querySelector('.gh-menu-body');
  const information = menu.querySelector('details');
  const narrowScreen = matchMedia('(max-width: 620px)');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let opener;
  let animation;
  let closing = false;
  let scrollPosition;

  function reset() {
    animation?.cancel();
    animation = undefined;
    closing = false;
    menu.style.removeProperty('--gh-menu-page-gutter');
    opener?.setAttribute('aria-expanded', 'false');
  }

  function finishClose(restoreFocus) {
    if (!menu.open) return;
    menu.close();
    reset();
    if (!restoreFocus) return;
    if (scrollPosition && (scrollX !== scrollPosition.left || scrollY !== scrollPosition.top)) {
      window.scrollTo({ ...scrollPosition, behavior: 'instant' });
    }
    opener?.focus({ preventScroll: true });
  }

  function animate(open, from, after) {
    animation?.cancel();
    animation = undefined;
    if (reducedMotion.matches) {
      after();
      return;
    }
    const next = body.animate([
      from,
      { opacity: open ? 1 : 0, transform: open ? 'translateY(0)' : 'translateY(-12px)' },
    ], { duration: open ? 240 : 180, easing: open ? 'ease-out' : 'ease-in', fill: 'both' });
    animation = next;
    next.onfinish = () => {
      if (animation !== next) return;
      after();
      next.cancel();
      if (animation === next) animation = undefined;
    };
  }

  function currentAppearance() {
    const { opacity, transform } = getComputedStyle(body);
    return { opacity, transform };
  }

  function open(trigger) {
    if (!narrowScreen.matches || (menu.open && !closing)) return;
    opener = trigger;
    opener.setAttribute('aria-expanded', 'true');
    const from = menu.open ? currentAppearance() : { opacity: 0, transform: 'translateY(-12px)' };
    if (!menu.open) {
      scrollPosition = { left: scrollX, top: scrollY };
      // The modal hides the page scrollbar. Keep the header aligned with the
      // trigger on browsers that reserve space for a regular scrollbar.
      menu.style.setProperty('--gh-menu-page-gutter', `${innerWidth - document.documentElement.clientWidth}px`);
      information.open = false;
      menu.showModal();
      body.scrollTop = 0;
    }
    closing = false;
    closeButton.focus({ preventScroll: true });
    animate(true, from, () => {});
  }

  function close() {
    if (!menu.open || closing) return;
    closing = true;
    animate(false, currentAppearance(), () => finishClose(true));
  }

  menu.addEventListener('cancel', event => { event.preventDefault(); close(); });
  menu.addEventListener('close', () => { if (!menu.open) reset(); });
  menu.addEventListener('click', event => {
    if (event.target !== menu) return;
    const rect = menu.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY >= rect.bottom) close();
  });
  menu.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const focusable = [...menu.querySelectorAll('a[href], button:not([disabled]), summary')].filter(node => node.getClientRects().length);
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
  narrowScreen.addEventListener('change', event => { if (!event.matches) finishClose(false); });
  reducedMotion.addEventListener('change', () => {
    if (!reducedMotion.matches || !animation) return;
    if (closing) finishClose(true);
    else { animation.cancel(); animation = undefined; }
  });
  window.addEventListener('hashchange', () => finishClose(false));
  window.addEventListener('pagehide', () => finishClose(false));
  return { open, close, closeImmediately: () => finishClose(false) };
}

function initializeHeaderInformation(information) {
  if (!information) return;
  const summary = information.querySelector('summary');
  const links = information.querySelector('.gh-information-links');
  const desktop = matchMedia('(min-width: 1101px)');
  let hovering = false;
  let openedOnHover = false;
  let closeTimer;

  function close() {
    clearTimeout(closeTimer);
    openedOnHover = false;
    information.open = false;
  }

  function closeAfterPointerLeaves() {
    clearTimeout(closeTimer);
    if (!openedOnHover || hovering) return;
    closeTimer = setTimeout(() => {
      if (!hovering && !links.contains(document.activeElement)) close();
    }, 120);
  }

  information.addEventListener('pointerenter', event => {
    if (!desktop.matches || event.pointerType !== 'mouse') return;
    clearTimeout(closeTimer);
    hovering = true;
    if (information.open) return;
    openedOnHover = true;
    information.open = true;
  });
  information.addEventListener('pointerleave', event => {
    if (event.pointerType !== 'mouse') return;
    hovering = false;
    closeAfterPointerLeaves();
  });
  information.addEventListener('focusout', closeAfterPointerLeaves);
  summary.addEventListener('click', event => {
    if (hovering && openedOnHover && event.detail > 0) {
      event.preventDefault();
      return;
    }
    openedOnHover = false;
    clearTimeout(closeTimer);
  });
  information.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !information.open) return;
    event.preventDefault();
    close();
    summary.focus();
  });
  desktop.addEventListener('change', () => {
    hovering = false;
    close();
  });
  matchMedia('(max-width: 620px)').addEventListener('change', event => { if (event.matches) close(); });
  return close;
}

export function initializeSiteHeader() {
  const header = document.querySelector('[data-site-header]');
  if (!header || header.dataset.ready === 'true') return;
  header.dataset.ready = 'true';
  applyCityContext();
  const picker = document.querySelector('[data-city-picker]');
  const menu = document.querySelector('[data-header-menu]');
  const menuControls = menu?.querySelector('.gh-menu-body') ? initializeNavigationMenu(menu) : null;
  const information = header.querySelector('.gh-navigation details');
  const closeInformation = initializeHeaderInformation(information);
  const search = picker?.querySelector('[data-city-search]');
  const narrow = window.matchMedia('(max-width: 620px)');
  let pickerOpener;

  const citySearch = picker && search ? createCitySearch({
    input: search, list: picker.querySelector('.city-options'), options: [...picker.querySelectorAll('[data-city-option]')], allowEmpty: true,
    autoActivate: () => !narrow.matches, scrollArea: picker.querySelector('.city-picker-scroll'),
    onChange: ({ query, count }) => {
      picker.dataset.searching = String(!!query);
      picker.querySelector('[data-city-empty]').hidden = count > 0 || query.length === 0;
      picker.querySelector('[data-city-quick]').hidden = !!query;
      picker.querySelector('[data-city-all]').hidden = !!query && !count;
      picker.querySelector('[data-city-list-title]').hidden = !!query;
      picker.querySelector('[data-city-clear]').hidden = !query;
      picker.querySelector('[data-city-result-status]').textContent = query ? `Найдено городов: ${count}` : '';
    },
  }) : null;

  function openPicker(target, query = '') {
    pickerOpener = target;
    const anchor = target.dataset.cityChoiceAnchor || '';
    const service = target.dataset.cityChoiceService;
    const catalog = target.dataset.cityChoiceCatalog;
    const slug = target.closest('[data-general-home-hero]') ? '' : target.dataset.cityChoicePath || (!anchor && !service && !catalog ? header.dataset.citySwitchPath : '');
    for (const link of picker.querySelectorAll('[data-city-choice-link]')) {
      const citySlug = link.dataset.citySlug;
      const cityPath = link.dataset.cityHomeHref || `/${citySlug}`;
      const href = catalog ? cityCatalogPath(citySlug, catalog)
        : service && Object.hasOwn(CITY_SERVICE_SLUGS, service) ? cityServicePath(citySlug, service) : cityPath;
      const url = new URL(href, location.origin);
      if (slug && /^[a-z0-9-]+$/.test(slug)) url.pathname = `/${citySlug}/${slug}`;
      else if (anchor) url.hash = anchor;
      if (target.hasAttribute('data-callback-intent')) url.searchParams.set('callback', '1');
      else url.searchParams.delete('callback');
      link.dataset.metrikaCatalog = catalog === 'all' ? 'all' : '';
      link.href = url.href;
    }
    search.value = query;
    picker.showModal();
    citySearch.filter();
    if (!narrow.matches || target.hasAttribute('data-mobile-city-field')) search.focus({ preventScroll: true });
  }
  if (citySearch) {
    document.addEventListener('open-city-directory', event => {
      if (!picker.open && event.target instanceof HTMLElement) openPicker(event.target, event.detail?.query);
    });
    narrow.addEventListener('change', () => { if (picker.open) citySearch.filter(); });
  }

  for (const control of picker?.querySelectorAll('[data-city-clear], [data-city-reset]') || []) {
    control.addEventListener('click', () => { search.value = ''; citySearch.filter(); search.focus(); });
  }
  search?.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); citySearch.submit(); } });
  picker?.addEventListener('keydown', event => citySearch.keydown(event));
  picker?.addEventListener('close', () => {
    if (picker.open) return;
    citySearch.close();
    const fallback = pickerOpener?.closest('[data-general-home-hero]')?.querySelector(narrow.matches ? '[data-mobile-city-field]' : '[data-hero-city-input]');
    (pickerOpener?.getClientRects().length ? pickerOpener : fallback)?.focus({ preventScroll: true });
    pickerOpener = undefined;
  });
  document.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    if (information?.open && !information.contains(event.target)) closeInformation();
    const target = event.target.closest('button, a');
    if (!target || event.defaultPrevented) return;
    if (target.hasAttribute('data-city-choice-trigger') && picker && citySearch) {
      if (target.tagName === 'A' && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) return;
      event.preventDefault();
      if (!menuControls && menu?.open) {
        menu.close();
        openPicker(target);
        pickerOpener = header.querySelector('[data-menu-trigger]');
      } else {
        openPicker(target);
      }
    } else if (target.hasAttribute('data-city-choice-link')) {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      selectCity(target.dataset.cityId);
      if (menu?.open) {
        pickerOpener = undefined;
        picker.close();
        menuControls?.closeImmediately();
      }
    } else if (target.hasAttribute('data-menu-trigger') && menu) {
      if (menuControls) menuControls.open(target);
      else if (!menu.open) menu.showModal();
    } else if (target.hasAttribute('data-header-dialog-close')) {
      const dialog = target.closest('dialog');
      if (menuControls && dialog === menu) menuControls.close();
      else dialog?.close();
    } else if (target instanceof HTMLAnchorElement && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      if (information?.contains(target)) closeInformation();
      const inMenu = menu?.contains(target);
      if (target.hasAttribute('data-address-focus') && target.getAttribute('href') === '#address-check') {
        event.preventDefault();
        if (inMenu) menuControls?.closeImmediately();
        if (location.hash !== '#address-check') history.pushState(null, '', '#address-check');
        const address = document.getElementById('address-check');
        const field = address?.querySelector(narrow.matches ? '[data-address-open]' : 'input[name="address"]');
        (field || address?.querySelector('[data-city-choice-trigger]'))?.focus();
      } else if (inMenu) {
        if (menuControls && target.protocol === 'tel:') menuControls.close();
        else if (menuControls) menuControls.closeImmediately();
        else menu.close();
      }
    }
  });
}
