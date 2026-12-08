// Shared between the API, static renderer and admin editor.
export const METRIKA_EVENT_LABELS = {
  tariff_connect_click: 'Подключить тариф',
  address_check_started: 'Начата проверка адреса',
  address_check_completed: 'Показан результат проверки',
  alternative_offers_click: 'Переход к альтернативам',
  lead_form_open: 'Открыта форма обращения',
  lead_created: 'Заявка сохранена',
  phone_connect_click: 'Клик по телефону подключения',
  phone_support_click: 'Клик по телефону поддержки',
  account_outbound_click: 'Переход в личный кабинет',
  city_selected: 'Выбран город',
  tariff_details_click: 'Подробнее о тарифе',
  tariff_catalog_click: 'Переход ко всем тарифам',
  address_input_started: 'Начат ввод адреса',
  lead_phone_completed: 'Заполнен телефон',
  legal_document_open: 'Открыт юридический документ',
  support_page_click: 'Переход в поддержку',
  social_channel_click: 'Переход в соцканал',
  app_store_click: 'Переход в магазин приложений',
  speed_test_click: 'Переход к проверке скорости',
  tariff_configuration_changed: 'Изменена комплектация тарифа',
} as const;

export type MetrikaEventId = keyof typeof METRIKA_EVENT_LABELS;
export const METRIKA_EVENT_IDS = Object.freeze(Object.keys(METRIKA_EVENT_LABELS) as MetrikaEventId[]);
export type MetrikaConfig = { enabled: boolean; counterId: string; events: Record<MetrikaEventId, boolean> };

export function defaultMetrikaConfig(): MetrikaConfig {
  return { enabled: false, counterId: '', events: Object.fromEntries(METRIKA_EVENT_IDS.map(id => [id, true])) as MetrikaConfig['events'] };
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseMetrikaConfig(value: unknown): MetrikaConfig {
  if (!object(value) || Object.keys(value).some(key => !['enabled','counterId','events'].includes(key)) ||
      typeof value.enabled !== 'boolean' || typeof value.counterId !== 'string' ||
      (value.counterId !== '' && !/^[1-9][0-9]{0,14}$/.test(value.counterId)) ||
      (value.enabled && !value.counterId)) {
    throw new Error('Для включения Метрики укажите положительный числовой номер счётчика длиной до 15 цифр.');
  }
  const flags = value.events;
  if (!object(flags) || Object.keys(flags).length !== METRIKA_EVENT_IDS.length || METRIKA_EVENT_IDS.some(id => typeof flags[id] !== 'boolean')) {
    throw new Error('Укажите переключатели всех 20 целей из каталога.');
  }
  return { enabled: value.enabled, counterId: value.counterId, events: Object.fromEntries(METRIKA_EVENT_IDS.map(id => [id, flags[id]])) as MetrikaConfig['events'] };
}
