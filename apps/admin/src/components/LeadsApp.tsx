import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { Ban, CheckCircle2, CircleAlert, Download, Inbox, RefreshCw, Search, SlidersHorizontal, TriangleAlert, X } from "lucide-react"
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components"
import { transferLabels, placementLabels, outcomeLabels, outcomeReasonLabels, stageLabels, deliveryLabels, decisionLabels, typeLabels, checkLabels } from "../../../api/src/lead-journal-labels"
import { AdminApiError, requestJson, requestSession } from "../lib/admin-api.mjs"
import { statusPresentation, type StatusKind } from "../lib/status-presentation.mjs"
import { AdminShell } from "./AdminShell"
import { FilterResetButton } from "./FilterResetButton"
import { ServerPagination } from "./ServerPagination"
import { SourceLabel } from "./SourceLabel"
import { StatusBadge } from "./StatusBadge"
import { Alert, AlertDescription, AlertTitle } from "./ui/alert"
import { Button } from "./ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./ui/card"
import { Field, FieldLabel } from "./ui/field"
import { Input } from "./ui/input"
import { Skeleton } from "./ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./ui/table"
import { readCallbackInterest, readMovixCallbackInterest } from "../../../api/src/callback-interest"

type LeadStatus = "NEW" | "IN_PROGRESS" | "CALL_LATER" | "CONNECTED" | "REJECTED"

interface Administrator { id: string; email: string }
interface RelatedCity { id: string; name: string; slug: string }
interface RelatedPage { id: string; slug: string }
interface RelatedTariff { id: string; name: string; slug: string }
interface ConfigurationSnapshot {
  version: number
  tariff: { id: string; slug: string; name: string }
  components: Array<{ kind: string; code: string; title: string; methodTitle?: string }>
  charges: { monthly: Array<{ code: string; title: string; amount: number }>;
    oneTime: Array<{ code: string; title: string; amount: number | null }> }
  totals: { monthly: number; oneTime: number | null; knownOneTime: number }
  capturedAt?: string
}
interface LeadHistory { id: string; fromStatus?: LeadStatus; toStatus: LeadStatus; comment?: string; actorId?: string; createdAt: string }
interface DeliveryAttempt { id: string; attemptNumber: number; channel: string; status: string; error?: string; nextAttemptAt?: string; createdAt: string }
interface LeadDecisionEvent { decisionSource?:string|null; id: string; type: string; outcome: string; attemptNumber?: number | null; actorId?: string | null; evidence?: Record<string, unknown> | null; createdAt: string }
interface LeadNotification { id: string; status: string; attempts: number; maxAttempts: number; transport?: string; errorCode?: string; httpStatus?: number; providerMessageId?: string; updatedAt: string }
interface ActivityEvent { id: string; type: string; createdAt: string }
interface LeadReasonOption { code: string; label: string; route: "SALES" | "NON_SALES" | "MANUAL"; version: number }
interface CommentEvidence { category: string; fragment: string; start: number; end: number }
interface AttributionTouch { url: string | null; referrer: string | null; utm: Record<string, string> }
interface AttributionSnapshot {
  version: number
  capture: "browser_session" | "api_fallback"
  firstTouch: AttributionTouch
  lastTouch: AttributionTouch
  sessionStartedAt: string
  submittedAt: string
  viewedPages: string[]
  timeOnSiteSeconds: number
  formName: string
  ipAddress: string | null
  userAgent: string | null
  deviceType: string
}
interface LeadSummary {
  recipient?: "simulator" | "tarifnik"
  id: string
  reference: string
  phone: string
  address?: string
  source?: string
  reasonCode?: string | null
  reasonLabel?: string | null
  reasonRoute?: string | null
  reasonRegistryVersion?: number | null
  pageUrl?: string
  formName?: string
  deviceType?: string
  timeOnSiteSeconds?: number
  status: LeadStatus
  processingStatus: string
  externalLeadId?: string
  externalStatus?: string
  createdAt: string
  updatedAt: string
  city: RelatedCity | null
  page?: RelatedPage
  tariff?: RelatedTariff
  history: LeadHistory[]
  deliveryAttempts: DeliveryAttempt[]
  notification?: LeadNotification
  activityEvents: ActivityEvent[]
  duplicateOf?: { id: string; phone: string; createdAt: string }
  duplicateReason?: string
}
interface LeadDetail extends LeadSummary {
  related?:{id:string;reference:string}[]
  operatorReview?:OperatorCard|null
  intakeType?:string
  placement?:string
  interestSnapshot?:Interest
  attributionSnapshot?: AttributionSnapshot | null
  actions: {canSend:boolean;canRecheck:boolean;canResolve:boolean;requiresBasis:boolean;restriction:string|null}
  subscriberCheck: {status:string;message?:string|null;checkedAt:string|null;contactCount?:number|null;contracts?:{maskedId:string;addresses:string[]}[]}
  delivery?:string
  sourceLead: {recipient?:LeadSummary["recipient"];reference:string;delivery?:string;deliveryConfirmedAt?:string|null;id:string; phone:string; address:string|null; updatedAt:string; createdAt:string; processingStatus:string;externalLeadId:string|null}|null
  reviewResolution:string|null
  reviewResolvedAt:string|null
  addressCheck?: { status: string; address: string; createdAt: string }
  consentVersion?: string | null
  consentAcceptedAt?: string | null
  contractResult?: Record<string, unknown>
  apiResult?: Record<string, unknown>
  configurationSnapshot?: ConfigurationSnapshot | null
  comment?: string | null
  commentAnalysisVersion?: number | null
  commentAnalysisOutcome?: string | null
  commentAnalysisCategory?: string | null
  commentAnalysisEvidence?: unknown
  commentAnalysisExplanation?: string | null
  phoneCheckStatus?: string | null
  phoneCheckQc?: number | null
  phoneCheckNormalized?: string | null
  phoneCheckCheckedAt?: string | null
  phoneCheckAttempt?: number | null
  phoneCheckSource?: string | null
  phoneCheckErrorCode?: string | null
  phoneCheckNextAttemptAt?: string | null
  commentAnalysisLatestVersion: number
  deliveryReview: { mode: "NONE" | "WAIT" | "ORPHAN" | "RECONCILE"; allowResend: boolean; invalidPayload: boolean; channel: string; attemptNumber: number | null; nextApiAttempt: number }
  decisionEvents: LeadDecisionEvent[]
}

type ReviewOutcome = "FOUND" | "ABSENT" | "UNRESOLVED"
type ReviewInput = { outcome: ReviewOutcome; reason: string }
const reviewLabels: Record<ReviewOutcome, string> = {
  FOUND: "Обращение найдено у получателя",
  ABSENT: "Отсутствие обращения подтверждено",
  UNRESOLVED: "Результат не установлен",
}

interface LeadPage {
  items: {recipient:LeadSummary["recipient"];reference:string;checkResult:string;reviewResolvedAt:string|null;nextAt:string|null;groupOutcome:string|null;id:string; phone:string;address:string|null;createdAt:string;processingStatus:string;outcome:string;outcomeReason:string;delivery:string;notificationFailed:boolean;externalLeadId:string|null;reviewResolution:string|null}[]
  pageInfo: { limit: number; total: number; hasNextPage: boolean; nextCursor: string | null }
  retention?:{clearedBefore:string;verifiedAt:string;held:number}|null
  periodSummary:{received:number; counts:Record<string,number>; byReason:Record<string,number>;notificationFailed:number}
}

type ScreenState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; user: Administrator; reasons: LeadReasonOption[] }

type DetailState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; lead: LeadDetail }

interface OperatorCard {
  primaryReference?: string | null
  laterReference?: string | null
  laterIdentical?: boolean
  changes?: {type:string;outcome:string;createdAt:string}[]
  attempts?: number
  retryAt?: string | null
  channelMode?: string
  profileCount?: number
  version: string
  commands: string[]
  outcome: string
  reasons: string[]
  count: number
  nextAt: string | null
  firstAt: string
  lastAt: string
  changed: string[]
  omitted: string[]
  previousComment?: string
  previousInterest?: Interest
  previousConfiguration?: ConfigurationSnapshot
  manualAttemptAt?: string
}
interface Interest {
  tariffName?: string
  modelName?: string
  offerCity?: string
  connectionCity?: string
}
const workflowNames: Record<string, string> = {
  pending: "Проверяем заявку",
  waiting: "Ждём результата первой заявки",
  duplicate: "Повтор без передачи",
  review: "Требуется решение",
  ready: "Ожидает передачи",
  sending: "Идёт передача",
  delivered: "Принята Тарифником",
  customer_refusal: "Клиент отменил обращение",
  inherited: "Повтор после блокировки",
  unconfirmed: "Передача не подтверждена",
  closed: "Завершена без передачи",
  reconcile: "Сверьте передачу в Тарифнике",
  invalid_phone: "Телефон не подтверждён",
  active_contract: "Действующий договор",
  no_coverage: "Нет покрытия",
}
const reasonNames: Record<string, string> = {
  comment: "Проверьте текст обращения",
  changed: "Изменились условия",
  closed: "Прошлую заявку закрыли без передачи",
  unconfirmed: "Предыдущая передача не подтверждена",
  follow_up: "Клиент не дождался звонка",
  regional_not_found: "Использован резервный профиль",
  missing_profile: "Нет профиля для проверки договора",
  contract_failed: "Сбой проверки договора",
  phone_failed: "Сбой проверки телефона",
  house_failed: "Не удалось проверить дом",
  address_refused: "Тарифник отклонил адрес",
  review: "Партнёр отклонил данные",
  config: "Проблема настройки интеграции",
  missing_context: "Не хватает данных обращения",
  comment_length: "Превышен размер описания",
  coverage: "Проверьте покрытие дома",
  address: "Тарифник отклонил адрес",
  unknown: "Нет подтверждения приёма",
  transient: "Временный сбой",
  reopened: "Дубль на повторном рассмотрении",
  refresh: "Проверки обновлены перед решением",
  offline: "Нет соединения",
  phone_pending: "Ожидание проверки телефона",
  contract_pending: "Ожидание проверки договора",
}
const fieldNames: Record<string, string> = {
  houseKey: "дом",
  tariff: "тариф",
  equipment: "оборудование",
  services: "услуги",
  comment: "вопрос",
}
function selectionText(interest?: Interest, config?: ConfigurationSnapshot) {
  return [
    interest?.modelName,
    interest?.tariffName,
    interest?.offerCity,
    config?.tariff?.name,
    ...(config?.components || []).map((c) => [c.title, c.methodTitle].filter(Boolean).join(" · ")),
  ]
    .filter(Boolean)
    .join(", ")
}

function OperatorActions({
  lead,
  card,
  busy,
  submit,
  dirty,
}: {
  lead: LeadDetail
  card: OperatorCard
  busy: boolean
  submit: (path: string, body: Record<string, unknown>) => Promise<void>
  dirty: { current: boolean }
}) {
  const [choice, choose] = useState<{ command: string; key: string } | null>(null)
  const [ack, setAck] = useState(false)
  const reason = card.reasons.map((r) => reasonNames[r]).filter(Boolean)
  const context = selectionText(lead.interestSnapshot, lead.configurationSnapshot ?? undefined)
  const previous = selectionText(card.previousInterest, card.previousConfiguration)
  const command = choice?.command
  const confirm = command === "confirm_delivery"
  const title = (s: string) =>
    s === "confirm_delivery"
      ? "Заявка есть в Тарифнике"
      : s === "close_unknown"
        ? "Завершить без подтверждения"
        : decisionLabels[s]
  function reset() {
    choose(null)
    setAck(false)
    dirty.current = false
  }
  return (
    <div className="grid gap-2 text-sm [overflow-wrap:anywhere]">
      <p>
        {typeLabels[lead.intakeType ?? ""]}{" "}
        {lead.placement &&
          "· " +
            (placementLabels[lead.placement] || lead.placement)}{" "}
        {context && "· " + context}
      </p>
      {lead.interestSnapshot?.connectionCity &&
        lead.interestSnapshot.connectionCity !== lead.interestSnapshot.offerCity && (
          <p>Город подключения · {lead.interestSnapshot.connectionCity}</p>
        )}
      {lead.comment && <p className="whitespace-pre-wrap">{lead.comment}</p>}
      {reason.length > 0 && <p className="font-medium">{reason.join(" · ")}</p>}
      {card.count > 1 && (
        <p>
          Обращений · {card.count}. Первое {dateFormatter.format(new Date(card.firstAt))}, последнее{" "}
          {dateFormatter.format(new Date(card.lastAt))}
        </p>
      )}
      {card.changed.length > 0 && <p>Изменено · {card.changed.map((k) => fieldNames[k]).join(", ")}</p>}
      {card.omitted.length > 0 && <p>Больше не указано · {card.omitted.map((k) => fieldNames[k]).join(", ")}</p>}
      {card.primaryReference && <p>Исходная заявка · {card.primaryReference}</p>}
      {card.laterReference && <p className="font-medium">После этого обращения принята {card.laterReference}.
        {card.laterIdentical ? " Есть передача с теми же данными." : " Данные отличаются."}</p>}
      {previous && <p>Ранее выбрано · {previous}</p>}
      {card.previousComment && <p>Предыдущий вопрос · {card.previousComment}</p>}
      {card.commands.length > 0 && !!card.changes?.length && (
        <div className="space-y-1">
          <p className="font-medium">Последние изменения</p>
          {card.changes.slice(0, 3).map((change, i) => {
            const phases: Record<string, string> = { HOUSE_RECHECK: "Дом", CONTRACT_CHECK: "Договор", ROUTE_DECISION: "Обработка" }
            const outcomes: Record<string, string> = {
              available: "подключение доступно", unavailable: "нет покрытия", failed: "ошибка", pending: "ожидание",
              not_found: "действующий договор не найден", active: "действующий договор", review: "нужно решение",
              wait: "ожидание проверки", deliver: "ожидание передачи", stop: "передача остановлена",
            }
            return <p className="text-muted-foreground" key={i}>
              {dateFormatter.format(new Date(change.createdAt))} · {decisionLabels[change.outcome] ||
                [phases[change.type], outcomes[change.outcome] || reasonNames[change.outcome] || "результат обновлён"].filter(Boolean).join(" · ")}
            </p>
          })}
        </div>
      )}
      {card.profileCount && card.profileCount > 1 ? (
        <p>Без этого профиля ожидают проверки · {card.profileCount}</p>
      ) : null}
      {card.channelMode === "config" && <p>Передача приостановлена до исправления ключа или кампании.</p>}
      {card.channelMode === "paused" && <p>Передача приостановлена. Ожидается проверка канала.</p>}
      {!!card.attempts && <p>Попыток передачи · {card.attempts}</p>}
      {card.retryAt && <p>Повтор вручную доступен с {dateFormatter.format(new Date(card.retryAt))}</p>}
      {card.nextAt && <p>Следующий шаг · {dateFormatter.format(new Date(card.nextAt))}</p>}
      {card.manualAttemptAt && <p>Последняя ручная попытка · {dateFormatter.format(new Date(card.manualAttemptAt))}</p>}
      {choice ? (
        <form
          className="grid gap-3 rounded-lg border bg-card p-3"
          onSubmit={(e) => {
            e.preventDefault()
            void submit("operator-review", {
              ...choice,
              version: card.version,
              confirmed: true,
              ...(ack ? { acknowledgeDuplicate: true } : {}),
            })
          }}
        >
          <p className="font-medium">{title(choice.command)}?</p>
          {command === "reopen_duplicate" && <p>Открыть дубль повторно можно один раз. После проверки потребуется отдельное решение о передаче.</p>}
          {command === "refresh_checks" && <p>Обновим результаты проверок. Заявка вернётся в очередь для вашего решения.</p>}
          {confirm && <p>Подтвердить передачу по результату сверки в личном кабинете. Повторы остановятся. Номер Тарифника вводить не нужно.</p>}
          {command === "approve_exception" && (
            <p>Основной профиль не подтвердил отсутствие договора. Исключение действует только для этой заявки.</p>
          )}
          {command === "retry_delivery" && <p>Тарифник мог уже принять заявку. Повтор создаст ещё одну попытку.</p>}
          {command === "retry_delivery" && (
            <label className="flex items-start gap-2">
              <input type="checkbox" required checked={ack} onChange={(e) => setAck(e.target.checked)} />
              Понимаю риск дубля
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>
              Подтвердить действие
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={reset}>
              Назад
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          {card.commands.map((c) => (
            <Button
              className="min-h-11 h-auto whitespace-normal"
              key={c}
              variant={c === "finish" || c === "close_unknown" ? "outline" : "default"}
              disabled={busy || (c === "retry_delivery" && !!card.retryAt && Date.parse(card.retryAt) > Date.now())}
              onClick={() => {
                dirty.current = true
                choose({ command: c, key: crypto.randomUUID() })
              }}
            >
              {title(c)}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}

const metrics = [
  { key: "", label: "Поступило", icon: Inbox, tone: "bg-slate-100 text-slate-600" },
  { key: "accepted", label: "Приняты", icon: CheckCircle2, tone: "bg-emerald-50 text-emerald-700" },
  { key: "blocked", label: "Заблокировано", icon: Ban, tone: "bg-rose-50 text-rose-700" },
  { key: "review", label: "Требуют проверки", icon: TriangleAlert, tone: "bg-amber-50 text-amber-700" },
] as const

function phoneLabel(phone: string) {
  const match = phone.replace(/\D/g, "").match(/^[78](\d{3})(\d{3})(\d{2})(\d{2})$/)
  return match ? `+7 (${match[1]}) ${match[2]}-${match[3]}-${match[4]}` : phone
}

function JournalStatus({ tone, children }: { tone: string; children: ReactNode }) {
  const colors: Record<string, string> = {
    accepted: "bg-emerald-50 text-emerald-800", review: "bg-amber-50 text-amber-900",
    processing: "bg-blue-50 text-blue-800", blocked: "bg-rose-50 text-rose-900",
  }
  return <span className={`inline-flex max-w-full items-baseline gap-1.5 rounded-md px-1 py-1 sm:px-2 text-[12px] leading-4 font-medium ${colors[tone] || "bg-muted text-secondary-foreground"}`}>
    <span aria-hidden="true" className="hidden size-1.5 shrink-0 self-center rounded-full bg-current sm:block" /><span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{children}</span>
  </span>
}

function moscowDay(offset=0) {
  return new Date(Date.now()+3*3600000-offset*86400000).toISOString().slice(0,10)
}
const selectClass="h-10 min-w-0 max-w-full rounded-md border border-input bg-background px-2 text-sm"
const blockedReasons=["duplicate_phone","duplicate_address","duplicate_unknown","subscriber","invalid_phone","no_coverage","non_sales"]

const dateFormatter = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short", timeZone:"Europe/Moscow" })

function presentationText(kind: StatusKind, value: unknown, fallback = "Неизвестный статус") {
  const presentation = statusPresentation(kind, value)
  return presentation.known ? presentation.label : fallback
}

function reasonRouteExplanation(route: string | null | undefined, version: number | null | undefined) {
  const suffix = version ? ` Справочник v${version}.` : ""
  if (route === "NON_SALES") return `Несбытовое обращение: сохранено для оператора без проверки абонента и передачи в Tarifnik.${suffix}`
  if (route === "MANUAL") return `Требует ручного решения оператора; автоматическая передача не запускалась.${suffix}`
  if (route === "SALES") return `Причина допускает проверку подключения и последующую передачу при успешных проверках.${suffix}`
  return "Историческая заявка без снимка причины."
}

const eventNames:Record<string,string>={
  OWNER_DECISION:"Решение оператора",TRANSFER:"Передача заявки",RECEIPT_CONFLICT:"Требуется сверка двух ID",
  GROUP_RESULT:"Итог обращения",GROUP_RELEASE:"Проверка повтора",CHANNEL:"Канал передачи",
  PROFILE_RESOLVED:"Восстановлен профиль",QUEUE_AGE:"Повторная проверка из-за задержки",
  PHONE_CACHE:"Сохранённая проверка телефона",CONTRACT_CHECK:"Проверка договора",HOUSE_RECHECK:"Проверка дома",
}
function decisionEventTitle(event: LeadDecisionEvent) {
  if(eventNames[event.type])return eventNames[event.type]
  if(event.type==="MANUAL_REVIEW") return ({recheck:"Повторная проверка дубля",send:"Ручная отправка в Tarifnik",resolve:"Завершено без передачи"} as Record<string,string>)[event.outcome]||"Ручной разбор"
  if (event.type === "DELIVERY_RECONCILIATION") return "Сверка доставки · " + (reviewLabels[event.outcome as ReviewOutcome] ?? "Результат не распознан")
  if (event.type === "PHONE_CHECK") return `Проверка телефона · попытка ${event.attemptNumber ?? "—"}`
  if (event.type === "SUBSCRIBER_CHECK") return "Проверка действующего абонента"
  if (event.type === "ROUTE_DECISION") return "Решение о маршруте"
  if (event.type === "MANUAL_PHONE_RETRY") return `Ручной повтор телефона · попытка ${event.attemptNumber ?? "—"}`
  if (event.type === "COMMENT_REANALYSIS") return "Повторный анализ комментария"
  return "Событие обработки"
}

function decisionEventExplanation(event: LeadDecisionEvent) {
  if(event.type==="RECEIPT_CONFLICT")return "Сохранён "+event.evidence?.previousId+" · Получен "+event.evidence?.receivedId
  if(event.type==="OWNER_DECISION")return decisionLabels[event.outcome]+" · "+(event.decisionSource==="TELEGRAM"?"Telegram":"Админка")
  const outcomes:Record<string,string>={
    valid:"Телефон подтверждён",invalid:"Номер не подтверждён",failed:"Проверка не удалась",available:"Подключение доступно",
    unavailable:"Нет покрытия",not_found:"Договор не найден",active:"Действующий договор",accepted:"Приём подтверждён",
    unknown:"Нет подтверждения приёма",limited:"Превышен лимит запросов",offline:"Соединение не установлено",
    transient:"Временный сбой",address:"Отклонён адрес",config:"Ошибка настройки",PAUSED:"Передача приостановлена",
    RESUMED:"Передача возобновлена",RECHECK:"Запущена проверка",HOUSE_CONTRACT:"Дом и договор",FULL_RECHECK:"Все проверки",
    wait:"Ожидание",deliver:"Передача разрешена",stop:"Обработка остановлена",first:"Новое обращение",
  }
  if(eventNames[event.type] || (event.type==="ROUTE_DECISION" && outcomes[event.outcome]) ||
    (event.type==="PHONE_CHECK" && outcomes[event.outcome]))return outcomes[event.outcome]||workflowNames[event.outcome]||reasonNames[event.outcome]||"Результат сохранён"
  if(event.type==="MANUAL_REVIEW")return typeof event.evidence?.reason==="string" ? event.evidence.reason : "Решение владельца"
  const evidence = event.evidence || {}
  if (event.type === "DELIVERY_RECONCILIATION") {
    const parts = [presentationText("deliveryChannel", evidence.channel, "Канал не указан")]
    if (event.attemptNumber != null) parts.push("Попытка " + event.attemptNumber)
    if (typeof evidence.reason === "string") parts.push(evidence.reason)
    if (typeof evidence.externalId === "string") parts.push("Внешний номер " + evidence.externalId)
    if (typeof evidence.nextApiAttempt === "number") parts.push("Разрешена попытка API " + evidence.nextApiAttempt)
    return parts.join(" · ")
  }
  if (event.type === "PHONE_CHECK") {
    const qc = typeof evidence.qc === "number" ? `Код качества: ${evidence.qc}. ` : ""
    const source = evidence.source === "CACHE" ? "Результат из кеша. " : evidence.source === "API" ? "Результат DaData. " : ""
    const error = typeof evidence.errorCode === "string" ? `Технический код: ${evidence.errorCode}. ` : ""
    return `${qc}${source}${error}`.trim() || "Результат сохранён."
  }
  if (event.type === "SUBSCRIBER_CHECK") return `Статус: ${presentationText("contractStatus", event.outcome)}.`
  if (event.type === "ROUTE_DECISION") return presentationText("leadProcessingStatus", event.outcome)
  if (event.type === "MANUAL_PHONE_RETRY") return "Оператор запросил новую проверку; прежние результаты сохранены в истории."
  if (event.type === "COMMENT_REANALYSIS") {
    const after = evidence.after && typeof evidence.after === "object" && !Array.isArray(evidence.after) ? evidence.after as Record<string, unknown> : {}
    return `Правила v${typeof after.version === "number" ? after.version : "—"}; исходная причина обращения не менялась.`
  }
  return "Подробности этого события недоступны."
}

const commentCategoryLabels: Record<string, string> = {
  technical_problem: "Техническая проблема действующего абонента",
  billing: "Оплата или начисления",
  cancellation: "Отключение или расторжение",
  complaint: "Жалоба или претензия",
  relocation: "Переезд",
  new_connection: "Новое подключение",
  support: "Обслуживание действующего договора",
  ambiguous: "Нужно уточнить смысл обращения",
  follow_up: "Клиент ожидает повторного звонка",
  timing: "Ограничение времени звонка",
  formal: "Формальная реплика",
  customer_refusal: "Клиент отменил обращение или просит не звонить",
}

function isCommentEvidence(value: unknown): value is CommentEvidence {
  if (!value || typeof value !== "object") return false
  const item = value as Record<string, unknown>
  return typeof item.category === "string" && typeof item.fragment === "string"
    && typeof item.start === "number" && typeof item.end === "number"
}

export function LeadsApp({ apiUrl }: { apiUrl: string }) {
  const [state, setState] = useState<ScreenState>({ status: "loading" })
  const [detail, setDetail] = useState<DetailState>({ status: "idle" })
  const [selectedLeadId, setSelectedLeadId] = useState("")
  const initialParams = new URLSearchParams(typeof location === "undefined" ? "" : location.search)
  const initialRef = initialParams.get("reference") || ""
  const [search, setSearch] = useState(/^DR-\d{4,10}$/.test(initialRef) ? initialRef : "")
  const [searchQuery, setSearchQuery] = useState(search)
  const [transfer, setTransfer] = useState(() => {
    const key = initialParams.get("transfer") || ""
    return Object.hasOwn(transferLabels,key) ? key as keyof typeof transferLabels : "" as const
  })
  const [quick, setQuick] = useState(() => {
    const params = new URLSearchParams(typeof location === "undefined" ? "" : location.search)
    const reason = params.get("outcomeReason") || ""
    const outcome = params.get("outcome") || ""
    return { outcome: ["accepted","review","processing","blocked","resolved"].includes(outcome) ? outcome : "",
      reason: Object.hasOwn(outcomeReasonLabels, reason) ? reason : "", failed: false }
  })
  const [period, setPeriod] = useState(() => ({
    from: moscowDay(transfer==="sent"?0:transfer||initialParams.get("scope")==="queue"?365:6),
    to: moscowDay(),
  }))
  const [dates, setDates] = useState(period)
  const [stage, setStage] = useState("")
  const [delivery, setDelivery] = useState("")
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [summaryOpen, setSummaryOpen] = useState(true)
  const [sort, setSort] = useState("desc")
  const [tab, setTab] = useState("Обработка")
  const [sourceReturn, setSourceReturn] = useState<{id:string;reference:string}|null>(null)
  const [exporting, setExporting] = useState(false)
  const [basis, setBasis] = useState("")
  const [intent, setIntent] = useState("")
  const detailVersion = useRef(0)
  const dirty = useRef(false)
  const journalHeading = useRef<HTMLHeadingElement>(null)
  const opener = useRef<HTMLElement | null>(null)

  const [reasonFilter, setReasonFilter] = useState("ALL")
  const [leadPage, setLeadPage] = useState<LeadPage | null>(null)
  const [cursorStack, setCursorStack] = useState([""])
  const [pageSize, setPageSize] = useState(25)
  const [listRevision, setListRevision] = useState(0)
  const [listBusy, setListBusy] = useState(true)
  const [listError, setListError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const handleError = useCallback((caught: unknown, fallback: string) => {
    if (caught instanceof AdminApiError && caught.status === 401) {
      window.location.replace("/login")
      return null
    }
    return caught instanceof Error ? caught.message : fallback
  }, [])

  const loadWorkspace = useCallback(async () => {
    setState({ status: "loading" })
    try {
      const [session, reasons] = await Promise.all([
        requestSession<{ user: Administrator }>(apiUrl),
        requestJson<LeadReasonOption[]>(apiUrl, "/crm/leads/reasons"),
      ])
      setState({ status: "ready", user: session.user, reasons })
    } catch (caught: unknown) {
      const message = handleError(caught, "API недоступен")
      if (message) setState({ status: "error", message })
    }
  }, [apiUrl, handleError])

  useEffect(() => {
    void loadWorkspace()
  }, [loadWorkspace])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearchQuery(search.trim())
      setCursorStack([""])
    }, 300)
    return () => window.clearTimeout(timer)
  }, [search])

  function resetFilters() {
    setTransfer("")
    setSearch("")
    setSearchQuery("")
    setQuick({ outcome: "", reason: "", failed: false })
    setStage("")
    setDelivery("")
    setReasonFilter("ALL")

    setCursorStack([""])
  }

  const currentCursor = cursorStack[cursorStack.length - 1]
  const query = new URLSearchParams({ ...period, sort })
  if (transfer) query.set("transfer", transfer)
  if (searchQuery) query.set("q", searchQuery)
  if (stage) query.set("stage", stage)
  if (delivery) query.set("delivery", delivery)
  if (reasonFilter !== "ALL") query.set("reasonCode", reasonFilter)
  if (quick.outcome) query.set("outcome", quick.outcome)
  if (quick.reason) query.set("outcomeReason", quick.reason)
  if (quick.failed) query.set("notificationFailed", "true")
  const filterString = query.toString()
  useEffect(() => {
    let active = true
    const params = new URLSearchParams(filterString)
    params.set("limit", String(pageSize))
    if (currentCursor) params.set("cursor", currentCursor)
    setListBusy(true)
    setListError(null)
    void requestJson<LeadPage>(apiUrl, `/crm/leads?${params.toString()}`)
      .then((page) => {
        if (active) {
          setLeadPage(page)
          if (currentCursor && !page.items.length) setCursorStack([""])
        }
      })
      .catch((caught: unknown) => {
        if (!active) return
        const message = handleError(caught, "Журнал заявок не загружен")
        if (message) setListError(message)
      })
      .finally(() => {
        if (active) setListBusy(false)
      })
    return () => {
      active = false
    }
  }, [apiUrl, currentCursor, handleError, listRevision, pageSize, filterString])

  // A new read issues a fresh 15-minute command token. Compare the facts
  // separately so an unchanged confirmation survives a background refresh.
  const reviewFacts=(card?:OperatorCard|null)=>JSON.stringify(card,(key,value)=>key==="version"?undefined:value)
  // Keep the result of an asynchronous check visible while its card is open.
  const processingLead = detail.status === "ready" &&
    (["DECISION_PENDING", "DECISION_RUNNING", "PHONE_CHECK_RETRY", "PENDING"].includes(detail.lead.processingStatus) ||
      Boolean(detail.lead.operatorReview?.commands.length))
    ? detail.lead : null
  useEffect(() => {
    if (!processingLead || busy) return
    const version = detailVersion.current
    let cancelled = false
    let timer: number
    const current = () => !cancelled && detailVersion.current === version
    async function refresh(id: string) {
      try {
        if (document.visibilityState === "visible" && (!dirty.current || processingLead?.operatorReview)) {
          const updated = await requestJson<LeadDetail>(apiUrl, "/crm/leads/" + encodeURIComponent(id) + "/journal")
          if (current() && (updated.updatedAt !== processingLead?.updatedAt || reviewFacts(updated.operatorReview)!==reviewFacts(processingLead?.operatorReview) || JSON.stringify(updated.related)!==JSON.stringify(processingLead?.related) || (!dirty.current && processingLead?.operatorReview && Date.now()-parseInt(processingLead.operatorReview.version.slice(0,12),16)>840000))) {
            if(dirty.current){
              dirty.current=false
              setIntent("")
              setBasis("")
              setActionError("Заявка изменилась. Проверьте актуальные данные перед решением.")
            }
            setDetail({ status: "ready", lead: updated })
            setListRevision((v) => v + 1)
            return
          }
        }
      } catch (error) {
        if(current()){
          dirty.current=false
          const message=handleError(error,"Не удалось обновить заявку")
          if(message)setDetail({status:"error",message})
          return
        }
      }
      if (current()) timer = window.setTimeout(() => void refresh(id), 5000)
    }
    timer = window.setTimeout(() => void refresh(processingLead.id), 5000)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [apiUrl, busy, handleError, processingLead])

  function activate(outcome = "", reason = "", failed = false) {
    setQuick({ outcome, reason, failed })
    setCursorStack([""])
  }
  function selectPeriod(from: string, to: string) {
    if(transfer==="sent")setTransfer("")
    setPeriod({ from, to })
    setDates({ from, to })
    setCursorStack([""])
  }
  function canLeave() {
    return !busy && (!dirty.current || window.confirm("Отменить несохранённый ввод?"))
  }
  async function loadDetail(id: string) {
    const version = ++detailVersion.current
    setSelectedLeadId(id)
    setDetail({ status: "loading" })
    setActionError(null)
    setTab("Обработка")
    dirty.current = false
    setBasis("")
    setIntent("")
    try {
      const lead = await requestJson<LeadDetail>(apiUrl, "/crm/leads/" + encodeURIComponent(id) + "/journal")
      if (version === detailVersion.current) setDetail({ status: "ready", lead })
    } catch (error) {
      if (version !== detailVersion.current) return
      const message = handleError(error, "Карточка не загружена")
      if (message) setDetail({ status: "error", message })
    }
  }
  function closeDetail() {
    if (!canLeave()) return
    detailVersion.current++
    dirty.current = false
    setSelectedLeadId("")
    setSourceReturn(null)
    setDetail({ status: "idle" })
    requestAnimationFrame(() =>
      (opener.current?.isConnected ? opener.current : journalHeading.current)?.focus({ preventScroll: true }),
    )
  }
  async function command(path: string, body: Record<string, unknown> = {}) {
    if (detail.status !== "ready" || busy) return
    const { id, updatedAt, sourceLead } = detail.lead
    setBusy(path)
    setActionError(null)
    try {
      await requestJson(apiUrl, "/crm/leads/" + encodeURIComponent(id) + "/" + path, {
        method: "POST",
        body: {
          ...(path.startsWith("duplicate-review/") ||
          path === "review/resolve" ||
          path === "retry-delivery" ||
          path === "reconcile-delivery"
            ? { expectedUpdatedAt: updatedAt }
            : {}),
          ...(sourceLead && path.startsWith("duplicate-review/")
            ? { expectedSourceUpdatedAt: sourceLead.updatedAt }
            : {}),
          ...body,
        },
      })
      setListRevision((v) => v + 1)
      await loadDetail(id)
    } catch (error) {
      if (error instanceof AdminApiError && error.status === 409) {
        await loadDetail(id)
        setListRevision((v) => v + 1)
      }
      setActionError(handleError(error, "Не удалось выполнить действие"))
    } finally {
      setBusy(null)
    }
  }
  async function download() {
    setExporting(true)
    setActionError(null)
    try {
      const response = await fetch(apiUrl.replace(/\/$/, "") + "/crm/leads/export", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(new URLSearchParams(filterString))),
      })
      if (response.status === 401) {
        window.location.replace("/login")
        return
      }
      if (!response.ok) throw new Error("Не удалось сформировать XLSX")
      const url = URL.createObjectURL(await response.blob()),
        link = document.createElement("a")
      link.href = url
      link.download = "Заявки_" + period.from + "_" + period.to + ".xlsx"
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 20000)
    } catch (error) {
      setActionError(handleError(error, "Ошибка выгрузки"))
    } finally {
      setExporting(false)
    }
  }
  if (state.status === "loading" || (!leadPage && listBusy)) {
    return (
      <div className="mx-auto flex min-h-screen w-full flex-col gap-6 p-8" aria-busy="true">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }
  if (state.status === "error" || !leadPage) {
    const message = state.status === "error" ? state.message : listError || "Журнал заявок не загружен"
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/30 p-6">
        <Card className="w-full max-w-lg">
          <CardHeader>
            <CardTitle>Заявки недоступны</CardTitle>
            <CardDescription>Не удалось загрузить рабочий журнал.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>Ошибка API</AlertTitle>
              <AlertDescription>{message}</AlertDescription>
            </Alert>
            <Button
              onClick={() => {
                void loadWorkspace()
                setListRevision((value) => value + 1)
              }}
            >
              Повторить
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  const extraFilters = Number(!!stage) + Number(!!delivery) + Number(reasonFilter !== "ALL")
  const summary = leadPage.periodSummary
  const lead = detail.status === "ready" ? detail.lead : null
  const actionButton = (label: string, path: string, needsBasis: boolean) => (
    <Button
      variant={path === "review/resolve" ? "outline" : "default"}
      disabled={!!busy}
      onClick={() => {
        if (needsBasis) {
          setIntent(path)
          setBasis(
            path === "review/resolve" && lead?.processingStatus === "AWAITING_MANUAL_SEND" ? "Подтверждён дубль" : "",
          )
          dirty.current = true
        } else void command(path)
      }}
    >
      {label}
    </Button>
  )
  return (
    <AdminShell apiUrl={apiUrl} user={state.user} active="leads">
      <div className="flex w-full min-w-0 flex-col gap-5 min-h-[calc(100dvh-4rem)] bg-[#f6f7f9] px-3 py-4 sm:px-7 sm:py-7 lg:px-10 lg:py-8">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h1 ref={journalHeading} tabIndex={-1} className="font-heading text-3xl font-bold tracking-tight sm:text-4xl">
            Заявки
          </h1>
          <div className="flex gap-2">
            <Button variant="ghost" size="icon" aria-label="Обновить журнал" title="Обновить журнал" disabled={listBusy} onClick={() => setListRevision((v) => v + 1)}>
              <RefreshCw />
            </Button>
            <Button
              variant="outline"
              disabled={exporting || listBusy || !!listError || !leadPage.pageInfo.total}
              onClick={() => void download()}
            >
              <Download data-icon="inline-start" />{exporting ? "Формируем XLSX…" : "Скачать XLSX · " + leadPage.pageInfo.total}
            </Button>
          </div>
        </header>
        {leadPage.retention&&Date.parse(period.from+"T00:00:00+03:00")<Date.parse(leadPage.retention.clearedBefore)&&
          <Alert><AlertTitle>Часть периода за пределами срока хранения</AlertTitle><AlertDescription>
            В журнале доступны только сохранённые заявки. Граница очистки · {dateFormatter.format(new Date(leadPage.retention.clearedBefore))} МСК.
            {leadPage.retention.held>0&&" Отложено для сверки итогов · "+leadPage.retention.held+". Решения по ним недоступны."}
          </AlertDescription></Alert>}
        {actionError && !selectedLeadId && (
          <Alert variant="destructive">
            <AlertDescription>{actionError}</AlertDescription>
          </Alert>
        )}
        <section aria-label="Сводка за период" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold">Сводка за период</h2>
            <button type="button" className="text-xs text-muted-foreground underline-offset-2 hover:underline sm:hidden" aria-controls="journal-summary" aria-expanded={summaryOpen} onClick={() => setSummaryOpen(!summaryOpen)}>{summaryOpen ? "Свернуть" : "Развернуть"}</button>
            <div className="flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border bg-card p-0.5">
            {(
              [
                ["Сегодня", 0, 0],
                ["Вчера", 1, 1],
                ["7 дней", 6, 0],
                ["30 дней", 29, 0],
              ] as const
            ).map(([label, start, end]) => (
              <Button
                key={label}
                size="sm"
                variant="ghost"
                className="h-8 px-2.5 text-xs aria-pressed:bg-secondary aria-pressed:font-semibold sm:text-sm"
                aria-pressed={period.from === moscowDay(start) && period.to === moscowDay(end)}
                onClick={() => selectPeriod(moscowDay(start), moscowDay(end))}
              >
                {label}
              </Button>
            ))}
            <details className="relative">
              <summary className="cursor-pointer rounded-md px-2 py-1.5 text-xs sm:text-sm">Свои даты</summary>
              <form
                className="absolute right-0 z-20 mt-2 grid w-64 gap-3 rounded-lg border bg-card p-3 shadow-lg"
                onSubmit={(e) => {
                  e.preventDefault()
                  selectPeriod(dates.from, dates.to)
                  e.currentTarget.closest("details")?.removeAttribute("open")
                }}
              >
                <Field>
                  <FieldLabel>
                    С
                    <Input
                      type="date"
                      required
                      max={dates.to}
                      value={dates.from}
                      onChange={(e) => setDates({ ...dates, from: e.target.value })}
                    />
                  </FieldLabel>
                </Field>
                <Field>
                  <FieldLabel>
                    По
                    <Input
                      type="date"
                      required
                      min={dates.from}
                      value={dates.to}
                      onChange={(e) => setDates({ ...dates, to: e.target.value })}
                    />
                  </FieldLabel>
                </Field>
                <Button type="submit">Применить</Button>
              </form>
            </details>
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            {period.from.split("-").reverse().join(".")} — {period.to.split("-").reverse().join(".")} · по дате
            {transfer==="sent"?"подтверждения передачи":"поступления"}, МСК
          </p>
          <div id="journal-summary" className={summaryOpen ? "space-y-3" : "hidden space-y-3 sm:block"}>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4 lg:gap-3">
            {metrics.map(({ key, label, icon: Icon, tone }) => (
              <Card key={key} className={`relative min-w-0 gap-0 border py-0 ring-0 ${quick.outcome === key && !quick.failed ? "border-primary bg-slate-50 ring-1 ring-primary" : ""}`}>
                <button type="button" className="flex w-full flex-1 flex-col items-start gap-1 rounded-lg px-3 py-2 pr-7 text-left hover:bg-accent/40 focus-visible:outline-ring sm:px-4 sm:py-3 sm:pr-12"
                  aria-pressed={quick.outcome === key && !quick.failed} onClick={() => activate(key)}>
                  <span className="text-xs leading-4 font-semibold sm:text-sm">{label}</span>
                  <strong className="text-2xl leading-tight tabular-nums sm:text-3xl">{key ? summary.counts[key] : summary.received}</strong>
                  <span className={`absolute top-3 right-2 grid size-6 place-items-center rounded-lg sm:right-4 sm:size-8 ${tone}`}><Icon className="size-3.5 sm:size-4" /></span>
                </button>
                {key === "accepted" && <div className={`flex-wrap gap-x-2 px-3 pb-2 text-[11px] text-muted-foreground sm:flex sm:px-4 ${quick.outcome === "accepted" ? "flex" : "hidden"}`}>
                  {["created", "created_duplicate", "operator_verified"].map((r, i) => <button key={r} className="hover:underline aria-pressed:font-bold" aria-pressed={quick.reason === r} onClick={() => activate("accepted", r)}>
                    {["Новые", "Повторные", "Сверка"][i]} {summary.byReason[r]}</button>)}
                </div>}
                {key === "review" && summary.byReason.awaiting_send > 0 && <button className="px-3 pb-2 text-left text-xs text-primary underline-offset-2 hover:underline aria-pressed:underline sm:px-4" aria-pressed={quick.reason === "awaiting_send"} onClick={() => activate("review", "awaiting_send")}>
                  Ожидает решения об отправке · {summary.byReason.awaiting_send}
                </button>}
              </Card>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted-foreground">Причины блокировки</span>
            {blockedReasons
              .filter((r) => summary.byReason[r] > 0)
              .map((r) => (
                <Button
                  key={r}
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs aria-pressed:bg-secondary aria-pressed:ring-1 aria-pressed:ring-primary"
                  aria-pressed={quick.reason === r}
                  onClick={() => activate("blocked", r)}
                >
                  {outcomeReasonLabels[r]} · {summary.byReason[r]}
                </Button>
              ))}
            {!summary.counts.blocked && <span className="text-sm">За период блокировок нет</span>}
          </div>
          <div className="flex flex-wrap justify-between gap-1">
            {["processing", "resolved"].map((k) => (
              <Button key={k} variant="link" size="sm" className="h-7 px-1 text-xs aria-pressed:underline" aria-pressed={quick.outcome === k} onClick={() => activate(k)}>
                {outcomeLabels[k]} · {summary.counts[k]}
              </Button>
            ))}
            <Button variant="link" size="sm" className="h-7 px-1 text-xs aria-pressed:underline" aria-pressed={quick.failed} onClick={() => activate("", "", true)}>
              Сбой оповещения · {summary.notificationFailed}
            </Button>
          </div>
          </div>
        </section>
        <Card className="min-w-0 gap-0 border py-0 ring-0">
          <h2 className="sr-only">Журнал заявок</h2>
          <CardContent className="px-0">
            <div className="flex flex-wrap items-center gap-2 border-b p-3 sm:px-4">
              <div className="relative min-w-0 flex-1 sm:min-w-52">
                <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input id="lead-search" aria-label="Поиск заявки" className="h-10 w-full pl-9" value={search}
                  onChange={(e) => setSearch(e.target.value)} placeholder="Телефон, адрес, DR или ID Тарифника" />
              </div>
              <Button size="icon" variant="outline" aria-label="Фильтры журнала" aria-controls="journal-filters" aria-expanded={filtersOpen}
                className="relative size-10 md:hidden" onClick={() => setFiltersOpen(!filtersOpen)}>
                <SlidersHorizontal />{extraFilters > 0 && <span className="absolute -top-1 -right-1 rounded-full bg-primary px-1 text-[10px] text-primary-foreground">{extraFilters}</span>}
              </Button>
              <div id="journal-filters" className={filtersOpen ? "grid w-full grid-cols-2 gap-2 md:contents" : "hidden md:contents"}>
              {(
                [
                  [stage, setStage, stageLabels, "Все этапы"],
                  [delivery, setDelivery, deliveryLabels, "Вся доставка"],
                ] as const
              ).map(([value, setValue, labels, title]) => (
                <select
                  key={title}
                  aria-label={title}
                  className={selectClass + " md:max-w-36 lg:max-w-44"}
                  value={value}
                  onChange={(e) => {
                    setValue(e.target.value)
                    setCursorStack([""])
                  }}
                >
                  <option value="">{title}</option>
                  {Object.entries(labels).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              ))}
              <select
                aria-label="Причина обращения"
                className={selectClass + " md:max-w-36 lg:max-w-44"}
                value={reasonFilter}
                onChange={(e) => {
                  setReasonFilter(e.target.value)
                  setCursorStack([""])
                }}
              >
                <option value="ALL">Причина обращения</option>
                {state.reasons.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.label}
                  </option>
                ))}
                <option value="NONE">Без причины</option>
              </select>
              <FilterResetButton
                active={!!(search || stage || delivery || reasonFilter !== "ALL" || quick.outcome || quick.failed)}
                onReset={resetFilters}
              />
              </div>
              <span className="text-xs text-muted-foreground sm:ml-auto" aria-live="polite">Найдено: {leadPage.pageInfo.total}</span>
            </div>
            {transfer&&<Button size="sm" className="mx-3 my-2" variant="secondary" onClick={()=>{setTransfer("");setCursorStack([""])}}>{transferLabels[transfer]} ×</Button>}
            {(quick.outcome || quick.failed) && (
              <Button size="sm" className="mx-3 my-2" variant="secondary" onClick={() => activate()}>
                {quick.failed ? "Сбой оповещения" : outcomeReasonLabels[quick.reason] || outcomeLabels[quick.outcome]} ×
              </Button>
            )}
            {listError && (
              <Alert variant="destructive">
                <AlertDescription>{listError}</AlertDescription>
              </Alert>
            )}
            <Button variant="outline" className="mx-3 my-2 sm:hidden" onClick={()=>{setSort(sort==="desc"?"asc":"desc");setCursorStack([""])}}>
              {sort==="desc"?"Сначала новые":"Сначала старые"} ↕
            </Button>
            <div aria-busy={listBusy}>
              {listError ? null : leadPage.items.length ? (
                <Table className="w-full table-fixed text-sm [&_td]:px-2 [&_td]:py-3 [&_th]:px-2 sm:[&_td]:px-4 sm:[&_th]:px-4">
                  <TableHeader className="bg-muted/55">
                    <TableRow>
                      <TableHead className="hidden w-[18%] sm:table-cell lg:w-[13%]" aria-sort={sort === "desc" ? "descending" : "ascending"}>
                        <button
                          onClick={() => {
                            setSort(sort === "desc" ? "asc" : "desc")
                            setCursorStack([""])
                          }}
                        >
                          Поступила {sort === "desc" ? "↓" : "↑"}
                        </button>
                      </TableHead>
                      <TableHead className="w-[36%] sm:w-[24%] md:w-[20%]">Телефон</TableHead>
                      <TableHead className="hidden w-[23%] whitespace-normal md:table-cell">Адрес подключения</TableHead>
                      <TableHead>Проверки</TableHead>
                      <TableHead className="whitespace-normal">Доставка</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {leadPage.items.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell className="hidden sm:table-cell">
                          <strong className="block font-medium tabular-nums">{new Date(item.createdAt).toLocaleTimeString("ru-RU", {timeZone:"Europe/Moscow",hour:"2-digit",minute:"2-digit"})}</strong>
                          <small className="text-muted-foreground">{new Date(item.createdAt).toLocaleDateString("ru-RU", {timeZone:"Europe/Moscow"})} · {item.reference}</small>
                        </TableCell>
                        <TableCell>
                          <button
                            className="min-h-8 max-w-full text-left text-[12px] leading-4 font-semibold whitespace-normal text-primary tabular-nums underline-offset-2 hover:underline sm:text-sm"
                            disabled={listBusy}
                            onClick={(e) => {
                              opener.current = e.currentTarget
                              void loadDetail(item.id)
                            }}
                          >
                            {phoneLabel(item.phone)}
                            <small className="block text-xs tabular-nums sm:hidden">{dateFormatter.format(new Date(item.createdAt))} · {item.reference}</small>
                          </button>
                          <small className="line-clamp-2 text-xs leading-4 whitespace-normal text-muted-foreground [overflow-wrap:anywhere] md:hidden">{item.address}</small>
                        </TableCell>
                        <TableCell className="hidden whitespace-normal [overflow-wrap:anywhere] md:table-cell">
                          {item.address || "Не указан"}
                        </TableCell>
                        <TableCell className="whitespace-normal">
                          <JournalStatus tone={item.processingStatus === "AWAITING_MANUAL_SEND" ? "accepted" : item.outcome}>
                            {(item.reviewResolvedAt || item.checkResult==="passed" || (item.outcome==="review" && item.checkResult!=="missing")) && checkLabels[item.checkResult] ? checkLabels[item.checkResult] :
                              item.processingStatus === "AWAITING_MANUAL_SEND" || item.outcome === "accepted" ? "Пройдены" :
                              ({ blocked: "Остановлена", review: "Нужна проверка", processing: "В процессе", resolved: "Разобрано" } as Record<string,string>)[item.outcome]}
                          </JournalStatus>
                          {item.outcome === "blocked" || item.outcome === "review" ? <small className="mt-1 block leading-4 text-muted-foreground">{outcomeReasonLabels[item.outcomeReason]}</small> : null}
                        </TableCell>
                        <TableCell className="whitespace-normal">
                          <JournalStatus tone={item.delivery === "accepted" ? "accepted" : item.delivery === "unknown" || item.outcomeReason === "awaiting_send" ? "review" : "neutral"}>
                            {item.delivery==="unknown" ? <><span className="sm:hidden">Нет данных о приёме</span><span className="hidden sm:inline">{deliveryLabels.unknown}</span></> : item.outcome === "resolved" ? "Без передачи" : item.outcomeReason === "awaiting_send" ? "Ожидает решения" : item.delivery==="not_sent" ? <><span className="sm:hidden">Не ушла</span><span className="hidden sm:inline">{deliveryLabels[item.delivery]}</span></> : item.delivery==="accepted" ? (item.recipient==="simulator"?"Принял имитатор":"Принял Тарифник") : deliveryLabels[item.delivery]}
                          </JournalStatus>
                          <small className="block text-muted-foreground [overflow-wrap:anywhere]">
                            {decisionLabels[item.reviewResolution??""] || item.reviewResolution || [item.externalLeadId,item.outcome==="accepted"?outcomeReasonLabels[item.outcomeReason]:""].filter(Boolean).join(" · ")}
                          </small>
                          {item.nextAt && item.outcome==="processing" && <small className="block whitespace-normal">Далее · {dateFormatter.format(new Date(item.nextAt))}</small>}
                          {item.reviewResolvedAt && <small className="block whitespace-normal">{dateFormatter.format(new Date(item.reviewResolvedAt))}</small>}
                          {item.notificationFailed && <small className="block">Сбой оповещения</small>}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <p className="p-6 text-center">
                  {summary.received ? "По выбранным условиям заявок нет." : "За выбранный период заявок нет."}
                </p>
              )}
            </div>
            <div className="px-3 pb-3 sm:px-4"><ServerPagination
              showRange
              page={cursorStack.length}
              pageSize={pageSize}
              itemCount={leadPage.items.length}
              total={leadPage.pageInfo.total}
              hasNextPage={leadPage.pageInfo.hasNextPage}
              busy={listBusy}
              onPageSizeChange={(value) => {
                setPageSize(value)
                setCursorStack([""])
              }}
              onPrevious={() => setCursorStack((current) => (current.length > 1 ? current.slice(0, -1) : current))}
              onNext={() =>
                setCursorStack((current) =>
                  leadPage.pageInfo.nextCursor ? [...current, leadPage.pageInfo.nextCursor] : current,
                )
              }
            /></div>
          </CardContent>
        </Card>

        {selectedLeadId && (
          <ModalOverlay
            isOpen
            isDismissable={!busy}
            isKeyboardDismissDisabled={!!busy}
            onOpenChange={(open) => {
              if (!open) closeDetail()
            }}
            data-lead-surface="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 text-foreground sm:p-5"
          >
            <Modal className="flex h-dvh w-full flex-col overflow-hidden bg-background sm:h-auto sm:max-h-[92dvh] sm:max-w-[820px] sm:rounded-xl sm:border sm:shadow-xl">
              <Dialog className="flex h-full min-h-0 flex-col outline-none">
                <header className="flex items-start justify-between gap-3 border-b p-4">
                  <div className="min-w-0">
                    <p className="text-xs text-muted-foreground">{lead ? `Заявка ${lead.reference} · ${dateFormatter.format(new Date(lead.createdAt))} МСК` : "Заявка"}</p>
                    <Heading slot="title" className="text-xl font-semibold">
                      {lead ? phoneLabel(lead.phone) : "Карточка заявки"}
                    </Heading>
                    <p className="text-sm">{lead ? lead.address || "Адрес подключения не указан" : "Загружаем данные…"}</p>
                  </div>
                  <Button aria-label="Закрыть" size="icon" variant="ghost" disabled={!!busy} onClick={closeDetail}>
                    <X />
                  </Button>
                </header>
                <nav aria-label="Разделы заявки" className="flex shrink-0 gap-0 overflow-x-auto border-b px-1 py-1.5 sm:gap-1 sm:px-6 max-sm:[&_button]:px-1.5">
                  {["Обработка", "Обращение", "Сессия", "История"].map((t) => (
                    <Button
                      key={t}
                      variant={tab === t ? "secondary" : "ghost"}
                      size="sm"
                      aria-pressed={tab === t}
                      onClick={() => {
                        if (t !== tab && canLeave()) {
                          dirty.current = false
                          setIntent("")
                          setTab(t)
                        }
                      }}
                    >
                      {t}
                    </Button>
                  ))}
                </nav>
                <div
                  className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:p-6"
                  onChangeCapture={() => {
                    dirty.current = true
                  }}
                >
                  {actionError && (
                    <Alert variant="destructive">
                      <AlertDescription>{actionError}</AlertDescription>
                    </Alert>
                  )}
                  {sourceReturn && (
                    <Button
                      variant="ghost"
                      disabled={!!busy}
                      onClick={() => {
                        if (canLeave()) {
                          void loadDetail(sourceReturn.id)
                          setSourceReturn(null)
                        }
                      }}
                    >
                      ← Вернуться к {sourceReturn.reference}
                    </Button>
                  )}
                  {lead && tab === "Обработка" && (
                    <section className={`mb-4 grid gap-2 rounded-xl border p-4 ${lead.processingStatus === "DUPLICATE_SUPPRESSED" || lead.processingStatus === "AWAITING_MANUAL_SEND" ? "border-amber-200 bg-amber-50/60" : "border-slate-200 bg-slate-50"}`}>
                      <h2 className="font-semibold">
                        {lead.operatorReview ? (lead.operatorReview.outcome==="delivered" && lead.recipient==="simulator" ? "Принял имитатор" : workflowNames[lead.operatorReview.outcome]) : lead.reviewResolvedAt
                          ? "Разобрано без передачи"
                          : lead.processingStatus === "AWAITING_MANUAL_SEND"
                            ? "Проверки пройдены · ожидает вашего решения"
                            : presentationText("leadProcessingStatus", lead.processingStatus)}
                      </h2>
                      {lead.delivery && <p className="text-sm">Доставка этой заявки · {deliveryLabels[lead.delivery]}</p>}
                      {!!lead.deliveryAttempts.length&&<div className="space-y-2">
                        <p className="text-sm font-medium">Последние попытки передачи</p>
                        <ol className="space-y-2">{lead.deliveryAttempts.slice(0,3).map(item=><DeliveryAttemptRow key={item.id} item={item} recipient={lead.recipient}/>)}</ol>
                        {lead.deliveryAttempts.length>3&&<Button variant="link" onClick={()=>{if(canLeave()){dirty.current=false;setTab("История")}}}>Все попытки</Button>}
                      </div>}
                      {!!lead.related?.length&&<div className="flex flex-wrap items-center gap-1 text-sm">Связанные обращения
                        {lead.related.map(row=><Button key={row.id} variant="link" size="sm" disabled={!!busy} onClick={()=>{
                          if(canLeave()){setSourceReturn(sourceReturn??{id:lead.id,reference:lead.reference});void loadDetail(row.id)}
                        }}>{row.reference}</Button>)}
                      </div>}
                      {lead.reviewResolvedAt && (
                        <p>
                          {decisionLabels[lead.reviewResolution??""]||lead.reviewResolution} · {dateFormatter.format(new Date(lead.reviewResolvedAt))}
                        </p>
                      )}
                      {lead.decisionEvents.filter(e=>e.type==="RECEIPT_CONFLICT").map(event=><Alert key={event.id} variant="destructive">
                        <AlertTitle>Сверьте внешние номера</AlertTitle><AlertDescription className="break-all">{decisionEventExplanation(event)}</AlertDescription>
                      </Alert>)}
                      {lead.duplicateReason && (
                        <p>
                          {lead.duplicateReason === "phone_24h"
                            ? "Совпал телефон за 24 часа"
                            : lead.duplicateReason === "address_24h"
                              ? "Совпал адрес за 24 часа"
                              : "Локальный дубль"}
                        </p>
                      )}
                      {lead.sourceLead && (
                        <div className="rounded-lg border bg-card p-3 text-sm">
                          <p className="mb-1 text-xs font-medium text-muted-foreground">Исходная заявка {lead.sourceLead.reference} · {dateFormatter.format(new Date(lead.sourceLead.createdAt))}</p>
                          <p>
                            {phoneLabel(lead.sourceLead.phone)} · {lead.sourceLead.address || "Адрес не указан"}
                          </p>
                          <p>
                            {statusPresentation("leadProcessingStatus", lead.sourceLead.processingStatus,lead.sourceLead.recipient).label}{" "}
                            </p>
                          <p className="[overflow-wrap:anywhere]">Доставка исходной заявки · {deliveryLabels[lead.sourceLead.delivery??""]||"Нет подтверждения"}
                            {lead.sourceLead.delivery==="accepted" && lead.sourceLead.deliveryConfirmedAt && " · "+dateFormatter.format(new Date(lead.sourceLead.deliveryConfirmedAt))}
                            {lead.sourceLead.delivery==="accepted" && lead.sourceLead.externalLeadId && " · № " + lead.sourceLead.externalLeadId}
                          </p>
                          <Button
                            variant="link"
                            disabled={!!busy}
                            onClick={() => {
                              if (canLeave()) {
                                setSourceReturn(sourceReturn??{id:lead.id,reference:lead.reference})
                                void loadDetail(lead.sourceLead!.id)
                              }
                            }}
                          >
                            Открыть исходную заявку
                          </Button>
                        </div>
                      )}
                      {!lead.operatorReview && lead.actions.restriction && <p className="text-sm">{lead.actions.restriction}</p>}
                      {lead.operatorReview ? <OperatorActions key={lead.operatorReview.version} lead={lead} card={lead.operatorReview} busy={!!busy} submit={command} dirty={dirty} /> : !intent ? (
                        <div className="flex flex-wrap gap-2">
                          {lead.actions.canRecheck &&
                            actionButton("Проверить заново", "duplicate-review/recheck", lead.actions.requiresBasis)}
                          {lead.actions.canSend &&
                            actionButton("Отправить в Tarifnik", "duplicate-review/send", lead.actions.requiresBasis)}
                          {lead.actions.canResolve && actionButton("Завершить без передачи", "review/resolve", true)}
                        </div>
                      ) : (
                        <form
                          className="space-y-2"
                          onSubmit={(e) => {
                            e.preventDefault()
                            if (basis.trim()) void command(intent, { reason: basis.trim() })
                          }}
                        >
                          <Field>
                            <FieldLabel htmlFor="journal-basis">Основание решения</FieldLabel>
                            <Input
                              autoFocus
                              id="journal-basis"
                              required
                              maxLength={1000}
                              value={basis}
                              onChange={(e) => setBasis(e.target.value)}
                            />
                          </Field>
                          <Button disabled={!!busy || !basis.trim()} type="submit">
                            {intent === "review/resolve"
                              ? "Сохранить решение"
                              : intent === "duplicate-review/send"
                                ? "Отправить в Tarifnik"
                                : "Запустить проверку"}
                          </Button>{" "}
                          <Button
                            type="button"
                            variant="outline"
                            disabled={!!busy}
                            onClick={() => {
                              dirty.current = false
                              setIntent("")
                            }}
                          >
                            Отмена
                          </Button>
                        </form>
                      )}
                    </section>
                  )}
                  <LeadDetailCard
                    tab={tab}
                    detail={detail}
                    busy={!!busy}
                    deliveryRetryBusy={busy === "retry-delivery" || busy === "reconcile-delivery"}
                    notificationRetryBusy={busy === "retry-notification"}
                    phoneRetryBusy={busy === "retry-phone-check"}
                    commentRetryBusy={busy === "reanalyze-comment"}
                    onRetryDelivery={(review) =>
                      command(review ? "reconcile-delivery" : "retry-delivery", review ? { ...review } : {})
                    }
                    onRetryNotification={() => command("retry-notification")}
                    onRetryPhoneCheck={() => command("retry-phone-check")}
                    onReanalyzeComment={() => command("reanalyze-comment")}
                  />
                  {lead && (
                    <Button
                      className="mt-4"
                      variant="outline"
                      disabled={!!busy}
                      onClick={() => {
                        if (canLeave()) {
                          void loadDetail(lead.id)
                          setListRevision((v) => v + 1)
                        }
                      }}
                    >
                      Обновить карточку
                    </Button>
                  )}
                </div>
              </Dialog>
            </Modal>
          </ModalOverlay>
        )}
      </div>
    </AdminShell>
  )
}

function DeliveryAttemptRow({ item, recipient }: { item: DeliveryAttempt; recipient?: LeadSummary["recipient"] }) {
  const reasons: Record<string, string> = {
    TARIFNIK_PHONE_REJECTED_422: "Получатель отклонил телефон. Перед следующей отправкой требуется исправление.",
    TARIFNIK_CONNECT_REFUSED: "Соединение отклонено до отправки заявки.",
    TARIFNIK_TRANSPORT_OUTCOME_UNKNOWN: "Связь прервалась, подтверждение приёма отсутствует.",
    TARIFNIK_UNREADABLE_RESPONSE: "Подтверждение получателя не удалось прочитать.",
    TARIFNIK_UNEXPECTED_RESPONSE: "Ответ получателя не подтверждает результат доставки.",
    FALLBACK_OUTCOME_UNKNOWN: "Подтверждение резервного письма отсутствует.",
    DELIVERY_QUEUE_UNAVAILABLE: "Не удалось поставить задание в очередь.",
  }
  const http = /^TARIFNIK_HTTP_(\d{3})_OUTCOME_UNKNOWN$/.exec(item.error || "")
  const reason = item.error ? reasons[item.error] || (http ? "Ответ HTTP " + http[1] + " не подтверждает результат доставки." : "") : ""
  return <li className="rounded-md border p-3">
    <div className="flex items-center justify-between gap-2"><span className="text-sm font-medium">{statusPresentation("deliveryChannel", item.channel, recipient).label} · попытка {item.attemptNumber}</span><StatusBadge kind="deliveryAttemptStatus" value={item.status} /></div>
    <time className="text-xs text-muted-foreground" dateTime={item.createdAt}>{dateFormatter.format(new Date(item.createdAt))}</time>
    {reason && <p className="mt-1 text-sm">{reason}</p>}
    {item.nextAttemptAt && <p className="mt-1 text-sm text-muted-foreground">Запланированное время следующей попытки: {dateFormatter.format(new Date(item.nextAttemptAt))}</p>}
    {item.error && <details className="mt-2 text-sm"><summary className="cursor-pointer text-muted-foreground">Техническая информация</summary><p className="mt-1 break-words text-destructive">{item.error}</p></details>}
  </li>
}

function DeliveryReviewForm({ review, busy, saving, onSave }: {
  review: LeadDetail["deliveryReview"]; busy: boolean; saving: boolean; onSave: (value?: ReviewInput) => Promise<void>
}) {
  const [outcome, setOutcome] = useState<ReviewOutcome | "">("")
  const [reason, setReason] = useState("")
  if (!review || review.mode === "NONE") return null
  if (review.mode === "WAIT") return <p className="text-sm text-muted-foreground">Передача могла ещё выполняться. Обновите карточку через две минуты.</p>
  if (review.mode === "ORPHAN") return <Button variant="outline" disabled={busy} onClick={() => void onSave()}><RefreshCw data-icon="inline-start" />{saving ? "Ставим в очередь…" : "Поставить первую передачу в очередь"}</Button>
  return <form className="grid gap-3" onSubmit={event => {
    event.preventDefault()
    if (!outcome || !reason.trim()) return
    void onSave({ outcome, reason: reason.trim() })
  }}>
    <Alert><CircleAlert /><AlertTitle>Сверьте доставку с получателем</AlertTitle><AlertDescription>
      {presentationText("deliveryChannel", review.channel)}{review.attemptNumber != null ? " · попытка " + review.attemptNumber : ""}. Проверьте обращение в Tarifnik и результат резервного письма, если его отправляли.
      {review.invalidPayload ? " Получатель отклонил данные заявки. Повтор с этими данными запрещён." : ""}
    </AlertDescription></Alert>
    <Field><FieldLabel htmlFor="delivery-review-outcome">Результат сверки</FieldLabel>
      <select id="delivery-review-outcome" className="h-9 rounded-md border bg-background px-2 text-sm" required disabled={busy} value={outcome} onChange={event => setOutcome(event.target.value as ReviewOutcome | "")}>
        <option value="">Выберите результат</option>
        <option value="FOUND">{reviewLabels.FOUND}</option>
        <option value="ABSENT" disabled={!review.allowResend}>{reviewLabels.ABSENT} · разрешить повтор</option>
        <option value="UNRESOLVED">{reviewLabels.UNRESOLVED} · оставить на сверке</option>
      </select>
    </Field>
    <Field><FieldLabel htmlFor="delivery-review-reason">Основание решения</FieldLabel><Input id="delivery-review-reason" value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} required disabled={busy} /></Field>
    <Button type="submit" disabled={busy || !outcome || !reason.trim()}>{saving ? "Сохраняем…" : outcome === "ABSENT" ? "Сохранить и повторить передачу" : "Сохранить результат сверки"}</Button>
  </form>
}

function LeadDetailCard({ tab, detail, busy, deliveryRetryBusy, notificationRetryBusy, phoneRetryBusy, commentRetryBusy, onRetryDelivery, onRetryNotification, onRetryPhoneCheck, onReanalyzeComment }: {
  tab:string
  detail:DetailState
  busy: boolean
  deliveryRetryBusy: boolean
  notificationRetryBusy: boolean
  phoneRetryBusy: boolean
  commentRetryBusy: boolean
  onRetryDelivery: (review?: ReviewInput) => Promise<void>
  onRetryNotification: () => Promise<void>
  onRetryPhoneCheck: () => Promise<void>
  onReanalyzeComment: () => Promise<void>
}) {
  if (detail.status === "idle") return <Card><CardHeader><CardTitle>Карточка заявки</CardTitle><CardDescription>Выберите заявку в журнале.</CardDescription></CardHeader><CardContent className="flex min-h-40 items-center justify-center text-sm text-muted-foreground">Детали появятся здесь.</CardContent></Card>
  if (detail.status === "loading") return <Card aria-busy="true"><CardHeader><Skeleton className="h-6 w-48" /><Skeleton className="h-4 w-36" /></CardHeader><CardContent className="flex flex-col gap-3"><Skeleton className="h-24 w-full" /><Skeleton className="h-32 w-full" /></CardContent></Card>
  if (detail.status === "error") return <Card><CardHeader><CardTitle>Карточка не загружена</CardTitle></CardHeader><CardContent><Alert variant="destructive"><CircleAlert /><AlertTitle>Ошибка API</AlertTitle><AlertDescription>{detail.message}</AlertDescription></Alert></CardContent></Card>

  const lead = detail.lead
  const configuration = lead.configurationSnapshot
  const interest = readCallbackInterest(lead.attributionSnapshot)
  const movix = readMovixCallbackInterest(lead.attributionSnapshot)
  const commentEvidence = Array.isArray(lead.commentAnalysisEvidence) ? lead.commentAnalysisEvidence.filter(isCommentEvidence) : []
  const rubles = (amount: number) => `${new Intl.NumberFormat("ru-RU").format(amount)} ₽`
  const addressStatus = lead.addressCheck?.status
  const contractStatus=lead.subscriberCheck.status
  const canRetryPhoneCheck = !lead.operatorReview && lead.processingStatus === "PHONE_CHECK_FAILED" && lead.phoneCheckStatus === "FAILED" && lead.phoneCheckQc == null
  const canReanalyzeComment = !lead.operatorReview && Boolean(lead.comment) && (lead.commentAnalysisVersion ?? 0) < lead.commentAnalysisLatestVersion
  const canRetryNotification = lead.notification?.status === "FAILED"
  const externalLead = lead.externalLeadId
    ? `${lead.externalLeadId} · ${statusPresentation("externalLeadStatus", lead.externalStatus, lead.recipient).label}`
    : "Внешний номер не подтверждён"
  const processingPresentation = statusPresentation("leadProcessingStatus", lead.processingStatus, lead.recipient)
  return <Card className="gap-0 rounded-none bg-transparent py-0 ring-0">
    <CardContent className="flex flex-col gap-5 px-0">
      {tab==="Обработка"&&<>
      <section className="flex flex-col gap-3"><h2 className="font-heading text-sm font-medium">Проверки и доставка</h2><dl className="grid gap-2 text-sm"><DetailRow label="Обработка" value={<StatusBadge kind="leadProcessingStatus" value={lead.processingStatus} recipient={lead.recipient} />} description={processingPresentation.description} /><DetailRow label="Проверка адреса" value={presentationText("addressCheckStatus", addressStatus, "Результат проверки адреса отсутствует")} />{lead.addressCheck?.address && <DetailRow label="Проверенный адрес" value={lead.addressCheck.address} />}<DetailRow label="Статус договора" value={presentationText("contractStatus", contractStatus, "Результат проверки договора отсутствует")} /><DetailRow label="Внешняя заявка" value={externalLead} /></dl>{!lead.operatorReview && <DeliveryReviewForm key={lead.id + lead.updatedAt} review={lead.deliveryReview} busy={busy} saving={deliveryRetryBusy} onSave={onRetryDelivery} />}{lead.duplicateOf ? <Alert><CircleAlert /><AlertTitle>Повторная заявка {lead.duplicateOf.id}</AlertTitle><AlertDescription>{statusPresentation("duplicateReason", lead.duplicateReason).description}</AlertDescription></Alert> : null}</section>
      <details className="rounded-md border p-3"><summary className="cursor-pointer font-medium">Проверка телефона · {presentationText("phoneCheckStatus",lead.phoneCheckStatus,"Нет данных")}</summary><div className="mt-3 space-y-3"><dl className="grid gap-2 text-sm"><DetailRow label="Статус" value={lead.phoneCheckStatus ? <StatusBadge kind="phoneCheckStatus" value={lead.phoneCheckStatus} /> : "Для исторической заявки не проводилась"} /><DetailRow label="Телефон из формы" value={lead.phone} /><DetailRow label="Телефон после проверки" value={lead.phoneCheckNormalized} /><DetailRow label="Код качества DaData" value={lead.phoneCheckQc == null ? undefined : String(lead.phoneCheckQc)} /><DetailRow label="Попытка" value={lead.phoneCheckAttempt == null ? undefined : String(lead.phoneCheckAttempt)} /><DetailRow label="Результат получен" value={lead.phoneCheckCheckedAt ? dateFormatter.format(new Date(lead.phoneCheckCheckedAt)) : undefined} /><DetailRow label="Источник" value={lead.phoneCheckSource === "CACHE" ? "Результат предыдущей проверки за 24 часа" : lead.phoneCheckSource === "API" ? "DaData Phone" : undefined} /><DetailRow label="Следующая попытка" value={lead.phoneCheckNextAttemptAt ? dateFormatter.format(new Date(lead.phoneCheckNextAttemptAt)) : undefined} /><DetailRow label="Технический код" value={lead.phoneCheckErrorCode} /></dl>{canRetryPhoneCheck ? <Button variant="outline" disabled={busy} onClick={() => void onRetryPhoneCheck()}><RefreshCw data-icon="inline-start" />{phoneRetryBusy ? "Ставим в очередь…" : "Повторить проверку телефона"}</Button> : null}</div></details>
      <section><h2 className="font-heading text-sm font-medium">Проверка абонента и решение</h2><dl className="mt-2 grid gap-2 text-sm"><DetailRow label="Ответ Дом.ру" description={lead.subscriberCheck.message||undefined} value={presentationText("contractStatus",contractStatus,"Сохранённого результата нет")}/>{lead.subscriberCheck.checkedAt&&<DetailRow label="Проверено, МСК" value={dateFormatter.format(new Date(lead.subscriberCheck.checkedAt))}/>} {lead.subscriberCheck.contactCount!=null&&<DetailRow label="Контактных записей" value={String(lead.subscriberCheck.contactCount)}/>}</dl>{lead.subscriberCheck.contracts?.map((c,i)=><dl key={i} className="mt-2 grid gap-2 rounded-md border p-3 text-sm"><DetailRow label="Договор" value={c.maskedId}/><DetailRow label="Адрес по данным Дом.ру" value={c.addresses.join(" · ")||"Не получен"}/><DetailRow label="Адрес из заявки" value={lead.address}/></dl>)}</section>
      <details className="rounded-md border p-3" open={lead.notification?.status==="FAILED"}><summary className="cursor-pointer font-medium">Оповещение оператора · {presentationText("leadNotificationStatus",lead.notification?.status,"Нет данных")}</summary><div className="mt-3 space-y-3"><dl className="grid gap-2 text-sm"><DetailRow label="Статус" value={lead.notification ? <StatusBadge kind="leadNotificationStatus" value={lead.notification.status} /> : "Нет записи"} /><DetailRow label="Канал" value={presentationText("notificationTransport", lead.notification?.transport, "Еще не выбран")} /><DetailRow label="Попытки" value={lead.notification ? `${lead.notification.attempts} из ${lead.notification.maxAttempts}` : "—"} /></dl>{canRetryNotification ? <Button variant="outline" disabled={busy} onClick={() => void onRetryNotification()}><RefreshCw data-icon="inline-start" />{notificationRetryBusy ? "Ставим в очередь…" : "Повторить оповещение"}</Button> : null}{lead.notification?.errorCode ? <details className="text-sm"><summary className="cursor-pointer text-muted-foreground">Техническая информация</summary><p className="mt-1 break-words text-destructive">Код: {lead.notification.errorCode}{lead.notification.httpStatus ? ` · HTTP ${lead.notification.httpStatus}` : ""}</p></details> : null}</div></details>
      <Timeline title="Попытки передачи" empty="Попыток передачи еще не было.">{lead.deliveryAttempts.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)).map(item => <DeliveryAttemptRow key={item.id} item={item} recipient={lead.recipient} />)}</Timeline>
      </>}
      {tab==="Обращение"&&<>
      <section className="flex flex-col gap-2"><h2 className="font-heading text-sm font-medium">Контакт и контекст</h2><dl className="grid gap-2 text-sm"><DetailRow label="Город страницы" value={(interest?.cityName || lead.city?.name || "Не указан")} /><DetailRow label="Адрес подключения" value={lead.address} /><DetailRow label="Страница" value={lead.pageUrl || lead.page?.slug} /><DetailRow label="Тариф" value={interest?.tariffName || configuration?.tariff.name || lead.tariff?.name} />{movix && <DetailRow label="Модель приставки" value={movix.modelName} />}<DetailRow label="Причина обращения" value={lead.reasonLabel || "Не указана"} description={reasonRouteExplanation(lead.reasonRoute, lead.reasonRegistryVersion)} /><DetailRow label="Источник" value={lead.source ? <SourceLabel value={lead.source} /> : undefined} /><DetailRow label="Форма" value={lead.formName} /></dl></section>
      {(lead.consentVersion || lead.consentAcceptedAt) && <details className="rounded-md border p-3">
        <summary className="cursor-pointer font-medium">Согласие при отправке</summary>
        <dl className="mt-2 grid gap-2 text-sm"><DetailRow label="Версия" value={lead.consentVersion} />
          <DetailRow label="Принято, МСК" value={lead.consentAcceptedAt ? dateFormatter.format(new Date(lead.consentAcceptedAt)) : undefined} /></dl>
      </details>}
      {lead.comment ? <section className="flex flex-col gap-3"><h2 className="font-heading text-sm font-medium">Комментарий пользователя</h2><p className="whitespace-pre-wrap break-words text-sm">{lead.comment}</p>{lead.commentAnalysisVersion ? <Alert><CircleAlert /><AlertTitle>{lead.commentAnalysisOutcome === "MANUAL_REVIEW" ? "Нужна ручная проверка" : lead.commentAnalysisOutcome === "WARNING" ? "Есть предупреждение" : "Анализ комментария"}</AlertTitle><AlertDescription>{lead.commentAnalysisExplanation || "Результат анализа сохранён."} Структурированная причина: {lead.reasonLabel || "не указана"}. Правила v{lead.commentAnalysisVersion}.</AlertDescription></Alert> : null}{commentEvidence.length ? <ul className="space-y-2 text-sm">{commentEvidence.map((item, index) => <li className="rounded-md border p-2" key={`${item.start}-${item.end}-${index}`}><span className="font-medium">{commentCategoryLabels[item.category] || "Неизвестная категория"}</span><span className="block break-words text-muted-foreground">Найденный фрагмент: «{item.fragment}»</span></li>)}</ul> : <p className="text-sm text-muted-foreground">Значимых фрагментов не найдено.</p>}</section> : null}
      {canReanalyzeComment ? <section className="flex flex-col gap-2"><h2 className="font-heading text-sm font-medium">Новая версия анализа</h2><p className="text-sm text-muted-foreground">Правила v{lead.commentAnalysisLatestVersion} доступны для явного повторного анализа. Исходная причина и текущий маршрут не изменятся автоматически.</p><Button variant="outline" disabled={busy} onClick={() => void onReanalyzeComment()}><RefreshCw data-icon="inline-start" />{commentRetryBusy ? "Анализируем…" : "Повторно проанализировать комментарий"}</Button></section> : null}
      {configuration ? <section className="flex flex-col gap-2"><h2 className="font-heading text-sm font-medium">Комплектация при отправке</h2><p className="text-xs text-muted-foreground">Неизменяемый снимок условий заявки{configuration.capturedAt ? ` · ${dateFormatter.format(new Date(configuration.capturedAt))}` : ""}.</p><dl className="grid gap-2 text-sm"><DetailRow label="Тариф" value={configuration.tariff.name} /><DetailRow label="ID тарифа" value={configuration.tariff.id} /></dl>{configuration.components.length ? <ul className="list-disc pl-5 text-sm">{configuration.components.map((item) => <li key={item.code}>{item.title} ({item.code}){item.methodTitle ? ` — ${item.methodTitle}` : ""}</li>)}</ul> : <p className="text-sm text-muted-foreground">Дополнительные опции не выбраны.</p>}<h3 className="text-sm font-medium">Ежемесячно</h3><ul className="list-disc pl-5 text-sm">{configuration.charges.monthly.map((item) => <li key={item.code}>{item.title}: {rubles(item.amount)}</li>)}</ul><strong className="text-sm">{rubles(configuration.totals.monthly)}/мес.</strong><h3 className="text-sm font-medium">Разовые платежи</h3><ul className="list-disc pl-5 text-sm">{configuration.charges.oneTime.map((item) => <li key={item.code}>{item.title}: {item.amount === null ? "стоимость уточняется" : rubles(item.amount)}</li>)}</ul><strong className="text-sm">{configuration.totals.oneTime === null ? `Известная часть: ${rubles(configuration.totals.knownOneTime)}; полная сумма уточняется` : rubles(configuration.totals.oneTime)}</strong></section> : null}
      </>}
      {tab==="Сессия"&&<>
      <section className="flex flex-col gap-2"><h2 className="font-heading text-sm font-medium">Атрибуция сессии</h2>{lead.attributionSnapshot ? <><dl className="grid gap-2 text-sm"><DetailRow label="Первый переход" value={lead.attributionSnapshot.firstTouch.url} /><DetailRow label="Первый referrer" value={lead.attributionSnapshot.firstTouch.referrer} /><DetailRow label="Текущая страница" value={lead.attributionSnapshot.lastTouch.url} /><DetailRow label="Текущий referrer" value={lead.attributionSnapshot.lastTouch.referrer} /><DetailRow label="Начало сессии" value={lead.attributionSnapshot.sessionStartedAt} /><DetailRow label="Отправка" value={lead.attributionSnapshot.submittedAt} /><DetailRow label="Время на сайте" value={`${lead.attributionSnapshot.timeOnSiteSeconds} с`} /><DetailRow label="Страниц" value={String(lead.attributionSnapshot.viewedPages.length)} /><DetailRow label="Устройство" value={lead.attributionSnapshot.deviceType} /></dl><details className="rounded-md border p-3 text-sm"><summary className="cursor-pointer font-medium">Технические данные и маршрут</summary><dl className="mt-3 grid gap-2"><DetailRow label="IP" value={lead.attributionSnapshot.ipAddress} /><DetailRow label="User-Agent" value={lead.attributionSnapshot.userAgent} /><DetailRow label="Первый UTM" value={Object.entries(lead.attributionSnapshot.firstTouch.utm).map(([key, value]) => `${key}=${value}`).join(' · ')} /><DetailRow label="Текущий UTM" value={Object.entries(lead.attributionSnapshot.lastTouch.utm).map(([key, value]) => `${key}=${value}`).join(' · ')} /><DetailRow label="Переходы" value={lead.attributionSnapshot.viewedPages.join(' → ')} /></dl></details></> : <p className="text-sm text-muted-foreground">Для исторической заявки снимок сессии не собирался.</p>}</section>
      <Timeline title="Активность до формы" empty="События не передавались.">{lead.activityEvents.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 12).map((item) => <li className="flex items-center justify-between gap-3 rounded-md border p-3" key={item.id}><span className="text-sm font-medium">{item.type}</span><time className="text-xs text-muted-foreground">{dateFormatter.format(new Date(item.createdAt))}</time></li>)}</Timeline>
      </>}
      {tab==="История"&&<>
      <Timeline title="История статусов" empty="Переходов статуса еще не было.">{lead.history.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)).map((item) => <li className="rounded-md border p-3" key={item.id}><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{item.fromStatus ? `${presentationText("leadStatus", item.fromStatus)} → ` : ""}{presentationText("leadStatus", item.toStatus)}</span><time className="text-xs text-muted-foreground">{dateFormatter.format(new Date(item.createdAt))}</time></div>{item.comment ? <p className="mt-1 text-sm text-muted-foreground">{item.comment}</p> : null}</li>)}</Timeline>
      <Timeline title="История решений" empty="Для исторической заявки событий решения нет.">{lead.decisionEvents.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)).map((event) => <li className="rounded-md border p-3" key={event.id}><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{decisionEventTitle(event)}</span><time className="text-xs text-muted-foreground">{dateFormatter.format(new Date(event.createdAt))}</time></div><p className="mt-1 text-sm text-muted-foreground">{decisionEventExplanation(event)}</p>{event.actorId ? <p className="mt-1 text-xs text-muted-foreground">Инициатор: {event.actorId}</p> : null}</li>)}</Timeline>
      </>}
    </CardContent>
  </Card>
}

function DetailRow({ label, value, description }: { label: string; value?: ReactNode; description?: string }) {
  return <div className="grid grid-cols-[minmax(6rem,36%)_1fr] gap-3 border-b border-border/60 py-1.5 last:border-0 sm:grid-cols-[12rem_minmax(0,1fr)]"><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 break-words"><span className="font-medium">{value || "—"}</span>{description ? <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span> : null}</dd></div>
}

function Timeline({ title, empty, children }: { title: string; empty: string; children: React.ReactNode[] }) {
  return <section className="flex flex-col gap-2"><h2 className="font-heading text-sm font-medium">{title}</h2>{children.length ? <ul className="flex flex-col gap-2">{children}</ul> : <p className="text-sm text-muted-foreground">{empty}</p>}</section>
}
