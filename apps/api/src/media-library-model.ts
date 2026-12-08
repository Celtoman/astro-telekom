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

export function mediaFilename(value: string | undefined, hash: string, mimeType: string) {
  const name = value
    ?.split(/[\\/]/)
    .pop()
    ?.replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  return name
    ? Array.from(name).slice(0, 180).join('')
    : `Изображение ${hash.slice(0, 12)}.${mimeType === 'image/jpeg' ? 'jpg' : mimeType.slice(6)}`;
}
