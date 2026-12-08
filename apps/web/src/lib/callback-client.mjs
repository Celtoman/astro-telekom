import { formEpisode, goalPlacement, trackGoal } from './metrika-events.mjs';
import { createSubmissionKey, formatRussianPhone, normalizeRussianPhone, hasInvalidRussianMobilePrefix } from './address-check-flow.mjs';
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
  let sending = false, key = null, opener = null, mode = 'new', done = false;
  let selectedTariff = null, selectedRouter = '', selectedMovix = null, submittedSignature = null;
  let placement = 'page';
  const params = () => ({ tariff_slug: selectedTariff?.slug, placement });
  const episode = formEpisode('callback', params);
  const update = () => { submit.disabled = sending || !consent.checked || !normalizeRussianPhone(phone.value); };
  const switchMode = (next) => {
    mode = next;
    for (const button of audience.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.callbackMode === next));
    form.hidden = next === 'existing'; dialog.querySelector('[data-callback-support]').hidden = next !== 'existing';
    dialog.querySelector('#callback-title').textContent = next === 'existing'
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
    if (done || router !== selectedRouter || movix?.key !== selectedMovix?.key) {
      error.hidden = true;
      label.textContent = movix ? 'Отправить заявку' : router ? 'Оставить заявку' : 'Заказать звонок';
    }
    if (done) {
      done = false; form.reset(); key = null; phoneError.hidden = true;
      phone.setAttribute('aria-invalid', 'false'); spinner.hidden = true;
      dialog.querySelector('[data-callback-success]').hidden = true;
    }
    selectedRouter = router;
    selectedMovix = movix;
    if (movix) dialog.dataset.movixCallback = '';
    else delete dialog.dataset.movixCallback;
    selectedTariff = !movix && !router && target.dataset.callbackTariffSlug ? { slug: target.dataset.callbackTariffSlug, name: target.dataset.callbackTariffName || target.dataset.callbackTariffSlug, citySlug: target.dataset.callbackCitySlug || dialog.dataset.citySlug, cityName: target.dataset.callbackCityName || target.dataset.callbackCitySlug || '' } : null;
    audience.hidden = Boolean(movix || router);
    intro.textContent = movix ? movix.intro : router ? 'Оставьте телефон. Специалист перезвонит, чтобы обсудить с вами роутер и условия покупки.' : defaultIntro;
    question.placeholder = movix ? 'Например, когда можно получить приставку?' : router ? 'Например: как получить роутер?' : defaultPlaceholder;
    successCopy.textContent = movix ? movix.confirmation : router ? 'Специалист перезвонит и уточнит условия покупки роутера.' : defaultSuccessCopy;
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
    switchMode('new');
    update();
    if (!dialog.open) {
      dialog.showModal();
      episode.reset();
      episode.open();
    }
    phone.focus();
  });
  for (const button of audience.querySelectorAll('button')) button.addEventListener('click', () => { if (!sending && !selectedRouter && !selectedMovix) switchMode(button.dataset.callbackMode); });
  phone.addEventListener('input', () => { phone.value = formatRussianPhone(phone.value); episode.phone(normalizeRussianPhone(phone.value)); const invalid = hasInvalidRussianMobilePrefix(phone.value); phoneError.hidden = !invalid; phone.setAttribute('aria-invalid', String(invalid)); update(); });
  phone.addEventListener('blur', () => { if (phone.value && !normalizeRussianPhone(phone.value)) { phoneError.hidden = false; phone.setAttribute('aria-invalid', 'true'); } });
  consent.addEventListener('change', update);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const normalized = normalizeRussianPhone(phone.value);
    if (sending || mode !== 'new' || !normalized || !consent.checked) return;
    sending = true; update(); phone.disabled = question.disabled = consent.disabled = true;
    for (const button of audience.querySelectorAll('button')) button.disabled = true;
    label.textContent = 'Отправляем…'; spinner.hidden = false; error.hidden = true;
    const signature = JSON.stringify([normalized, question.value.trim(), selectedTariff?.slug, selectedTariff?.citySlug || dialog.dataset.citySlug, selectedMovix?.key]);
    if (submittedSignature !== signature) key = null;
    submittedSignature = signature;
    key ||= createSubmissionKey();
    try {
      let session;
      try { session = sessionForLead(sessionStorage, location.href, document.referrer); } catch { session = sessionForLead(null, location.href, document.referrer); }
      const { timeOnSiteSeconds, ...sessionContext } = session;
      const saved = await sendCallbackRequest(dialog.dataset.apiUrl, { siteSlug: dialog.dataset.siteSlug, citySlug: selectedMovix ? undefined : selectedTariff?.citySlug || dialog.dataset.citySlug || undefined, tariffSlug: selectedTariff?.slug, movixModelKey: selectedMovix?.key, phone: normalized, comment: question.value.trim() || undefined, submissionKey: key, consentVersion: form.dataset.consentVersion, consentAccepted: true, formName: selectedMovix ? 'movix-order' : 'callback-dialog', session: sessionContext, timeOnSiteSeconds, website: form.elements.website.value });
      episode.saved(saved.id, 'callback_consultation');
      done = true; form.hidden = audience.hidden = true; dialog.querySelector('[data-callback-success]').hidden = false;
      dialog.querySelector('#callback-title').textContent = 'Заявка отправлена';
      const icon = dialog.querySelector('[data-callback-icon]'); icon.dataset.mode = 'success'; icon.querySelector('img').src = dialog.dataset.successIcon;
      dialog.querySelector('[data-callback-success] button').focus();
    } catch (failure) { error.hidden = false; error.textContent = failure.name === 'TimeoutError' ? 'Подтверждение не получено. Повторите отправку — повторная заявка не создастся.' : failure.message || 'Не удалось отправить заявку. Повторите попытку.'; label.textContent = 'Попробовать ещё раз'; }
    finally { sending = false; phone.disabled = question.disabled = consent.disabled = false; for (const button of audience.querySelectorAll('button')) button.disabled = false; spinner.hidden = true; update(); if (!done) error.focus(); }
  });
  dialog.addEventListener('close', () => opener?.focus());
  update();
  if (new URL(location.href).searchParams.get('callback') === '1') { opener = document.querySelector('[data-callback-trigger]'); dialog.showModal(); episode.open(); phone.focus(); }
}
