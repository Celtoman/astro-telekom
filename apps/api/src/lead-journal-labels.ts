export const transferLabels = {
  sent: 'Передано сегодня', wait: 'Ожидают отправки', retry: 'Ожидают повтора', reconcile: 'На сверке',
};
export const outcomeLabels: Record<string, string> = {
  accepted: 'Приняты',
  blocked: 'Заблокировано',
  review: 'Требуют проверки',
  processing: 'Ожидают автоматики',
  resolved: 'Разобрано без передачи',
};
export const outcomeReasonLabels: Record<string, string> = {
  created: 'Новая у получателя',
  created_duplicate: 'Повторная у получателя',
  operator_verified: 'Подтверждена сверкой',
  duplicate_phone: 'Повтор по телефону',
  duplicate_address: 'Повтор по адресу',
  duplicate_unknown: 'Локальный дубль',
  invalid_phone: 'Телефон не подтверждён',
  subscriber: 'Действующий договор',
  no_coverage: 'Нет покрытия',
  non_sales: 'Обращение в поддержку',
  customer_refusal: 'Клиент отменил обращение',
  unconfirmed: 'Передача не подтверждена',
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

export const checkLabels:Record<string,string> = {
  passed:'Пройдены',address:'Нужна проверка адреса',subscriber:'Действующий договор',
  subscriber_error:'Проверить договор',invalid_phone:'Телефон не подтверждён',phone_error:'Ошибка проверки телефона',
  missing:'Нет данных',
};
export const typeLabels:Record<string,string>={
  connect_tariff:'Подключение с тарифом',connect_open:'Подбор тарифа',callback:'Обратный звонок',help:'Помощь с выбором',
  callback_tariff:'Вопрос о тарифе',router:'Роутер',movix:'Приставка Movix',
};
export const decisionLabels:Record<string,string>={
  reopen_duplicate:'Рассмотреть повторно',refresh_checks:'Обновить проверки',
  approve:'Разрешить передачу',approve_exception:'Разрешить исключение по профилю',finish:'Завершить без передачи',
  recheck_house:'Перепроверить дом',recheck_phone:'Перепроверить телефон',recheck_contract:'Перепроверить договор',
  confirm_delivery:'Подтвердить передачу',retry_delivery:'Повторить отправку',close_unknown:'Завершить без подтверждения',
};

export const placementLabels: Record<string,string> = {
  inline:'На странице', page:'На странице', modal:'В окне', header:'Шапка сайта', menu:'Меню',
  footer:'Подвал сайта', account:'Личный кабинет', support:'Поддержка', comparison:'Сравнение',
  tariff_card:'Карточка тарифа', sticky_panel:'Закреплённая панель', configurator:'Конфигуратор',
  tariff_payments:'Условия оплаты', contacts:'Контакты', address_result:'Результат проверки адреса',
  callback:'Обратный звонок', link:'По ссылке',
};
