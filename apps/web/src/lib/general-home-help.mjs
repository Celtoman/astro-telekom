import { formEpisode } from './metrika-events.mjs';
import { createSubmissionKey } from './address-check-flow.mjs';
import { submissionError } from './public-form-messages.mjs';
import { bindConsent, bindContactPhone, readLeadPhone } from './contact-phone.mjs';
import { sessionForLead } from './session-attribution.mjs';
import { cityContext } from './city-context.mjs';
import { sendCallbackRequest } from './callback-request.mjs';

export function initializeConnectionHelp(root = document) {
  for (const form of root.querySelectorAll('[data-home-callback-form]')) {
    if (form.dataset.ready) continue;
    form.dataset.ready = 'true';
    const phone = form.elements.phone, consent = form.elements.consent, submit = form.querySelector('[type=submit]');
    const label = submit.querySelector('span'), error = form.querySelector('[data-home-callback-error]');
    const phoneError = form.querySelector('[data-home-phone-error]'), success = form.parentElement.querySelector('[data-home-callback-success]');
    const spinner = submit.querySelector('[data-help-spinner]');
    const defaultLabel = label.textContent;
    let sending = false, key = null, submittedPhone = null;
    const episode = formEpisode('help', () => ({ placement: 'inline' }));
    phone.addEventListener('focus', () => episode.open());
    consent.addEventListener('change', () => episode.open());
    const update = () => { submit.disabled = sending; if (spinner) spinner.hidden = !sending; };
    phone.disabled = consent.disabled = false;
    bindConsent(consent);
    bindContactPhone(phone, phoneError, normalized => {
      episode.open();
      episode.phone(normalized);
      if (!sending && !error.hidden) { error.hidden = true; label.textContent = defaultLabel; form.dataset.state = 'Default'; }
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (sending || form.hidden) return;
      const normalized = readLeadPhone(phone, phoneError, consent);
      if (!normalized) return;
      sending = true; update(); phone.disabled = consent.disabled = true;
      form.setAttribute('aria-busy', 'true'); form.dataset.state = 'Sending';
      label.textContent = 'Отправляем…'; error.hidden = true;
      if (submittedPhone !== normalized) key = null;
      key ||= createSubmissionKey(); submittedPhone = normalized;
      try {
        let session;
        try { session = sessionForLead(sessionStorage, location.href, document.referrer); } catch { session = sessionForLead(null, location.href, document.referrer); }
        const { timeOnSiteSeconds, ...sessionContext } = session;
        const context = cityContext();
        const saved = await sendCallbackRequest(form.dataset.apiUrl, { siteSlug: form.dataset.siteSlug, citySlug: context.routeCity?.slug || context.confirmed?.slug, phone: normalized, submissionKey: key, consentVersion: form.dataset.consentVersion, consentAccepted: true, formName: 'home-connection-help', session: sessionContext, timeOnSiteSeconds, website: form.elements.website.value });
        episode.saved(saved.id, 'callback_consultation');
        form.dataset.state = 'Success'; form.hidden = true; success.hidden = false; success.focus();
      } catch (failure) {
        form.dataset.state = 'Error'; error.hidden = false;
        error.textContent = submissionError(failure);
        label.textContent = 'Попробовать ещё раз'; error.focus();
      } finally {
        sending = false; phone.disabled = consent.disabled = false; form.setAttribute('aria-busy', 'false'); update();
      }
    });
    update();
  }
}
