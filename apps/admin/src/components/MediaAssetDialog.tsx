import { useEffect, useState, type ReactNode } from 'react'
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components'
import { MEDIA_PURPOSES, type LibraryImage, type LibraryImageDetails } from '../../../api/src/media-library-model'
import { requestJson } from '../lib/admin-api.mjs'
import { Button } from './ui/button'
import { Input } from './ui/input'
import {
  attachmentFields,
  downloadOriginalFile,
  mediaFormat,
  placementAlt as resolvePlacementAlt,
  saveAttachment,
  type AttachmentFields,
} from '../lib/media-attachment'
import { useUnsavedChanges } from './useUnsavedChanges'

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 })
const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeStyle: 'short' })
const textarea =
  'min-h-16 w-full rounded-lg border border-input bg-background px-2.5 py-1 text-sm focus-visible:outline-2 focus-visible:outline-ring'
export const mediaSize = (bytes: number) =>
  bytes < 1024
    ? number.format(bytes) + ' Б'
    : bytes < 1024 * 1024
      ? number.format(bytes / 1024) + ' КБ'
      : number.format(bytes / (1024 * 1024)) + ' МБ'

export type MediaSelection = (item: LibraryImage, placementAlt: string) => void
type CurrentUse = { assetId: string; alt: string }

export function MediaAssetDialog({
  apiUrl,
  path,
  item,
  preview,
  currentUse,
  maxPlacementAlt = 1000,
  onClose,
  onSaved,
  onSelect,
}: {
  apiUrl: string
  path: string
  item: LibraryImage
  preview: ReactNode
  currentUse?: CurrentUse
  maxPlacementAlt?: number
  onClose: () => void
  onSaved: () => void
  onSelect?: MediaSelection
}) {
  const [detail, setDetail] = useState<LibraryImageDetails | null>(null)
  const [draft, setDraft] = useState<AttachmentFields | null>(null)
  const [pointAlt, setPointAlt] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [conflict, setConflict] = useState(false)
  const dirty =
    !!detail &&
    !!draft &&
    (Object.keys(draft) as (keyof AttachmentFields)[]).some((key) => draft[key] !== detail[key])
  useUnsavedChanges(dirty)
  const placementAlt = resolvePlacementAlt(item.id, draft?.defaultAlt ?? '', currentUse, pointAlt)
  useEffect(() => {
    const abort = new AbortController()
    setError('')
    setNotice('')
    setConflict(false)
    setDetail(null)
    setDraft(null)
    requestJson<LibraryImageDetails>(apiUrl, path, { signal: abort.signal })
      .then((value) => {
        if (!abort.signal.aborted) {
          setDetail(value)
          setDraft(attachmentFields(value))
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message || 'Не удалось прочитать сведения о файле')
      })
    return () => abort.abort()
  }, [apiUrl, path, revision])

  function close() {
    if (!busy && (!dirty || window.confirm('Закрыть карточку без сохранения изменений?'))) onClose()
  }
  async function save() {
    if (!detail || !draft || busy || !dirty) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const updated = await saveAttachment(apiUrl, path, detail, draft)
      setDetail(updated)
      setDraft(attachmentFields(updated))
      setConflict(false)
      setNotice('Сведения сохранены.')
      onSaved()
    } catch (e) {
      setConflict(!!e && typeof e === 'object' && 'status' in e && e.status === 409)
      setError(e instanceof Error ? e.message : 'Не удалось сохранить сведения')
    } finally {
      setBusy(false)
    }
  }
  async function download() {
    if (!detail || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { file, name } = await downloadOriginalFile(apiUrl, path, detail)
      const url = URL.createObjectURL(file)
      const link = document.createElement('a')
      link.href = url
      link.download = name
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось скачать оригинал')
    } finally {
      setBusy(false)
    }
  }
  async function copy() {
    if (!detail?.publicUrl) return
    setNotice('')
    setError('')
    try {
      await navigator.clipboard.writeText(detail.publicUrl)
      setNotice('Ссылка скопирована.')
    } catch {
      setError('Не удалось скопировать ссылку.')
    }
  }

  return (
    <ModalOverlay
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(open) => {
        if (!open) close()
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/35 p-2 sm:p-5"
    >
      <Modal className="max-h-[94dvh] w-full max-w-5xl overflow-y-auto rounded-xl border bg-background shadow-xl">
        <Dialog className="outline-none">
          <header className="flex items-start justify-between gap-4 border-b px-4 py-3 sm:px-6">
            <Heading slot="title" className="min-w-0 break-words font-heading text-lg font-semibold">
              {detail?.title || item.title || item.filename}
            </Heading>
            <Button type="button" variant="ghost" disabled={busy} onClick={close}>
              Закрыть
            </Button>
          </header>
          <div className="grid gap-5 p-4 sm:p-6 md:grid-cols-[minmax(0,1.3fr)_minmax(18rem,1fr)]">
            <div className="min-w-0">{preview}</div>
            <div className="min-w-0 space-y-4">
              {!detail && !error && <p role="status">Загружаем сведения о файле…</p>}
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              {((!detail && error) || conflict) && (
                <Button type="button" variant="outline" onClick={() => setRevision((n) => n + 1)}>
                  {conflict ? 'Загрузить сохранённую версию' : 'Повторить'}
                </Button>
              )}
              {detail && draft && (
                <>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                    {[
                      ['Исходное имя', detail.originalFilename || 'Имя не сохранено'],
                      ['Формат', mediaFormat(detail.mimeType)],
                      ['Размеры', detail.width + ' × ' + detail.height + ' px'],
                      ['Вес', mediaSize(detail.bytes)],
                      ['Дата добавления', date.format(new Date(detail.createdAt))],
                      ['Назначение', MEDIA_PURPOSES[detail.purpose]],
                    ].map(([label, value]) => (
                      <div key={label} className="contents">
                        <dt className="text-muted-foreground">{label}</dt>
                        <dd className="min-w-0 break-words">{value}</dd>
                      </div>
                    ))}
                  </dl>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" disabled={busy} onClick={() => void download()}>
                      Скачать оригинал
                    </Button>
                    {detail.publicUrl && (
                      <Button type="button" variant="outline" onClick={() => void copy()}>
                        Скопировать ссылку
                      </Button>
                    )}
                  </div>
                  <details className="text-sm">
                    <summary className="cursor-pointer rounded-sm py-1 font-medium focus-visible:outline-2">
                      Подготовленные размеры ({detail.variants.length})
                    </summary>
                    <ul className="mt-1 space-y-1">
                      {detail.variants.map((v) => (
                        <li key={v.sha256}>
                          {v.width} × {v.height} px · {mediaSize(v.bytes)}
                        </li>
                      ))}
                    </ul>
                  </details>
                  <form
                    className="space-y-3 border-t pt-4"
                    onSubmit={(e) => {
                      e.preventDefault()
                      void save()
                    }}
                  >
                    <label className="block space-y-1 text-sm">
                      <span>Название</span>
                      <Input
                        required
                        maxLength={180}
                        disabled={busy}
                        value={draft.title}
                        onChange={(e) => {
                          setDraft({ ...draft, title: e.target.value })
                          setNotice('')
                        }}
                      />
                    </label>
                    {(
                      [
                        ['caption', 'Подпись', 1000],
                        ['description', 'Описание', 5000],
                        ['defaultAlt', 'Альтернативный текст по умолчанию', 1000],
                      ] as const
                    ).map(([name, label, max]) => (
                      <label key={name} className="block space-y-1 text-sm">
                        <span>{label}</span>
                        <textarea
                          rows={2}
                          maxLength={max}
                          className={textarea}
                          disabled={busy}
                          value={draft[name]}
                          onChange={(e) => {
                            setDraft({ ...draft, [name]: e.target.value })
                            setNotice('')
                          }}
                        />
                      </label>
                    ))}
                    <Button
                      type="submit"
                      variant={onSelect ? 'outline' : 'default'}
                      disabled={busy || !dirty || !draft.title.trim() || conflict}
                    >
                      Сохранить сведения
                    </Button>
                  </form>
                  {notice && (
                    <p role="status" className="text-sm">
                      {notice}
                    </p>
                  )}
                  {onSelect && (
                    <div className="space-y-3 border-t pt-4">
                      <label className="block space-y-1 text-sm">
                        <span>Альтернативный текст для этого размещения</span>
                        <Input
                          maxLength={maxPlacementAlt}
                          value={placementAlt}
                          onChange={(e) => setPointAlt(e.target.value)}
                        />
                      </label>
                      {placementAlt.length > maxPlacementAlt && (
                        <p role="alert" className="text-sm text-destructive">
                          Сократите текст до {maxPlacementAlt} символов.
                        </p>
                      )}
                      <Button
                        type="button"
                        disabled={busy || dirty || placementAlt.length > maxPlacementAlt}
                        onClick={() => onSelect(detail, placementAlt)}
                      >
                        Выбрать изображение
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  )
}
