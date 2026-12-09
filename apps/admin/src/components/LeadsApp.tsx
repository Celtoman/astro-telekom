import { useCallback, useEffect, useState, type ReactNode } from "react"
import { CircleAlert, Inbox, RefreshCw, Save, Search } from "lucide-react"
import { AdminApiError, requestJson, requestSession } from "../lib/admin-api.mjs"
import { sourcePresentation, statusOptions, statusPresentation, type StatusKind } from "../lib/status-presentation.mjs"
import { AdminShell } from "./AdminShell"
import { FilterResetButton } from "./FilterResetButton"
import { ServerPagination } from "./ServerPagination"
import { SourceLabel } from "./SourceLabel"
import { StatusBadge } from "./StatusBadge"
import { Alert, AlertDescription, AlertTitle } from "./ui/alert"
import { Button } from "./ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./ui/card"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "./ui/field"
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
interface LeadDecisionEvent { id: string; type: string; outcome: string; attemptNumber?: number | null; actorId?: string | null; evidence?: Record<string, unknown> | null; createdAt: string }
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
  id: string
  name?: string
  phone: string
  email?: string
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
  attributionSnapshot?: AttributionSnapshot | null
  site: { id: string; name: string; slug: string }
  addressCheck?: { status: string }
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
type ReviewInput = { outcome: ReviewOutcome; reason: string; externalId?: string }
const reviewLabels: Record<ReviewOutcome, string> = {
  FOUND: "Обращение найдено у получателя",
  ABSENT: "Отсутствие обращения подтверждено",
  UNRESOLVED: "Результат не установлен",
}

interface LeadPage {
  items: LeadSummary[]
  pageInfo: { limit: number; total: number; hasNextPage: boolean; nextCursor: string | null }
  summary: { total: number; new: number; pending: number; attention: number }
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

const leadStatusOptions = statusOptions("leadStatus", ["NEW", "IN_PROGRESS", "CALL_LATER", "CONNECTED", "REJECTED"])

const dateFormatter = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short" })

function recordText(record: Record<string, unknown> | undefined, key: string) {
  const value = record?.[key]
  if (typeof value === "string" || typeof value === "number") return String(value)
  if (typeof value === "boolean") return value ? "Да" : "Нет"
  return "—"
}

function presentationText(kind: StatusKind, value: unknown, fallback = "Неизвестный статус") {
  const presentation = statusPresentation(kind, value)
  return presentation.known ? presentation.label : fallback
}

function sourcePresentationText(value: unknown) {
  return typeof value === "string" && value ? sourcePresentation(value).label : ""
}

function reasonRouteExplanation(route: string | null | undefined, version: number | null | undefined) {
  const suffix = version ? ` Справочник v${version}.` : ""
  if (route === "NON_SALES") return `Несбытовое обращение: сохранено для оператора без проверки абонента и передачи в Tarifnik.${suffix}`
  if (route === "MANUAL") return `Требует ручного решения оператора; автоматическая передача не запускалась.${suffix}`
  if (route === "SALES") return `Причина допускает проверку подключения и последующую передачу при успешных проверках.${suffix}`
  return "Историческая заявка без снимка причины."
}

function decisionEventTitle(event: LeadDecisionEvent) {
  if (event.type === "DELIVERY_RECONCILIATION") return "Сверка доставки · " + (reviewLabels[event.outcome as ReviewOutcome] ?? "Результат не распознан")
  if (event.type === "PHONE_CHECK") return `Проверка телефона · попытка ${event.attemptNumber ?? "—"}`
  if (event.type === "SUBSCRIBER_CHECK") return "Проверка действующего абонента"
  if (event.type === "ROUTE_DECISION") return "Решение о маршруте"
  if (event.type === "MANUAL_PHONE_RETRY") return `Ручной повтор телефона · попытка ${event.attemptNumber ?? "—"}`
  if (event.type === "COMMENT_REANALYSIS") return "Повторный анализ комментария"
  return "Событие обработки"
}

function decisionEventExplanation(event: LeadDecisionEvent) {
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
  const [search, setSearch] = useState("")
  const [searchQuery, setSearchQuery] = useState("")
  const [statusFilter, setStatusFilter] = useState<"ALL" | LeadStatus>("ALL")
  const [needsAttention, setNeedsAttention] = useState(false)
  const [reasonFilter, setReasonFilter] = useState("ALL")
  const [leadPage, setLeadPage] = useState<LeadPage | null>(null)
  const [cursorStack, setCursorStack] = useState([""])
  const [pageSize, setPageSize] = useState(25)
  const [listRevision, setListRevision] = useState(0)
  const [listBusy, setListBusy] = useState(true)
  const [listError, setListError] = useState<string | null>(null)
  const [nextStatus, setNextStatus] = useState<LeadStatus>("NEW")
  const [comment, setComment] = useState("")
  const [busy, setBusy] = useState<"status" | "retryDelivery" | "retryNotification" | "retryPhone" | "reanalyzeComment" | null>(null)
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

  useEffect(() => { void loadWorkspace() }, [loadWorkspace])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearchQuery(search.trim())
      setCursorStack([""])
    }, 300)
    return () => window.clearTimeout(timer)
  }, [search])

  function resetFilters() {
    setSearch("")
    setSearchQuery("")
    setStatusFilter("ALL")
    setReasonFilter("ALL")
    setNeedsAttention(false)
    setCursorStack([""])
  }

  const currentCursor = cursorStack[cursorStack.length - 1]
  useEffect(() => {
    let active = true
    const params = new URLSearchParams({ limit: String(pageSize) })
    if (searchQuery) params.set("q", searchQuery)
    if (statusFilter !== "ALL") params.set("status", statusFilter)
    if (reasonFilter !== "ALL") params.set("reasonCode", reasonFilter)
    if (needsAttention) params.set("needsAttention", "true")
    if (currentCursor) params.set("cursor", currentCursor)
    setListBusy(true)
    setListError(null)
    void requestJson<LeadPage>(apiUrl, `/crm/leads?${params.toString()}`)
      .then((page) => { if (active) setLeadPage(page) })
      .catch((caught: unknown) => {
        if (!active) return
        const message = handleError(caught, "Журнал заявок не загружен")
        if (message) setListError(message)
      })
      .finally(() => { if (active) setListBusy(false) })
    return () => { active = false }
  }, [apiUrl, currentCursor, handleError, listRevision, pageSize, searchQuery, statusFilter, reasonFilter, needsAttention])

  async function loadDetail(id: string) {
    setSelectedLeadId(id)
    setDetail({ status: "loading" })
    setActionError(null)
    try {
      const lead = await requestJson<LeadDetail>(apiUrl, `/crm/leads/${encodeURIComponent(id)}`)
      setDetail({ status: "ready", lead })
      setNextStatus(lead.status)
      setComment("")
    } catch (caught: unknown) {
      const message = handleError(caught, "Карточка не загружена")
      if (message) setDetail({ status: "error", message })
    }
  }

  async function updateStatus() {
    if (detail.status !== "ready" || nextStatus === detail.lead.status) return
    setBusy("status")
    setActionError(null)
    try {
      await requestJson(apiUrl, `/crm/leads/${encodeURIComponent(selectedLeadId)}/status`, {
        method: "PATCH",
        body: { status: nextStatus, comment: comment.trim() || undefined },
      })
      const lead = await requestJson<LeadDetail>(apiUrl, `/crm/leads/${encodeURIComponent(selectedLeadId)}`)
      setListRevision((value) => value + 1)
      setDetail({ status: "ready", lead })
      setNextStatus(lead.status)
      setComment("")
    } catch (caught: unknown) {
      const message = handleError(caught, "Статус не изменен")
      if (message) setActionError(message)
    } finally {
      setBusy(null)
    }
  }

  async function retryDelivery(review?: ReviewInput) {
    if (detail.status !== "ready") return
    const { id, updatedAt } = detail.lead
    setBusy("retryDelivery")
    setActionError(null)
    try {
      const path = "/crm/leads/" + encodeURIComponent(id)
      await requestJson(apiUrl, path + (review ? "/reconcile-delivery" : "/retry-delivery"), {
        method: "POST", body: { expectedUpdatedAt: updatedAt, ...review },
      })
      const lead = await requestJson<LeadDetail>(apiUrl, path)
      setListRevision((value) => value + 1)
      setDetail(previous => previous.status === "ready" && previous.lead.id === id ? { status: "ready", lead } : previous)
    } catch (caught: unknown) {
      const message = handleError(caught, "Не удалось сохранить решение по доставке")
      if (message) setActionError(message)
    } finally {
      setBusy(null)
    }
  }

  async function retryNotification() {
    if (detail.status !== "ready") return
    setBusy("retryNotification")
    setActionError(null)
    try {
      await requestJson(apiUrl, `/crm/leads/${encodeURIComponent(selectedLeadId)}/retry-notification`, { method: "POST" })
      const lead = await requestJson<LeadDetail>(apiUrl, `/crm/leads/${encodeURIComponent(selectedLeadId)}`)
      setListRevision((value) => value + 1)
      setDetail({ status: "ready", lead })
    } catch (caught: unknown) {
      const message = handleError(caught, "Повторное оповещение не запущено")
      if (message) setActionError(message)
    } finally {
      setBusy(null)
    }
  }

  async function retryPhoneCheck() {
    if (detail.status !== "ready" || detail.lead.processingStatus !== "PHONE_CHECK_FAILED") return
    setBusy("retryPhone")
    setActionError(null)
    try {
      await requestJson(apiUrl, `/crm/leads/${encodeURIComponent(selectedLeadId)}/retry-phone-check`, { method: "POST" })
      await loadDetail(selectedLeadId)
      setListRevision((value) => value + 1)
    } catch (caught: unknown) {
      const message = handleError(caught, "Повторная проверка телефона не запущена")
      if (message) setActionError(message)
    } finally {
      setBusy(null)
    }
  }

  async function reanalyzeComment() {
    if (detail.status !== "ready" || !detail.lead.comment) return
    setBusy("reanalyzeComment")
    setActionError(null)
    try {
      await requestJson(apiUrl, `/crm/leads/${encodeURIComponent(selectedLeadId)}/reanalyze-comment`, { method: "POST" })
      await loadDetail(selectedLeadId)
    } catch (caught: unknown) {
      const message = handleError(caught, "Повторный анализ комментария не выполнен")
      if (message) setActionError(message)
    } finally {
      setBusy(null)
    }
  }

  if (state.status === "loading" || (!leadPage && listBusy)) {
    return <div className="mx-auto flex min-h-screen max-w-7xl flex-col gap-6 p-8" aria-busy="true"><Skeleton className="h-10 w-72" /><Skeleton className="h-64 w-full" /></div>
  }
  if (state.status === "error" || !leadPage) {
    const message = state.status === "error" ? state.message : listError || "Журнал заявок не загружен"
    return <div className="flex min-h-screen items-center justify-center bg-muted/30 p-6"><Card className="w-full max-w-lg"><CardHeader><CardTitle>Заявки недоступны</CardTitle><CardDescription>Не удалось загрузить рабочий журнал.</CardDescription></CardHeader><CardContent className="flex flex-col gap-4"><Alert variant="destructive"><CircleAlert /><AlertTitle>Ошибка API</AlertTitle><AlertDescription>{message}</AlertDescription></Alert><Button onClick={() => { void loadWorkspace(); setListRevision((value) => value + 1) }}>Повторить</Button></CardContent></Card></div>
  }

  const newCount = leadPage.summary.new
  const pendingCount = leadPage.summary.pending
  const attentionCount = leadPage.summary.attention

  return (
    <AdminShell apiUrl={apiUrl} user={state.user} active="leads">
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-6 lg:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div><h1 className="font-heading text-2xl font-semibold">Заявки</h1><p className="mt-1 text-sm text-muted-foreground">Рабочий журнал обращений и доставки в кол-центр.</p></div>
          <Button variant="outline" disabled={busy !== null || listBusy} onClick={() => { setListRevision((value) => value + 1); if (selectedLeadId) void loadDetail(selectedLeadId) }}><RefreshCw data-icon="inline-start" />Обновить</Button>
        </div>

        {actionError ? <Alert variant="destructive"><CircleAlert /><AlertTitle>Операция не выполнена</AlertTitle><AlertDescription>{actionError}</AlertDescription></Alert> : null}

        <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="Состояние журнала заявок">
          <Card size="sm"><CardHeader><CardDescription>Всего заявок</CardDescription><CardTitle>{leadPage.summary.total.toLocaleString("ru-RU")}</CardTitle></CardHeader></Card>
          <Card size="sm"><CardHeader><CardDescription>Новые</CardDescription><CardTitle>{newCount.toLocaleString("ru-RU")}</CardTitle></CardHeader></Card>
          <Card size="sm"><CardHeader><CardDescription>Ожидают передачи</CardDescription><CardTitle>{pendingCount.toLocaleString("ru-RU")}</CardTitle></CardHeader></Card>
          <Card size="sm"><CardHeader><CardDescription>Требуют внимания</CardDescription><CardTitle>{attentionCount.toLocaleString("ru-RU")}</CardTitle><Button size="sm" variant="outline" aria-pressed={needsAttention} onClick={() => { setNeedsAttention(!needsAttention); setCursorStack([""]) }}>{needsAttention ? "Снять фильтр внимания" : "Показать требующие внимания"}</Button></CardHeader></Card>
        </section>

        <div className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1.6fr)_minmax(22rem,1fr)]">
          <Card className="min-w-0">
            <CardHeader><CardTitle>Журнал</CardTitle><CardDescription>{leadPage.pageInfo.total.toLocaleString("ru-RU")} заявок соответствует фильтру.</CardDescription></CardHeader>
            <CardContent className="flex min-w-0 flex-col gap-4">
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_12rem_12rem_auto]">
                <Field><FieldLabel htmlFor="lead-search" className="sr-only">Поиск заявки</FieldLabel><div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" /><Input id="lead-search" className="pl-9" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Телефон, адрес, имя или ID" /></div></Field>
                <Field><FieldLabel htmlFor="lead-status-filter" className="sr-only">Фильтр по статусу</FieldLabel><select id="lead-status-filter" className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50" value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value as "ALL" | LeadStatus); setCursorStack([""]) }}><option value="ALL">Все статусы</option>{leadStatusOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select></Field>
                <Field><FieldLabel htmlFor="lead-reason-filter" className="sr-only">Фильтр по причине обращения</FieldLabel><select id="lead-reason-filter" className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50" value={reasonFilter} onChange={(event) => { setReasonFilter(event.target.value); setCursorStack([""]) }}><option value="ALL">Все причины</option>{state.reasons.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}<option value="NONE">Без причины</option></select></Field>
                <FilterResetButton active={Boolean(search || searchQuery || statusFilter !== "ALL" || reasonFilter !== "ALL" || needsAttention)} onReset={resetFilters} />
              </div>
              {listError ? <Alert variant="destructive"><CircleAlert /><AlertTitle>Журнал не обновлен</AlertTitle><AlertDescription>{listError}</AlertDescription></Alert> : null}
              <div aria-busy={listBusy} className="min-w-0 overflow-x-auto">
                {leadPage.items.length ? <Table><TableHeader><TableRow><TableHead>Создана</TableHead><TableHead>Контакт</TableHead><TableHead>Адрес подключения</TableHead><TableHead>Причина</TableHead><TableHead>Статус</TableHead><TableHead>Обработка</TableHead><TableHead>Оповещение</TableHead><TableHead><span className="sr-only">Действие</span></TableHead></TableRow></TableHeader><TableBody>{leadPage.items.map((lead) => <TableRow key={lead.id} data-state={selectedLeadId === lead.id ? "selected" : undefined}><TableCell className="whitespace-nowrap">{dateFormatter.format(new Date(lead.createdAt))}</TableCell><TableCell><div className="font-medium">{lead.phone}</div><div className="text-xs text-muted-foreground">{lead.name || sourcePresentationText(lead.source) || "Имя не указано"}</div></TableCell><TableCell><div className="max-w-64 truncate font-medium">{lead.address || "Адрес не указан"}</div><div className="text-xs text-muted-foreground">Город страницы: {(lead.city?.name || "Не выбран — уточнить при звонке")}</div></TableCell><TableCell>{lead.reasonLabel || "Не указана"}</TableCell><TableCell><StatusBadge kind="leadStatus" value={lead.status} /></TableCell><TableCell><StatusBadge kind="leadProcessingStatus" value={lead.processingStatus} /></TableCell><TableCell><StatusBadge kind="leadNotificationStatus" value={lead.notification?.status || "PENDING"} /></TableCell><TableCell><Button variant="ghost" size="sm" onClick={() => void loadDetail(lead.id)}>Открыть</Button></TableCell></TableRow>)}</TableBody></Table> : <div className="flex min-h-40 flex-col items-center justify-center gap-2 rounded-lg border border-dashed p-8 text-center"><Inbox className="text-muted-foreground" aria-hidden="true" /><p className="font-medium">Заявки не найдены</p><p className="text-sm text-muted-foreground">Измените поиск или фильтр либо дождитесь первого обращения.</p></div>}
              </div>
              <ServerPagination
                page={cursorStack.length}
                pageSize={pageSize}
                itemCount={leadPage.items.length}
                total={leadPage.pageInfo.total}
                hasNextPage={leadPage.pageInfo.hasNextPage}
                busy={listBusy}
                onPageSizeChange={(value) => { setPageSize(value); setCursorStack([""]) }}
                onPrevious={() => setCursorStack((current) => current.length > 1 ? current.slice(0, -1) : current)}
                onNext={() => setCursorStack((current) => leadPage.pageInfo.nextCursor ? [...current, leadPage.pageInfo.nextCursor] : current)}
              />
            </CardContent>
          </Card>

          <LeadDetailCard detail={detail} nextStatus={nextStatus} setNextStatus={setNextStatus} comment={comment} setComment={setComment} busy={busy !== null} deliveryRetryBusy={busy === "retryDelivery"} notificationRetryBusy={busy === "retryNotification"} phoneRetryBusy={busy === "retryPhone"} commentRetryBusy={busy === "reanalyzeComment"} onSave={updateStatus} onRetryDelivery={retryDelivery} onRetryNotification={retryNotification} onRetryPhoneCheck={retryPhoneCheck} onReanalyzeComment={reanalyzeComment} />
        </div>
      </div>
    </AdminShell>
  )
}

function DeliveryAttemptRow({ item }: { item: DeliveryAttempt }) {
  const reasons: Record<string, string> = {
    TARIFNIK_PHONE_REJECTED_422: "Tarifnik отклонил телефон. Перед следующей отправкой требуется исправление.",
    TARIFNIK_CONNECT_REFUSED: "Соединение с Tarifnik отклонено до отправки заявки.",
    TARIFNIK_TRANSPORT_OUTCOME_UNKNOWN: "Связь прервалась, подтверждение приёма отсутствует.",
    TARIFNIK_UNREADABLE_RESPONSE: "Подтверждение получателя не удалось прочитать.",
    TARIFNIK_UNEXPECTED_RESPONSE: "Ответ получателя не подтверждает результат доставки.",
    FALLBACK_OUTCOME_UNKNOWN: "Подтверждение резервного письма отсутствует.",
    DELIVERY_QUEUE_UNAVAILABLE: "Не удалось поставить задание в очередь.",
  }
  const http = /^TARIFNIK_HTTP_(\d{3})_OUTCOME_UNKNOWN$/.exec(item.error || "")
  const reason = item.error ? reasons[item.error] || (http ? "Ответ HTTP " + http[1] + " не подтверждает результат доставки." : "") : ""
  return <li className="rounded-md border p-3">
    <div className="flex items-center justify-between gap-2"><span className="text-sm font-medium">{presentationText("deliveryChannel", item.channel, "Неизвестный канал")} · попытка {item.attemptNumber}</span><StatusBadge kind="deliveryAttemptStatus" value={item.status} /></div>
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
  const [externalId, setExternalId] = useState("")
  if (!review || review.mode === "NONE") return null
  if (review.mode === "WAIT") return <p className="text-sm text-muted-foreground">Передача могла ещё выполняться. Обновите карточку через две минуты.</p>
  if (review.mode === "ORPHAN") return <Button variant="outline" disabled={busy} onClick={() => void onSave()}><RefreshCw data-icon="inline-start" />{saving ? "Ставим в очередь…" : "Поставить первую передачу в очередь"}</Button>
  const needsId = outcome === "FOUND"
  return <form className="grid gap-3" onSubmit={event => {
    event.preventDefault()
    if (!outcome || !reason.trim() || (needsId && !externalId.trim())) return
    void onSave({ outcome, reason: reason.trim(), ...(needsId ? { externalId: externalId.trim() } : {}) })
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
    {needsId && <Field><FieldLabel htmlFor="delivery-external-id">Внешний номер обращения</FieldLabel><Input id="delivery-external-id" value={externalId} onChange={event => setExternalId(event.target.value)} maxLength={200} required disabled={busy} /></Field>}
    <Field><FieldLabel htmlFor="delivery-review-reason">Основание решения</FieldLabel><Input id="delivery-review-reason" value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} required disabled={busy} /></Field>
    <Button type="submit" disabled={busy || !outcome || !reason.trim() || (needsId && !externalId.trim())}>{saving ? "Сохраняем…" : outcome === "ABSENT" ? "Сохранить и повторить передачу" : "Сохранить результат сверки"}</Button>
  </form>
}

function LeadDetailCard({ detail, nextStatus, setNextStatus, comment, setComment, busy, deliveryRetryBusy, notificationRetryBusy, phoneRetryBusy, commentRetryBusy, onSave, onRetryDelivery, onRetryNotification, onRetryPhoneCheck, onReanalyzeComment }: {
  detail: DetailState
  nextStatus: LeadStatus
  setNextStatus: (status: LeadStatus) => void
  comment: string
  setComment: (comment: string) => void
  busy: boolean
  deliveryRetryBusy: boolean
  notificationRetryBusy: boolean
  phoneRetryBusy: boolean
  commentRetryBusy: boolean
  onSave: () => Promise<void>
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
  const addressStatus = lead.addressCheck?.status || recordText(lead.apiResult, "status")
  const contractStatus = recordText(lead.contractResult, "status")
  const contractMessage = lead.contractResult?.message
  const contractExplanation = (contractStatus === "ERROR" || contractStatus === "NOT_CONFIGURED") && typeof contractMessage === "string"
    ? contractMessage
    : undefined
  const canRetryPhoneCheck = lead.processingStatus === "PHONE_CHECK_FAILED" && lead.phoneCheckStatus === "FAILED" && lead.phoneCheckQc == null
  const canReanalyzeComment = Boolean(lead.comment) && (lead.commentAnalysisVersion ?? 0) < lead.commentAnalysisLatestVersion
  const canRetryNotification = lead.notification?.status === "FAILED"
  const externalLead = lead.externalLeadId
    ? `${lead.externalLeadId} · ${presentationText("externalLeadStatus", lead.externalStatus, "Статус Tarifnik не распознан")}`
    : "Внешний номер не подтверждён"
  const processingPresentation = statusPresentation("leadProcessingStatus", lead.processingStatus)
  return <Card>
    <CardHeader><div className="flex flex-wrap items-start justify-between gap-3"><div><CardTitle>{lead.name || lead.phone}</CardTitle><CardDescription>{lead.phone} · {dateFormatter.format(new Date(lead.createdAt))}</CardDescription></div><StatusBadge kind="leadStatus" value={lead.status} /></div></CardHeader>
    <CardContent className="flex flex-col gap-6">
      <section className="flex flex-col gap-2"><h2 className="font-heading text-sm font-medium">Контакт и контекст</h2><dl className="grid gap-2 text-sm"><DetailRow label="Email" value={lead.email} /><DetailRow label="Город страницы" value={(interest?.cityName || lead.city?.name || "Не выбран — уточнить при звонке")} /><DetailRow label="Адрес подключения" value={lead.address} /><DetailRow label="Страница" value={lead.pageUrl || lead.page?.slug} /><DetailRow label="Тариф" value={interest?.tariffName || configuration?.tariff.name || lead.tariff?.name} />{movix && <DetailRow label="Модель приставки" value={movix.modelName} />}<DetailRow label="Причина обращения" value={lead.reasonLabel || "Не указана"} description={reasonRouteExplanation(lead.reasonRoute, lead.reasonRegistryVersion)} /><DetailRow label="Источник" value={lead.source ? <SourceLabel value={lead.source} /> : undefined} /><DetailRow label="Форма" value={lead.formName} /></dl></section>
      <section className="flex flex-col gap-2"><h2 className="font-heading text-sm font-medium">Атрибуция сессии</h2>{lead.attributionSnapshot ? <><dl className="grid gap-2 text-sm"><DetailRow label="Первый переход" value={lead.attributionSnapshot.firstTouch.url} /><DetailRow label="Первый referrer" value={lead.attributionSnapshot.firstTouch.referrer} /><DetailRow label="Текущая страница" value={lead.attributionSnapshot.lastTouch.url} /><DetailRow label="Текущий referrer" value={lead.attributionSnapshot.lastTouch.referrer} /><DetailRow label="Начало сессии" value={lead.attributionSnapshot.sessionStartedAt} /><DetailRow label="Отправка" value={lead.attributionSnapshot.submittedAt} /><DetailRow label="Время на сайте" value={`${lead.attributionSnapshot.timeOnSiteSeconds} с`} /><DetailRow label="Страниц" value={String(lead.attributionSnapshot.viewedPages.length)} /><DetailRow label="Устройство" value={lead.attributionSnapshot.deviceType} /></dl><details className="rounded-md border p-3 text-sm"><summary className="cursor-pointer font-medium">Технические данные и маршрут</summary><dl className="mt-3 grid gap-2"><DetailRow label="IP" value={lead.attributionSnapshot.ipAddress} /><DetailRow label="User-Agent" value={lead.attributionSnapshot.userAgent} /><DetailRow label="Первый UTM" value={Object.entries(lead.attributionSnapshot.firstTouch.utm).map(([key, value]) => `${key}=${value}`).join(' · ')} /><DetailRow label="Текущий UTM" value={Object.entries(lead.attributionSnapshot.lastTouch.utm).map(([key, value]) => `${key}=${value}`).join(' · ')} /><DetailRow label="Переходы" value={lead.attributionSnapshot.viewedPages.join(' → ')} /></dl></details></> : <p className="text-sm text-muted-foreground">Для исторической заявки снимок сессии не собирался.</p>}</section>
      {lead.comment ? <section className="flex flex-col gap-3"><h2 className="font-heading text-sm font-medium">Комментарий пользователя</h2><p className="whitespace-pre-wrap break-words text-sm">{lead.comment}</p>{lead.commentAnalysisVersion ? <Alert><CircleAlert /><AlertTitle>{lead.commentAnalysisOutcome === "MANUAL_REVIEW" ? "Нужна ручная проверка" : lead.commentAnalysisOutcome === "WARNING" ? "Есть предупреждение" : "Анализ комментария"}</AlertTitle><AlertDescription>{lead.commentAnalysisExplanation || "Результат анализа сохранён."} Структурированная причина: {lead.reasonLabel || "не указана"}. Правила v{lead.commentAnalysisVersion}.</AlertDescription></Alert> : null}{commentEvidence.length ? <ul className="space-y-2 text-sm">{commentEvidence.map((item, index) => <li className="rounded-md border p-2" key={`${item.start}-${item.end}-${index}`}><span className="font-medium">{commentCategoryLabels[item.category] || "Неизвестная категория"}</span><span className="block break-words text-muted-foreground">Найденный фрагмент: «{item.fragment}»</span></li>)}</ul> : <p className="text-sm text-muted-foreground">Значимых фрагментов не найдено.</p>}</section> : null}
      {canReanalyzeComment ? <section className="flex flex-col gap-2"><h2 className="font-heading text-sm font-medium">Новая версия анализа</h2><p className="text-sm text-muted-foreground">Правила v{lead.commentAnalysisLatestVersion} доступны для явного повторного анализа. Исходная причина и текущий маршрут не изменятся автоматически.</p><Button variant="outline" disabled={busy} onClick={() => void onReanalyzeComment()}><RefreshCw data-icon="inline-start" />{commentRetryBusy ? "Анализируем…" : "Повторно проанализировать комментарий"}</Button></section> : null}
      {configuration ? <section className="flex flex-col gap-2"><h2 className="font-heading text-sm font-medium">Комплектация при отправке</h2><p className="text-xs text-muted-foreground">Неизменяемый снимок условий заявки{configuration.capturedAt ? ` · ${dateFormatter.format(new Date(configuration.capturedAt))}` : ""}.</p><dl className="grid gap-2 text-sm"><DetailRow label="Тариф" value={configuration.tariff.name} /><DetailRow label="ID тарифа" value={configuration.tariff.id} /></dl>{configuration.components.length ? <ul className="list-disc pl-5 text-sm">{configuration.components.map((item) => <li key={item.code}>{item.title} ({item.code}){item.methodTitle ? ` — ${item.methodTitle}` : ""}</li>)}</ul> : <p className="text-sm text-muted-foreground">Дополнительные опции не выбраны.</p>}<h3 className="text-sm font-medium">Ежемесячно</h3><ul className="list-disc pl-5 text-sm">{configuration.charges.monthly.map((item) => <li key={item.code}>{item.title}: {rubles(item.amount)}</li>)}</ul><strong className="text-sm">{rubles(configuration.totals.monthly)}/мес.</strong><h3 className="text-sm font-medium">Разовые платежи</h3><ul className="list-disc pl-5 text-sm">{configuration.charges.oneTime.map((item) => <li key={item.code}>{item.title}: {item.amount === null ? "стоимость уточняется" : rubles(item.amount)}</li>)}</ul><strong className="text-sm">{configuration.totals.oneTime === null ? `Известная часть: ${rubles(configuration.totals.knownOneTime)}; полная сумма уточняется` : rubles(configuration.totals.oneTime)}</strong></section> : null}
      <section className="flex flex-col gap-3"><h2 className="font-heading text-sm font-medium">Проверки и доставка</h2><dl className="grid gap-2 text-sm"><DetailRow label="Обработка" value={<StatusBadge kind="leadProcessingStatus" value={lead.processingStatus} />} description={processingPresentation.description} /><DetailRow label="Проверка адреса" value={presentationText("addressCheckStatus", addressStatus, "Результат проверки адреса отсутствует")} /><DetailRow label="Статус договора" value={presentationText("contractStatus", contractStatus, "Результат проверки договора отсутствует")} /><DetailRow label="Внешняя заявка" value={externalLead} /></dl><DeliveryReviewForm key={lead.id + lead.updatedAt} review={lead.deliveryReview} busy={busy} saving={deliveryRetryBusy} onSave={onRetryDelivery} />{lead.duplicateOf ? <Alert><CircleAlert /><AlertTitle>Повторная заявка {lead.duplicateOf.id}</AlertTitle><AlertDescription>{statusPresentation("duplicateReason", lead.duplicateReason).description}</AlertDescription></Alert> : null}</section>
      <section className="flex flex-col gap-2"><h2 className="font-heading text-sm font-medium">Проверка телефона</h2><dl className="grid gap-2 text-sm"><DetailRow label="Статус" value={lead.phoneCheckStatus ? <StatusBadge kind="phoneCheckStatus" value={lead.phoneCheckStatus} /> : "Для исторической заявки не проводилась"} /><DetailRow label="Код качества DaData" value={lead.phoneCheckQc == null ? undefined : String(lead.phoneCheckQc)} /><DetailRow label="Попытка" value={lead.phoneCheckAttempt == null ? undefined : String(lead.phoneCheckAttempt)} /><DetailRow label="Результат получен" value={lead.phoneCheckCheckedAt ? dateFormatter.format(new Date(lead.phoneCheckCheckedAt)) : undefined} /><DetailRow label="Источник" value={lead.phoneCheckSource === "CACHE" ? "Результат предыдущей проверки за 24 часа" : lead.phoneCheckSource === "API" ? "DaData Phone" : undefined} /><DetailRow label="Следующая попытка" value={lead.phoneCheckNextAttemptAt ? dateFormatter.format(new Date(lead.phoneCheckNextAttemptAt)) : undefined} /><DetailRow label="Технический код" value={lead.phoneCheckErrorCode} /></dl>{canRetryPhoneCheck ? <Button variant="outline" disabled={busy} onClick={() => void onRetryPhoneCheck()}><RefreshCw data-icon="inline-start" />{phoneRetryBusy ? "Ставим в очередь…" : "Повторить проверку телефона"}</Button> : null}</section>
      <section className="flex flex-col gap-2"><h2 className="font-heading text-sm font-medium">Проверка абонента и решение</h2><dl className="grid gap-2 text-sm"><DetailRow label="Статус проверки" value={presentationText("contractStatus", contractStatus, "Проверка не проводилась")} description={contractExplanation} /><DetailRow label="Действующий абонент" value={recordText(lead.contractResult, "active")} /><DetailRow label="Итоговый маршрут" value={processingPresentation.label} description={processingPresentation.description} /></dl></section>
      <section className="flex flex-col gap-3"><h2 className="font-heading text-sm font-medium">Оповещение оператора</h2><dl className="grid gap-2 text-sm"><DetailRow label="Статус" value={lead.notification ? <StatusBadge kind="leadNotificationStatus" value={lead.notification.status} /> : "Нет записи"} /><DetailRow label="Канал" value={presentationText("notificationTransport", lead.notification?.transport, "Еще не выбран")} /><DetailRow label="Попытки" value={lead.notification ? `${lead.notification.attempts} из ${lead.notification.maxAttempts}` : "—"} /></dl>{canRetryNotification ? <Button variant="outline" disabled={busy} onClick={() => void onRetryNotification()}><RefreshCw data-icon="inline-start" />{notificationRetryBusy ? "Ставим в очередь…" : "Повторить оповещение"}</Button> : null}{lead.notification?.errorCode ? <details className="text-sm"><summary className="cursor-pointer text-muted-foreground">Техническая информация</summary><p className="mt-1 break-words text-destructive">Код: {lead.notification.errorCode}{lead.notification.httpStatus ? ` · HTTP ${lead.notification.httpStatus}` : ""}</p></details> : null}</section>
      <FieldGroup>
        <Field><FieldLabel htmlFor="lead-next-status">Новый статус</FieldLabel><select id="lead-next-status" className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50" value={nextStatus} disabled={busy} onChange={(event) => setNextStatus(event.target.value as LeadStatus)}>{leadStatusOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select></Field>
        <Field><FieldLabel htmlFor="lead-status-comment">Комментарий к истории</FieldLabel><Input id="lead-status-comment" value={comment} maxLength={5000} disabled={busy} onChange={(event) => setComment(event.target.value)} placeholder="Необязательно" /><FieldDescription>Комментарий сохранится вместе с переходом статуса.</FieldDescription></Field>
        <Button disabled={busy || nextStatus === lead.status} onClick={() => void onSave()}><Save data-icon="inline-start" />{busy ? "Сохраняем…" : "Сохранить статус"}</Button>
      </FieldGroup>
      <Timeline title="История статусов" empty="Переходов статуса еще не было.">{lead.history.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)).map((item) => <li className="rounded-md border p-3" key={item.id}><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{item.fromStatus ? `${presentationText("leadStatus", item.fromStatus)} → ` : ""}{presentationText("leadStatus", item.toStatus)}</span><time className="text-xs text-muted-foreground">{dateFormatter.format(new Date(item.createdAt))}</time></div>{item.comment ? <p className="mt-1 text-sm text-muted-foreground">{item.comment}</p> : null}</li>)}</Timeline>
      <Timeline title="История решений" empty="Для исторической заявки событий решения нет.">{lead.decisionEvents.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)).map((event) => <li className="rounded-md border p-3" key={event.id}><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{decisionEventTitle(event)}</span><time className="text-xs text-muted-foreground">{dateFormatter.format(new Date(event.createdAt))}</time></div><p className="mt-1 text-sm text-muted-foreground">{decisionEventExplanation(event)}</p>{event.actorId ? <p className="mt-1 text-xs text-muted-foreground">Инициатор: {event.actorId}</p> : null}</li>)}</Timeline>
      <Timeline title="Попытки передачи" empty="Попыток передачи еще не было.">{lead.deliveryAttempts.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)).map(item => <DeliveryAttemptRow key={item.id} item={item} />)}</Timeline>
      <Timeline title="Активность до формы" empty="События не передавались.">{lead.activityEvents.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 12).map((item) => <li className="flex items-center justify-between gap-3 rounded-md border p-3" key={item.id}><span className="text-sm font-medium">{item.type}</span><time className="text-xs text-muted-foreground">{dateFormatter.format(new Date(item.createdAt))}</time></li>)}</Timeline>
    </CardContent>
  </Card>
}

function DetailRow({ label, value, description }: { label: string; value?: ReactNode; description?: string }) {
  return <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3"><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 break-words"><span className="font-medium">{value || "—"}</span>{description ? <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span> : null}</dd></div>
}

function Timeline({ title, empty, children }: { title: string; empty: string; children: React.ReactNode[] }) {
  return <section className="flex flex-col gap-2"><h2 className="font-heading text-sm font-medium">{title}</h2>{children.length ? <ul className="flex flex-col gap-2">{children}</ul> : <p className="text-sm text-muted-foreground">{empty}</p>}</section>
}
