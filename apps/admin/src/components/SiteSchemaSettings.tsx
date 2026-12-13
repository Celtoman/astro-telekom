import { useEffect, useState } from 'react'
import {
  SCHEMA_FIELD_LIMITS,
  SCHEMA_MAX_PROFILES,
  SchemaSettingsError,
  parseSchemaSettings,
  type SchemaTextField,
  type SiteSchemaSettings as Settings,
} from '../../../api/src/site-schema-settings'
import { AdminApiError, requestJson } from '../lib/admin-api.mjs'
import { Button } from './ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card'
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from './ui/field'
import { useUnsavedChanges } from './useUnsavedChanges'
import { Input } from './ui/input'

type Version = { schema: Settings; workingRevision: number }
type Problem = { message: string; field?: string }
type Props = { apiUrl: string; siteId: string; onDirtyChange: (dirty: boolean) => void }

const textareaClass = 'w-full rounded-lg border border-input bg-background p-3 text-base outline-none focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive md:text-sm'

export function SiteSchemaSettings({ apiUrl, siteId, onDirtyChange }: Props) {
  const path = '/admin/sites/' + encodeURIComponent(siteId) + '/schema'
  const [stored, setStored] = useState<Version | null>(null)
  const [draft, setDraft] = useState<Settings | null>(null)
  const [busy, setBusy] = useState(true)
  const [reload, setReload] = useState(0)
  const [error, setError] = useState<Problem | null>(null)
  const [saved, setSaved] = useState(false)
  const dirty = !!stored && JSON.stringify(stored.schema) !== JSON.stringify(draft)
  useUnsavedChanges(dirty)
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange])

  useEffect(() => {
    let active = true
    setBusy(true)
    setSaved(false)
    setError(null)
    requestJson<Version>(apiUrl, path)
      .then(result => {
        if (!active) return
        setStored(result)
        setDraft(result.schema)
      })
      .catch(e => {
        if (active) setError({ message: e.message || 'Не удалось загрузить настройки.' })
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => { active = false }
  }, [apiUrl, path, reload])

  function edit(next: Settings) {
    setError(null)
    setSaved(false)
    setDraft(next)
  }

  async function save() {
    if (!stored || !draft || !dirty || busy) return
    setError(null)
    setBusy(true)
    try {
      const schema = parseSchemaSettings({
        ...draft,
        providerSameAs: draft.providerSameAs.filter(url => url.trim()),
      })
      const result = await requestJson<Version>(apiUrl, path, {
        method: 'PATCH',
        body: { schema, expectedWorkingRevision: stored.workingRevision },
      })
      setStored(result)
      setDraft(result.schema)
      setSaved(true)
    } catch (e) {
      const field = e instanceof SchemaSettingsError ? e.field : e instanceof AdminApiError ? e.payload?.field : undefined
      setError({ field, message: e instanceof Error ? e.message : 'Не удалось сохранить настройки.' })
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (error?.field) document.getElementById('schema-' + error.field)?.focus()
  }, [error])

  function input(key: SchemaTextField, label: string, hint?: string) {
    if (!draft) return null
    const invalid = error?.field === key
    const id = 'schema-' + key
    const props = {
      id,
      'aria-invalid': invalid,
      'aria-describedby': invalid ? id + '-error' : hint ? id + '-hint' : undefined,
      maxLength: SCHEMA_FIELD_LIMITS[key],
      value: draft[key],
      required: !hint,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => edit({ ...draft, [key]: e.target.value }),
    }
    return (
      <Field className={key === 'description' ? 'sm:col-span-2' : undefined}>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        {key === 'description' ? (
          <textarea {...props} className={textareaClass} rows={2} />
        ) : (
          <Input
            {...props}
            type={key === 'ownerEmail' ? 'email' : key === 'providerUrl' ? 'url' : 'text'}
            inputMode={key === 'ownerInn' || key === 'ownerOgrnip' ? 'numeric' : undefined}
          />
        )}
        {hint && <FieldDescription id={id + '-hint'}>{hint}</FieldDescription>}
        {invalid && <FieldError id={id + '-error'}>{error.message}</FieldError>}
      </Field>
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Микроразметка Schema.org</CardTitle>
        <CardDescription>
          Эти сведения попадут в микроразметку после общей публикации. Подвал и юридические документы останутся прежними.
          Телефоны и часы работы берутся из раздела <a className="underline" href="/variables">«Переменные»</a>.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {busy && !stored && <p role="status">Загружаем настройки…</p>}
        <form className="space-y-5" noValidate onSubmit={e => { e.preventDefault(); void save() }}>
          {draft && stored && (
            <>
              <FieldSet disabled={busy}>
                <FieldLegend>Сайт</FieldLegend>
                <div className="grid gap-4 sm:grid-cols-2">
                  {input('siteName', 'Название сайта')}
                  {input('alternateName', 'Альтернативное название', 'Оставьте пустым, чтобы использовать домен сайта.')}
                  {input('description', 'Краткое описание')}
                </div>
              </FieldSet>
              <FieldSet disabled={busy}>
                <FieldLegend>Владелец сайта</FieldLegend>
                <div className="grid gap-4 sm:grid-cols-2">
                  {input('ownerName', 'Краткое наименование ИП')}
                  {input('ownerLegalName', 'Полное наименование ИП')}
                  {input('ownerInn', 'ИНН')}
                  {input('ownerOgrnip', 'ОГРНИП')}
                  {input('ownerEmail', 'Электронная почта', 'Если поле пустое, к info@ добавится домен сайта.')}
                </div>
              </FieldSet>
              <FieldSet disabled={busy}>
                <FieldLegend>Провайдер</FieldLegend>
                <div className="grid gap-4 sm:grid-cols-2">
                  {input('providerBrand', 'Бренд')}
                  {input('providerLegalName', 'Юридическое наименование оператора')}
                  {input('providerUrl', 'Официальный сайт')}
                  <Field>
                    <FieldLabel htmlFor="schema-providerSameAs">Официальные профили в соцсетях</FieldLabel>
                    <textarea
                      id="schema-providerSameAs"
                      className={textareaClass}
                      rows={3}
                      value={draft.providerSameAs.join('\n')}
                      aria-invalid={error?.field === 'providerSameAs'}
                      aria-describedby={error?.field === 'providerSameAs' ? 'profiles-error' : 'profiles-hint'}
                      onChange={e => edit({ ...draft, providerSameAs: e.target.value ? e.target.value.split('\n') : [] })}
                    />
                    <FieldDescription id="profiles-hint">
                      До {SCHEMA_MAX_PROFILES} подтверждённых ссылок, по одной в строке. Можно оставить пустым.
                    </FieldDescription>
                    {error?.field === 'providerSameAs' && <FieldError id="profiles-error">{error.message}</FieldError>}
                  </Field>
                </div>
              </FieldSet>
              <div className="flex flex-wrap items-center gap-3 border-t pt-4">
                <Button type="submit" disabled={!dirty || busy}>{busy ? 'Сохраняем…' : 'Сохранить'}</Button>
                {dirty && <Button type="button" disabled={busy} variant="ghost" onClick={() => edit(stored.schema)}>Отменить</Button>}
                <span className="text-sm text-muted-foreground">Рабочая версия {stored.workingRevision}</span>
              </div>
            </>
          )}
          {error && (!error.field || error.field === 'schema') && (
            <div role="alert" className="space-y-2 text-sm text-destructive">
              <p>{error.message}</p>
              <Button type="button" disabled={busy} variant="outline" onClick={() => {
                if (!dirty || window.confirm('Загрузить сохранённую версию и отменить изменения?')) setReload(n => n + 1)
              }}>Загрузить сохранённую версию</Button>
            </div>
          )}
          {saved && <p role="status">Черновик сохранён. <a className="underline" href="/publication">К публикации</a></p>}
        </form>
      </CardContent>
    </Card>
  )
}
