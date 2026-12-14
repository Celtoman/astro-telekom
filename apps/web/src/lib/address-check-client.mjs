import { fetchTariffQuote } from './tariff-quote-request.mjs';
import { publicLinkRel } from './link-policy.mjs';
import { formEpisode, trackGoal } from './metrika-events.mjs';
import { bindContactPhone, readLeadPhone } from './contact-phone.mjs';
import {
  createSubmissionKey,
  createLatestRequestGate,
  hasHouseNumber,
  readAddressCheckResponse,
} from './address-check-flow.mjs';
import { initializeSubscriberDecisionPolling } from './subscriber-decision-polling.mjs';
import { sessionForLead } from './session-attribution.mjs';

const SUGGESTION_DEBOUNCE_MS = 250;
const SUGGESTION_CACHE_LIMIT = 20;
const CHECK_WAIT_HINT_DELAY_MS = 5000;

function parseSummary(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const name = typeof parsed.name === 'string' ? parsed.name.trim() : '';
    if (!name) return null;
    return {
      slug: typeof parsed.slug === 'string' ? parsed.slug.trim() : '',
      name,
      price: typeof parsed.price === 'string' ? parsed.price.trim() : '',
      serviceType: typeof parsed.serviceType === 'string' ? parsed.serviceType.trim() : 'INTERNET',
      components: Array.isArray(parsed.components)
        ? parsed.components.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim())
        : [],
    };
  } catch {
    return null;
  }
}

function retryAfterSeconds(response) {
  const value = response.headers.get('retry-after');
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value);
  const retryAt = Date.parse(value);
  return Number.isFinite(retryAt) ? Math.max(1, Math.ceil((retryAt - Date.now()) / 1000)) : null;
}

function suggestionErrorMessage(response) {
  if (response.status === 429) {
    const seconds = retryAfterSeconds(response);
    return seconds
      ? `Слишком много запросов. Повторите через ${seconds} сек.`
      : 'Слишком много запросов. Подождите немного и продолжите ввод.';
  }
  if (response.status === 400) return 'Уточните город, улицу и дом.';
  return 'Подсказки адреса временно недоступны. Введите адрес немного позже.';
}

function initializeRoot(root) {
  if (root.dataset.addressCheckReady === 'true') return;
  root.dataset.addressCheckReady = 'true';
  const form = root.querySelector('[data-address-form]');
  const entryDialog = root.querySelector('[data-address-entry-dialog]');
  const resultDialog = root.querySelector('[data-address-result-dialog]');
  const addressInput = form?.querySelector('input[name="address"]');
  const submitButton = form?.querySelector('[data-submit]');
  const suggestionList = form?.querySelector('[data-address-suggestions]');
  const addressHint = form?.querySelector('[data-address-hint]');
  const hintRegion = addressHint?.parentElement ?? addressHint;
  const formResult = form?.querySelector('[data-form-result]');
  const resultHeading = resultDialog?.querySelector('[data-result-heading]');
  if (!form || !addressInput || !submitButton || !suggestionList || !resultDialog || !resultHeading) return;

  const { apiUrl, siteSlug } = form.dataset;
  const quoteContextId = root.dataset.quoteContextId || root.dataset.entryDialogId;
  let currentTariff = parseSummary(form.dataset.tariffSummary);
  let addressInputStarted = false;
  const trackingParams = () => ({ tariff_slug: form.dataset.tariffSlug, placement: 'address_result' });
  const episode = formEpisode('address', trackingParams);
  let quoteSeen = false;
  let quoteTariffSlug = '';
  let quoteConfiguration = null;
  let activeQuote = null;
  let selectedSuggestion = null;
  let rejectedAddress = null;
  let verifiedCheck = null;
  let leadContext;
  let submittedPhone;
  let opener = null;
  let activeSuggestionIndex = -1;
  let suggestionTimer;
  let suggestionController;
  let checkController;
  let waitTimer;
  let leadSubmitting = null;
  let preparingQuote = null;
  let submissionKey = null;
  const suggestionCache = new Map();
  const suggestionGate = createLatestRequestGate();
  const checkGate = createLatestRequestGate();
  const leadForm = resultDialog.querySelector('[data-lead-form]');
  const phoneInput = leadForm?.querySelector('[data-phone-input]');
  const consentInput = leadForm?.querySelector('[data-lead-consent]');
  const resultIcon = resultDialog.querySelector('[data-result-icon]');
  const updateLeadReady = () => {
    if (leadSubmit) leadSubmit.disabled = Boolean(leadSubmitting);
    const consentHint = root.querySelector('[data-consent-hint]');
    if (consentHint) consentHint.hidden = !!consentInput?.checked;
  };
  const setResultIcon = (mode) => {
    resultIcon.querySelector('img').src = resultIcon.dataset[`icon${mode[0].toUpperCase()}${mode.slice(1)}`];
    resultIcon.classList.toggle('flow-icon-success', ['available', 'success'].includes(mode));
    resultIcon.classList.toggle('flow-icon-error', mode === 'unavailable');
  };
  const phoneError = leadForm?.querySelector('[data-phone-error]');
  const leadSubmit = leadForm?.querySelector('[data-lead-submit]');
  const leadSubmitLabel = leadForm?.querySelector('[data-lead-submit-label]');
  const leadSpinner = leadForm?.querySelector('[data-lead-spinner]');
  const leadResult = leadForm?.querySelector('[data-lead-result]');
  const leadContent = resultDialog.querySelector('[data-lead-content]');
  const leadSuccess = resultDialog.querySelector('[data-lead-success]');

  const setAddressHint = (message, state = '') => {
    addressHint.textContent = message;
    if (state) hintRegion.dataset.state = state;
    else delete hintRegion.dataset.state;
    addressInput.setAttribute('aria-invalid', String(state === 'error'));
  };

  const showSelectedAddress = () => setAddressHint('Адрес выбран.', 'success');
  const canShowCheck = (version) => checkGate.isCurrent(version) && (!entryDialog || entryDialog.open);
  const stopWaiting = () => {
    clearTimeout(waitTimer);
    waitTimer = undefined;
    if (selectedSuggestion && hintRegion.dataset.state === 'loading') showSelectedAddress();
  };
  const startWaiting = (version) => {
    waitTimer = setTimeout(() => {
      if (canShowCheck(version)) setAddressHint('Проверка ещё идёт. Подождите, пожалуйста.', 'loading');
    }, CHECK_WAIT_HINT_DELAY_MS);
  };

  const setConfirmed = (confirmed) => {
    addressInput.dataset.confirmed = String(confirmed);
    submitButton.disabled = !confirmed;
  };

  const clearSuggestions = () => {
    suggestionList.replaceChildren();
    suggestionList.hidden = true;
    activeSuggestionIndex = -1;
    addressInput.setAttribute('aria-expanded', 'false');
    addressInput.removeAttribute('aria-activedescendant');
  };

  const dismissSuggestions = () => {
    clearTimeout(suggestionTimer);
    suggestionController?.abort();
    suggestionGate.invalidate();
    clearSuggestions();
  };

  const invalidateLead = () => {
    leadSubmitting?.abort();
    preparingQuote = null;
    leadSubmitting = null;
    verifiedCheck = null;
  };

  const invalidateChecks = () => {
    checkGate.invalidate();
    stopWaiting();
    checkController?.abort();
    checkController = null;
    submitButton.textContent = submitButton.dataset.submitLabel || 'Проверить адрес';
    invalidateLead();
  };

  const clearResultPanels = () => {
    for (const panel of resultDialog.querySelectorAll('[data-business-outcome], [data-technical-error]')) panel.hidden = true;
  };

  const showResultDialog = () => {
    if (entryDialog?.open) entryDialog.close();
    if (!resultDialog.open) resultDialog.showModal();
    resultHeading.focus();
  };

  const populateTariff = () => {
    const container = resultDialog.querySelector('[data-result-tariff]');
    if (!container) return;
    if (!currentTariff) {
      container.hidden = true;
      return;
    }
    container.hidden = false;
    container.querySelector('[data-result-tariff-name]').textContent = currentTariff.name;
    container.querySelector('[data-result-tariff-price]').textContent = currentTariff.price;
    const components = container.querySelector('[data-result-tariff-components]');
    components.replaceChildren(...currentTariff.components.map((label) => {
      const item = document.createElement('li');
      item.textContent = label;
      return item;
    }));
  };

  const applyQuoteToTariff = () => {
    if (!currentTariff || !activeQuote || currentTariff.slug !== quoteTariffSlug) return;
    const base = parseSummary(form.dataset.tariffSummary);
    const format = (amount) => `${new Intl.NumberFormat('ru-RU').format(amount)} ₽`;
    currentTariff = {
      ...currentTariff,
      price: `${format(activeQuote.totals.monthly)}/мес`,
      components: [
        ...(base?.components || []),
        ...activeQuote.charges.monthly.filter((item) => item.code !== 'base').map((item) => `${item.title}: ${format(item.amount)}/мес`),
        ...activeQuote.charges.oneTime.filter((item) => item.code !== 'connection' && item.amount !== null)
          .map((item) => `${item.title}: ${format(item.amount)}`),
      ],
    };
    if (resultDialog.open) populateTariff();
  };

  const onQuoteUpdated = (detail) => {
    if (!detail || !quoteContextId || detail.dialogId !== quoteContextId) return;
    if (preparingQuote && detail.tariffSlug === form.dataset.tariffSlug) {
      preparingQuote.abort(new Error('Настройки тарифа изменились. Проверьте стоимость и повторите отправку.'));
    }
    quoteSeen = true;
    quoteTariffSlug = detail.tariffSlug;
    quoteConfiguration = detail.configuration;
    activeQuote = detail.quote;
    if (!activeQuote && currentTariff?.slug === quoteTariffSlug) {
      currentTariff = parseSummary(form.dataset.tariffSummary);
      if (resultDialog.open) populateTariff();
    }
    applyQuoteToTariff();
  };
  window.addEventListener('tariff-quote-updated', (event) => onQuoteUpdated(event.detail));
  onQuoteUpdated(window.__tariffQuoteCache?.[quoteContextId]);

  const refreshPhone = phoneInput && phoneError ? bindContactPhone(phoneInput, phoneError, normalized => {
    episode.open();
    episode.phone(normalized);
    if (leadSubmitLabel?.textContent === 'Попробовать ещё раз') leadSubmitLabel.textContent = 'Оставить заявку';
  }) : null;

  const resetLeadState = (check) => {
    episode.reset();
    const context = JSON.stringify([check.citySlug, form.dataset.tariffSlug, check.address]);
    if (consentInput && context !== leadContext) consentInput.checked = false;
    leadContext = context;
    submissionKey = null;
    submittedPhone = null;
    if (leadContent) leadContent.hidden = false;
    if (leadSuccess) leadSuccess.hidden = true;
    if (phoneInput) phoneInput.disabled = false;
    if (consentInput) consentInput.disabled = false;
    refreshPhone?.();
    updateLeadReady();
    if (leadSubmitLabel) leadSubmitLabel.textContent = 'Оставить заявку';
    if (leadSpinner) leadSpinner.hidden = true;
    if (leadResult) {
      leadResult.textContent = '';
      delete leadResult.dataset.state;
    }
  };

  const renderBusinessResult = (check) => {
    if (form.dataset.pageScope === 'GLOBAL' && typeof check.citySlug === 'string' && /^[a-z0-9-]+$/.test(check.citySlug)) form.dataset.citySlug = check.citySlug;
    clearResultPanels();
    for (const element of resultDialog.querySelectorAll('[data-result-address]')) element.textContent = check.address;
    const panel = resultDialog.querySelector(`[data-business-outcome="${check.outcome}"]`);
    if (!panel) return;
    panel.hidden = false;
    if (check.outcome === 'TARGET_AVAILABLE') {
      verifiedCheck = { id: check.checkId, address: check.address };
      resetLeadState(check);
      populateTariff();
      resultHeading.textContent = 'Дом.ру доступен';
      setResultIcon('available');
    } else if (check.outcome === 'ALTERNATIVES_AVAILABLE') {
      const list = panel.querySelector('[data-provider-list]');
      list.replaceChildren(...check.providers.map((provider) => {
        const item = document.createElement('li');
        item.textContent = provider.name;
        return item;
      }));
      const action = panel.querySelector('[data-provider-action]');
      action.rel = publicLinkRel(check.actionUrl, { site: location.href, sponsored: true }) ?? '';
      action.href = check.actionUrl;
      resultHeading.textContent = 'Дом.ру по адресу не найден';
      setResultIcon('alternatives');
    } else {
      resultHeading.textContent = 'Нет доступных провайдеров';
      setResultIcon('noProviders');
    }
    showResultDialog();
    trackGoal('address_check_completed', { ...trackingParams(), form: entryDialog ? 'address_dialog' : 'address_inline', outcome: check.outcome });
  };

  const renderTechnicalError = (message = 'Не удалось выполнить проверку. Попробуйте еще раз.') => {
    clearResultPanels();
    const panel = resultDialog.querySelector('[data-technical-error]');
    panel.hidden = false;
    panel.querySelector('[data-technical-message]').textContent = message;
    resultHeading.textContent = 'Проверка временно недоступна';
    setResultIcon('unavailable');
    showResultDialog();
  };

  const returnToAddress = (message = '') => {
    if (resultDialog.open) resultDialog.close();
    if (entryDialog && !entryDialog.open) entryDialog.showModal();
    if (message) setAddressHint(message, 'error');
    addressInput.focus();
  };

  const formatSuggestion = (suggestion) => {
    const data = suggestion?.data && typeof suggestion.data === 'object' ? suggestion.data : {};
    const typedPart = (type, value) => typeof value === 'string' && value.trim()
      ? `${typeof type === 'string' ? type : ''} ${value}`.trim()
      : '';
    const primaryParts = [
      data.street_with_type,
      typedPart(data.stead_type, data.stead),
      typedPart(data.house_type, data.house),
      typedPart(data.block_type, data.block),
      typedPart(data.flat_type, data.flat),
    ].filter((part) => typeof part === 'string' && part.trim());
    const secondaryParts = [
      data.city_with_type,
      data.city_district_with_type,
      data.settlement_with_type,
      data.area_with_type,
      data.region_with_type,
    ].filter((part, index, parts) => typeof part === 'string' && part.trim() && parts.indexOf(part) === index);
    return {
      primary: primaryParts.length > 0 ? primaryParts.join(', ') : suggestion.value,
      secondary: primaryParts.length > 0 ? secondaryParts.join(', ') : '',
    };
  };

  const appendHighlightedText = (element, text, query) => {
    const tokens = [...new Set(String(query).toLocaleLowerCase('ru-RU').match(/[\p{L}\p{N}]+/gu) || [])]
      .filter((token) => token.length >= 2)
      .sort((left, right) => right.length - left.length)
      .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (tokens.length === 0) {
      element.textContent = text;
      return;
    }
    const matcher = new RegExp(`(${tokens.join('|')})`, 'giu');
    for (const part of String(text).split(matcher)) {
      if (!part) continue;
      if (matcher.test(part)) {
        matcher.lastIndex = 0;
        const mark = document.createElement('mark');
        mark.textContent = part;
        element.append(mark);
      } else {
        matcher.lastIndex = 0;
        element.append(document.createTextNode(part));
      }
    }
  };

  const selectSuggestion = (suggestion) => {
    addressInput.value = suggestion.value;
    dismissSuggestions();
    if (suggestion.value === rejectedAddress) {
      selectedSuggestion = null;
      setConfirmed(false);
      setAddressHint('Этот дом не удалось проверить. Выберите другой адрес из подсказок.', 'error');
      addressInput.focus();
      return;
    }
    if (!hasHouseNumber(suggestion)) {
      selectedSuggestion = null;
      setConfirmed(false);
      setAddressHint('Добавьте номер дома и выберите полный адрес из подсказок.', 'error');
      addressInput.focus();
      return;
    }
    selectedSuggestion = suggestion;
    setConfirmed(true);
    showSelectedAddress();
    addressInput.focus();
  };

  const setActiveSuggestion = (nextIndex) => {
    const options = Array.from(suggestionList.querySelectorAll('[role="option"]'));
    if (options.length === 0) return;
    activeSuggestionIndex = (nextIndex + options.length) % options.length;
    options.forEach((option, index) => option.setAttribute('aria-selected', String(index === activeSuggestionIndex)));
    const activeOption = options[activeSuggestionIndex];
    addressInput.setAttribute('aria-activedescendant', activeOption.id);
    const listBox = suggestionList.getBoundingClientRect?.();
    const optionBox = activeOption.getBoundingClientRect?.();
    if (!listBox || !optionBox) return;
    if (optionBox.top < listBox.top) suggestionList.scrollTop -= listBox.top - optionBox.top;
    else if (optionBox.bottom > listBox.bottom) suggestionList.scrollTop += optionBox.bottom - listBox.bottom;
  };

  const fitSuggestions = () => {
    if (entryDialog || suggestionList.hidden || !suggestionList.style) return;
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop ?? 0;
    const bottom = top + (viewport?.height ?? window.innerHeight);
    const field = addressInput.getBoundingClientRect();
    const below = bottom - field.bottom - 14;
    const above = field.top - top - 14;
    const useAbove = below < 160 && above > below;
    suggestionList.toggleAttribute('data-above', useAbove);
    suggestionList.style.setProperty('--suggestions-height', `${Math.max(48, Math.min(300, useAbove ? above : below))}px`);
  };
  window.visualViewport?.addEventListener('resize', fitSuggestions);
  window.visualViewport?.addEventListener('scroll', fitSuggestions);
  window.addEventListener('scroll', fitSuggestions, { passive: true });

  const renderSuggestions = (items, query) => {
    clearSuggestions();
    const choices = items.filter(suggestion => typeof suggestion?.value === 'string' && suggestion.value !== rejectedAddress);
    if (choices.length === 0) {
      setAddressHint('Подходящий адрес не найден. Уточните город, улицу и дом.');
      return;
    }
    const title = document.createElement('div');
    title.className = 'address-suggestions-title';
    title.textContent = 'Выберите адрес';
    title.setAttribute('role', 'presentation');
    suggestionList.append(title);
    for (const [index, suggestion] of choices.slice(0, 5).entries()) {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'address-option';
      option.id = `${form.id}-address-option-${index}`;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.setAttribute('aria-label', suggestion.value);
      option.tabIndex = -1;
      const parts = formatSuggestion(suggestion);
      const primary = document.createElement('span');
      primary.className = 'address-option-primary';
      appendHighlightedText(primary, parts.primary, query);
      option.append(primary);
      if (parts.secondary) {
        const secondary = document.createElement('span');
        secondary.className = 'address-option-secondary';
        appendHighlightedText(secondary, parts.secondary, query);
        option.append(secondary);
      }
      option.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') setActiveSuggestion(index); });
      option.addEventListener('mousedown', event => event.preventDefault());
      option.addEventListener('click', () => selectSuggestion(suggestion));
      suggestionList.append(option);
    }
    suggestionList.hidden = suggestionList.querySelectorAll('[role="option"]').length === 0;
    addressInput.setAttribute('aria-expanded', String(!suggestionList.hidden));
    if (!suggestionList.hidden) {
      setAddressHint('Выберите подходящий адрес из списка.');
      fitSuggestions();
    }
  };

  const cacheSuggestions = (key, items) => {
    if (suggestionCache.size >= SUGGESTION_CACHE_LIMIT && !suggestionCache.has(key)) {
      suggestionCache.delete(suggestionCache.keys().next().value);
    }
    suggestionCache.set(key, items);
  };

  addressInput.addEventListener('input', () => {
    if (!addressInputStarted) {
      addressInputStarted = true;
      trackGoal('address_input_started', { form: entryDialog ? 'address_dialog' : 'address_inline' });
    }
    selectedSuggestion = null;
    invalidateChecks();
    setConfirmed(false);
    dismissSuggestions();
    const requestVersion = suggestionGate.next();
    const query = addressInput.value.trim();
    if (query.length < 3) {
      clearSuggestions();
      setAddressHint('Введите не менее трех символов.');
      return;
    }
    const cacheKey = `${form.dataset.citySlug || ''}:${query.replace(/\s+/g, ' ').toLocaleLowerCase('ru-RU')}`;
    if (suggestionCache.has(cacheKey)) {
      renderSuggestions(suggestionCache.get(cacheKey), query);
      return;
    }
    setAddressHint('Ищем адрес…', 'loading');
    suggestionTimer = setTimeout(async () => {
      const controller = new AbortController();
      suggestionController = controller;
      try {
        const response = await fetch(`${apiUrl}/address-suggestions`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({ siteSlug, citySlug: form.dataset.citySlug || undefined, pageScope: form.dataset.pageScope || undefined, pageSlug: form.dataset.pageScope ? form.dataset.pageSlug : undefined, query, website: '' }),
        });
        if (!response.ok) {
          const responseError = new Error(suggestionErrorMessage(response));
          responseError.name = 'AddressSuggestionResponseError';
          throw responseError;
        }
        const payload = await response.json();
        const suggestions = Array.isArray(payload.suggestions) ? payload.suggestions : [];
        if (!suggestionGate.isCurrent(requestVersion)) return;
        cacheSuggestions(cacheKey, suggestions);
        renderSuggestions(suggestions, query);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (!suggestionGate.isCurrent(requestVersion)) return;
        clearSuggestions();
        setAddressHint(
          error instanceof Error && error.name === 'AddressSuggestionResponseError'
            ? error.message
            : 'Подсказки адреса временно недоступны. Проверьте соединение и попробуйте еще раз.',
          'error',
        );
      } finally {
        if (suggestionController === controller) suggestionController = null;
      }
    }, SUGGESTION_DEBOUNCE_MS);
  });

  addressInput.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') {
      dismissSuggestions();
      return;
    }
    if (suggestionList.hidden) return;
    const options = suggestionList.querySelectorAll('[role="option"]');
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveSuggestion(activeSuggestionIndex + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveSuggestion(activeSuggestionIndex < 0 ? options.length - 1 : activeSuggestionIndex - 1);
    } else if (event.key === 'Enter' && activeSuggestionIndex >= 0) {
      event.preventDefault();
      options[activeSuggestionIndex]?.click();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      dismissSuggestions();
      setAddressHint('Продолжите ввод или выберите адрес из подсказок.');
    }
  });

  document.addEventListener('pointerdown', (event) => {
    if (event.target instanceof Node && event.target !== addressInput && !suggestionList.contains(event.target)) dismissSuggestions();
  });

  const checkAddress = async () => {
    if (checkController) return;
    if (!selectedSuggestion || selectedSuggestion.value !== addressInput.value.trim() || !hasHouseNumber(selectedSuggestion)) {
      setConfirmed(false);
      setAddressHint('Выберите полный адрес с номером дома из подсказок.', 'error');
      addressInput.focus();
      return;
    }
    invalidateLead();
    const requestVersion = checkGate.next();
    const controller = new AbortController();
    checkController = controller;
    startWaiting(requestVersion);
    submitButton.disabled = true;
    submitButton.textContent = 'Проверяем…';
    formResult.textContent = '';
    try {
      addressInputStarted = false;
      trackGoal('address_check_started', { ...trackingParams(), form: entryDialog ? 'address_dialog' : 'address_inline' });
      const response = await fetch(`${apiUrl}/address-checks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          siteSlug,
          citySlug: form.dataset.citySlug || undefined,
          pageSlug: form.dataset.pageSlug || undefined,
          pageScope: form.dataset.pageScope || undefined,
          address: addressInput.value,
          suggestion: selectedSuggestion,
          objectType: 'apartment',
          website: form.elements.website?.value || '',
        }),
      });
      if (response.status === 422) {
        if (canShowCheck(requestVersion)) {
          rejectedAddress = selectedSuggestion.value;
          selectedSuggestion = null;
          setConfirmed(false);
          dismissSuggestions();
          returnToAddress('Этот дом не удалось проверить. Выберите другой адрес из подсказок.');
        }
        return;
      }
      if (!response.ok) throw new Error('Не удалось выполнить проверку. Попробуйте еще раз.');
      const check = readAddressCheckResponse(await response.json());
      if (!check) throw new Error('Сервис проверки вернул некорректный ответ. Попробуйте еще раз.');
      if (!canShowCheck(requestVersion)) return;
      if (check.type === 'technical_error') renderTechnicalError(check.message);
      else renderBusinessResult(check);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (!canShowCheck(requestVersion)) return;
      renderTechnicalError(error instanceof Error ? error.message : undefined);
    } finally {
      if (checkGate.isCurrent(requestVersion)) {
        stopWaiting();
        submitButton.disabled = !selectedSuggestion;
        submitButton.textContent = submitButton.dataset.submitLabel || 'Проверить адрес';
      }
      if (checkController === controller) checkController = null;
    }
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!entryDialog) opener = submitButton;
    void checkAddress();
  });

  for (const trigger of document.querySelectorAll(`[data-address-dialog-trigger="${root.dataset.entryDialogId}"]`)) {
    trigger.addEventListener('click', () => {
      const menu = trigger.closest('dialog');
      opener = menu && menu !== entryDialog ? document.querySelector('[data-menu-trigger]') || trigger : trigger;
      if (menu && menu !== entryDialog) menu.close();
      const nextCitySlug = trigger.dataset.citySlug || form.dataset.citySlug;
      if (nextCitySlug !== form.dataset.citySlug) {
        form.dataset.citySlug = nextCitySlug;
        selectedSuggestion = null;
        rejectedAddress = null;
        invalidateChecks();
        dismissSuggestions();
        addressInput.value = '';
        setConfirmed(false);
        setAddressHint('Начните вводить город и адрес, затем выберите подходящий вариант.');
      } else if (!entryDialog.open && checkController) {
        // The dialog can reopen before its queued close event runs.
        invalidateChecks();
        setConfirmed(Boolean(selectedSuggestion));
      }
      currentTariff = parseSummary(trigger.dataset.tariffSummary) || parseSummary(form.dataset.tariffSummary);
      form.dataset.tariffSlug = trigger.dataset.tariffSlug || currentTariff?.slug || '';
      form.dataset.serviceType = trigger.dataset.serviceType || currentTariff?.serviceType || form.dataset.serviceType;
      applyQuoteToTariff();
      if (!entryDialog.open) entryDialog.showModal();
      addressInput.focus();
    });
  }

  root.querySelector('[data-entry-close]')?.addEventListener('click', () => entryDialog?.close());
  root.querySelector('[data-result-close]')?.addEventListener('click', () => resultDialog.close());
  for (const button of root.querySelectorAll('[data-change-address]')) {
    button.addEventListener('click', () => returnToAddress());
  }
  root.querySelector('[data-retry-check]')?.addEventListener('click', () => {
    if (!resultDialog.open) return;
    if (entryDialog) returnToAddress();
    else resultDialog.close();
    void checkAddress();
  });

  const restoreOpener = () => opener?.focus();
  entryDialog?.addEventListener('close', () => {
    if (!entryDialog.open && !resultDialog.open) {
      dismissSuggestions();
      invalidateChecks();
      setConfirmed(Boolean(selectedSuggestion));
      restoreOpener();
    }
  });
  resultDialog.addEventListener('close', () => {
    if (!resultDialog.open) invalidateLead();
    if (!entryDialog?.open && !resultDialog.open && document.activeElement !== addressInput) restoreOpener();
  });

  phoneInput?.addEventListener('focus', () => episode.open());
  consentInput?.addEventListener('change', () => episode.open());

  consentInput?.addEventListener('change', updateLeadReady);
  leadForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!resultDialog.open || !verifiedCheck || leadSubmitting || !phoneInput || !leadSubmit || !leadResult || (leadSuccess && !leadSuccess.hidden)) return;
    const phone = readLeadPhone(phoneInput, phoneError, consentInput);
    if (!phone) return;
    const controller = new AbortController();
    leadSubmitting = controller;
    const isCurrent = () => leadSubmitting === controller && resultDialog.open;
    const check = verifiedCheck;
    if (submittedPhone !== phone) submissionKey = null;
    submittedPhone = phone;
    const key = submissionKey ||= createSubmissionKey();
    const { citySlug, pageSlug, pageScope, serviceType, tariffSlug } = form.dataset;
    const { consentVersion } = leadForm.dataset;
    const goalParams = trackingParams();
    leadSubmit.disabled = true;
    phoneInput.disabled = consentInput.disabled = true;
    if (leadSubmitLabel) leadSubmitLabel.textContent = 'Отправляем…';
    if (leadSpinner) leadSpinner.hidden = false;
    leadResult.textContent = '';
    delete leadResult.dataset.state;
    try {
      let session;
      try { session = sessionForLead(sessionStorage, location.href, document.referrer); }
      catch { session = sessionForLead(null, location.href, document.referrer); }
      const { timeOnSiteSeconds, ...sessionContext } = session;
      const selectedTariffSlug = tariffSlug || '';
      let configuration = quoteTariffSlug === selectedTariffSlug ? quoteConfiguration : null;
      if (selectedTariffSlug && !configuration) {
        if ((quoteSeen && quoteTariffSlug === selectedTariffSlug) || (root.dataset.quoteContextId && selectedTariffSlug === parseSummary(form.dataset.tariffSummary)?.slug)) {
          throw new Error('Дождитесь пересчёта тарифа перед отправкой заявки.');
        }
        preparingQuote = controller;
        const quote = await fetchTariffQuote(`${apiUrl}/public/sites/${encodeURIComponent(siteSlug)}/cities/${encodeURIComponent(citySlug)}/tariffs/${encodeURIComponent(selectedTariffSlug)}/quote`, {}, controller.signal);
        if (preparingQuote === controller) preparingQuote = null;
        configuration = { selection: quote.selection, fingerprint: quote.fingerprint };
      }
      if (!isCurrent()) return;
      const response = await fetch(`${apiUrl}/leads`, {
        method: 'POST',
        signal: AbortSignal.timeout(20000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          siteSlug,
          citySlug: citySlug || undefined,
          pageSlug: pageSlug || undefined,
          pageScope: pageScope || undefined,
          tariffSlug: tariffSlug || undefined,
          configuration: configuration || undefined,
          formName: 'address-result-dialog',
          reasonCode: 'new_connection',
          consentAccepted: true,
          phone,
          submissionKey: key,
          consentVersion,
          session: sessionContext,
          address: check.address,
          serviceType,
          addressCheckId: check.id,
          utm: sessionContext.lastTouch.utm,
          referrer: sessionContext.lastTouch.referrer,
          pageUrl: sessionContext.lastTouch.url,
          timeOnSiteSeconds,
          viewedPages: sessionContext.viewedPages,
          website: '',
        }),
      });
      const lead = await response.json().catch((error) => {
        if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw error;
        return null;
      });
      if (!response.ok || typeof lead?.id !== 'string' || !lead.id.trim()) {
        const responseMessage = Array.isArray(lead?.message) ? lead.message[0] : lead?.message;
        throw new Error(typeof responseMessage === 'string' && responseMessage ? responseMessage : 'Не удалось сохранить заявку');
      }
      trackGoal('lead_created', { ...goalParams, form: 'address', lead_kind: 'new_connection' }, lead.id);
      initializeSubscriberDecisionPolling(apiUrl).accepted(lead.id, key, lead.subscriberMode === true);
      if (!isCurrent()) return;
      phoneInput.value = '';
      consentInput.checked = false;
      phoneInput.disabled = true;
      consentInput.disabled = true;
      if (leadContent) leadContent.hidden = true;
      if (leadSuccess) leadSuccess.hidden = false;
      resultHeading.textContent = 'Заявка отправлена';
      setResultIcon('success');
      resultDialog.querySelector('[data-lead-success-close]')?.focus();
    } catch (error) {
      if (!isCurrent()) return;
      leadResult.textContent = ['TimeoutError', 'AbortError'].includes(error?.name) ? 'Подтверждение не получено. Повторите отправку — повторная заявка не создастся.' : error instanceof Error ? error.message : 'Произошла ошибка. Попробуйте еще раз.';
      leadResult.dataset.state = 'error';
      leadSubmit.disabled = false;
      if (leadSubmitLabel) leadSubmitLabel.textContent = 'Попробовать ещё раз';
    } finally {
      if (preparingQuote === controller) preparingQuote = null;
      if (isCurrent()) {
        leadSubmitting = null;
        if (!leadSuccess || leadSuccess.hidden) { phoneInput.disabled = consentInput.disabled = false; updateLeadReady(); }
        if (leadSpinner) leadSpinner.hidden = true;
      }
    }
  });
  resultDialog.querySelector('[data-lead-success-close]')?.addEventListener('click', () => resultDialog.close());

  setConfirmed(false);
}

export function initializeAddressChecks() {
  for (const root of document.querySelectorAll('[data-address-check-root]')) initializeRoot(root);
}
