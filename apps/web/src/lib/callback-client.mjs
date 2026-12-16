import { bindHouseField } from './house-field.mjs';
import { formEpisode, goalPlacement, trackGoal } from './metrika-events.mjs';
import { createSubmissionKey } from './address-check-flow.mjs';
import { submissionError } from './public-form-messages.mjs';
import { bindConsent, bindContactPhone, readLeadPhone } from './contact-phone.mjs';
import { sessionForLead } from './session-attribution.mjs';
import { sendCallbackRequest } from './callback-request.mjs';
export function initializeCallbackDialog() {
  const dialog = document.querySelector('[data-callback-dialog]');
  if (!dialog || dialog.dataset.ready) return;
  dialog.dataset.ready = 'true';
  const form = dialog.querySelector('[data-callback-form]');
  const phone = form.elements.phone, question = form.elements.comment, consent = form.elements.consent;
  const submit = form.querySelector('[type=submit]'), label = form.querySelector('[data-callback-submit-label]');
  const error = form.querySelector('[data-callback-error]'), phoneError = form.querySelector('[data-callback-phone-error]');
  const spinner = form.querySelector('[data-callback-spinner]'), audience = dialog.querySelector('[data-callback-audience]');
  const context = form.querySelector('[data-callback-context]'), intro = form.querySelector('[data-callback-intro]');
  const successCopy = dialog.querySelector('[data-callback-success-copy]');
  const defaultIntro = intro.textContent, defaultPlaceholder = question.placeholder, defaultSuccessCopy = successCopy.textContent;
  const questionGroup = form.querySelector('[data-callback-question]');
  const questionToggle = form.querySelector('[data-callback-question-toggle]');
  const questionError = form.querySelector('[data-question-error]');
  // HTML maxlength counts UTF-16 units and silently truncates pasted questions.
  const validateQuestion = () => {
    const excess = Array.from(question.value).length - 500;
    question.setAttribute('aria-invalid', String(excess > 0));
    if (questionError) {
      questionError.hidden = excess <= 0;
      if (excess > 0) questionError.textContent = `Сократите вопрос до 500 символов. Лишних символов — ${excess}.`;
    }
    return excess <= 0;
  };
  let sending = false, key = null, opener = null, mode = 'new', done = false;
  let orderContext = JSON.stringify([null, '', null, dialog.dataset.citySlug]);
  const showQuestion = (expanded) => {
    if (!questionGroup || !questionToggle) return;
    questionGroup.hidden = !expanded;
    questionToggle.hidden = expanded;
  };
  questionToggle?.addEventListener('click', () => { showQuestion(true); question.focus(); });
  let selectedTariff = null, selectedRouter = '', selectedMovix = null, submittedSignature = null;
  let placement = 'page', routerKey, checkedCity;
  const cityNote = form.querySelector('[data-offer-city-note]');
  function updateCityNote() {
    if (cityNote) cityNote.hidden = !(checkedCity && selectedTariff && selectedTariff.citySlug !== checkedCity);
  }
  const house = bindHouseField(form, { ...dialog.dataset, kind: 'callback',
    onChange(result) { checkedCity = result?.citySlug; updateCityNote(); } });
  const params = () => ({ tariff_slug: selectedTariff?.slug, placement });
  const episode = formEpisode('callback', params);
  const update = () => { submit.disabled = sending; };
  const title = dialog.querySelector('#callback-title');
  const clearConsent = bindConsent(consent);
  const clearFailure = () => {
    if (error.hidden || sending) return;
    error.hidden = true;
    label.textContent = selectedMovix ? 'Отправить заявку' : selectedRouter ? 'Оставить заявку' : 'Заказать звонок';
  };
  const refreshPhone = bindContactPhone(phone, phoneError, normalized => { episode.phone(normalized); clearFailure(); });
  question.addEventListener('input', () => { clearFailure(); validateQuestion(); });
  const switchMode = (next) => {
    mode = next;
    for (const button of audience.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.callbackMode === next));
    form.hidden = next === 'existing'; dialog.querySelector('[data-callback-support]').hidden = next !== 'existing';
    title.textContent = next === 'existing'
      ? 'Техническая поддержка' : selectedMovix ? `Заказать ${selectedMovix.name}` : selectedRouter ? 'Консультация по роутеру' : 'Заказать звонок';
    const icon = dialog.querySelector('[data-callback-icon]'); icon.dataset.mode = next;
    icon.querySelector('img').src = next === 'existing' ? dialog.dataset.supportIcon : dialog.dataset.callIcon;
  };
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-callback-trigger]') : null;
    if (!target) return;
    event.preventDefault();
    if (sending) return;
    placement = goalPlacement(target);
    if (target.dataset.callbackTariffSlug) trackGoal('tariff_connect_click', { tariff_slug: target.dataset.callbackTariffSlug, placement });
    const menu = target.closest('dialog');
    const movix = target.dataset.callbackMovixKey ? {
      key: target.dataset.callbackMovixKey, name: target.dataset.callbackMovixName, price: target.dataset.callbackMovixPrice,
      intro: target.dataset.callbackMovixIntro, confirmation: target.dataset.callbackMovixConfirmation,
    } : null;
    opener = menu?.matches('[data-movix-detail]') && movix
      ? [...document.querySelectorAll('[data-movix-details]')].find(button => button.dataset.movixDetails === movix.key) ?? target
      : menu?.matches('[data-tariff-payments]') ? document.querySelector('.tariff-fixed-quote:not([hidden]) [aria-controls="tariff-payments"]') ?? document.querySelector('.tariff-inline-payments') ?? target
      : menu ? document.querySelector('[data-menu-trigger]') : target;
    menu?.close();
    const router = target.dataset.callbackRouterName || '';
    const nextOrderContext = JSON.stringify([movix?.key, router, target.dataset.callbackTariffSlug, target.dataset.callbackCitySlug || dialog.dataset.citySlug]);
    const changedOrder = nextOrderContext !== orderContext;
    if (changedOrder || done) {
      error.hidden = true;
      label.textContent = movix ? 'Отправить заявку' : router ? 'Оставить заявку' : 'Заказать звонок';
    }
    if (done) {
      done = false; form.reset(); refreshPhone.reset(); key = null; phoneError.hidden = true;
      phone.setAttribute('aria-invalid', 'false'); spinner.hidden = true;
      dialog.querySelector('[data-callback-success]').hidden = true;
    }
    if (changedOrder) {
      key = null;
      submittedSignature = null;
      question.value = '';
      consent.checked = false;
      clearConsent?.();
    }
    orderContext = nextOrderContext;
    validateQuestion();
    showQuestion(Boolean(question.value));
    refreshPhone();
    selectedRouter = router;
    routerKey = router ? target.dataset.callbackRouterKey : undefined;
    selectedMovix = movix;
    if (movix) dialog.dataset.movixCallback = '';
    else delete dialog.dataset.movixCallback;
    selectedTariff = !movix && !router && target.dataset.callbackTariffSlug ? { slug: target.dataset.callbackTariffSlug, name: target.dataset.callbackTariffName || target.dataset.callbackTariffSlug, citySlug: target.dataset.callbackCitySlug || dialog.dataset.citySlug, cityName: target.dataset.callbackCityName || target.dataset.callbackCitySlug || '' } : null;
    audience.hidden = Boolean(movix || router);
    intro.textContent = movix ? movix.intro : router ? 'Перезвоним и ответим на ваши вопросы о роутере и условиях покупки.'
      : selectedTariff ? 'Перезвоним и ответим на ваши вопросы о тарифе и подключении.' : defaultIntro;
    question.placeholder = movix ? 'Например, как получить приставку?' : router ? 'Например, как получить роутер?' : defaultPlaceholder;
    successCopy.textContent = movix ? movix.confirmation : router ? 'Спасибо за обращение! Специалист перезвонит и расскажет об условиях покупки роутера.' : defaultSuccessCopy;
    if (context) {
      context.hidden = !movix && !router && !selectedTariff;
      if (movix) {
        const name = document.createElement('strong');
        name.textContent = movix.name;
        const price = document.createElement('span');
        price.textContent = movix.price;
        context.replaceChildren(name, price);
      } else {
        context.textContent = router ? `Выбранный роутер: ${router}` :
          selectedTariff ? `Выбранный тариф: ${selectedTariff.name}. Город: ${selectedTariff.cityName}.` : '';
      }
    }
    house?.refresh();
    updateCityNote();
    switchMode('new');
    update();
    if (!dialog.open) {
      dialog.showModal();
      episode.reset();
      episode.open();
    }
    title.focus({ preventScroll: true });
    const scroll = dialog.querySelector('.flow-scroll');
    if (scroll) scroll.scrollTop = 0;
  });
  for (const button of audience.querySelectorAll('button')) button.addEventListener('click', () => { if (!sending && !selectedRouter && !selectedMovix) switchMode(button.dataset.callbackMode); });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (sending || mode !== 'new' || done) return;
    const verified = house?.read();
    if (house && !verified) return;
    const normalized = readLeadPhone(phone, phoneError, consent);
    if (!normalized) return;
    if (!validateQuestion()) {
      showQuestion(true);
      question.focus();
      return;
    }
    sending = true; house?.lock(true); update(); phone.disabled = question.disabled = consent.disabled = true;
    for (const button of audience.querySelectorAll('button')) button.disabled = true;
    label.textContent = 'Отправляем…'; spinner.hidden = false; error.hidden = true;
    const signature = JSON.stringify([normalized, question.value, verified?.addressCheckId, placement, routerKey, selectedTariff?.slug, selectedTariff?.citySlug || dialog.dataset.citySlug, selectedMovix?.key]);
    if (submittedSignature !== signature) key = null;
    submittedSignature = signature;
    key ||= createSubmissionKey();
    try {
      let session;
      try { session = sessionForLead(sessionStorage, location.href, document.referrer); } catch { session = sessionForLead(null, location.href, document.referrer); }
      const { timeOnSiteSeconds, ...sessionContext } = session;
      const saved = await sendCallbackRequest(dialog.dataset.apiUrl, {
        siteSlug: dialog.dataset.siteSlug,
        ...(verified ? { ...verified, placement, routerModelKey: routerKey,
          interestCitySlug: selectedTariff?.citySlug, interestTariffSlug: selectedTariff?.slug,
          ...(routerKey || selectedMovix ? { pageScope: 'GLOBAL', pageSlug: routerKey ? 'wifi-router' : 'movix' } : {}),
        } : { citySlug: selectedMovix ? undefined : selectedTariff?.citySlug || dialog.dataset.citySlug || undefined, tariffSlug: selectedTariff?.slug }),
        movixModelKey: selectedMovix?.key, phone: normalized, comment: question.value.trim() ? question.value : undefined, submissionKey: key, consentVersion: form.dataset.consentVersion, consentAccepted: true, formName: selectedMovix ? 'movix-order' : 'callback-dialog', session: sessionContext, timeOnSiteSeconds, website: form.elements.website.value });
      episode.saved(saved.id, 'callback_consultation');
      done = true; form.hidden = audience.hidden = true; dialog.querySelector('[data-callback-success]').hidden = false;
      dialog.querySelector('#callback-title').textContent = 'Заявка отправлена';
      const icon = dialog.querySelector('[data-callback-icon]'); icon.dataset.mode = 'success'; icon.querySelector('img').src = dialog.dataset.successIcon;
      dialog.querySelector('[data-callback-success] button').focus();
    } catch (failure) {
      if (failure?.code === 'ADDRESS_RECHECK_REQUIRED' && house) { house.expire(); return; }
      error.hidden = false; error.textContent = submissionError(failure); label.textContent = 'Попробовать ещё раз'; }
    finally { sending = false; phone.disabled = question.disabled = consent.disabled = false; for (const button of audience.querySelectorAll('button')) button.disabled = false; spinner.hidden = true; update(); house?.lock(false); if (!done && !error.hidden) error.focus(); }
  });
  dialog.addEventListener('close', () => { house?.close(); if (!dialog.open) opener?.focus(); });
  update();
  if (new URL(location.href).searchParams.get('callback') === '1') { placement = 'link'; opener = document.querySelector('[data-callback-trigger]'); dialog.showModal(); episode.open(); title.focus({ preventScroll: true }); }
}
