import { createHouseCheck, tabHouse } from './verified-house.mjs';
import { cityContext } from './city-context.mjs';
import { hasHouseNumber, normalizeRussianPhone } from './address-check-flow.mjs';
import { retryAfterSeconds, retryCountdown } from './public-form-messages.mjs';
import { trackGoal } from './metrika-events.mjs';

const messages = {
  idle: 'Укажите адрес до номера дома', required: 'Укажите адрес подключения.',
  street: 'Укажите номер дома', select: 'Выберите адрес с номером дома из списка.',
  checking: 'Проверяем подключение…', slow: 'Проверка ещё идёт. Подождите, пожалуйста.',
  available: 'Дом.ру доступен', alternatives: 'Дом.ру недоступен по этому адресу',
  empty: 'Дом.ру недоступен по этому адресу', failure: 'Не удалось проверить адрес',
};

export function bindHouseField(form, { apiUrl, siteSlug, kind, onChange = () => {} }) {
  const box = form.querySelector('[data-house-field]');
  if (!box) return null;
  const get = name => box.querySelector('[data-house-' + name + ']');
  const input = get('input'), clear = get('clear'), hint = get('hint');
  const sheet = get('sheet'), mobile = get('search'), message = get('message');
  const list = get('list'), mobileList = get('mobile-list');
  const phone = form.elements.phone, submit = form.querySelector('[type=submit]');
  const reveal = get('open'), answer = get('answer'), retry = get('retry'), contact = get('phone');
  const providers = get('providers'), offers = get('alternatives');
  const phoneLink = form.closest('.home-help')?.querySelector('.home-help-phone') || document.querySelector('[data-connection-phone][href^="tel:"]');
  const connection = form.dataset.connectionPhone || phoneLink?.textContent?.trim();
  const href = form.dataset.connectionPhone ? 'tel:' + connection.replace(/[^+0-9]/g, '') : phoneLink?.getAttribute('href');
  if (href?.startsWith('tel:')) {
    contact.href = href;
    contact.textContent = 'Отдел подключений · ' + (form.dataset.connectionPhone || phoneLink.querySelector('strong')?.textContent || href.slice(4));
  }
  let coverageUntil = 0, coverageKnown = false;
  let stopRetry, stopSearch, searchLimit = 0, searchKnown = false;
  const searchRetry = get('search-retry'), mobileRetry = get('mobile-retry');
  const searchPhone = get('search-phone'), mobilePhone = get('mobile-phone');
  for (const link of [searchPhone, mobilePhone]) {
    if (contact.hasAttribute('href')) { link.href = contact.href; link.textContent = contact.textContent; }
  }
  let state = 'idle', selected, current, session, checker, context, suggestionController, debounce;
  let activeIndex = -1, choices = [], editing = false;
  const mobileQuery = window.matchMedia('(max-width: 620px)');
  const isMobile = () => mobileQuery.matches;
  input.readOnly = isMobile();
  mobileQuery.addEventListener('change', () => { input.readOnly = isMobile(); if (sheet.open) sheet.close(); });
  const source = () => {
    const { routeCity, confirmed } = cityContext();
    return routeCity?.slug || confirmed?.slug || '';
  };
  const lookup = (path, body, signal, timeout) => fetch(apiUrl + path, {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    body: JSON.stringify({ siteSlug, citySlug: context || undefined, ...body, website: '' }),
  }).then(response => { if (!response.ok) throw Object.assign(new Error('address'), {
    status: response.status, retryAfter: retryAfterSeconds(response),
  }); return response.json(); });
  const checking = () => state === 'checking' || state === 'slow';
  const unavailable = () => ['empty','alternatives','failure','limited'].includes(state);
  const closeOptions = () => {
    clearTimeout(debounce);
    stopSearch?.();
    searchRetry.hidden = mobileRetry.hidden = searchPhone.hidden = mobilePhone.hidden = true;
    suggestionController?.abort();
    activeIndex = -1; choices = [];
    list.hidden = mobileList.hidden = true;
    for (const field of [input, mobile]) {
      field.setAttribute('aria-expanded', 'false');
      field.removeAttribute('aria-activedescendant');
    }
  };
  function render({ state: next, result, retryAfter }) {
    stopRetry?.();
    state = next;
    current = result;
    if (state === 'available') input.value = result.address;
    box.dataset.state = state;
    clear.hidden = !input.value;
    hint.textContent = messages[state] || '';
    if (state === 'select') selected = null;
    if (state === 'limited') {
      coverageUntil = Date.now() + (retryAfter ?? 5) * 1000;
      coverageKnown = retryAfter != null;
      stopRetry = retryCountdown(retry, hint, coverageUntil, coverageKnown);
    }
    input.setAttribute('aria-invalid', String(state === 'required' || state === 'select'));
    if (state === 'available' || unavailable()) input.scrollLeft = 0;
    submit.hidden = unavailable();
    submit.disabled = checking() || input.disabled;
    const editingOther = [phone, form.elements.comment].some(field => field?.value && document.activeElement === field);
    reveal.hidden = !unavailable() || !editingOther;
    answer.hidden = !unavailable() || !reveal.hidden;
    retry.hidden = !['failure', 'limited'].includes(state) || !selected;
    contact.hidden = state === 'alternatives' || !contact.hasAttribute('href');
    providers.hidden = offers.hidden = state !== 'alternatives';
    if (state === 'alternatives') {
      get('title').textContent = 'Другие провайдеры по вашему адресу';
      providers.replaceChildren(...result.providers.map(item => {
        const li = document.createElement('li'); li.textContent = item.name; return li;
      }));
      offers.href = result.actionUrl;
    } else get('title').textContent = state === 'empty'
      ? 'Провайдеры не найдены' : 'Повторите проверку или позвоните в отдел подключений.';
    onChange(current, state);
  }
  function refresh() {
    const next = source();
    if (context !== next) {
      checker?.cancel();
      closeOptions();
      context = next;
      selected = null; input.value = ''; editing = false;
      session = tabHouse(siteSlug, context);
      checker = createHouseCheck(session, async (suggestion, signal) => {
        const remaining = coverageUntil - Date.now();
        if (remaining > 0) throw Object.assign(new Error('limited'), {
          status: 429, retryAfter: coverageKnown ? Math.ceil(remaining / 1000) : null,
        });
        trackGoal('address_check_started', { form: kind });
        const raw = await lookup('/address-checks', { address: suggestion.value, suggestion,
          objectType: 'apartment', addressSession: session.id }, signal, 35000);
        if (!signal.aborted) trackGoal('address_check_completed', { form: kind, outcome: raw.outcome || 'technical_error' });
        return raw;
      }, render);
      render({ state: 'idle' });
    }
    const previous = session.read();
    if (previous && !checking() && previous.checkId !== current?.checkId) {
      editing = false;
      selected = null; render({ state:'available', result:previous });
    } else if (state === 'available' && !previous) expire();
  }
  function expire() {
    const last = input.value;
    checker.reset();
    if (selected) void checker.choose(selected);
    else { input.value = last; editing = true; render({ state:'select' }); if (!isMobile()) suggest(input); }
  }
  function reset() {
    closeOptions(); input.value = ''; selected = null; editing = false;
    checker.reset();
  }
  function choose(item, field) {
    closeOptions();
    if (!hasHouseNumber(item)) {
      field.value = item.value.trimEnd() + ', ';
      if (field === mobile) message.textContent = messages.street;
      else { checker.reset(); render({ state:'street' }); }
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
      return;
    }
    if (sheet.open) sheet.close();
    editing = false;
    selected = item; input.value = item.value;
    void checker.choose(item);
    if (!normalizeRussianPhone(phone.value) && document.activeElement !== form.elements.comment) phone.focus();
  }
  function suggest(field) {
    closeOptions();
    const sheetMode = field === mobile, results = sheetMode ? mobileList : list;
    const note = sheetMode ? message : hint;
    const query = field.value.trim();
    if (query.length < 3) { note.textContent = messages.idle; return; }
    function offerRetry() {
      const button = sheetMode ? mobileRetry : searchRetry;
      const link = sheetMode ? mobilePhone : searchPhone;
      button.hidden = false;
      link.hidden = !link.hasAttribute('href');
      if (searchLimit > Date.now()) stopSearch = retryCountdown(button, note, searchLimit, searchKnown);
    }
    if (searchLimit > Date.now()) { offerRetry(); return; }
    const controller = suggestionController = new AbortController();
    debounce = setTimeout(async () => {
      note.textContent = 'Ищем адрес…';
      try {
        const data = await lookup('/address-suggestions', { query, addressSession: session.id }, controller.signal, 10000);
        if (controller.signal.aborted) return;
        choices = data.suggestions.filter(item => typeof item?.value === 'string').slice(0, 8);
        results.replaceChildren(...choices.map((item, index) => {
          const option = document.createElement('button');
          option.id = results.id + '-' + index;
          option.type = 'button'; option.tabIndex = -1;
          option.setAttribute('role','option'); option.textContent = item.value;
          option.addEventListener('mousedown', event => event.preventDefault());
          option.addEventListener('click', () => choose(item, field));
          return option;
        }));
        results.hidden = !choices.length;
        field.setAttribute('aria-expanded', String(!!choices.length));
        note.textContent = choices.length ? 'Выберите адрес из списка' : 'Адрес не найден. Уточните город, улицу и дом.';
      } catch (error) {
        if (controller.signal.aborted) return;
        note.textContent = 'Не удалось найти адрес. Повторите поиск.';
        if (error?.status === 429) {
          searchKnown = error.retryAfter != null;
          searchLimit = Date.now() + (error.retryAfter ?? 5) * 1000;
        }
        offerRetry();
      }
    }, 250);
  }
  function edit() {
    if (input.disabled) return;
    if (!isMobile()) { input.focus(); input.select(); return; }
    if (sheet.open) return;
    closeOptions();
    mobile.value = input.value; message.textContent = messages.idle;
    sheet.showModal(); mobile.focus(); mobile.select();
    if (mobile.value) suggest(mobile);
  }
  for (const field of [input, mobile]) {
    field.addEventListener('input', () => {
      if (field === input) {
        editing = true; selected = null; checker.reset();
        clear.hidden = !input.value;
      }
      suggest(field);
    });
    field.addEventListener('keydown', event => {
      if (field === input && isMobile() && event.key === 'Enter') { event.preventDefault(); edit(); return; }
      if (event.key === 'Escape' && choices.length) {
        event.preventDefault(); event.stopPropagation(); closeOptions(); return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        if (choices[activeIndex]) choose(choices[activeIndex], field);
        return;
      }
      if (!choices.length || !['ArrowUp','ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      activeIndex = (activeIndex + (event.key === 'ArrowDown' ? 1 : activeIndex < 0 ? 0 : -1) + choices.length) % choices.length;
      const options = (field === input ? list : mobileList).children;
      for (let i = 0; i < options.length; i++) options[i].setAttribute('aria-selected', String(i === activeIndex));
      field.setAttribute('aria-activedescendant', options[activeIndex].id);
      options[activeIndex].scrollIntoView({block:'nearest'});
    });
  }
  input.addEventListener('click', () => { if (isMobile()) edit(); else if (editing) suggest(input); });
  input.addEventListener('pointerdown', event => { if (isMobile()) event.preventDefault(); });
  input.addEventListener('focus', () => { if (!editing && !isMobile()) refresh(); });
  box.addEventListener('focusout', event => { if (!box.contains(event.relatedTarget)) closeOptions(); });
  get('dismiss').addEventListener('click', () => sheet.close());
  sheet.addEventListener('close', closeOptions);
  clear.addEventListener('click', () => { reset(); edit(); });
  get('other').addEventListener('click', () => { reset(); edit(); });
  searchRetry.addEventListener('click', () => { input.focus(); suggest(input); });
  mobileRetry.addEventListener('click', () => { mobile.focus(); suggest(mobile); });
  retry.addEventListener('click', () => { if (!retry.disabled && selected) void checker.choose(selected); });
  reveal.addEventListener('click', () => {
    reveal.hidden = true; answer.hidden = false; answer.scrollIntoView({block:'nearest'});
  });
  form.addEventListener('focusout', event => {
    if (!reveal.hidden && event.relatedTarget !== reveal && event.target?.value) {
      reveal.hidden = true; answer.hidden = false;
    }
  });
  window.addEventListener('provider-city-change', refresh);
  window.addEventListener('pageshow', refresh);
  refresh();
  return {
    refresh,
    close() { closeOptions(); if (sheet.open) sheet.close(); },
    lock(value) { input.disabled = clear.disabled = value; submit.disabled = value || checking(); },
    expire,
    read() {
      if (source() !== context) refresh();
      if (state === 'available' && current?.checkId !== session.read()?.checkId) { refresh(); return null; }
      if (state !== 'available') {
        if (!unavailable() && !checking()) {
          render({ state: input.value.trim() ? 'select' : 'required' });
          input.focus();
          if (isMobile()) edit();
        }
        return null;
      }
      return { addressCheckId: current.checkId, addressSession: session.id,
        addressProof: current.addressProof, citySlug: current.citySlug };
    },
  };
}
