import { useEffect, useState } from 'react'
import {
  SITE_MEDIA_LABELS,
  SITE_MEDIA_SLOTS,
  type SiteMediaSlot,
  type SiteMediaPlacement,
  type SiteMediaPlacements,
} from '../../../api/src/site-media-placements'
import { SUPPORT_FULL_CROP, supportCropValid } from '../../../api/src/support-image-model'
import { requestJson } from '../lib/admin-api.mjs'
import { useNewsSite } from './NewsAdminContext'
import { AdminShell } from './AdminShell'
import { MediaBrowser, MediaPicker } from './MediaLibrary'
import { usePrivateMediaPreview } from './EditorialMediaField'
import { Button } from './ui/button'
import { Card, CardContent, CardHeader, CardTitle } from './ui/card'
import { Input } from './ui/input'
import { useUnsavedChanges } from './useUnsavedChanges'

type Catalog = { placements: SiteMediaPlacements; workingRevision: number }
type Mode = 'library' | 'settings' | 'placements'
function PlacementEditor({ apiUrl, siteId, mode }: { apiUrl: string; siteId: string; mode: Mode }) {
  const prefix = new URLSearchParams(location.search).get('page') === 'city' ? 'cityHome.' : 'home.'
  const slots = mode === 'settings' ? ['logo' as const] : SITE_MEDIA_SLOTS.filter((key) => key.startsWith(prefix))
  const [slot, setSlot] = useState<SiteMediaSlot>(slots[0])
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [draft, setDraft] = useState<SiteMediaPlacement | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [cropOpen, setCropOpen] = useState(false)
  const preview = usePrivateMediaPreview(apiUrl, siteId, draft?.assetId, 'body')
  const base = `/admin/sites/${encodeURIComponent(siteId)}/media-library/placements`
  const dirty = !!catalog && JSON.stringify(catalog.placements[slot] ?? null) !== JSON.stringify(draft)
  useUnsavedChanges(dirty)
  useEffect(() => {
    let active = true
    setBusy(true)
    setError('')
    setNotice('')
    requestJson<Catalog>(apiUrl, base)
      .then((result) => {
        if (active) {
          setCatalog(result)
          setDraft(result.placements[slot] ?? null)
        }
      })
      .catch((e) => {
        if (active) setError(e.message)
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
    }
  }, [apiUrl, base, slot, refresh])
  async function save() {
    if (!catalog || !dirty || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await requestJson<Catalog>(apiUrl, base + '/' + encodeURIComponent(slot), {
        method: 'PATCH',
        body: { value: draft, expectedWorkingRevision: catalog.workingRevision },
      })
      setCatalog(result)
      setDraft(result.placements[slot] ?? null)
      setCropOpen(false)
      setNotice('Черновик сохранён.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось сохранить изображение')
    } finally {
      setBusy(false)
    }
  }
  const crop = draft?.crop ?? SUPPORT_FULL_CROP
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {mode === 'settings' ? 'Логотип' : prefix === 'home.' ? 'Общая главная' : 'Главная города'}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {mode === 'placements' && (
          <label className="block space-y-1 text-sm font-medium">
            <span>Изображение в шаблоне</span>
            <select
              value={slot}
              disabled={busy || dirty}
              onChange={(e) => {
                setCropOpen(false)
                setCatalog(null)
                setDraft(null)
                setSlot(e.target.value as SiteMediaSlot)
              }}
              className="block h-10 w-full rounded-md border bg-background px-3"
            >
              {slots.map((key) => (
                <option key={key} value={key}>
                  {SITE_MEDIA_LABELS[key]}
                </option>
              ))}
            </select>
          </label>
        )}
        {error && (
          <div role="alert" className="space-y-2 text-sm text-destructive">
            <p>{error}</p>
            <Button
              type="button"
              disabled={busy}
              variant="outline"
              onClick={() => {
                if (!dirty || window.confirm('Загрузить сохранённую версию и отменить изменения?'))
                  setRefresh((n) => n + 1)
              }}
            >
              Загрузить сохранённую версию
            </Button>
          </div>
        )}
        {notice && (
          <p role="status">
            {notice}{' '}
            <a className="underline" href="/publication">
              К публикации
            </a>
          </p>
        )}
        {busy && !catalog && <p role="status">Загружаем настройки…</p>}
        {catalog && (
          <>
            {preview.src && (
              <div className="relative w-fit max-w-full">
                <img
                  src={preview.src}
                  className="max-h-64 max-w-full rounded-lg bg-muted object-contain"
                  alt={draft?.alt || 'Предпросмотр изображения'}
                />
                {draft?.crop && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute border-2 border-primary"
                    style={{
                      left: `${crop.x * 100}%`,
                      top: `${crop.y * 100}%`,
                      width: `${crop.width * 100}%`,
                      height: `${crop.height * 100}%`,
                    }}
                  />
                )}
              </div>
            )}
            {preview.error && <p role="alert">{preview.error}</p>}
            {!draft && <p className="text-sm text-muted-foreground">Используется изображение шаблона.</p>}
            <div className="flex flex-wrap gap-2">
              <MediaPicker
                apiUrl={apiUrl}
                siteId={siteId}
                label="Изменить"
                disabled={busy}
                currentUse={draft ?? undefined}
                onSelect={(item, alt) => {
                  setCropOpen(false)
                  setNotice('')
                  setDraft({ assetId: item.id, alt, ...(draft?.assetId===item.id && draft.crop ? {crop:draft.crop}:{}) })
                }}
              />
              {draft && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setDraft(null)
                    setCropOpen(false)
                    setNotice('')
                  }}
                >
                  Вернуть изображение шаблона
                </Button>
              )}
            </div>
            {draft && (
              <>
                <label className="block space-y-1 text-sm font-medium">
                  <span>Альтернативный текст</span>
                  <Input
                    disabled={busy}
                    maxLength={1000}
                    value={draft.alt}
                    onChange={(e) => setDraft({ ...draft, alt: e.target.value })}
                  />
                </label>
                <Button
                  type="button"
                  disabled={busy}
                  variant="outline"
                  aria-expanded={cropOpen}
                  onClick={() => setCropOpen((v) => !v)}
                >
                  Кадрирование
                </Button>
                {cropOpen && (
                  <fieldset disabled={busy} className="space-y-2">
                    {(['x', 'y', 'width', 'height'] as const).map((key, i) => {
                      const label = ['Отступ слева', 'Отступ сверху', 'Ширина', 'Высота'][i]
                      const maximum =
                        key === 'x'
                          ? 1 - crop.width
                          : key === 'y'
                            ? 1 - crop.height
                            : key === 'width'
                              ? 1 - crop.x
                              : 1 - crop.y
                      return (
                        <label key={key} className="block text-sm">
                          {label} · {Math.round(crop[key] * 100)}%
                          <input
                            type="range"
                            min={key === 'width' || key === 'height' ? 0.01 : 0}
                            max={maximum}
                            step={0.01}
                            value={crop[key]}
                            className="block w-full accent-primary"
                            onChange={(e) =>
                              setDraft({ ...draft, crop: { ...crop, [key]: Number(e.target.value) } })
                            }
                          />
                        </label>
                      )
                    })}
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setDraft({ assetId: draft.assetId, alt: draft.alt })}
                    >
                      Сбросить кадрирование
                    </Button>
                  </fieldset>
                )}
              </>
            )}
            <div className="flex gap-2">
              <Button
                type="button"
                disabled={!dirty || busy || (!!draft?.crop && !supportCropValid(draft.crop))}
                onClick={() => void save()}
              >
                Сохранить
              </Button>
              {dirty && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setDraft(catalog.placements[slot] ?? null)
                    setCropOpen(false)
                  }}
                >
                  Отменить
                </Button>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}

export function MediaLibraryApp({ apiUrl, mode = 'library' }: { apiUrl: string; mode?: Mode }) {
  const { user, siteId, error, retry } = useNewsSite(apiUrl)
  if (!user || !siteId)
    return (
      <div className="p-6" role="status">
        {error || 'Загружаем раздел…'}{' '}
        {error && (
          <Button variant="outline" onClick={retry}>
            Повторить
          </Button>
        )}
      </div>
    )
  const title =
    mode === 'library' ? 'Медиабиблиотека' : mode === 'settings' ? 'Настройки сайта' : 'Изображения шаблона'
  return (
    <AdminShell
      apiUrl={apiUrl}
      user={user}
      active={mode === 'placements' ? 'templates' : mode === 'settings' ? 'site-settings' : 'media-library'}
    >
      <main className="mx-auto w-full max-w-6xl space-y-5 p-6 lg:p-8">
        <h1 className="text-2xl font-semibold">{title}</h1>
        {mode === 'library' ? (
          <MediaBrowser apiUrl={apiUrl} siteId={siteId} />
        ) : (
          <PlacementEditor apiUrl={apiUrl} siteId={siteId} mode={mode} />
        )}
      </main>
    </AdminShell>
  )
}
