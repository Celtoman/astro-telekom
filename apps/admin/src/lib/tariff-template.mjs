const comparedFields = [
  ['name', 'Название'], ['slug', 'URL'], ['serviceType', 'Тип услуги'],
  ['standardPrice', 'Базовая цена'], ['promoPrice', 'Акционная цена'],
  ['speed', 'Скорость'], ['promoText', 'Текст акции'], ['connectionFee', 'Подключение'],
  ['availability', 'Доступность'], ['status', 'Статус'], ['attributes', 'Характеристики'],
]

function comparable(value) {
  if (value === undefined || value === null) return null
  if (typeof value === 'object') {
    if (Array.isArray(value)) return value.map(comparable)
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, comparable(item)]))
  }
  return value
}

export function tariffPreviewDiff(working, published) {
  if (!working && !published) return []
  if (!published) return ['Тариф ещё не опубликован']
  if (!working) return ['Тариф отсутствует в рабочей версии']
  return comparedFields.filter(([key]) => JSON.stringify(comparable(working[key])) !== JSON.stringify(comparable(published[key])))
    .map(([, label]) => label)
}

export const tariffTemplateBlocks = [
  { id: 'hero', title: 'Первый экран', source: 'Название, скорость и состав ТВ' },
  { id: 'configurator', title: 'Расчёт тарифа', source: 'Серверный расчёт из тарифных цен и доступных опций' },
  { id: 'cinemas', title: 'Онлайн-кинотеатры', source: 'online_cinemas; показывается при наличии кодов' },
  { id: 'game', title: 'Игровая опция', source: '«Леста Игры» или Warface по game_code' },
  { id: 'equipment', title: 'Оборудование', source: 'Цены роутера и ТВ-приставки; только доступные варианты' },
  { id: 'services', title: 'Дополнительные возможности', source: 'Статусы услуг и цены' },
  { id: 'description', title: 'Условия тарифа', source: 'Описание предложения и текст акции' },
  { id: 'address', title: 'Проверка адреса', source: 'Встроенная форма с выбранной комплектацией' },
  { id: 'related', title: 'Похожие тарифы', source: 'До трёх опубликованных тарифов города с тем же набором услуг' },
  { id: 'faq', title: 'Вопросы и ответы', source: 'Восемь пар общего шаблона с подстановками' },
]
