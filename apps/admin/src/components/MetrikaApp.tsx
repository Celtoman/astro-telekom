import { useCallback, useEffect, useState } from "react"
import { METRIKA_EVENT_IDS, METRIKA_EVENT_LABELS, type MetrikaConfig } from "../../../api/src/metrika-model"
import { AdminApiError, readSiteSettings, requestJson } from "../lib/admin-api.mjs"
import { AdminShell } from "./AdminShell"
import type { Administrator } from "./AdminWorkspaceContext"
import { useUnsavedChanges } from "./useUnsavedChanges"
import { Button } from "./ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card"
import { Checkbox } from "./ui/checkbox"
import { Field, FieldLabel } from "./ui/field"
import { Input } from "./ui/input"

interface Revision { revision: number; config: MetrikaConfig }
interface Operation { operationId: string; revision: number; digest: string }
interface Workspace extends Revision { publishedAvailable: boolean; published: Revision | null; pending: Operation | null }
interface History { items: (Revision & { createdAt: string })[]; nextBefore: number | null }
interface Review { ready: boolean; digest: string; before: MetrikaConfig | null; after: MetrikaConfig; report: { issues: { message: string }[] } }
const endpoint = (id: string) => `/admin/sites/${encodeURIComponent(id)}/integrations/metrika`
const flagText = (enabled: boolean) => enabled ? "включено" : "выключено"
function describe(value: MetrikaConfig) {
  return `${value.enabled ? "Включена" : "Выключена"} · счётчик ${value.counterId || "не задан"} · целей ${METRIKA_EVENT_IDS.filter(id => value.events[id]).length} из ${METRIKA_EVENT_IDS.length}`
}
function errorText(error: unknown) {
  if (error instanceof AdminApiError && error.status === 401) window.location.replace("/login")
  return error instanceof Error ? error.message : "API недоступен."
}

export function MetrikaApp({ apiUrl }: { apiUrl: string }) {
  const [user, setUser] = useState<Administrator | null>(null)
  const [sites, setSites] = useState<{id: string; name: string}[]>([])
  const [siteId, setSiteId] = useState("")
  const [state, setState] = useState<Workspace | null>(null)
  const [draft, setDraft] = useState<MetrikaConfig | null>(null)
  const [review, setReview] = useState<Review | null>(null)
  const [history, setHistory] = useState<History | null>(null)
  const [op, setOp] = useState<Operation | null>(null)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState(false)
  const dirty = !!state && !!draft && JSON.stringify(state.config) !== JSON.stringify(draft)
  useUnsavedChanges(dirty)
  const load = useCallback(async (selectedId?: string) => {
    setBusy(true)
    try {
      const result = await readSiteSettings(apiUrl,
        (rows: {id: string; name: string}[]) => rows.find(row => row.id === selectedId) ?? rows[0] ?? null,
        id => requestJson<Workspace>(apiUrl, endpoint(id)))
      setUser(result.user); setSites(result.sites); setSiteId(result.current?.site.id ?? "")
      const next = result.current?.data ?? null
      setState(next); setDraft(next?.config ?? null); setOp(next?.pending ?? null)
      setHistory(null); setReview(null); setError(""); setNotice("")
    } catch (caught) { setError(errorText(caught)) }
    finally { setBusy(false) }
  }, [apiUrl])
  useEffect(() => { void load() }, [load])
  const base = endpoint(siteId)
  useEffect(() => {
    if (!op || !siteId) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const status = await requestJson<{status: string; lastError?: string}>(apiUrl, base + "/operations/" + op!.operationId)
        if (disposed) return
        if (["PENDING", "RUNNING"].includes(status.status)) {
          setNotice("Публикация выполняется."); timer = setTimeout(poll, 3500); return
        }
        const current = await requestJson<Workspace>(apiUrl, base)
        if (disposed) return
        setState(previous => previous ? { ...previous, published: current.published, publishedAvailable: current.publishedAvailable, pending: null } : previous)
        setOp(null); setReview(null)
        setNotice(status.status === "SUCCEEDED" ? "Настройки опубликованы." : "Публикация не завершилась.")
        if (status.lastError) setError(status.lastError)
      } catch (caught) {
        if (!disposed) { setError(errorText(caught)); timer = setTimeout(poll, 5000) }
      }
    }
    void poll()
    return () => { disposed = true; clearTimeout(timer) }
  }, [op, apiUrl, base, siteId])

  async function run(task: () => Promise<void>) {
    setBusy(true); setError(""); setNotice("")
    try { await task() } catch (caught) { setError(errorText(caught)) } finally { setBusy(false) }
  }
  function change(config: MetrikaConfig) { setDraft(config); setReview(null); setNotice("") }
  async function save(from?: number) {
    if (!state || !draft) return
    const saved = await requestJson<Revision>(apiUrl, base + (from === undefined ? "" : "/restore"), {
      method: from === undefined ? "PATCH" : "POST", body: { expectedRevision: state.revision, ...(from === undefined ? { config: draft } : { revision: from }) },
    })
    setState(current => current ? { ...current, ...saved } : current); setDraft(saved.config); setReview(null); setHistory(null)
    setNotice(`Сохранена редакция ${saved.revision}.`)
  }
  async function publish(operation: Operation) {
    await requestJson(apiUrl, base + "/publish", { method: "POST", body: { expectedRevision: operation.revision, operationId: operation.operationId, digest: operation.digest } })
    setOp(operation); setNotice("Публикация зарегистрирована.")
  }
  async function showHistory(before?: number) {
    const next = await requestJson<History>(apiUrl, base + "/history" + (before ? "?before=" + before : ""))
    setHistory(previous => before && previous ? { ...next, items: [...previous.items, ...next.items] } : next)
  }
  const [reviewOperation, setReviewOperation] = useState("")
  if (!user) return <div aria-live="polite">{error || "Загрузка интеграций…"} {error && <Button onClick={() => void load()}>Повторить</Button>}</div>
  return <AdminShell apiUrl={apiUrl} user={user} active="integrations">
    <div className="mx-auto w-full max-w-4xl space-y-5 p-4 md:p-6">
      <h1 className="text-2xl font-semibold">Интеграции</h1>
      {sites.length > 1 && <Field><FieldLabel htmlFor="metrika-site">Сайт</FieldLabel><select id="metrika-site" value={siteId} disabled={busy || dirty} onChange={event => void load(event.target.value)}>{sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}</select></Field>}
      {error && <p role="alert" className="text-destructive">{error} <Button variant="outline" disabled={busy || dirty} onClick={() => void load(siteId)}>Обновить</Button></p>}
      <p role="status">{notice}</p>
      {state && draft ? <>
        <Card><CardHeader><CardTitle>Яндекс Метрика</CardTitle></CardHeader><CardContent className="space-y-4">
          <p>Рабочая редакция {state.revision}. {state.published ? `Опубликована редакция ${state.published.revision}: ${describe(state.published.config)}.` : state.publishedAvailable ? "Настройки из этого раздела ещё не опубликованы." : "Действующая редакция недоступна."}</p>
          <Field><FieldLabel htmlFor="metrika-counter">Номер счётчика</FieldLabel><Input id="metrika-counter" inputMode="numeric" value={draft.counterId} disabled={busy} onChange={e => change({...draft, counterId: e.target.value})}/></Field>
          <Checkbox checked={draft.enabled} disabled={busy} onCheckedChange={enabled => change({...draft, enabled})}>Включить счётчик</Checkbox>
        </CardContent></Card>
        <Card><CardHeader><CardTitle>Цели</CardTitle></CardHeader><CardContent>
          <p className="mb-4 text-sm">В разделе «Цели» Яндекс Метрики добавьте для каждого включённого действия цель типа «Целевое событие». Выберите условие «совпадает» и вставьте идентификатор из списка. <a className="underline" href="https://yandex.ru/support/metrica/ru/general/goal-js-event" target="_blank" rel="noreferrer">Инструкция Яндекса</a></p>
          {METRIKA_EVENT_IDS.map(id => <div key={id} className="flex flex-wrap items-center justify-between gap-2 border-b py-2">
            <Checkbox disabled={busy} checked={draft.events[id]} onCheckedChange={enabled => change({...draft, events: {...draft.events, [id]: enabled}})}>{METRIKA_EVENT_LABELS[id]}</Checkbox>
            <div className="flex items-center gap-2"><code className="select-all text-sm">{id}</code><Button aria-label={`Скопировать ${id}`} variant="ghost" onClick={() => void run(async () => { await navigator.clipboard.writeText(id); setNotice("ID скопирован.") })}>Копировать</Button></div>
          </div>)}
        </CardContent></Card>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || !dirty} onClick={() => void run(() => save())}>Сохранить</Button>
          {dirty && <Button variant="outline" disabled={busy} onClick={() => change(state.config)}>Отменить правки</Button>}
          <Button variant="outline" disabled={busy || dirty || !!op} onClick={() => void run(async () => {
            const next = await requestJson<Review>(apiUrl, base + "/review", { method: "POST", body: { expectedRevision: state.revision } })
            setReview(next); setReviewOperation(crypto.randomUUID())
          })}>Проверить публикацию</Button>
          <Button variant="outline" disabled={busy} onClick={() => void run(() => showHistory())}>История</Button>
          {/^[1-9][0-9]{0,14}$/.test(draft.counterId) && <a className="self-center underline" href={`https://metrika.yandex.ru/dashboard?id=${draft.counterId}`} target="_blank" rel="noreferrer">Открыть Метрику</a>}
        </div>
        {review && <Card><CardHeader><CardTitle>Проверка редакции {state.revision}</CardTitle></CardHeader><CardContent className="space-y-3">
          <p>Действует: {review.before ? describe(review.before) : "первая публикация настроек"}</p><p>После публикации: {describe(review.after)}</p>
          <ul>{METRIKA_EVENT_IDS.filter(id => review.before?.events[id] !== review.after.events[id]).map(id => <li key={id}>{METRIKA_EVENT_LABELS[id]} — {flagText(review.after.events[id])}</li>)}</ul>
          {review.report.issues.map((issue,index) => <p key={index}>{issue.message}</p>)}
          <Button disabled={busy || !review.ready || dirty || !!op} onClick={() => void run(() => publish({revision:state.revision, digest:review.digest, operationId:reviewOperation}))}>Опубликовать редакцию</Button>
        </CardContent></Card>}
        {op && <Button variant="outline" disabled={busy} onClick={() => void run(() => publish(op))}>Проверить постановку выпуска</Button>}
        {history && <Card><CardHeader><CardTitle>История настроек</CardTitle></CardHeader><CardContent className="space-y-3">
          {history.items.length === 0 && <p>Сохранённых редакций пока нет.</p>}
          {history.items.map(item => <details key={item.revision}><summary>Редакция {item.revision} · {new Date(item.createdAt).toLocaleString("ru-RU")}</summary><p>{describe(item.config)}</p><ul>{METRIKA_EVENT_IDS.map(id => <li key={id}>{METRIKA_EVENT_LABELS[id]} — {flagText(item.config.events[id])}</li>)}</ul><Button variant="outline" disabled={busy || dirty || item.revision === state.revision} onClick={() => void run(() => save(item.revision))}>Восстановить в черновик</Button></details>)}
          {history.nextBefore && <Button variant="outline" disabled={busy} onClick={() => void run(() => showHistory(history.nextBefore!))}>Показать ещё</Button>}
        </CardContent></Card>}
      </> : <p>Сайт для настройки не найден.</p>}
    </div>
  </AdminShell>
}
