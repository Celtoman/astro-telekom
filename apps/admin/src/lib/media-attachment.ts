import type { LibraryImageDetails } from '../../../api/src/media-library-model'
import { requestJson } from './admin-api.mjs'

type CurrentUse = { assetId: string; alt: string }
export const mediaFormat = (mimeType: string) => mimeType.slice(6).split('+')[0].toUpperCase()

const originalExtensions: Record<string, readonly string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'image/svg+xml': ['svg'],
}

export async function downloadOriginalFile(
  apiUrl: string,
  path: string,
  asset: Pick<LibraryImageDetails, 'mimeType' | 'sha256' | 'bytes' | 'originalFilename'>,
) {
  const extensions = originalExtensions[asset.mimeType]
  if (!extensions) throw new Error('Неизвестный формат оригинала')
  const response = await fetch(apiUrl.replace(/\/$/, '') + path + '/original', { credentials: 'include' })
  if (!response.ok) throw new Error('Не удалось скачать оригинал')
  const file = await response.blob()
  if (file.type.split(';')[0] !== asset.mimeType || file.size !== asset.bytes)
    throw new Error('Формат или размер оригинала не совпадает с карточкой')
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
  if (hex !== asset.sha256) throw new Error('Контрольная сумма оригинала не совпадает с карточкой')
  const original = asset.originalFilename
  const name =
    original && extensions.includes(original.split('.').at(-1)?.toLowerCase() || '') && original.includes('.')
      ? original
      : (original || 'Изображение ' + asset.sha256.slice(0, 12)) + '.' + extensions[0]
  return { file, name }
}
export type AttachmentFields = Pick<LibraryImageDetails, 'title' | 'defaultAlt' | 'caption' | 'description'>

export const attachmentFields = ({
  title,
  defaultAlt,
  caption,
  description,
}: AttachmentFields): AttachmentFields => ({
  title,
  defaultAlt,
  caption,
  description,
})

export function placementAlt(assetId: string, defaultAlt: string, current?: CurrentUse, override?: string | null) {
  return override ?? (current?.assetId === assetId ? current.alt : defaultAlt)
}

export function saveAttachment(apiUrl: string, path: string, detail: LibraryImageDetails, draft: AttachmentFields) {
  return requestJson<LibraryImageDetails>(apiUrl, path, {
    method: 'PATCH',
    body: { expectedRevision: detail.metadataRevision, ...attachmentFields(draft) },
  })
}
