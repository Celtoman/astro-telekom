import { applyCityContext, selectCity, cityCatalogPath, cityServicePath, CITY_SERVICE_SLUGS } from './city-context.mjs';
import { createCitySearch } from './city-search.mjs';

function initializeNavigationMenu(menu) {
  const closeButtons = [...menu.querySelectorAll('[data-header-dialog-close]')];
  const body = menu.querySelector('.gh-menu-body');
  const information = menu.querySelector('details');
  const compactScreen = matchMedia('(max-width: 1100px)');
  const fullScreen = matchMedia('(max-width: 620px)');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let opener;
  let animation;
  let closing = false;
  let scrollPosition;
  const animationTarget = () => fullScreen.matches ? body : menu;
  const focusCloseButton = () => closeButtons.find(button => button.getClientRects().length)?.focus({ preventScroll: true });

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
    const next = animationTarget().animate([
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
    const { opacity, transform } = getComputedStyle(animationTarget());
    return { opacity, transform };
  }

  function open(trigger) {
    if (!compactScreen.matches || (menu.open && !closing)) return;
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
    focusCloseButton();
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
  compactScreen.addEventListener('change', () => { if (!compactScreen.matches) finishClose(false); });
  fullScreen.addEventListener('change', () => {
    if (!menu.open) return;
    if (closing) {
      finishClose(true);
      return;
    }
    animation?.cancel();
    animation = undefined;
    if (!menu.contains(document.activeElement) || closeButtons.includes(document.activeElement)) focusCloseButton();
  });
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
  let pickerOpener;

  const citySearch = picker && search ? createCitySearch({
    input: search, list: picker.querySelector('.city-options'), options: [...picker.querySelectorAll('[data-city-option]')], allowEmpty: true,
    onChange: ({ query, count }) => {
      picker.dataset.searching = String(!!query);
      picker.querySelector('[data-city-empty]').hidden = count > 0 || query.length === 0;
      picker.querySelector('[data-city-quick]').hidden = !!query;
      picker.querySelector('[data-city-all]').hidden = !!query && !count;
      picker.querySelector('[data-city-list-title]').textContent = query ? 'Результаты поиска' : 'Все города';
      picker.querySelector('[data-city-clear]').hidden = !query;
      picker.querySelector('[data-city-result-status]').textContent = query ? `Найдено городов: ${count}` : '';
    },
  }) : null;

  function openPicker(target) {
    pickerOpener = target;
    const anchor = target.dataset.cityChoiceAnchor || '';
    const service = target.dataset.cityChoiceService;
    const catalog = target.dataset.cityChoiceCatalog;
    const slug = target.dataset.cityChoicePath || (!anchor && !service && !catalog ? header.dataset.citySwitchPath : '');
    picker.querySelector('[data-city-choice-message]').textContent = anchor === 'address-check'
      ? 'Выберите город, затем проверьте адрес на его странице.'
      : 'Тарифы и проверка подключения доступны на странице выбранного города.';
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
      link.href = url.href;
    }
    picker.querySelector('[data-city-choice-message]').hidden = !anchor;
    search.value = '';
    citySearch.filter();
    picker.showModal();
    search.focus();
  }

  for (const control of picker?.querySelectorAll('[data-city-clear], [data-city-reset]') || []) {
    control.addEventListener('click', () => { search.value = ''; citySearch.filter(); search.focus(); });
  }
  search?.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); citySearch.submit(); } });
  picker?.addEventListener('keydown', event => citySearch.keydown(event));
  picker?.addEventListener('close', () => {
    citySearch.close();
    pickerOpener?.focus({ preventScroll: true });
    pickerOpener = undefined;
  });
  document.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    if (information?.open && !information.contains(event.target)) closeInformation();
    const target = event.target.closest('button, a');
    if (!target || event.defaultPrevented) return;
    if (target.hasAttribute('data-city-choice-trigger') && picker && citySearch) {
      event.preventDefault();
      if (!menuControls && menu?.open) {
        menu.close();
        openPicker(target);
        pickerOpener = header.querySelector('[data-menu-trigger]');
      } else {
        openPicker(target);
      }
    } else if (target.hasAttribute('data-city-choice-link')) {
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
        document.querySelector('#address-check input[name="address"]')?.focus();
      } else if (inMenu) {
        if (menuControls && target.protocol === 'tel:') menuControls.close();
        else if (menuControls) menuControls.closeImmediately();
        else menu.close();
      }
    }
  });
}
