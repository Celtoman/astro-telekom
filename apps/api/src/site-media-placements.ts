import { supportCropValid, type SupportCrop } from './support-image-model';

const cinemaNames = {
  kinopoisk: 'Кинопоиск',
  ivi: 'Иви',
  okko: 'Okko',
  premier: 'Premier',
  start: 'Start',
  amediateka: 'Амедиатека',
} as const;
type CinemaSlot = `${'home' | 'cityHome'}.movix.cinema.${keyof typeof cinemaNames}`;
const cinemaLabels = Object.fromEntries(
  (['home', 'cityHome'] as const).flatMap((page) =>
    Object.entries(cinemaNames).map(([key, name]) => [`${page}.movix.cinema.${key}`, `Movix · ${name}`]),
  ),
) as Record<CinemaSlot, string>;

export const SITE_MEDIA_LABELS = {
  logo: 'Логотип',
  'cityHome.hero': 'Первый экран города',
  'home.address': 'Проверка адреса',
  'home.movix.devices': 'Оборудование Movix',
  'cityHome.movix.devices': 'Оборудование Movix',
  ...cinemaLabels,
} as const;
export type SiteMediaSlot = keyof typeof SITE_MEDIA_LABELS;
export const SITE_MEDIA_SLOTS = Object.keys(SITE_MEDIA_LABELS) as SiteMediaSlot[];
export type SiteMediaPlacement = { assetId: string; alt: string; crop?: Record<keyof SupportCrop, number> };
export type SiteMediaPlacements = Partial<Record<SiteMediaSlot, SiteMediaPlacement>>;
export const isSiteMediaSlot = (value: string): value is SiteMediaSlot => Object.hasOwn(SITE_MEDIA_LABELS, value);

export function isSiteMediaPlacement(value: unknown): value is SiteMediaPlacement {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return (
    Object.keys(item).every((key) => ['assetId', 'alt', 'crop'].includes(key)) &&
    typeof item.assetId === 'string' &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(item.assetId) &&
    typeof item.alt === 'string' &&
    item.alt.length <= 1000 &&
    (item.crop === undefined || supportCropValid(item.crop))
  );
}

export function readSiteMediaPlacements(settings: unknown): SiteMediaPlacements {
  if (!settings || typeof settings !== 'object' || !('mediaPlacements' in settings)) return {};
  const raw = settings.mediaPlacements;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Некорректные размещения изображений');
  const placements: SiteMediaPlacements = {};
  for (const [slot, value] of Object.entries(raw)) {
    if (!isSiteMediaSlot(slot) || !isSiteMediaPlacement(value))
      throw new Error('Неизвестное размещение или некорректное изображение');
    placements[slot] = value;
  }
  return placements;
}
