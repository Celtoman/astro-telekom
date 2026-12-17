import { tabHouse } from './verified-house.mjs';
import { cityContext } from './city-context.mjs';
import { bindSuggestionLayout } from './address-suggestions-layout.mjs';
import { fetchTariffQuote } from './tariff-quote-request.mjs';
import { publicLinkRel } from './link-policy.mjs';
import { formEpisode, trackGoal } from './metrika-events.mjs';
import { checkFailed, quoteChanged, quoteFailed, readReceipt, retryMessage, retryAfterSeconds, retryCountdown, submissionError } from './public-form-messages.mjs';
import { bindConsent, bindContactPhone, readLeadPhone } from './contact-phone.mjs';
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


function suggestionErrorMessage(response) {
  if (response.status === 429) return retryMessage(retryAfterSeconds(response));
  if (response.status === 400) return 'Адрес не найден. Проверьте город, улицу и номер дома.';
  return 'Не удалось загрузить подсказки.';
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

  const panel = entryDialog || root.querySelector('[data-address-panel]');
  const mobileOpen = form.querySelector('[data-address-open]');
  const summaryClear = form.querySelector('[data-summary-clear]');
  const clearAddress = form.querySelector('[data-address-clear]');
  const retrySuggestions = form.querySelector('[data-suggest-retry]');
  const selection = root.querySelector('[data-address-selection]');
  const externalCheck = selection?.querySelector('[data-selection-check]');
  const externalStatus = selection?.querySelector('[data-selection-status]');
  const narrow = () => window.matchMedia?.('(max-width: 620px)').matches ?? false;
  const layout = bindSuggestionLayout(addressInput, suggestionList);
  const initialContext = { ...form.dataset };
  let editing = false;
  let previousSelection = null;
  let triggerOwner = null;
  let retryAt = 0;
  let retryTimer, spinnerTimer, retryKnown = false;
  const spinner = form.querySelector('[data-suggest-spinner]');
  const stopSpinner = () => {
    clearTimeout(spinnerTimer);
    if (spinner) spinner.hidden = true;
  };
  const { apiUrl, siteSlug } = form.dataset;
  const quoteContextId = root.dataset.quoteContextId || root.dataset.entryDialogId;
  let currentTariff = parseSummary(form.dataset.tariffSummary);
  let addressInputStarted = false;
  const trackingParams = () => ({ tariff_slug: form.dataset.tariffSlug, placement: 'address_result' });
  const episode = formEpisode('address', trackingParams);
  let quoteStatus = '';
  let retryLabel = false;
  let quoteTariffSlug = '';
  let quoteConfiguration = null;
  let activeQuote = null;
  let selectedSuggestion = null;
  let rejectedAddress = null;
  let verifiedCheck = null;
  let houseSession, savedHouseId;
  function forgetCheckedHouse() {
    if (savedHouseId && houseSession?.read()?.checkId === savedHouseId) houseSession.clear();
    savedHouseId = undefined;
  }
  const newIntake = form.dataset.verifiedIntake !== undefined;
  let leadContext;
  let submittedSignature;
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
  const clearConsent = bindConsent(consentInput);
  const hasQuote = () => Boolean(form.dataset.tariffSlug && quoteTariffSlug === form.dataset.tariffSlug);
  const quoteState = () => hasQuote() ? quoteStatus :
    root.dataset.quoteContextId && form.dataset.tariffSlug && form.dataset.tariffSlug === parseSummary(form.dataset.tariffSummary)?.slug ? 'loading' : '';
  const updateLeadReady = () => {
    const status = quoteState();
    const waiting = Boolean(preparingQuote || (!leadSubmitting && status === 'loading'));
    if (leadSubmit) leadSubmit.disabled = Boolean(leadSubmitting || waiting);
    if (leadSubmitLabel) leadSubmitLabel.textContent = waiting ? 'Пересчитываем…' : leadSubmitting
      ? 'Отправляем…' : status === 'error' ? 'Повторить расчёт' : retryLabel ? 'Попробовать ещё раз' : 'Оставить заявку';
    if (leadSpinner) leadSpinner.hidden = !(waiting || leadSubmitting);
    if (leadResult && status === 'error' && !leadSubmitting) {
      leadResult.textContent = quoteFailed;
      leadResult.dataset.state = 'error';
    }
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
    if (state !== 'searching') stopSpinner();
    addressHint.textContent = message;
    if (externalStatus) externalStatus.textContent = state === 'loading' && checkController ? message : '';
    if (state) hintRegion.dataset.state = state;
    else delete hintRegion.dataset.state;
    addressInput.setAttribute('aria-invalid', String(state === 'error'));
  };

  const showSelectedAddress = () => setAddressHint(mobileOpen && selectedSuggestion ? selectedSuggestion.value : 'Адрес выбран.', 'success');
  const hasExternalSelection = () => !!selection && !selection.hidden && !!triggerOwner;
  const canShowCheck = (version) => checkGate.isCurrent(version) && (!entryDialog || entryDialog.open || hasExternalSelection());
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
    if (clearAddress) clearAddress.hidden = !addressInput.value;
    if (mobileOpen && !editing) {
      if (summaryClear) summaryClear.hidden = !confirmed;
      mobileOpen.dataset.confirmed = String(confirmed);
      mobileOpen.querySelector('span').textContent = confirmed ? selectedSuggestion.value : 'Город, улица, дом';
    }
    if (externalCheck) externalCheck.disabled = !confirmed;
  };

  const clearSuggestions = () => {
    suggestionList.replaceChildren();
    suggestionList.hidden = true;
    activeSuggestionIndex = -1;
    addressInput.setAttribute('aria-expanded', 'false');
    addressInput.removeAttribute('aria-activedescendant');
  };

  const dismissSuggestions = (resetPosition = true) => {
    if (resetPosition) layout.reset();
    stopSpinner();
    clearTimeout(retryTimer);
    if (retrySuggestions) retrySuggestions.hidden = true;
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
    if (externalCheck) externalCheck.textContent = 'Проверить адрес';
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
    const intro = resultDialog.querySelector('[data-connection-intro]');
    if (intro) intro.textContent = form.dataset.tariffSlug
      ? 'Пожалуйста, оставьте телефон. Специалист перезвонит и уточнит детали подключения.'
      : 'Пожалуйста, оставьте телефон. Специалист перезвонит и поможет выбрать тариф.';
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
      preparingQuote.abort(new Error(quoteChanged));
    }
    quoteStatus = detail.status || (detail.configuration ? 'ready' : 'loading');
    quoteTariffSlug = detail.tariffSlug;
    quoteConfiguration = detail.configuration;
    activeQuote = detail.quote;
    if (!activeQuote && currentTariff?.slug === quoteTariffSlug) {
      currentTariff = parseSummary(form.dataset.tariffSummary);
      if (resultDialog.open) populateTariff();
    }
    applyQuoteToTariff();
    if (resultDialog.open && hasQuote()) {
      if (leadResult?.textContent === quoteFailed && quoteStatus !== 'error') {
        leadResult.textContent = '';
        delete leadResult.dataset.state;
      }
      updateLeadReady();
    }
  };
  window.addEventListener('tariff-quote-updated', (event) => onQuoteUpdated(event.detail));
  onQuoteUpdated(window.__tariffQuoteCache?.[quoteContextId]);

  const refreshPhone = phoneInput && phoneError ? bindContactPhone(phoneInput, phoneError, normalized => {
    episode.open();
    episode.phone(normalized);
    if (leadResult && !leadSubmitting) {
      retryLabel = false;
      leadResult.textContent = '';
      delete leadResult.dataset.state;
      updateLeadReady();
    }
  }) : null;

  const resetLeadState = (check) => {
    episode.reset();
    const context = JSON.stringify([check.citySlug, form.dataset.tariffSlug, check.address]);
    if (consentInput && context !== leadContext) consentInput.checked = false;
    leadContext = context;
    submissionKey = null;
    submittedSignature = null;
    retryLabel = false;
    clearConsent?.();
    if (leadContent) leadContent.hidden = false;
    if (leadSuccess) leadSuccess.hidden = true;
    if (phoneInput) phoneInput.disabled = false;
    if (consentInput) consentInput.disabled = false;
    refreshPhone?.();
    if (leadResult) {
      leadResult.textContent = '';
      delete leadResult.dataset.state;
    }
    updateLeadReady();
  };

  const renderBusinessResult = (check) => {
    if (form.dataset.pageScope === 'GLOBAL' && typeof check.citySlug === 'string' && /^[a-z0-9-]+$/.test(check.citySlug)) form.dataset.citySlug = check.citySlug;
    clearResultPanels();
    for (const element of resultDialog.querySelectorAll('[data-result-address]')) element.textContent = check.address;
    const panel = resultDialog.querySelector(`[data-business-outcome="${check.outcome}"]`);
    if (!panel) return;
    panel.hidden = false;
    if (check.outcome === 'TARGET_AVAILABLE') {
      verifiedCheck = { id: check.checkId, address: check.address, citySlug: check.citySlug, addressProof: check.addressProof };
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
      resultHeading.textContent = 'Дом.ру недоступен по этому адресу';
      setResultIcon('alternatives');
    } else {
      resultHeading.textContent = 'Провайдеры не найдены';
      setResultIcon('noProviders');
    }
    showResultDialog();
    trackGoal('address_check_completed', { ...trackingParams(), form: entryDialog ? 'address_dialog' : 'address_inline', outcome: check.outcome });
  };

  let stopCoverageRetry, coverageLimit = 0, coverageKnown = false;
  const renderTechnicalError = () => {
    stopCoverageRetry?.();
    clearResultPanels();
    const panel = resultDialog.querySelector('[data-technical-error]');
    panel.hidden = false;
    panel.querySelector('[data-technical-message]').textContent = checkFailed;
    if (coverageLimit > Date.now()) {
      stopCoverageRetry = retryCountdown(root.querySelector('[data-retry-check]'),
        panel.querySelector('[data-technical-message]'), coverageLimit, coverageKnown);
    }
    resultHeading.textContent = 'Не удалось проверить адрес';
    setResultIcon('unavailable');
    showResultDialog();
  };

  // A mobile edit is a draft. Keep one input, one request gate and the same form owner.
  const finishEdit = (commit) => {
    if (!editing) return;
    dismissSuggestions();
    if (!commit) selectedSuggestion = previousSelection;
    else if (previousSelection !== selectedSuggestion) forgetCheckedHouse();
    previousSelection = null;
    editing = false;
    delete panel.dataset.editing;
    if (mobileOpen) submitButton.before(addressInput.parentElement, hintRegion, retrySuggestions);
    addressInput.value = selectedSuggestion?.value || '';
    setConfirmed(!!selectedSuggestion);
    if (selectedSuggestion) showSelectedAddress();
    else setAddressHint('');
    if (selection) {
      selection.hidden = !selectedSuggestion;
      if (selectedSuggestion) {
        selection.querySelector('[data-selection-value]').textContent = selectedSuggestion.value;
        triggerOwner.after(selection);
      }
    }
    opener = selectedSuggestion ? (externalCheck || submitButton) : (mobileOpen || triggerOwner);
    if (panel.open) panel.close();
    const focus = !commit && mobileOpen ? mobileOpen : opener;
    (mobileOpen && !narrow() && focus === mobileOpen ? addressInput : focus)?.focus();
  };

  const startEdit = (focusInput, message = '') => {
    if (editing) {
      if (panel.open) return;
      finishEdit(false);
    }
    invalidateChecks();
    dismissSuggestions();
    previousSelection = selectedSuggestion;
    editing = true;
    panel.dataset.editing = 'true';
    if (mobileOpen) panel.querySelector('[data-address-editor]').append(addressInput.parentElement, hintRegion, retrySuggestions);
    setConfirmed(!!selectedSuggestion);
    setAddressHint(message, message ? 'error' : '');
    if (!panel.open) panel.showModal();
    if (focusInput) addressInput.focus({ preventScroll: true });
    if (!selectedSuggestion && !message && addressInput.value.trim().length >= 3) requestSuggestions();
  };

  mobileOpen?.addEventListener('click', () => startEdit(true));
  if (mobileOpen) form.querySelector('label[for="' + addressInput.id + '"]')?.addEventListener('click', event => {
    if (!narrow()) return;
    event.preventDefault();
    startEdit(true);
  });
  panel?.addEventListener('close', () => { if (!panel.open && editing) finishEdit(false); });
  selection?.querySelector('[data-selection-edit]').addEventListener('click', () => startEdit(true));

  const returnToAddress = (message = '') => {
    if (resultDialog.open) resultDialog.close();
    if (panel && (narrow() || hasExternalSelection())) {
      if (!selectedSuggestion && selection) selection.hidden = true;
      startEdit(true, message);
      return;
    }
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

    ].filter((part) => typeof part === 'string' && part.trim());
    const secondaryParts = [
      data.city_with_type,
      data.city_district_with_type,
      data.settlement_with_type,
      ...(!data.city_with_type && !data.settlement_with_type ? [data.area_with_type, data.region_with_type] : []),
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
      setAddressHint('Не удалось проверить этот дом. Выберите другой вариант из списка.', 'error');
      addressInput.focus();
      return;
    }
    if (!hasHouseNumber(suggestion)) {
      selectedSuggestion = null;
      setConfirmed(false);
      addressInput.value = suggestion.value.trimEnd() + ', ';
      setAddressHint('Укажите номер дома.', 'info');
      addressInput.focus({ preventScroll: true });
      addressInput.setSelectionRange?.(addressInput.value.length, addressInput.value.length);
      return;
    }
    selectedSuggestion = suggestion;
    if (editing) { finishEdit(true); return; }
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

  const renderSuggestions = (items, query) => {
    clearSuggestions();
    const choices = items.filter(suggestion => typeof suggestion?.value === 'string' && suggestion.value !== rejectedAddress);
    if (choices.length === 0) {
      setAddressHint('Адрес не найден. Проверьте город, улицу и номер дома.', 'info');
      return;
    }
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
      option.addEventListener('mousedown', event => event.preventDefault());
      option.addEventListener('click', () => selectSuggestion(suggestion));
      suggestionList.append(option);
    }
    suggestionList.hidden = suggestionList.querySelectorAll('[role="option"]').length === 0;
    addressInput.setAttribute('aria-expanded', String(!suggestionList.hidden));
    if (!suggestionList.hidden) {
      setAddressHint(`Найдено адресов: ${choices.slice(0, 5).length}`);
      suggestionList.scrollTop = 0;
      layout.fit();
    }
  };

  const cacheSuggestions = (key, items) => {
    if (suggestionCache.size >= SUGGESTION_CACHE_LIMIT && !suggestionCache.has(key)) {
      suggestionCache.delete(suggestionCache.keys().next().value);
    }
    suggestionCache.set(key, items);
  };

  const showRetry = () => {
    if (!retrySuggestions) return;
    retrySuggestions.hidden = false;
    const remaining = retryAt - Date.now();
    retrySuggestions.disabled = remaining > 0;
    if (remaining > 0) {
      setAddressHint(retryMessage(retryKnown ? Math.ceil(remaining / 1000) : null), 'error');
      retryTimer = setTimeout(showRetry, Math.min(remaining, 1000));
    } else if (retryAt) {
      setAddressHint('', '');
      retryAt = 0;
    }
  };

  const requestSuggestions = () => {
    if (!addressInputStarted && addressInput.value.trim()) {
      addressInputStarted = true;
      trackGoal('address_input_started', { form: entryDialog ? 'address_dialog' : 'address_inline' });
    }
    if (!editing) forgetCheckedHouse();
    selectedSuggestion = null;
    invalidateChecks();
    setConfirmed(false);
    dismissSuggestions(false);
    const requestVersion = suggestionGate.next();
    const query = addressInput.value.trim();
    if (query.length < 3) {
      clearSuggestions();
      setAddressHint('');
      return;
    }
    const cacheKey = `${form.dataset.citySlug || ''}:${query.replace(/\s+/g, ' ').toLocaleLowerCase('ru-RU')}`;
    if (suggestionCache.has(cacheKey)) {
      renderSuggestions(suggestionCache.get(cacheKey), query);
      return;
    }
    if (retryAt > Date.now()) {
      showRetry();
      return;
    }
    setAddressHint('', 'searching');
    spinnerTimer = setTimeout(() => {
      if (spinner && suggestionGate.isCurrent(requestVersion)) spinner.hidden = false;
    }, 400);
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
          if (!suggestionGate.isCurrent(requestVersion)) return;
          if (response.status === 429) {
            const seconds = retryAfterSeconds(response);
            retryKnown = seconds != null;
            retryAt = Date.now() + (seconds ?? 5) * 1000;
          }
          const responseError = new Error(suggestionErrorMessage(response));
          responseError.retryable = response.status === 429 || response.status >= 500;
          responseError.name = 'AddressSuggestionResponseError';
          throw responseError;
        }
        const payload = await response.json();
        if (!Array.isArray(payload?.suggestions)) throw new Error('Invalid suggestions response');
        const suggestions = payload.suggestions;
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
            : 'Не удалось загрузить подсказки.',
          'error',
        );
        if (error?.retryable !== false) showRetry();
      } finally {
        if (suggestionController === controller) suggestionController = null;
      }
    }, SUGGESTION_DEBOUNCE_MS);
  };

  addressInput.addEventListener('input', requestSuggestions);
  addressInput.addEventListener('click', () => {
    if (suggestionList.hidden && !selectedSuggestion && !suggestionController && addressInput.value.trim().length >= 3 && hintRegion.dataset.state !== 'searching') requestSuggestions();
  });
  retrySuggestions?.addEventListener('click', () => {
    addressInput.focus({ preventScroll: true });
    requestSuggestions();
  });
  summaryClear?.addEventListener('click', () => {
    addressInput.value = '';
    requestSuggestions();
    mobileOpen.focus();
  });
  clearAddress?.addEventListener('click', () => {
    addressInput.value = '';
    requestSuggestions();
    addressInput.focus({ preventScroll: true });
  });

  addressInput.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Enter' && (editing || !selectedSuggestion) && activeSuggestionIndex < 0) {
      event.preventDefault();
      if (addressInput.value.trim().length >= 3 && !hintRegion.dataset.state) {
        setAddressHint('Выберите адрес с номером дома из списка.', 'error');
      }
      return;
    }
    if (event.key === 'Tab' && !editing && retrySuggestions?.hidden !== false) {
      dismissSuggestions();
      if (!selectedSuggestion && hintRegion.dataset.state === 'searching') setAddressHint('');
      return;
    }
    if (event.key === 'Escape' && hintRegion.dataset.state === 'searching') {
      dismissSuggestions();
      setAddressHint('');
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
      setAddressHint('');
    }
  });

  document.addEventListener('pointerdown', (event) => {
    if (!editing && event.target instanceof Node && event.target !== addressInput && !suggestionList.contains(event.target) && !retrySuggestions?.contains(event.target)) {
      dismissSuggestions();
      if (!selectedSuggestion && hintRegion.dataset.state === 'searching') setAddressHint('');
    }
  });

  const checkAddress = async () => {
    if (checkController || editing) return;
    if (coverageLimit > Date.now()) { renderTechnicalError(); return; }
    if (!selectedSuggestion || selectedSuggestion.value !== addressInput.value.trim() || !hasHouseNumber(selectedSuggestion)) {
      setConfirmed(false);
      setAddressHint('Выберите адрес с номером дома из списка.', 'error');
      addressInput.focus();
      return;
    }
    invalidateLead();
    if (newIntake) {
      const current = cityContext();
      houseSession = tabHouse(siteSlug, current.routeCity?.slug || current.confirmed?.slug);
      houseSession.clear();
    }
    const requestVersion = checkGate.next();
    const controller = new AbortController();
    checkController = controller;
    startWaiting(requestVersion);
    submitButton.disabled = true;
    submitButton.textContent = 'Проверяем…';
    if (externalCheck) {
      externalCheck.disabled = true;
      externalCheck.textContent = 'Проверяем…';
    }
    formResult.textContent = '';
    try {
      addressInputStarted = false;
      trackGoal('address_check_started', { ...trackingParams(), form: entryDialog ? 'address_dialog' : 'address_inline' });
      const requestedAt = Date.now();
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
          addressSession: houseSession?.id,
          suggestion: selectedSuggestion,
          objectType: 'apartment',
          website: form.elements.website?.value || '',
        }),
      });
      if (response.status === 429) {
        if (!canShowCheck(requestVersion)) return;
        const wait = retryAfterSeconds(response);
        coverageLimit = Date.now() + (wait ?? 5) * 1000;
        coverageKnown = wait != null;
        renderTechnicalError();
        return;
      }
      if (response.status === 422) {
        if (canShowCheck(requestVersion)) {
          rejectedAddress = selectedSuggestion.value;
          selectedSuggestion = null;
          setConfirmed(false);
          dismissSuggestions();
          returnToAddress('Не удалось проверить этот дом. Выберите другой вариант из списка.');
        }
        return;
      }
      if (!response.ok) throw new Error('Не удалось выполнить проверку. Попробуйте еще раз.');
      const rawCheck = await response.json();
      const check = readAddressCheckResponse(rawCheck);
      if (!check) throw new Error('Сервис проверки вернул некорректный ответ. Попробуйте еще раз.');
      if (!canShowCheck(requestVersion)) return;
      if (newIntake && check.outcome === 'TARGET_AVAILABLE') {
        const receipt = houseSession.save(rawCheck, requestedAt);
        if (!receipt) { renderTechnicalError(); return; }
        savedHouseId = receipt.checkId;
        if (form.dataset.tariffSlug && form.dataset.citySlug !== check.citySlug) {
          returnToAddress('По этому адресу действуют тарифы другого города. Выберите тариф для города подключения.');
          return;
        }
        check.addressProof = receipt.addressProof;
      }
      if (check.type === 'technical_error') renderTechnicalError();
      else renderBusinessResult(check);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (!canShowCheck(requestVersion)) return;
      renderTechnicalError();
    } finally {
      if (checkGate.isCurrent(requestVersion)) {
        stopWaiting();
        submitButton.disabled = !selectedSuggestion;
        if (externalCheck) {
          externalCheck.disabled = !selectedSuggestion;
          externalCheck.textContent = 'Проверить адрес';
        }
        submitButton.textContent = submitButton.dataset.submitLabel || 'Проверить адрес';
      }
      if (checkController === controller) checkController = null;
    }
  };

  externalCheck?.addEventListener('click', () => {
    if (!hasExternalSelection()) return;
    opener = externalCheck;
    void checkAddress();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (editing || (entryDialog && !entryDialog.open)) return;
    if (!entryDialog) opener = submitButton;
    void checkAddress();
  });

  for (const trigger of document.querySelectorAll(`[data-address-dialog-trigger="${root.dataset.entryDialogId}"]`)) {
    trigger.addEventListener('click', () => {
      const menu = trigger.closest('dialog');
      opener = menu && menu !== entryDialog ? document.querySelector('[data-menu-trigger]') || trigger : trigger;
      if (menu && menu !== entryDialog) menu.close();
      const nextCitySlug = trigger.dataset.citySlug || initialContext.citySlug;
      currentTariff = parseSummary(trigger.dataset.tariffSummary) || parseSummary(initialContext.tariffSummary);
      const tariffSlug = trigger.dataset.tariffSlug || currentTariff?.slug || '';
      const previousService = form.dataset.serviceType;
      form.dataset.serviceType = trigger.dataset.serviceType || currentTariff?.serviceType || initialContext.serviceType;
      const changed = nextCitySlug !== form.dataset.citySlug || (triggerOwner && triggerOwner !== trigger)
        || tariffSlug !== (form.dataset.tariffSlug || '') || form.dataset.serviceType !== previousService;
      triggerOwner = trigger;
      if (changed) {
        if (selection) selection.hidden = true;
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
      form.dataset.tariffSlug = tariffSlug;
      applyQuoteToTariff();
      if (selection && narrow()) { startEdit(false); return; }
      if (selection) selection.hidden = true;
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
    resultDialog.close();
    if (entryDialog && !hasExternalSelection()) {
      entryDialog.showModal();
      if (!narrow()) addressInput.focus();
    }
    void checkAddress();
  });

  const restoreOpener = () => opener?.focus();
  entryDialog?.addEventListener('close', () => {
    if (!entryDialog.open && !resultDialog.open && !hasExternalSelection()) {
      dismissSuggestions();
      invalidateChecks();
      setConfirmed(Boolean(selectedSuggestion));
      restoreOpener();
    }
  });
  resultDialog.addEventListener('close', () => {
    if (!resultDialog.open) invalidateLead();
    if (!panel?.open && !resultDialog.open && !checkController && document.activeElement !== addressInput) restoreOpener();
  });

  phoneInput?.addEventListener('focus', () => episode.open());
  consentInput?.addEventListener('change', () => episode.open());

  consentInput?.addEventListener('change', updateLeadReady);
  leadForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!resultDialog.open || !verifiedCheck || leadSubmitting || !phoneInput || !leadSubmit || !leadResult || (leadSuccess && !leadSuccess.hidden)) return;
    if (quoteState() === 'loading') return;
    if (quoteState() === 'error') {
      window.dispatchEvent(new CustomEvent('tariff-quote-retry', { detail: { dialogId: quoteContextId } }));
      return;
    }
    if (newIntake && houseSession?.read()?.checkId !== verifiedCheck.id) {
      returnToAddress('Подтвердите адрес ещё раз.');
      return;
    }
    const phone = readLeadPhone(phoneInput, phoneError, consentInput);
    if (!phone) return;
    const controller = new AbortController();
    leadSubmitting = controller;
    const isCurrent = () => leadSubmitting === controller && resultDialog.open;
    const check = verifiedCheck;
    retryLabel = false;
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
        preparingQuote = controller;
        updateLeadReady();
        const quote = await fetchTariffQuote(`${apiUrl}/public/sites/${encodeURIComponent(siteSlug)}/cities/${encodeURIComponent(citySlug)}/tariffs/${encodeURIComponent(selectedTariffSlug)}/quote`, {}, controller.signal);
        if (controller.signal.aborted) throw controller.signal.reason;
        if (preparingQuote === controller) preparingQuote = null;
        updateLeadReady();
        configuration = { selection: quote.selection, fingerprint: quote.fingerprint };
      }
      if (!isCurrent()) return;
      const signature = JSON.stringify([phone, check.id, citySlug, tariffSlug, configuration?.fingerprint]);
      if (signature !== submittedSignature) submissionKey = null;
      submittedSignature = signature;
      const key = submissionKey ||= createSubmissionKey();
      const response = await fetch(`${apiUrl}/leads`, {
        method: 'POST',
        signal: AbortSignal.timeout(20000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          siteSlug,
          citySlug: newIntake ? check.citySlug : citySlug || undefined,
          ...(newIntake ? { addressSession: houseSession.id, addressProof: check.addressProof, placement: 'address_result' } : {}),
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
      const lead = await readReceipt(response);
      trackGoal('lead_created', { ...goalParams, form: 'address', lead_kind: 'new_connection' }, lead.id);
      initializeSubscriberDecisionPolling(apiUrl).accepted(lead.id, key, lead.subscriberMode === true);
      if (!isCurrent()) return;
      refreshPhone?.reset();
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
      if (error?.code === 'ADDRESS_RECHECK_REQUIRED') { returnToAddress('Подтвердите адрес ещё раз.'); return; }
      const stale = error?.message === quoteChanged;
      leadResult.textContent = stale ? quoteChanged : preparingQuote ? quoteFailed : submissionError(error);
      leadResult.dataset.state = 'error';
      retryLabel = true;
      if (stale && !preparingQuote && hasQuote()) {
        window.dispatchEvent(new CustomEvent('tariff-quote-retry', { detail: { dialogId: quoteContextId } }));
      }
    } finally {
      if (preparingQuote === controller) preparingQuote = null;
      if (isCurrent()) {
        leadSubmitting = null;
        if (!leadSuccess || leadSuccess.hidden) { phoneInput.disabled = consentInput.disabled = false; updateLeadReady(); }
        else if (leadSpinner) leadSpinner.hidden = true;
      }
    }
  });
  resultDialog.querySelector('[data-lead-success-close]')?.addEventListener('click', () => resultDialog.close());

  setConfirmed(false);
}

export function initializeAddressChecks() {
  for (const root of document.querySelectorAll('[data-address-check-root]')) initializeRoot(root);
}
