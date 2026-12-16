import { readReceipt } from './public-form-messages.mjs';
/** Only explicitly selected public fields may leave the form. */
export async function sendCallbackRequest(apiUrl, payload) {
  const { siteSlug, citySlug, tariffSlug, movixModelKey, phone, comment, submissionKey, consentVersion, consentAccepted, formName, session, timeOnSiteSeconds, website } = payload;
  if (consentAccepted !== true) throw new Error('Подтвердите согласие на обработку персональных данных.');
  const response = await fetch(`${apiUrl}/leads`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20000),
    body: JSON.stringify({ siteSlug,
      ...(payload.addressProof ? {
        addressProof: payload.addressProof, addressSession: payload.addressSession, addressCheckId: payload.addressCheckId,
        pageSlug: payload.pageSlug, pageScope: payload.pageScope, placement: payload.placement,
        routerModelKey: payload.routerModelKey, interestCitySlug: payload.interestCitySlug,
        interestTariffSlug: payload.interestTariffSlug,
      } : {}),
      citySlug: citySlug || undefined, tariffSlug: tariffSlug || undefined, movixModelKey: movixModelKey || undefined, reasonCode: 'callback_consultation', phone, comment: comment || undefined, submissionKey, consentVersion, consentAccepted, formName, session, timeOnSiteSeconds, website }),
  });
  return readReceipt(response);
}
