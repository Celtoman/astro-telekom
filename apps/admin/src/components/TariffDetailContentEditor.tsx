import { useEffect, useState, type SubmitEvent } from "react"
import {
  tariffDetailTextFields, tariffDetailVariableCodes,
  type TariffDetailContent, type TariffDetailTextField,
} from "../../../api/src/tariff-detail-content"
import { requestJson } from "../lib/admin-api.mjs"
import { Button } from "./ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./ui/card"
import { Input } from "./ui/input"
import { useUnsavedChanges } from "./useUnsavedChanges"

interface EditorData {
  content: TariffDetailContent
  workingRevision: number
  publishedRevision: number
}

const textAreaClass = "block w-full rounded-md border border-input bg-background p-3 text-sm focus-visible:outline-ring"
const textFields = Object.entries(tariffDetailTextFields) as [TariffDetailTextField, string][]
const message = (error: unknown) => error instanceof Error ? error.message : "Не удалось связаться с API"

export function TariffDetailContentEditor({ apiUrl, siteId }: { apiUrl: string; siteId: string }) {
  const [data, setData] = useState<EditorData | null>(null)
  const [draft, setDraft] = useState<TariffDetailContent | null>(null)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [saving, setSaving] = useState(false)
  const [reload, setReload] = useState(0)
  const path = `/admin/sites/${encodeURIComponent(siteId)}/page-templates/tariff-detail`
  const dirty = Boolean(draft && data && JSON.stringify(data.content) !== JSON.stringify(draft))
  useUnsavedChanges(dirty)

  useEffect(() => {
    let active = true
    void requestJson<EditorData>(apiUrl, path).then((result) => {
      if (!active) return
      setData(result)
      setDraft(result.content)
    }).catch((failure: unknown) => { if (active) setError(message(failure)) })
    return () => { active = false }
  }, [apiUrl, path, reload])

  const save = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!data || !draft || saving) return
    setSaving(true)
    setError("")
    setNotice("")
    try {
      const result = await requestJson<EditorData>(apiUrl, path, {
        method: "PATCH",
        body: { content: draft, expectedWorkingRevision: data.workingRevision },
      })
      setData(result)
      setDraft(result.content)
      setNotice("Изменения сохранены в рабочей версии. Они появятся на сайте после публикации.")
    } catch (failure) {
      setError(message(failure))
    } finally {
      setSaving(false)
    }
  }

  const reset = () => {
    setData(null)
    setDraft(null)
    setError("")
    setNotice("")
    setReload(current => current + 1)
  }

  return <Card>
    <CardHeader>
      <CardTitle>Тексты страницы тарифа</CardTitle>
      <CardDescription>Один набор текстов для всех страниц тарифов этого сайта. Цены, характеристики и условия тарифа редактируются в карточке тарифа.</CardDescription>
    </CardHeader>
    <CardContent className="space-y-4">
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {notice && <p role="status" className="text-sm">{notice}</p>}
      {error && !draft && <Button type="button" variant="outline" onClick={reset}>Повторить загрузку</Button>}
      {!draft && !error && <p role="status" className="text-sm text-muted-foreground">Загружаем тексты…</p>}
      {draft && data && <form onSubmit={save} className="space-y-4">
        <fieldset disabled={saving} className="space-y-4">
          <details className="rounded-lg border p-4">
            <summary className="cursor-pointer font-medium">Заголовки, пояснения и кнопки</summary>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              {textFields.map(([key, label]) => <label key={key} className="grid gap-1 text-sm font-medium">{label}
                <Input required maxLength={key.endsWith("Note") ? 1600 : 160} value={draft.texts[key]} onChange={event => {
                  const value = event.target.value
                  setDraft(current => current && ({ ...current, texts: { ...current.texts, [key]: value } }))
                }} />
              </label>)}
            </div>
          </details>
          <details className="rounded-lg border p-4">
            <summary className="cursor-pointer font-medium">Игровые блоки</summary>
            <div className="mt-4 grid gap-6 md:grid-cols-2">
              {(["lesta", "warface"] as const).map(key => {
                const game = draft.games[key]
                const setGame = (next: typeof game) => setDraft(current => current && ({ ...current, games: { ...current.games, [key]: next } }))
                return <fieldset key={key} className="space-y-3">
                  <legend className="font-semibold">{key === "lesta" ? "Леста Игры" : "Warface"}</legend>
                  <label className="grid gap-1 text-sm">Заголовок<textarea className={textAreaClass} rows={2} maxLength={160} required value={game.title} onChange={event => setGame({ ...game, title: event.target.value })} /></label>
                  <label className="grid gap-1 text-sm">Описание<textarea className={textAreaClass} rows={3} maxLength={2000} value={game.intro} onChange={event => setGame({ ...game, intro: event.target.value })} /></label>
                  {game.features.map((feature, index) => <label key={index} className="grid gap-1 text-sm">Преимущество {index + 1}
                    <Input value={feature} maxLength={240} required onChange={event => {
                      const features = [...game.features]
                      features[index] = event.target.value
                      setGame({ ...game, features })
                    }} />
                  </label>)}
                </fieldset>
              })}
            </div>
          </details>
          <details className="rounded-lg border p-4">
            <summary className="cursor-pointer font-medium">Вопросы и ответы</summary>
            <p className="my-4 text-sm text-muted-foreground">Доступные подстановки {tariffDetailVariableCodes.map(code => <code key={code} className="mr-2 inline-block">{`{${code}}`}</code>)}</p>
            <div className="grid gap-4 lg:grid-cols-2">
              {draft.faq.map((item, index) => <fieldset key={index} className="space-y-2 rounded-md border p-3">
                <legend className="px-1 text-sm font-semibold">Вопрос {index + 1}</legend>
                {(["question", "answer"] as const).map(key => <label key={key} className="grid gap-1 text-sm">
                  {key === "question" ? "Вопрос" : "Ответ"}
                  <textarea className={textAreaClass} required rows={key === "question" ? 2 : 5} maxLength={key === "question" ? 2000 : 20000}
                    value={item[key]} onChange={event => {
                      const value = event.target.value
                      setDraft(current => current && ({ ...current, faq: current.faq.map((pair, number) => number === index ? { ...pair, [key]: value } : pair) }))
                    }} />
                </label>)}
              </fieldset>)}
            </div>
          </details>
        </fieldset>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={saving || !dirty}>{saving ? "Сохраняем…" : "Сохранить тексты"}</Button>
          <Button type="button" variant="outline" disabled={saving} onClick={reset}>Обновить данные</Button>
          <span className="text-xs text-muted-foreground">Рабочая ревизия {data.workingRevision} · опубликованная {data.publishedRevision}</span>
        </div>
      </form>}
    </CardContent>
  </Card>
}
