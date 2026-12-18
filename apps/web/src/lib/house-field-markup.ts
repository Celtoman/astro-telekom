import { PARTNER_REL } from './link-policy.mjs';

/** Both callback and inline help share exactly the same controls. No CMS HTML enters this template. */
export function houseField(id: 'callback' | 'help') {
  const name = id + '-house';
  return `<div class="flow-field house-field" data-house-field>
    <label for="${name}">Адрес подключения *</label>
    <div class="house-entry">
      <input id="${name}" type="text" placeholder="Город, улица, дом" autocomplete="off" required
        role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="${name}-list" aria-describedby="${name}-hint" data-house-input>
      <span class="house-spinner" aria-hidden="true" data-house-spinner hidden></span>
      <button type="button" class="house-clear" aria-label="Очистить адрес" data-house-clear hidden>×</button>
      <div class="house-options" id="${name}-list" role="listbox" aria-label="Адреса" data-house-list hidden></div>
    </div>
    <p id="${name}-hint" class="house-hint" data-house-hint role="status"></p>
    <button class="flow-text-action" type="button" data-house-search-retry hidden>Повторить</button>
    <a class="flow-text-action" data-house-search-phone hidden></a>
    <button class="flow-text-action" type="button" data-house-open hidden>Показать результат</button>
    <div class="house-answer" data-house-answer hidden>
      <strong data-house-title></strong>
      <ul data-house-providers hidden></ul>
      <a data-house-alternatives data-provider-action rel="${PARTNER_REL}" hidden>Посмотреть предложения</a>
      <a data-house-phone hidden></a>
      <button type="button" class="flow-text-action" data-house-retry hidden>Повторить проверку</button>
      <button type="button" class="flow-text-action" data-house-other>Проверить другой адрес</button>
    </div>
    <dialog class="public-dialog search-panel house-sheet" aria-labelledby="${name}-heading" data-house-sheet>
      <div class="flow-card">
        <div class="flow-header"><div class="dialog-title" id="${name}-heading">Адрес подключения</div>
          <button type="button" class="flow-close" data-house-dismiss aria-label="Закрыть поиск адреса"></button></div>
        <div class="house-entry">
          <input aria-label="Поиск адреса" type="text" placeholder="Город, улица, дом" autocomplete="off" data-house-search
            role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="${name}-mobile-list">
          <span class="house-spinner" aria-hidden="true" data-house-mobile-spinner hidden></span>
          <button type="button" class="house-clear" aria-label="Очистить адрес" data-house-mobile-clear hidden>×</button>
        </div>
        <div class="house-results">
          <p class="house-hint" role="status" data-house-message></p>
          <button class="flow-text-action" type="button" data-house-mobile-retry hidden>Повторить</button>
          <a class="flow-text-action" data-house-mobile-phone hidden></a>
          <div class="house-options" id="${name}-mobile-list" role="listbox" aria-label="Адреса" data-house-mobile-list hidden></div>
        </div>
      </div>
    </dialog>
  </div>`;
}
