import type { GeneralHomeFieldRule } from './general-home-model';

export const movixModelKeys = ['movix', 'movix-go', 'movix-pro'] as const;
export type MovixModelKey = (typeof movixModelKeys)[number];

export const MOVIX_PAGE_TYPE = 'EQUIPMENT_TV_BOX';
export const MOVIX_PAGE_SLUG = 'movix';
export const MOVIX_PAGE_TITLE = 'ТВ-приставки Movix от Дом.ру';
export const MOVIX_PAGE_VERSION = '1.0.0';

type TextCard = { title: string; body: string };
type Offer = TextCard & { price: string; installment: string; terms: string };

export interface MovixPageContent {
  version: string;
  hero: { eyebrow: string; h1: string; intro: string; models: string; resolution: string; warranty: string; choose: string };
  catalog: { title: string; intro: string; hint: string; compare: string; details: string; order: string };
  offers: Record<MovixModelKey, Offer>;
  comparison: { title: string; intro: string; differences: string; note: string };
  about: { title: string; intro: string; devices: string; channels: TextCard; films: TextCard; archive: TextCard & { note: string } };
  features: { title: string; voice: TextCard; android: TextCard; parental: TextCard; ultraHd: TextCard; bluetooth: TextCard };
  entertainment: {
    title: string; intro: string; cinemasTitle: string; categoryTitle: string; categoryIntro: string;
    cinemas: TextCard[]; categories: TextCard[];
  };
  faq: { title: string; items: Array<{ question: string; answer: string }> };
  order: { intro: string; confirmation: string; kit: string };
}

const text = (limit = 200, variables = true, allowEmpty = false): GeneralHomeFieldRule => ({ kind: 'text', limit, variables, allowEmpty });
const object = (fields: Record<string, GeneralHomeFieldRule>): GeneralHomeFieldRule => ({ kind: 'object', fields });
const list = (item: GeneralHomeFieldRule, min: number, max: number): GeneralHomeFieldRule => ({ kind: 'list', item, min, max });
const body = () => text(5000);
const card = () => object({ title: text(), body: body() });
const offer = () => object({ title: text(), body: body(), price: text(40, false), installment: text(150, false, true), terms: text(200, false, true) });

export const MOVIX_PAGE_SCHEMA = object({
  version: text(20, false),
  hero: object({ eyebrow: text(), h1: text(), intro: body(), models: text(), resolution: text(), warranty: text(), choose: text(100) }),
  catalog: object({ title: text(), intro: body(), hint: text(), compare: text(100), details: text(100), order: text(100) }),
  offers: object(Object.fromEntries(movixModelKeys.map(key => [key, offer()]))),
  comparison: object({ title: text(), intro: body(), differences: text(100), note: body() }),
  about: object({ title: text(), intro: body(), devices: body(), channels: card(), films: card(), archive: object({ title: text(), body: body(), note: text() }) }),
  features: object({ title: text(), voice: card(), android: card(), parental: card(), ultraHd: card(), bluetooth: card() }),
  entertainment: object({ title: text(), intro: body(), cinemasTitle: text(), categoryTitle: text(), categoryIntro: body(), cinemas: list(card(), 8, 8), categories: list(card(), 6, 6) }),
  faq: object({ title: text(), items: list(object({ question: text(2000), answer: text(20000) }), 1, 50) }),
  order: object({ intro: body(), confirmation: body(), kit: body() }),
});

export const MOVIX_SECTION_LABELS = {
  hero: 'Первый экран', catalog: 'Выбор приставки', offers: 'Карточки моделей и цены',
  comparison: 'Сравнение', about: 'Что такое Movix', features: 'Возможности',
  entertainment: 'Онлайн-кинотеатры и телеканалы', faq: 'Вопросы и ответы', order: 'Характеристики и форма заказа',
};

export function movixEditableField(path: unknown): path is string {
  if (typeof path !== 'string' || path === 'version') return false;
  let rule = MOVIX_PAGE_SCHEMA;
  for (const part of path.split('.')) {
    if (rule.kind === 'object' && Object.hasOwn(rule.fields, part)) rule = rule.fields[part];
    else if (rule.kind === 'list' && /^(0|[1-9]\d*)$/.test(part) && Number(part) < rule.max) rule = rule.item;
    else return false;
  }
  return rule.kind === 'text' || path === 'faq.items';
}

export function movixFieldLabel(path: string) {
  const labels: Record<string, string> = {
    ...MOVIX_SECTION_LABELS, movix: 'Movix', 'movix-go': 'Movix Go', 'movix-pro': 'Movix Pro',
    eyebrow: 'Надзаголовок', h1: 'Заголовок страницы', title: 'Заголовок', intro: 'Вводный текст', body: 'Описание',
    models: 'Подпись о моделях', resolution: 'Подпись о разрешении', warranty: 'Подпись о гарантии',
    choose: 'Кнопка выбора', hint: 'Подсказка прокрутки', compare: 'Ссылка на сравнение', details: 'Ссылка на характеристики',
    price: 'Цена', installment: 'Рассрочка в карточке', terms: 'Условия оплаты в характеристиках', differences: 'Переключатель отличий',
    note: 'Примечание', devices: 'Устройства', channels: 'Телеканалы', films: 'Фильмы и сериалы', archive: 'Телеархив',
    voice: 'Голосовой поиск', android: 'Android TV', parental: 'Родительский контроль', ultraHd: '4K', bluetooth: 'Bluetooth',
    cinemasTitle: 'Подзаголовок кинотеатров', categoryTitle: 'Подзаголовок каналов', categoryIntro: 'Описание каналов',
    cinemas: 'Кинотеатры', categories: 'Категории каналов', items: 'Вопросы', question: 'Вопрос', answer: 'Ответ',
    confirmation: 'Подтверждение заявки', kit: 'Описание комплектации',
  };
  return path.split('.').map(part => labels[part] ?? (/^\d+$/.test(part) ? String(Number(part) + 1) : part)).join(': ');
}
