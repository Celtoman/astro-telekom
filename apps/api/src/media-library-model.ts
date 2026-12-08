export const MEDIA_PURPOSES = {
  site: 'Витрина',
  news: 'Новости',
  support: 'Техподдержка',
  other: 'Прочее',
} as const;

export type MediaPurpose = keyof typeof MEDIA_PURPOSES;

export function isMediaPurpose(value: unknown): value is MediaPurpose {
  return typeof value === 'string' && Object.hasOwn(MEDIA_PURPOSES, value);
}

export interface LibraryImage {
  id: string;
  sha256: string;
  filename: string;
  title: string;
  defaultAlt: string;
  purpose: MediaPurpose;
  mimeType: string;
  width: number;
  height: number;
  bytes: number;
  src: string;
  thumbnailPath: string;
}

export interface LibraryPage {
  items: LibraryImage[];
  nextCursor: string | null;
}

export interface LibraryImageDetails extends LibraryImage {
  caption: string;
  description: string;
  metadataRevision: number;
  createdAt: string;
  originalFilename: string | null;
  publicUrl: string | null;
  staticPublication?: StaticMediaPublication | null;
  variants: { width: number; height: number; bytes: number; sha256: string }[];
}

export interface StaticMediaPublication {
  artifactId: string;
  originalSha256: string;
  path: string;
  pagePath: string;
  sha256: string;
  bytes: number;
}

export function isStaticMediaPublication(value: unknown): value is StaticMediaPublication {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).every(k => ['artifactId', 'originalSha256', 'path', 'pagePath', 'sha256', 'bytes'].includes(k))
    && ['artifactId', 'originalSha256', 'sha256'].every(k => typeof record[k] === 'string' && /^[a-f0-9]{64}$/.test(record[k]))
    && typeof record.path === 'string' && record.path.length < 1024
    && /^\/(?:images|assets|_astro)\/(?:[\w-]+\/)*[\w.-]+\.(?:png|jpe?g|gif|webp|svg|avif)$/i.test(record.path)
    && typeof record.pagePath === 'string' && record.pagePath.length < 1024 && /^(?:\/|(?:\/[a-z0-9_-]+)+)$/.test(record.pagePath)
    && Number.isSafeInteger(record.bytes) && Number(record.bytes) > 0;
}

export function originalMediaFilename(value: string | undefined) {
  const name = value
    ?.split(/[\\/]/)
    .pop()
    ?.replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  return name || null;
}

export function mediaFilename(value: string | undefined, hash: string, mimeType: string) {
  const name = originalMediaFilename(value);
  return name ? Array.from(name).slice(0, 180).join('') :
    `Изображение ${hash.slice(0, 12)}.${mimeType === 'image/jpeg' ? 'jpg' : mimeType.slice(6)}`;
}
