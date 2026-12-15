import { cityContext, selectCity } from './city-context.mjs';
import { createCitySearch } from './city-search.mjs';
export function initializeHomeHero() {
  const root = document.querySelector('[data-general-home-hero]');
  if (!root || root.dataset.ready) return;
  root.dataset.ready = 'true';
  const form = root.querySelector('[data-hero-city-form]'), input = root.querySelector('[data-hero-city-input]');
  const results = root.querySelector('[data-hero-city-results]'), error = root.querySelector('[data-hero-city-error]');
  const clear = root.querySelector('[data-hero-city-clear]');
  const mobile = root.querySelector('[data-mobile-city-field] span');
  const placeholder = mobile.textContent;
  let selected = null;
  const list = results.querySelector('ul');
  const fit = () => {
    if (results.hidden) return;
    const available = window.innerHeight - results.getBoundingClientRect().top - 78;
    list.style.maxHeight = Math.max(48, Math.min(240, available)) + 'px';
  };
  window.addEventListener('resize', fit);
  window.addEventListener('scroll', fit, { passive: true });
  const hide = () => { results.hidden = true; search.close(); };
  const directory = (target, query = '') => {
    hide();
    target.dispatchEvent(new CustomEvent('open-city-directory', { bubbles: true, detail: { query } }));
  };
  const message = (text = '') => { error.textContent = text; error.hidden = !text; };
  const search = createCitySearch({ input, list, options: [...root.querySelectorAll('[data-hero-city-option]')], onChange: ({ query, count }) => {
    selected = null; mobile.textContent = placeholder; clear.hidden = !query; message(''); results.hidden = !query || !count;
    fit();
    root.dataset.state = !query ? 'Focus' : count ? 'Results' : 'NoResults';
    root.querySelector('[data-hero-city-count]').textContent = query && count ? `Найдено городов: ${count}` : '';
    if (query && !count) message(root.querySelector('[data-hero-empty-message]').textContent);
  } });
  const showSelected = city => { selected = city; input.value = city.name; mobile.textContent = city.name; results.hidden = true; search.close(); message(''); clear.hidden = false; root.dataset.state = 'Selected'; };
  input.disabled = false; form.querySelector('button[type="submit"]').disabled = false;
  clear.addEventListener('click', () => { input.value = ''; search.filter(); input.focus(); });
  root.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const all = event.target.closest('[data-search-directory]');
    if (all) { event.preventDefault(); directory(all, input.value); return; }
    const link = event.target instanceof Element ? event.target.closest('[data-hero-city-choice], [data-hero-city-option] a') : null;
    if (!link) return;
    const city = selectCity(link.dataset.cityId, 'hero'); if (city) showSelected(city);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (selected) { window.location.assign(selected.href); return; }
    if (!input.value.trim()) { directory(event.submitter || input); return; }
    search.submit();
  });
  form.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && !results.hidden) { event.preventDefault(); input.focus(); hide(); return; }
    if (event.target === input || event.target.closest('[data-hero-city-option]')) search.keydown(event);
  });
  const reopen = () => { if (!selected && input.value.trim() && results.hidden) search.filter(); };
  input.addEventListener('focus', reopen);
  input.addEventListener('click', reopen);
  form.addEventListener('focusout', event => { if (!form.contains(event.relatedTarget)) hide(); });
  document.addEventListener('pointerdown', event => { if (!form.contains(event.target) && !results.hidden) hide(); });
  const context = cityContext(); if (context.confirmed) showSelected(context.confirmed);
}
