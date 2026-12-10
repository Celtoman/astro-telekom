import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface DomruAddressLocation {
  city?: unknown;
  city_fias_id?: unknown;
  settlement?: unknown;
  settlement_fias_id?: unknown;
  region?: unknown;
  area?: unknown;
  area_fias_id?: unknown;
  area_type?: unknown;
  area_with_type?: unknown;
  city_district?: unknown;
  city_district_with_type?: unknown;
}

export interface ExtractedDomruLocation {
  locality: string;
  region: string;
  source: 'city' | 'settlement' | 'area' | 'region';
}

export interface DomruContractProfile {
  key: string;
  city: string;
  region: string;
  origin: string;
  providerId: string;
  referer: string;
  fallbackUsed: boolean;
  regionalFallback?: true;
}

type ParsedProfile = Omit<DomruContractProfile, 'fallbackUsed' | 'regionalFallback' | 'key'>;

interface AddressProfile {
  profile: ParsedProfile;
  district?: string;
  parentLocality?: string;
}

interface FiasProfileMapping {
  region: string;
  fiasId: string;
  profileCity: string;
  profileRegion?: string;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizeDomruLocality(value: unknown): string {
  return text(value)
    .toLocaleLowerCase('ru-RU')
    .replace(/ё/gu, 'е')
    .replace(/^(?:г|город|п|поселок|посёлок|с|село|рп|д|деревня)\s+/u, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function normalizeDomruRegion(value: unknown): string {
  const typeWords = new Set(['республика', 'респ', 'область', 'обл', 'край', 'автономный', 'автономная', 'округ', 'ао', 'город']);
  const region = normalizeDomruLocality(value)
    .split(/\s+/u)
    .filter((part) => part && part !== '-' && !typeWords.has(part))
    .join(' ');
  if (region === 'удмуртия') return 'удмуртская';
  if (region === 'чувашия') return 'чувашская';
  if (region === 'спб') return 'санкт-петербург';
  return region;
}

const federalCities = new Map([['москва', 'Москва'], ['санкт-петербург', 'Санкт-Петербург']]);
const fiasFieldBySource = { city: 'city_fias_id', settlement: 'settlement_fias_id', area: 'area_fias_id' } as const;

export function extractDomruLocation(
  data: DomruAddressLocation,
  { preferSettlement = false } = {},
): ExtractedDomruLocation | null {
  const region = text(data.region);
  const city = text(data.city);
  const settlement = text(data.settlement);
  if (city && (!preferSettlement || !settlement)) return { locality: city, region, source: 'city' };
  if (settlement) return { locality: settlement, region, source: 'settlement' };

  const area = text(data.area);
  const areaType = text(data.area_type);
  const areaIsCity = areaType
    ? /^(?:г\.?|город)$/iu.test(areaType)
    : /^(?:г\.?|город)\s+/iu.test(text(data.area_with_type));
  if (area && areaIsCity) return { locality: area, region, source: 'area' };

  const federalCity = federalCities.get(normalizeDomruRegion(region));
  return federalCity ? { locality: federalCity, region, source: 'region' } : null;
}

function publicProfile(profile: ParsedProfile, fallbackUsed: boolean): DomruContractProfile {
  return {
    key: profileKey(profile.region, profile.city),
    city: profile.city,
    region: addressRegion(profile),
    origin: profile.origin,
    providerId: profile.providerId,
    referer: profile.referer,
    fallbackUsed,
  };
}

export function profileKey(region: unknown, locality: unknown): string {
  return `${normalizeDomruRegion(region)}|${normalizeDomruLocality(locality)}`;
}

function normalizeDistrict(value: unknown): string {
  return normalizeDomruLocality(value)
    .replace(/^(?:район|р-н)\s+/u, '')
    .replace(/\s+(?:район|р-н)$/u, '');
}

// Dom.ru groups these locations with the surrounding oblast in its menu.
const saintPetersburgLocalities = new Set([
  'Санкт-Петербург', 'Колпино', 'Комарово', 'Красное Село', 'Кронштадт', 'Ломоносов',
  'Металлострой', 'Павловск', 'Парголово', 'Петергоф', 'Пушкин', 'Сестрорецк',
  'Солнечное', 'Стрельна', 'Тярлево', 'Шушары',
]);

function addressRegion(profile: ParsedProfile): string {
  if (profile.city === 'Москва' && profile.region === 'Московская область') return 'Москва';
  if (profile.region === 'Ленинградская область' && saintPetersburgLocalities.has(profile.city)) return 'Санкт-Петербург';
  return profile.region;
}

export class DomruProfileCatalog {
  readonly profileCount: number;
  private readonly byKey = new Map<string, ParsedProfile>();
  private readonly byAddress = new Map<string, AddressProfile[]>();
  private readonly byFiasAddress = new Map<string, { profile: ParsedProfile; region: string }>();
  private readonly regionalProfiles = new Map<string, ParsedProfile>();

  constructor(
    source: string,
    private readonly localityProfileKeys: ReadonlyMap<string, string> = new Map(),
    regionalCities: ReadonlyArray<readonly [region: string, city: string]> = [],
    fiasMappings: readonly FiasProfileMapping[] = [],
  ) {
    const lines = source.replace(/^\uFEFF/u, '').split(/\r?\n/u).filter((line) => line.trim());
    if (lines.shift()?.trim().toLowerCase() !== 'city;region;origin;providerid;referer') {
      throw new Error('Dom.ru profile catalog has an invalid header');
    }
    for (const [index, line] of lines.entries()) {
      const columns = line.split(';').map((column) => column.trim());
      if (columns.length !== 5) throw new Error(`Dom.ru profile catalog row ${index + 2} has an invalid column count`);
      const [city, region, origin, providerId, referer] = columns;
      if (!city || !region || !origin || !providerId || !referer) {
        throw new Error(`Dom.ru profile catalog row ${index + 2} is incomplete`);
      }
      try {
        if (new URL(origin).protocol !== 'https:' || new URL(referer).protocol !== 'https:') throw new Error('HTTPS required');
      } catch {
        throw new Error(`Dom.ru profile catalog row ${index + 2} has an invalid URL`);
      }
      const profile: ParsedProfile = { city, region, origin, providerId, referer };
      const key = profileKey(region, city);
      if (this.byKey.has(key)) throw new Error(`Dom.ru profile catalog has duplicate ${city}, ${region}`);
      this.byKey.set(key, profile);

      const [locality, qualifier] = city.split(',').map((part) => part.trim());
      const candidate: AddressProfile = { profile };
      if (qualifier?.endsWith('р-н')) candidate.district = normalizeDistrict(qualifier);
      else if (qualifier?.startsWith('с. ')) candidate.parentLocality = normalizeDomruLocality(qualifier.slice(3));
      else if (qualifier) throw new Error(`Dom.ru profile catalog has an unknown qualifier for ${city}, ${region}`);
      // DaData distinguishes the two microdistricts within Volzhsky District by their parent localities.
      if (city === 'Южный город, Волжский р-н' && region === 'Самарская область') {
        candidate.parentLocality = 'придорожный';
      }

      const addressKey = profileKey(addressRegion(profile), locality);
      const candidates = this.byAddress.get(addressKey) ?? [];
      candidates.push(candidate);
      this.byAddress.set(addressKey, candidates);
    }
    this.profileCount = this.byKey.size;
    for (const { region, fiasId, profileCity, profileRegion = region } of fiasMappings) {
      const addressRegionKey = normalizeDomruRegion(region);
      const id = text(fiasId).toLowerCase();
      const key = `${addressRegionKey}|${id}`;
      const profile = this.byKey.get(profileKey(profileRegion, profileCity));
      if (!addressRegionKey || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u.test(id)
        || !profile || this.byFiasAddress.has(key)) {
        throw new Error(`Dom.ru FIAS mapping is invalid or duplicated: ${profileCity}, ${region}`);
      }
      this.byFiasAddress.set(key, { profile, region });
    }
    for (const [region, city] of regionalCities) {
      const key = normalizeDomruRegion(region);
      const profile = this.byKey.get(profileKey(region, city));
      if (!profile || this.regionalProfiles.has(key)) {
        throw new Error(`Dom.ru regional profile is missing or duplicated: ${city}, ${region}`);
      }
      this.regionalProfiles.set(key, profile);
    }
  }

  resolve(data: DomruAddressLocation, { regionalFallback = false } = {}): DomruContractProfile | null {
    // A DaData settlement is the addressed locality even when its parent city has a profile.
    const location = extractDomruLocation(data, { preferSettlement: true });
    if (!location) return null;
    const region = normalizeDomruRegion(location.region);
    if (!region) return null;
    if (location.source !== 'region') {
      const fiasId = text(data[fiasFieldBySource[location.source]]).toLowerCase();
      const exact = this.byFiasAddress.get(`${region}|${fiasId}`);
      if (exact) return { ...publicProfile(exact.profile, false), region: exact.region };
    }
    const key = profileKey(region, location.locality);
    // DaData includes a parent locality in parentheses for some named settlements.
    const settlementWithParent = location.source === 'settlement' ? /^(.*?)\s+\(([^()]+)\)$/u.exec(location.locality) : null;
    const candidates = this.byAddress.get(key)
      ?? (settlementWithParent
        ? this.byAddress.get(profileKey(region, settlementWithParent[1]))?.filter(({ parentLocality }) => parentLocality)
        : undefined);
    if (candidates?.length) {
      const parent = normalizeDomruLocality(settlementWithParent?.[2]);
      const districts = [data.area, data.area_with_type, data.city_district, data.city_district_with_type].map(normalizeDistrict);
      const matches = candidates.filter(({ district, parentLocality }) =>
        (!district || districts.includes(district)) && (!parentLocality || parentLocality === parent),
      );
      return matches.length === 1 ? publicProfile(matches[0].profile, false) : null;
    }

    const mappedKey = this.localityProfileKeys.get(key);
    const mapped = mappedKey ? this.byKey.get(mappedKey) : undefined;
    if (mapped) return publicProfile(mapped, true);

    const regional = regionalFallback ? this.regionalProfiles.get(region) : undefined;
    return regional ? { ...publicProfile(regional, true), regionalFallback: true } : null;
  }

  resolveByKey(key: string): DomruContractProfile | null {
    const profile = this.byKey.get(key);
    if (profile) return publicProfile(profile, false);
    // Keep saved keys for the federal cities readable after switching to the official labels.
    const candidates = this.byAddress.get(key);
    if (candidates?.length === 1 && !candidates[0].district && !candidates[0].parentLocality) {
      return publicProfile(candidates[0].profile, false);
    }
    return null;
  }

  options(): Array<{ key: string; city: string; region: string }> {
    return [...this.byKey.values()]
      .map((profile) => ({ key: profileKey(profile.region, profile.city), city: profile.city, region: addressRegion(profile) }))
      .sort((left, right) => left.region.localeCompare(right.region, 'ru') || left.city.localeCompare(right.city, 'ru'));
  }
}

// Explicit address pairs approved in #699.
const novosibirsk = profileKey('Новосибирская область', 'Новосибирск');
const tyumen = profileKey('Тюменская область', 'Тюмень');
const localityProfiles = new Map([
  [profileKey('Новосибирская область', 'Бердск'), novosibirsk],
  [profileKey('Новосибирская область', 'Искитим'), novosibirsk],
  [profileKey('Новосибирская область', 'Кольцово'), novosibirsk],
  [profileKey('Новосибирская область', 'Обь'), novosibirsk],
  [profileKey('Тюменская область', 'Заводоуковск'), tyumen],
]);
const assets = join(__dirname, 'assets');
const regionalCities: [string, string][] = JSON.parse(readFileSync(join(assets, 'domru-regional-profiles.json'), 'utf8'));
const fiasMappings: FiasProfileMapping[] = JSON.parse(readFileSync(join(assets, 'domru-fias-profiles.json'), 'utf8'));
export const defaultDomruProfileCatalog = new DomruProfileCatalog(
  readFileSync(join(assets, 'domru-city-profiles.csv'), 'utf8'),
  localityProfiles,
  regionalCities,
  fiasMappings,
);
