type FooterItem = { label: string } & (
  | { service: 'internet' | 'internet_tv' }
  | { anchor: 'tariffs' | 'movix' | 'address-check' | 'faq' }
  | { path: string; required?: true }
  | { support: true }
);

export const siteFooterGroups: readonly { title: string; items: readonly FooterItem[] }[] = [
  { title: 'Тарифы и оборудование', items: [
    { label: 'Все тарифы', anchor: 'tariffs' },
    { label: 'Домашний интернет', service: 'internet' },
    { label: 'Интернет + ТВ', service: 'internet_tv' },
    { label: 'Movix', anchor: 'movix' },
    { label: 'Wi-Fi-роутеры', path: '/wifi-router' },
  ] },
  { title: 'Помощь и сервисы', items: [
    { label: 'Проверить адрес', anchor: 'address-check' },
    { label: 'Техническая поддержка', support: true },
    { label: 'Вопросы и ответы', anchor: 'faq' },
    { label: 'Проверить скорость', path: '/proverit-skorost-interneta' },
    { label: 'Личный кабинет', path: '/lichnyy-kabinet-dom-ru' },
  ] },
  { title: 'О сайте', items: [
    { label: 'Города обслуживания', path: '/goroda-obsluzhivaniya', required: true },
    { label: 'Новости', path: '/news' },
    { label: 'Официальный сайт Дом.ру', path: '/official-site-domru' },
    { label: 'Карта покрытия', path: '/karta-pokrytiya-provaydera' },
  ] },
];
