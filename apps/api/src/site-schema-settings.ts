/** Shared by the settings form, the publication API and the static renderer. */
export const SCHEMA_FIELD_LIMITS = {
  siteName: 120,
  alternateName: 255,
  description: 500,
  ownerName: 120,
  ownerLegalName: 300,
  ownerInn: 12,
  ownerOgrnip: 15,
  ownerEmail: 254,
  providerBrand: 120,
  providerLegalName: 300,
  providerUrl: 2048,
} as const;
export const SCHEMA_MAX_PROFILES = 20;
export type SchemaTextField = keyof typeof SCHEMA_FIELD_LIMITS;
export type SiteSchemaSettings = Record<SchemaTextField, string> & { providerSameAs: string[] };

// Keep the initial values aligned with the published legal details. An empty
// alias or email is resolved against the build hostname, including for CODE.
export function schemaSettingsDefaults(): SiteSchemaSettings {
  return {
    siteName: 'Тарифы Дом.ру',
    alternateName: '',
    description: 'Тарифы Дом.ру на домашний интернет и телевидение, проверка адреса и заявка на подключение.',
    ownerName: 'ИП Кочергин А. А.',
    ownerLegalName: 'Индивидуальный предприниматель Кочергин Александр Андреевич',
    ownerInn: '165038398334',
    ownerOgrnip: '323169000159136',
    ownerEmail: '',
    providerBrand: 'Дом.ру',
    providerLegalName: 'АО «ЭР-Телеком Холдинг»',
    providerUrl: 'https://dom.ru/',
    providerSameAs: [],
  };
}

export class SchemaSettingsError extends Error {
  readonly field: keyof SiteSchemaSettings | 'schema';
  constructor(field: SchemaSettingsError['field'], message: string) {
    super(message);
    this.field = field;
  }
}

function isHttpsUrl(value: string, profile = false) {
  if (!/^https:\/\/[^/]/i.test(value) || /[\s\\<>{}\u0000-\u001f\u007f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.hostname.includes('.') && !url.username && !url.password && (!profile || url.pathname !== '/');
  } catch {
    return false;
  }
}

function isOwnerInn(value: string) {
  const checkDigit = (weights: number[]) =>
    weights.reduce((sum, weight, i) => sum + weight * Number(value[i]), 0) % 11 % 10;
  return /^\d{12}$/.test(value) && !/^0+$/.test(value)
    && checkDigit([7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === Number(value[10])
    && checkDigit([3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === Number(value[11]);
}

export function parseSchemaSettings(value: unknown): SiteSchemaSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => key !== 'providerSameAs' && !Object.hasOwn(SCHEMA_FIELD_LIMITS, key))) {
    throw new SchemaSettingsError('schema', 'Проверьте состав полей микроразметки.');
  }
  const raw = value as Record<string, unknown>;
  const schema = {} as SiteSchemaSettings;
  for (const field of Object.keys(SCHEMA_FIELD_LIMITS) as SchemaTextField[]) {
    const text = raw[field];
    if (typeof text !== 'string' || /[<>{}\u0000-\u001f\u007f]/.test(text)) {
      throw new SchemaSettingsError(field, 'Введите обычный текст в одну строку без разметки и подстановок.');
    }
    if (text.length > SCHEMA_FIELD_LIMITS[field]) {
      throw new SchemaSettingsError(field, `Допустимо не более ${SCHEMA_FIELD_LIMITS[field]} символов.`);
    }
    if (!text.trim() && field !== 'alternateName' && field !== 'ownerEmail') {
      throw new SchemaSettingsError(field, 'Заполните обязательное поле.');
    }
    schema[field] = text.trim();
  }
  if (!isOwnerInn(schema.ownerInn)) {
    throw new SchemaSettingsError('ownerInn', 'Проверьте 12 цифр ИНН владельца.');
  }
  if (!/^[34]\d{14}$/.test(schema.ownerOgrnip) ||
      Number(schema.ownerOgrnip.slice(0, 14)) % 13 % 10 !== Number(schema.ownerOgrnip[14])) {
    throw new SchemaSettingsError('ownerOgrnip', 'Проверьте 15 цифр ОГРНИП владельца.');
  }
  if (schema.ownerEmail && !/^[^\s@,;:]+@[^\s@,;:]+\.[^\s@,;:.]+$/.test(schema.ownerEmail)) {
    throw new SchemaSettingsError('ownerEmail', 'Укажите один адрес электронной почты.');
  }
  if (!isHttpsUrl(schema.providerUrl)) {
    throw new SchemaSettingsError('providerUrl', 'Укажите полный HTTPS-адрес официального сайта провайдера.');
  }
  if (!Array.isArray(raw.providerSameAs) || raw.providerSameAs.length > SCHEMA_MAX_PROFILES) {
    throw new SchemaSettingsError('providerSameAs', `Укажите не более ${SCHEMA_MAX_PROFILES} официальных профилей.`);
  }
  const seen = new Set([new URL(schema.providerUrl).href]);
  schema.providerSameAs = raw.providerSameAs.map((item, index) => {
    if (typeof item !== 'string' || item.length > SCHEMA_FIELD_LIMITS.providerUrl || !isHttpsUrl(item.trim(), true)) {
      throw new SchemaSettingsError('providerSameAs', `Проверьте HTTPS-ссылку на профиль № ${index + 1}.`);
    }
    const url = new URL(item.trim()).href;
    if (seen.has(url)) throw new SchemaSettingsError('providerSameAs', `Ссылка № ${index + 1} повторяется.`);
    seen.add(url);
    return item.trim();
  });
  return schema;
}

/** Only snapshots without the namespace may use defaults. */
export function readSchemaSettings(settings: unknown): SiteSchemaSettings {
  if (!settings || typeof settings !== 'object' || !Object.hasOwn(settings, 'schema')) return schemaSettingsDefaults();
  return parseSchemaSettings((settings as Record<string, unknown>).schema);
}
