import { trackGoal } from './metrika-events.mjs';

export const normalizeCityQuery = value => String(value || '').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('ru-RU').replaceAll('ё', 'е');
export const CITY_SERVICE_SLUGS = Object.freeze({ internet: 'domru-domashniy-internet', internet_tv: 'domru-domashniy-internet-televidenie', tv: 'cifrovoe-televidenie-domru' });
export function cityCatalogPath(citySlug, service) {
  const categories = { internet: 'INTERNET', internet_tv: 'INTERNET_TV', tv: 'ALL' };
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(citySlug) || (service !== 'all' && !Object.hasOwn(categories, service))) throw new Error('Некорректное городское назначение.');
  return service === 'all' ? `/${citySlug}` : `/${citySlug}?category=${categories[service]}`;
}
export function cityServicePath(citySlug, service) {
  if (!Object.hasOwn(CITY_SERVICE_SLUGS, service)) throw new Error('Некорректное городское назначение.');
  return `${cityCatalogPath(citySlug, service)}#tariffs`;
}
/** @template {{ name?: string }} T @param {T[]} cities @returns {T | null} */
export function publishedMoscow(cities) {
  const matches = cities.filter(city => city.name?.trim() === 'Москва');
  return matches.length === 1 ? matches[0] : null;
}
export function publishedCityChoices(document) {
  return [...new Map([...document.querySelectorAll('[data-city-choice-link][data-city-id]')].map(link => [link.dataset.cityId, { id: link.dataset.cityId, slug: link.dataset.citySlug || link.dataset.cityId, name: link.dataset.cityName, href: new URL(link.dataset.cityHomeHref || link.href, 'https://public.invalid').pathname }])).values()];
}
export function storedCity(cities, storage, key) {
  try { return cities.find(city => city.id === storage?.getItem(key)) || null; } catch { return null; }
}
export function cityContext() {
  const header = document.querySelector('[data-site-header]');
  const cities = publishedCityChoices(document), key = `provider:${header?.dataset.siteSlug || ''}:selected-city`;
  let storage; try { storage = window.sessionStorage; } catch { /* optional storage */ }
  const confirmed = cities.find(city => city.id === header?.dataset.selectedCity) || storedCity(cities, storage, key);
  const routeCity = cities.find(city => city.slug === header?.dataset.routeCity);
  const active = routeCity || confirmed || publishedMoscow(cities);
  return { cities, key, storage, confirmed, routeCity, active };
}
export function applyCityContext() {
  const context = cityContext(), header = document.querySelector('[data-site-header]'), active = context.active;
  if (!active || !header) return context;
  for (const badge of document.querySelectorAll('[data-picker-current]')) badge.hidden = false;
  for (const label of document.querySelectorAll('[data-current-city-label]')) if (label.textContent !== active.name) label.textContent = active.name;
  for (let element of document.querySelectorAll('[data-city-context-address]')) {
    if (element.tagName === 'BUTTON') {
      const link = document.createElement('a'); link.className = element.className; link.dataset.cityContextAddress = element.dataset.cityContextAddress;
      while (element.firstChild) link.appendChild(element.firstChild);
      element.replaceWith(link); element = link;
    }
    element.href = `/${active.slug}/${element.dataset.cityContextAddress}`;
  }
  const dialog = document.querySelector('[data-callback-dialog]'); if (dialog) dialog.dataset.citySlug = dialog.dataset.requireConfirmedCity === 'true' ? context.confirmed?.slug || '' : active.slug;
  if (!header.dataset.routeCity) for (let element of document.querySelectorAll('[data-city-context-anchor]:not([data-current-section])')) {
    if (element.tagName === 'BUTTON') {
      const link = document.createElement('a'); link.className = element.className; link.dataset.cityContextAnchor = element.dataset.cityContextAnchor;
      while (element.firstChild) link.appendChild(element.firstChild);
      element.replaceWith(link); element = link;
    }
    element.href = `${active.href}#${element.dataset.cityContextAnchor}`;
    element.removeAttribute('data-city-choice-trigger');
  }
  if (!header.dataset.routeCity) for (let element of document.querySelectorAll('[data-city-context-service], [data-city-context-catalog]')) {
    const key = element.dataset.cityContextCatalog ? 'cityContextCatalog' : 'cityContextService';
    const service = element.dataset[key];
    if (element.tagName === 'BUTTON') {
      const link = document.createElement('a'); link.className = element.className; link.dataset[key] = service;
      while (element.firstChild) link.appendChild(element.firstChild);
      element.replaceWith(link); element = link;
    }
    element.href = key === 'cityContextCatalog' ? cityCatalogPath(active.slug, service) : cityServicePath(active.slug, service);
    element.removeAttribute('data-city-choice-trigger');
  }
  for (const link of document.querySelectorAll('[data-city-choice-link]')) {
    const current = link.dataset.cityId === active.id; if (current) link.setAttribute('aria-current', 'location'); else link.removeAttribute('aria-current'); const mark = link.querySelector('[data-city-selected-mark]'); if (mark) mark.hidden = !current;
  }
  for (const link of document.querySelectorAll('[data-hero-city-choice], [data-hero-city-option] a')) {
    if (link.dataset.cityId === active.id && context.confirmed) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
  return context;
}
export function selectCity(id, placement = 'picker') {
  const context = cityContext(), city = context.cities.find(candidate => candidate.id === id);
  if (!city) return null;
  try { context.storage?.setItem(context.key, id); } catch { /* navigation still works */ }
  const header = document.querySelector('[data-site-header]'); if (header) header.dataset.selectedCity = id;
  trackGoal('city_selected', { city: city.slug, placement, selection: context.confirmed && context.confirmed.id !== city.id ? 'change' : 'confirm' });
  applyCityContext();
  if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('provider-city-change'));
  return city;
}
