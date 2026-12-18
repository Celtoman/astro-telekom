import { fetchTariffQuote } from '../lib/tariff-quote-request.mjs';
import { trackGoal } from '../lib/metrika-events.mjs';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { TariffDetailContent } from '../../../api/src/tariff-detail-content';

type Equipment = 'router' | 'tvbox';
type EquipmentMethod = 'NONE' | 'INSTALLMENT' | 'BUYOUT';
type Selection = Record<Equipment, EquipmentMethod> & { services: string[] };
type Charge = { code: string; title: string; amount: number | null };
type Payments = {
  charges: { monthly: Charge[]; oneTime: Charge[] };
  totals: { monthly: number; oneTime: number | null; knownOneTime: number };
};
type Quote = Payments & { fingerprint: string; selection: Selection };
type Texts = TariffDetailContent['texts'];

interface Props {
  apiUrl: string;
  siteSlug: string;
  citySlug: string;
  cityName: string;
  tariffSlug: string;
  tariffName: string;
  quoteContextId: string;
  texts: Texts;
  baseline: Payments;
  priorPrice: string | null;
  closeIcon?: ReactNode;
}

const initialSelection: Selection = { router: 'NONE', tvbox: 'NONE', services: [] };
const amountFormat = new Intl.NumberFormat('ru-RU');
const rubles = (amount: number) => `${amountFormat.format(amount)} ₽`;
const oneTimeAmount = (totals: Payments['totals']) => totals.oneTime === null
  ? totals.knownOneTime ? `${rubles(totals.knownOneTime)} + уточняется` : 'Уточняется'
  : rubles(totals.oneTime);

function publishQuote(dialogId: string, tariffSlug: string, quote: Quote | null, status = quote ? 'ready' : 'loading') {
  const detail = {
    dialogId, tariffSlug, status,
    configuration: quote ? { selection: quote.selection, fingerprint: quote.fingerprint } : null,
    quote,
  };
  const browser = window as Window & { __tariffQuoteCache?: Record<string, typeof detail> };
  (browser.__tariffQuoteCache ??= {})[dialogId] = detail;
  window.dispatchEvent(new CustomEvent('tariff-quote-updated', { detail }));
}

function ChargeList({ charges, labelledBy }: { charges: Charge[]; labelledBy: string }) {
  return <dl className="tariff-charge-list" aria-labelledby={labelledBy}>
    {charges.map((charge) => <div key={charge.code}>
      <dt>{charge.title}</dt>
      <dd>{charge.amount === null ? 'Уточняется' : rubles(charge.amount)}</dd>
    </div>)}
  </dl>;
}

function PaymentBreakdown({ payments, texts, priorPrice, showTotals = true }: { payments: Payments; texts: Texts; priorPrice: string | null; showTotals?: boolean }) {
  const paymentId = useId();
  return <>
    <div className="tariff-charge-group">
      <div className="tariff-payment-label"><span className="tariff-payment-title" id={`${paymentId}-monthly`}>{texts.monthlyTitle}</span>{showTotals && <strong>{rubles(payments.totals.monthly)}</strong>}</div>
      <ChargeList charges={payments.charges.monthly} labelledBy={`${paymentId}-monthly`} />
      {priorPrice && <p className="tariff-payment-note">Без акции {priorPrice}</p>}
      {payments.charges.monthly.some(({ code }) => code === 'router' || code === 'tvbox')
        && <p className="tariff-payment-note">{texts.installmentNote}</p>}
    </div>
    <div className="tariff-charge-group">
      <div className="tariff-payment-label"><span className="tariff-payment-title" id={`${paymentId}-oneTime`}>{texts.oneTimeTitle}</span>{showTotals && <strong>{oneTimeAmount(payments.totals)}</strong>}</div>
      <ChargeList charges={payments.charges.oneTime} labelledBy={`${paymentId}-oneTime`} />
    </div>
  </>;
}

export default function TariffConfigurator(props: Props) {
  const { apiUrl, siteSlug, citySlug, tariffSlug, quoteContextId, texts, baseline, priorPrice } = props;
  const [selection, setSelection] = useState(initialSelection);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [retry, setRetry] = useState(0);
  const [fixed, setFixed] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const paymentDialog = useRef<HTMLDialogElement>(null);
  const paymentHeading = useRef<HTMLDivElement>(null);
  const paymentOpener = useRef<HTMLButtonElement>(null);
  const generation = useRef(0);
  const changedOption = useRef<string | null>(null);

  useEffect(() => {
    const request = (event: Event) => {
      if ((event as CustomEvent).detail?.dialogId !== quoteContextId) return;
      setStatus('loading');
      publishQuote(quoteContextId, tariffSlug, null);
      setRetry(current => current + 1);
    };
    window.addEventListener('tariff-quote-retry', request);
    return () => window.removeEventListener('tariff-quote-retry', request);
  }, [quoteContextId, tariffSlug]);

  useEffect(() => {
    const root = panel.current?.closest('[data-tariff-detail]');
    if (!root) return;
    const onSelection = (event: Event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement)) return;
      const equipment = input.dataset.quoteEquipment;
      const service = input.dataset.quoteService;
      const method = input.value;
      if ((equipment === 'router' || equipment === 'tvbox')
        && (method === 'NONE' || method === 'INSTALLMENT' || method === 'BUYOUT')) {
        setSelection(previous => ({ ...previous, [equipment]: method }));
      } else if (service) {
        setSelection(previous => ({
          ...previous,
          services: input.checked ? [...new Set([...previous.services, service])] : previous.services.filter(code => code !== service),
        }));
      } else return;
      changedOption.current = equipment || 'service';
      generation.current += 1;
      setStatus('loading');
      publishQuote(quoteContextId, tariffSlug, null);
    };
    for (const input of root.querySelectorAll<HTMLInputElement>('[data-quote-equipment], [data-quote-service]')) {
      input.disabled = false;
      input.checked = input.dataset.quoteEquipment ? input.value === 'NONE' : false;
    }
    root.addEventListener('change', onSelection);
    return () => root.removeEventListener('change', onSelection);
  }, [quoteContextId, tariffSlug]);

  useEffect(() => {
    const controller = new AbortController();
    const request = ++generation.current;
    const path = ['public', 'sites', siteSlug, 'cities', citySlug, 'tariffs', tariffSlug, 'quote']
      .map(encodeURIComponent).join('/');
    publishQuote(quoteContextId, tariffSlug, null);
    const getQuote = async () => {
      try {
        const next = await fetchTariffQuote(`${apiUrl.replace(/\/$/, '')}/${path}`, selection, controller.signal) as Quote;
        if (controller.signal.aborted || request !== generation.current) return;
        setQuote(next);
        setStatus('ready');
        publishQuote(quoteContextId, tariffSlug, next);
        if (changedOption.current) {
          trackGoal('tariff_configuration_changed', { tariff_slug: tariffSlug, option: changedOption.current });
          changedOption.current = null;
        }
      } catch {
        if (controller.signal.aborted || request !== generation.current) return;
        setStatus('error');
        publishQuote(quoteContextId, tariffSlug, null, 'error');
      }
    };
    void getQuote();
    return () => controller.abort();
  }, [apiUrl, siteSlug, citySlug, tariffSlug, quoteContextId, selection, retry]);

  useEffect(() => {
    const root = panel.current?.closest('[data-tariff-detail]');
    const start = root?.querySelector('[data-tariff-quote-start]');
    const stop = root?.querySelector('[data-tariff-block="address"]');
    const media = window.matchMedia('(max-width: 1023px)');
    let frame = 0;
    const update = () => {
      frame = 0;
      const view = window.innerHeight;
      const visible = Boolean(media.matches && panel.current && start && stop
        && panel.current.getBoundingClientRect().bottom < 0
        && start.getBoundingClientRect().top < view * 0.7
        && stop.getBoundingClientRect().top > view);
      setFixed(visible);
      if (!media.matches && paymentDialog.current?.open) paymentDialog.current.close();
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    media.addEventListener('change', schedule);
    const observer = new ResizeObserver(schedule);
    if (root) observer.observe(root);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      media.removeEventListener('change', schedule);
    };
  }, []);

  // The initial amounts are part of the static document. An option changes the
  // displayed amounts only after the server returns the matching quote.
  const payments = status === 'ready' && quote ? quote : baseline;
  const available = status === 'ready' || (selection === initialSelection && status === 'loading');
  const openPayments = (opener: HTMLButtonElement) => {
    if (!paymentDialog.current || paymentDialog.current.open) return;
    paymentOpener.current = opener;
    paymentDialog.current.showModal();
    paymentHeading.current?.focus();
  };
  const restorePaymentFocus = () => {
    if (document.querySelector('dialog[open]')) return;
    const opener = paymentOpener.current;
    if (opener?.getClientRects().length) opener.focus();
    else if (opener) panel.current?.querySelector<HTMLElement>('#tariff-quote-title')?.focus();
  };
  const connect = {
    'data-callback-trigger': '',
    'data-callback-tariff-slug': tariffSlug,
    'data-callback-tariff-name': props.tariffName,
    'data-callback-city-slug': citySlug,
    'data-callback-city-name': props.cityName,
    'aria-haspopup': 'dialog' as const,
  };
  const feedback = status === 'error'
    ? <div className="tariff-quote-feedback"><p role="alert">Не удалось рассчитать стоимость.</p><button type="button" className="tariff-link-button" onClick={() => {
      setStatus('loading');
      setRetry(current => current + 1);
    }}>Повторить расчёт</button></div>
    : !available ? <p className="tariff-quote-feedback" role="status">Пересчитываем стоимость…</p> : null;

  return <>
    <div className="tariff-quote-panel" ref={panel} data-tariff-quote-panel aria-labelledby="tariff-quote-title" aria-busy={status === 'loading'}>
      <div className="tariff-quote-heading">
        <h2 id="tariff-quote-title" tabIndex={-1}>{texts.quoteTitle}</h2>
        {available && <strong>{rubles(payments.totals.monthly)}/мес</strong>}
        {available && <p className="tariff-compact-one-time">{texts.oneTimeTitle}: {oneTimeAmount(payments.totals)}</p>}
      </div>
      {feedback}
      {available && <PaymentBreakdown { ...{ payments, texts, priorPrice } } />}
      <div className="tariff-quote-actions">
        <button type="button" className="button tariff-connect" {...connect}>{texts.connectButton}</button>
        <a className="tariff-address-link" href="#address-check">{texts.addressButton}</a>
      </div>
      <button type="button" className="tariff-inline-payments tariff-link-button" aria-haspopup="dialog" aria-controls="tariff-payments"
        onClick={event => openPayments(event.currentTarget)}>{texts.paymentsTitle}</button>
      <p className="tariff-payment-note">{texts.quoteNote}</p>
    </div>
    <div className="tariff-fixed-quote" data-tariff-fixed-quote hidden={!fixed}>
      <div>
        <button type="button" className="tariff-payments-trigger" aria-haspopup="dialog" aria-controls="tariff-payments"
          onClick={event => openPayments(event.currentTarget)}>
          {available && <><strong>{rubles(payments.totals.monthly)}/мес</strong><small>{oneTimeAmount(payments.totals)} разово</small></>}
          <span>{texts.paymentsTitle}</span>
        </button>
        <button type="button" className="button tariff-connect" {...connect}>{texts.connectButton}</button>
      </div>
    </div>
    <dialog id="tariff-payments" className="tariff-payments-dialog" data-tariff-payments ref={paymentDialog} aria-labelledby="tariff-payments-title" onClose={restorePaymentFocus}>
      <div className="tariff-payments-header">
        <div className="dialog-title" id="tariff-payments-title" ref={paymentHeading} tabIndex={-1}>{texts.paymentsTitle}</div>
        <button type="button" className="tariff-payment-close" aria-label="Закрыть состав платежей" onClick={() => paymentDialog.current?.close()}>
          {props.closeIcon}
        </button>
      </div>
      {available && <dl className="tariff-payment-totals">
        <div><dt>В месяц</dt><dd>{rubles(payments.totals.monthly)}</dd></div>
        <div><dt>Разово</dt><dd>{oneTimeAmount(payments.totals)}</dd></div>
      </dl>}
      <div className="tariff-payments-scroll">
        {feedback}
        {available && <PaymentBreakdown {...{ payments, texts, priorPrice }} showTotals={false} />}
        <div className="tariff-quote-actions">
          <button type="button" className="button tariff-connect" {...connect}>{texts.connectButton}</button>
          <a className="tariff-address-link" href="#address-check" onClick={() => {
            paymentOpener.current = null;
            paymentDialog.current?.close();
          }}>{texts.addressButton}</a>
        </div>
        <p className="tariff-payment-note">{texts.quoteNote}</p>
      </div>
    </dialog>
  </>;
}
