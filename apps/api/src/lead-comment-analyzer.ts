export const LEAD_COMMENT_RULES_VERSION = 2;

export type LeadCommentCategory =
  | 'technical_problem'
  | 'billing'
  | 'cancellation'
  | 'complaint'
  | 'relocation'
  | 'new_connection'
  | 'support' | 'follow_up' | 'timing' | 'ambiguous' | 'formal' | 'customer_refusal';

export type LeadCommentOutcome = 'CLEAR' | 'WARNING' | 'MANUAL_REVIEW';

export interface LeadCommentEvidence {
  category: LeadCommentCategory;
  fragment: string;
  start: number;
  end: number;
}

export interface LeadCommentAnalysis {
  version: number;
  outcome: LeadCommentOutcome;
  category: LeadCommentCategory | null;
  evidence: LeadCommentEvidence[];
  explanation: string;
}

const RULES: ReadonlyArray<{ category: LeadCommentCategory; phrases: readonly string[] }> = [
  { category: 'technical_problem', phrases: ['не работает интернет', 'интернет не работает', 'пропал интернет', 'нет интернета', 'не работает wi-fi', 'не работает вай-фай'] },
  { category: 'billing', phrases: ['списали деньги', 'неверное начисление', 'ошибка в счете', 'ошибка в счёте', 'вопрос по оплате', 'неправильное списание'] },
  { category: 'cancellation', phrases: ['расторгнуть договор', 'отключить интернет', 'отказаться от услуг', 'закрыть договор'] },
  { category: 'complaint', phrases: ['жалоба', 'жалобу', 'претензия', 'претензию', 'юридическая претензия'] },
  { category: 'relocation', phrases: ['переезд', 'переезжаю', 'сменить адрес подключения'] },
  { category: 'new_connection', phrases: ['подключить интернет', 'новое подключение', 'хочу подключиться'] },
];

function phrasePattern(phrase: string): RegExp {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu');
}

function isNegated(comment: string, start: number): boolean {
  const before = comment.slice(Math.max(0, start - 40), start);
  return /(?:^|[^\p{L}\p{N}])(?:не|нет|без)\s+(?:(?:хочу|нужно|планирую)\s+)?$/iu.test(before);
}

// An explicit cancellation must describe this request in full. Uncertain fragments
// are retained for review, never interpreted as an instruction to cancel other leads.
const refusal = /^(?:(?:прошу|пожалуйста|больше|прошу вас|прошу больше|пожалуйста больше) )?не (?:звоните|звонить|перезванивайте|перезванивать)(?: мне)?(?: пожалуйста)?$/u;
const cancellation = /^(?:(?:я )?передумал[а]? |прошу )?(?:отмените|отменить) (?:эту |мою )?заявку(?: пожалуйста)?$/u;
const formal = new Set(['жду звонка', 'перезвоните', 'позвоните', 'перезвоните мне', 'позвоните мне', 'спасибо']);

function wholeMessage(comment: string): LeadCommentCategory | null {
  const clean = comment.toLowerCase().replace(/ё/g, 'е').trim().replace(/[,.!;]+$/u, '').replace(/[,\s]+/gu, ' ');
  if (refusal.test(clean) || cancellation.test(clean)
    || /^(?:заявку оставил[а]? по ошибке|мне не перезвонили)[. ]+?(?:больше )?не звоните$/u.test(clean)) {
    return 'customer_refusal';
  }
  if (formal.has(clean)) return 'formal';
  return null;
}

const extraSignals: Array<[LeadCommentCategory, RegExp]> = [
  ['billing', /оплатить сч[её]т|лицевого сч[её]та/giu],
  ['support', /(?:сменить|изменить|поменять) (?:действующий )?тариф|вернуть оборудование|техподдержк[ауие]/giu],
  ['technical_problem', /роутер сломался|нет сигнала на приставке|интернет постоянно пропадает/giu],
  ['follow_up', /не перезвонили|когда (?:же )?(?:со мной свяжутся|мне перезвонят|ждать звонка)|пропустил[а]? (?:ваш )?звонок|перезвоните ещ[её] раз/giu],
  ['timing', /не\s+(?:пере)?зв(?:оните|онить|анивайте|анивать)\s+(?:до|после|сегодня|завтра|в\s+\d+)|жду звонка\s+\d+/giu],
  ['new_connection', /подключени[ея]|можно подключить|(?:пере)?звоните после|как получить (?:роутер|приставку)|интересует тариф|нужны интернет|рассрочка на роутер|подключить (?:дом\.ру|второй адрес)|сменить провайдера/giu],
  ['ambiguous', /не\s+(?:хочу|нужно|надо)\s+подключ[а-яё]*|не отменяйте заявку|(?:отмените|отменить)\s+(?:эту )?заявку|не\s+(?:пере)?зв[оoaа]н(?:ите|ить|ивайте|ивать)(?!\s+(?:до|после|сегодня|завтра|в\s+\d+))/giu],
];

function intakeSignals(comment: string, evidence: LeadCommentEvidence[]) {
  const full = wholeMessage(comment);
  if (full) {
    const fragment = comment.trim(), start = comment.indexOf(fragment);
    return [{ category: full, fragment, start, end: start + fragment.length }];
  }
  const signals = [...evidence];
  for (const [category, pattern] of extraSignals) {
    const bounded = new RegExp('(?<![\\p{L}\\p{N}])(?:' + pattern.source.replaceAll(' ', '\\s+') + ')(?![\\p{L}\\p{N}])', 'giu');
    for (const match of comment.matchAll(bounded)) {
      const start = match.index, end = start + match[0].length;
      if (category !== 'ambiguous' && category !== 'timing' && isNegated(comment, start)) continue;
      if (signals.some(item => item.start <= start && end <= item.end)) continue;
      signals.push({ category, fragment: match[0], start, end });
    }
  }
  // Only ignore an issue explicitly attributed to the old provider. Unrelated
  // evidence (including a second complaint) stays in the same decision.
  if (!signals.some(signal => signal.category === 'new_connection')) return signals;
  return signals.filter(signal => {
    if (signal.category !== 'technical_problem' && signal.category !== 'cancellation') return true;
    const before = comment.slice(0, signal.start);
    const after = comment.slice(signal.end);
    if (/дом[. ]?ру\s*[:,—-]?\s*$/iu.test(before) || /^(?:\s+у)?\s+дом[. ]?ру/iu.test(after)) return true;
    return !(/^\s+у другого провайдера(?![\p{L}\p{N}])/iu.test(after)
      || /у меня сейчас ростелеком,\s*$/iu.test(before)
      || /^\s*,\s*хочу сменить провайдера(?![\p{L}\p{N}])/iu.test(after));
  });
}

function determineOutcome(categories: Set<LeadCommentCategory>, reasonCode: string | undefined, version: 1 | 2): LeadCommentOutcome {
  if (reasonCode === 'relocation' || reasonCode === 'other') return 'MANUAL_REVIEW';
  if (version === 2 && (reasonCode === 'new_connection' || reasonCode === 'callback_consultation')) {
    return [...categories].some(needsReview) ? 'MANUAL_REVIEW' : 'CLEAR';
  }
  if (!categories.size) return 'CLEAR';
  const hasNewConnection = categories.has('new_connection');
  const nonSales = [...categories].filter((category) => category !== 'new_connection');
  if (!reasonCode || reasonCode === 'new_connection') return nonSales.length ? 'MANUAL_REVIEW' : 'CLEAR';
  if (hasNewConnection) return 'MANUAL_REVIEW';
  if (reasonCode === 'existing_subscriber_support') {
    if (nonSales.some((category) => !['technical_problem', 'complaint'].includes(category))) return 'MANUAL_REVIEW';
    return categories.has('complaint') ? 'WARNING' : 'CLEAR';
  }
  if (reasonCode === 'billing') {
    if (nonSales.some((category) => !['billing', 'complaint'].includes(category))) return 'MANUAL_REVIEW';
    return categories.has('complaint') ? 'WARNING' : 'CLEAR';
  }
  return 'MANUAL_REVIEW';
}

function needsReview(category: LeadCommentCategory) {
  return !['new_connection', 'formal', 'timing', 'follow_up'].includes(category);
}

export function analyzeLeadComment(input: string | null | undefined, reasonCode?: string, version: 1 | 2 = LEAD_COMMENT_RULES_VERSION): LeadCommentAnalysis | null {
  const comment = input;
  if (!comment?.trim()) return null;

  let evidence: LeadCommentEvidence[] = [];
  for (const rule of RULES) {
    for (const phrase of rule.phrases) {
      for (const match of comment.matchAll(phrasePattern(phrase))) {
        const start = match.index;
        if (isNegated(comment, start)) continue;
        const end = start + match[0].length;
        if (!evidence.some((item) => item.category === rule.category && item.start === start && item.end === end)) {
          evidence.push({ category: rule.category, fragment: comment.slice(start, end), start, end });
        }
      }
    }
  }
  if (version === 2 && (reasonCode === 'callback_consultation' || reasonCode === 'new_connection')) {
    evidence = intakeSignals(comment, evidence);
  }
  evidence.sort((left, right) => left.start - right.start || left.end - right.end || left.category.localeCompare(right.category));
  const categories = new Set(evidence.map((item) => item.category));
  const outcome = determineOutcome(categories, reasonCode, version);
  const category = (outcome === 'MANUAL_REVIEW' ? evidence.find((item) => needsReview(item.category)) : null)?.category
    ?? evidence.find(item => item.category === 'follow_up')?.category
    ?? evidence[0]?.category ?? null;
  let explanation = evidence.length
    ? 'Значимые фрагменты согласуются с причиной обращения, автоматический отказ не применяется.'
    : 'Значимых сигналов в комментарии не найдено.';
  if (category === 'customer_refusal') {
    explanation = 'Клиент отменил это обращение или прямо попросил не звонить.';
  } else if (outcome === 'WARNING') {
    explanation = 'Найдено упоминание жалобы. Оператору следует прочитать комментарий.';
  } else if (outcome === 'MANUAL_REVIEW') {
    explanation = !reasonCode
      ? 'Комментарий указывает на несбытовое обращение без структурированной причины. Требуется ручная проверка.'
      : reasonCode === 'relocation' || reasonCode === 'other'
        ? 'Причина обращения требует ручного решения, автоматическая передача не запускается.'
        : 'Найдено противоречие между причиной обращения и комментарием. Требуется ручная проверка без автоматической передачи.';
  }
  return { version, outcome, category, evidence, explanation };
}
