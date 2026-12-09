import { homeHtml as html, renderImageSources } from './general-home-render.ts';
export const ADDRESS_ONLY_TITLE = 'Проверьте подключение Дом.ру по адресу';
export const ADDRESS_ONLY_INTRO = 'Укажите город, улицу и дом — проверим возможность подключения Дом.ру по вашему адресу.';
export function renderAddressOnlyHeading(title = ADDRESS_ONLY_TITLE, intro = ADDRESS_ONLY_INTRO) {
  return `<div class="address-only-heading"><h2>${html(title)}</h2><p>${html(intro)}</p></div>`;
}
export function renderAddressOnlyArt(asset: (path: string) => string) {
  const source = '/images/general-home/address-house.png';
  const sources = renderImageSources(source, 'auto, (max-width: 1100px) 200px, 320px', asset);
  return `<figure class="address-only-art"><img src="${html(asset(source))}"${sources} width="320" height="256" alt="" loading="lazy"><figcaption>Проверим<br>за пару секунд</figcaption></figure>`;
}
export function renderAddressOnlyPreview(asset: (path: string) => string, options: {matchRuntime?:boolean} = {}) {
  const form = options.matchRuntime
    ? `<div class="address-check-root home-entry"><div class="address-entry"><div class="address-form"><label for="official-preview-address">Адрес подключения</label><div class="address-field"><img class="address-icon" src="${html(asset('/images/figma/map-pin.svg'))}" width="20" height="20" alt=""><input id="official-preview-address" name="address" type="text" placeholder="Город, улица, дом" disabled></div><button type="button" class="button" disabled>Проверить адрес</button></div></div></div>`
    : `<div class="address-only-preview"><label for="account-preview-address">Адрес подключения</label><div><input id="account-preview-address" placeholder="Город, улица, дом" disabled><button type="button" class="home-action" disabled>Проверить адрес</button></div></div>`;
  return `<section class="home-block address-only" aria-label="Проверка подключения"><div class="address-only-copy">${renderAddressOnlyHeading()}${form}<p class="address-only-reassurance"><img src="${html(asset('/images/general-home/address-shield.svg'))}" width="24" height="24" alt="">Проверка бесплатная и ни к чему не обязывает.</p></div>${renderAddressOnlyArt(asset)}</section>`;
}
