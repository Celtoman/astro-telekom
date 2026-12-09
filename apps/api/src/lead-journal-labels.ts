export const outcomeLabels: Record<string, string> = {
  accepted: 'Принял Tarifnik',
  blocked: 'Заблокировано',
  review: 'Требуют проверки',
  processing: 'В процессе',
  resolved: 'Разобрано без передачи',
};
export const outcomeReasonLabels: Record<string, string> = {
  created: 'Новая у партнёра',
  created_duplicate: 'Повторная у партнёра',
  operator_verified: 'Подтверждена сверкой',
  duplicate_phone: 'Повтор по телефону',
  duplicate_address: 'Повтор по адресу',
  duplicate_unknown: 'Локальный дубль',
  invalid_phone: 'Телефон не подтверждён',
  subscriber: 'Действующий договор',
  no_coverage: 'Нет покрытия',
  non_sales: 'Обращение в поддержку',
  awaiting_send: 'Ожидает решения об отправке',
  unknown_delivery: 'Сверка доставки',
  missing_delivery: 'Требуется постановка на передачу',
  address: 'Требуется уточнить адрес',
  phone_error: 'Ошибка проверки телефона',
  subscriber_error: 'Требуется проверить данные подключения',
  manual: 'Требуется ручная проверка',
  checking: 'Идут проверки',
  delivery_pending: 'Ожидание передачи',
  manual_resolution: 'Разбор завершён',
};
export const stageLabels: Record<string, string> = {
  phone: 'Телефон',
  address: 'Адрес',
  subscriber: 'Абонент',
  duplicate: 'Защита от повторов',
  delivery: 'Доставка',
  routing: 'Проверка обращения',
};
export const deliveryLabels: Record<string, string> = {
  accepted: 'Принята',
  queued: 'В процессе',
  unknown: 'Приём не подтверждён',
  not_sent: 'Не отправлялась',
};
