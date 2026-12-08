import { useEffect, useId, useRef, useState } from 'react'
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components'
import {
  MEDIA_PURPOSES,
  type LibraryImage,
  type LibraryPage,
  type MediaPurpose,
} from '../../../api/src/media-library-model'
import { requestJson } from '../lib/admin-api.mjs'
import { Button } from './ui/button'
import { Input } from './ui/input'

const accepted = ['image/jpeg', 'image/png', 'image/webp']
const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 })
function details(item: LibraryImage) {
  const size =
    item.bytes < 1024 * 1024
      ? number.format(item.bytes / 1024) + ' КБ'
      : number.format(item.bytes / 1024 / 1024) + ' МБ'
  return [item.mimeType.slice(6).toUpperCase(), `${item.width} × ${item.height}`, size].join(' · ')
}

// The thumbnail is private. Read it with the same credentials as the workspace;
// data images are already permitted by the admin CSP for editorial previews.
function AssetPreview({
  apiUrl,
  item,
  originalPath,
}: {
  apiUrl: string
  item: LibraryImage
  originalPath?: string
}) {
  const [src, setSrc] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    let active = true
    setSrc('')
    setFailed(false)
    void fetch(apiUrl.replace(/\/$/, '') + (originalPath || item.thumbnailPath), {
      credentials: 'include',
      signal: abort.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          if (response.status === 401) window.dispatchEvent(new Event('admin:session-expired'))
          throw new Error('Миниатюра недоступна')
        }
        const blob = await response.blob()
        const reader = new FileReader()
        reader.onload = () => {
          if (active) setSrc(String(reader.result))
        }
        reader.readAsDataURL(blob)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
      abort.abort()
    }
  }, [apiUrl, item.thumbnailPath, originalPath])
  return (
    <div className="flex aspect-video items-center justify-center overflow-hidden rounded-md bg-muted">
      {src ? (
        <img src={src} alt={originalPath ? item.filename : ''} className="size-full object-contain" />
      ) : (
        <span className="text-xs text-muted-foreground">
          {failed ? 'Изображение недоступно' : item.mimeType.slice(6).toUpperCase()}
        </span>
      )}
    </div>
  )
}

interface BrowserProps {
  apiUrl: string
  siteId: string
  defaultPurpose?: MediaPurpose
  onSelect?: (item: LibraryImage) => void
}

export function MediaBrowser({ apiUrl, siteId, defaultPurpose = 'site', onSelect }: BrowserProps) {
  const id = useId()
  const fileInput = useRef<HTMLInputElement>(null)
  const [search, setSearch] = useState('')
  const [purpose, setPurpose] = useState('')
  const [cursors, setCursors] = useState<string[]>([])
  const [refresh, setRefresh] = useState(0)
  const [page, setPage] = useState<LibraryPage | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [detail, setDetail] = useState<LibraryImage | null>(null)
  const after = cursors.at(-1)
  const base = `/admin/sites/${encodeURIComponent(siteId)}/media-library`

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    setPage(null)
    setError('')
    const query = new URLSearchParams()
    if (search.trim()) query.set('q', search.trim())
    if (purpose) query.set('purpose', purpose)
    if (after) query.set('after', after)
    const timer = window.setTimeout(
      () => {
        requestJson<LibraryPage>(apiUrl, base + '?' + query, { signal: controller.signal })
          .then((result) => {
            if (active) setPage(result)
          })
          .catch((e) => {
            if (active) setError(e.message || 'Не удалось загрузить изображения')
          })
      },
      search ? 180 : 0,
    )
    return () => {
      active = false
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [apiUrl, base, search, purpose, after, refresh])

  const uploadAbort = useRef<AbortController | null>(null)
  useEffect(() => () => uploadAbort.current?.abort(), [])
  async function upload(file: File) {
    if (busy) return
    if (!accepted.includes(file.type) || !file.size || file.size > 10 * 1024 * 1024) {
      setError('Выберите JPEG, PNG или WebP до 10 МБ.')
      return
    }
    const controller = new AbortController()
    uploadAbort.current = controller
    setError('')
    setBusy(true)
    try {
      const body = new FormData()
      body.append('file', file)
      const item = await requestJson<LibraryImage>(apiUrl, base + '?purpose=' + (purpose || defaultPurpose), {
        method: 'POST',
        body,
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      setSearch('')
      setPurpose('')
      setCursors([])
      setRefresh((n) => n + 1)
      if (onSelect) onSelect(item)
      else setDetail(item)
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Не удалось загрузить файл')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label htmlFor={id + '-search'} className="min-w-40 flex-1 space-y-1 text-sm font-medium">
          <span>Поиск по названию</span>
          <Input
            id={id + '-search'}
            type="search"
            maxLength={180}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setCursors([])
            }}
          />
        </label>
        <label htmlFor={id + '-purpose'} className="space-y-1 text-sm font-medium">
          <span>Назначение</span>
          <select
            id={id + '-purpose'}
            value={purpose}
            onChange={(e) => {
              setPurpose(e.target.value)
              setCursors([])
            }}
            className="block h-10 w-full rounded-md border bg-background px-3"
          >
            <option value="">Все</option>
            {Object.entries(MEDIA_PURPOSES).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <input
          ref={fileInput}
          type="file"
          accept={accepted.join(',')}
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void upload(f)
          }}
        />
        <Button type="button" disabled={busy} onClick={() => fileInput.current?.click()}>
          {busy ? 'Загрузка…' : 'Загрузить файл'}
        </Button>
      </div>
      {error && (
        <div role="alert" className="text-sm text-destructive">
          {error}{' '}
          <Button type="button" variant="outline" onClick={() => setRefresh((n) => n + 1)}>
            Обновить
          </Button>
        </div>
      )}
      {!page && !error && <p role="status">Загружаем изображения…</p>}
      {page &&
        (page.items.length ? (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {page.items.map((item) => {
              const card = (
                <>
                  <AssetPreview apiUrl={apiUrl} item={item} />
                  <span className="mt-2 block break-all text-sm font-medium">{item.filename}</span>
                  <span className="block text-xs text-muted-foreground">{details(item)}</span>
                </>
              )
              return (
                <li key={item.id} className="min-w-0 rounded-lg border p-2">
                  <button
                    type="button"
                    disabled={busy}
                    className="block w-full rounded-md text-left hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
                    onClick={() => (onSelect || setDetail)(item)}
                  >
                    {card}
                  </button>
                </li>
              )
            })}
          </ul>
        ) : (
          <p role="status">Изображений не найдено.</p>
        ))}
      {(after || page?.nextCursor) && (
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!after}
            onClick={() => setCursors((old) => old.slice(0, -1))}
          >
            Назад
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!page?.nextCursor}
            onClick={() => {
              if (page?.nextCursor) setCursors((old) => [...old, page.nextCursor!])
            }}
          >
            Далее
          </Button>
        </div>
      )}
      {detail && (
        <ModalOverlay
          isOpen
          isDismissable
          onOpenChange={(open) => {
            if (!open) setDetail(null)
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/35 p-3"
        >
          <Modal className="max-h-[90dvh] w-full max-w-2xl overflow-auto rounded-xl border bg-background p-5 shadow-xl">
            <Dialog className="space-y-3 outline-none">
              <div className="flex justify-between gap-3">
                <Heading slot="title" className="break-all font-heading text-lg font-semibold">
                  {detail.filename}
                </Heading>
                <Button variant="ghost" onClick={() => setDetail(null)}>
                  Закрыть
                </Button>
              </div>
              <AssetPreview
                apiUrl={apiUrl}
                item={detail}
                originalPath={base + '/' + encodeURIComponent(detail.id) + '/original'}
              />
              <p className="text-sm">Оригинал · {details(detail)}</p>
            </Dialog>
          </Modal>
        </ModalOverlay>
      )}
    </div>
  )
}

export function MediaPicker({
  label,
  disabled,
  ...props
}: BrowserProps & { label: string; disabled?: boolean; onSelect: (item: LibraryImage) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button type="button" variant="outline" disabled={disabled} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <ModalOverlay
        isOpen={open}
        onOpenChange={setOpen}
        isDismissable
        className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/35 p-3"
      >
        <Modal className="max-h-[90dvh] w-full max-w-4xl overflow-auto rounded-xl border bg-background p-4 shadow-xl sm:p-6">
          <Dialog className="space-y-4 outline-none">
            <div className="flex items-center justify-between gap-4">
              <Heading slot="title" className="font-heading text-lg font-semibold">
                Медиабиблиотека
              </Heading>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Закрыть
              </Button>
            </div>
            <MediaBrowser
              {...props}
              onSelect={(item) => {
                props.onSelect(item)
                setOpen(false)
              }}
            />
          </Dialog>
        </Modal>
      </ModalOverlay>
    </>
  )
}
