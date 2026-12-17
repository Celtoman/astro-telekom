export const tariffDetailTextFields = {
  internetTitle: 'Подпись карточки интернета',
  televisionTitle: 'Подпись карточки телевидения',
  cinemasTitle: 'Заголовок блока кинотеатров',
  equipmentTitle: 'Заголовок блока оборудования',
  equipmentDetails: 'Кнопка «Подробнее об устройстве»',
  equipmentInstallment: 'Подпись ежемесячного платежа',
  equipmentBuyout: 'Подпись единовременной покупки',
  servicesTitle: 'Заголовок блока дополнительных возможностей',
  included: 'Статус включённой услуги',
  optional: 'Статус дополнительной услуги',
  conditionsTitle: 'Заголовок условий тарифа',
  conditionsDetails: 'Кнопка раскрытия подробных условий',
  promoTitle: 'Заголовок условий акции',
  quoteTitle: 'Заголовок расчёта',
  paymentsTitle: 'Заголовок состава платежей',
  monthlyTitle: 'Заголовок ежемесячной суммы',
  oneTimeTitle: 'Заголовок разовой суммы',
  quoteNote: 'Пояснение к расчёту',
  installmentNote: 'Пояснение к ежемесячной оплате оборудования',
  connectButton: 'Кнопка подключения',
  addressTitle: 'Заголовок проверки адреса',
  addressIntro: 'Пояснение к проверке адреса',
  addressButton: 'Кнопка проверки адреса',
  relatedTitle: 'Заголовок похожих тарифов',
  relatedDetailsButton: 'Кнопка просмотра похожего тарифа',
  relatedCatalogButton: 'Ссылка на все тарифы города',
  faqTitle: 'Заголовок FAQ',
} as const;

export type TariffDetailTextField = keyof typeof tariffDetailTextFields;
export type TariffDetailGameCopy = { title: string; intro: string; features: string[] };
export interface TariffDetailContent {
  tariffDetailVersion: 1;
  texts: Record<TariffDetailTextField, string>;
  games: Record<'lesta' | 'warface', TariffDetailGameCopy>;
  faq: Array<{ question: string; answer: string }>;
}

export const tariffDetailVariableCodes = [
  'PROVIDER_NAME', 'TARIFF_NAME', 'TARIFF_PRICE', 'TARIFF_PROMO_PRICE', 'TARIFF_SPEED', 'TARIFF_CHANNELS',
  'CITY_NAME', 'CITY_NAME_PREPOSITIONAL', 'CITY_NAME_GENITIVE', 'CONNECTION_PHONE', 'SUPPORT_PHONE',
  'PRICE_MONTH_YEAR',
] as const;

type TariffDetailVariableCode = (typeof tariffDetailVariableCodes)[number];
const allowedVariables = new Set<string>(tariffDetailVariableCodes);
const variablePattern = /\{([^{}]+)\}/g;
export type TariffDetailVariables = Partial<Record<TariffDetailVariableCode, string | number | null>>;

export const defaultTariffDetailContent: TariffDetailContent = {
  tariffDetailVersion: 1,
  texts: {
    internetTitle: 'Домашний интернет',
    televisionTitle: 'Цифровое ТВ',
    cinemasTitle: 'Онлайн-кинотеатры',
    equipmentTitle: 'Оборудование для подключения',
    equipmentDetails: 'Подробнее об устройстве',
    equipmentInstallment: 'Ежемесячный платёж',
    equipmentBuyout: 'Купить сразу',
    servicesTitle: 'Дополнительные возможности',
    included: 'Включено в тариф',
    optional: 'Доступно дополнительно',
    conditionsTitle: 'Условия тарифа',
    conditionsDetails: 'Все условия тарифа',
    promoTitle: 'Условия акции',
    quoteTitle: 'Ваш расчёт',
    paymentsTitle: 'Состав платежей',
    monthlyTitle: 'В месяц',
    oneTimeTitle: 'Разово',
    quoteNote: 'Расчёт предварительный. Итоговые условия подтвердит оператор.',
    installmentNote: 'Платежи за оборудование действуют на указанный срок.',
    connectButton: 'Подключить',
    addressTitle: 'Проверьте подключение Дом.ру по адресу',
    addressIntro: 'Укажите город, улицу и дом — проверим возможность подключения выбранного тарифа.',
    addressButton: 'Проверить адрес',
    relatedTitle: 'Похожие тарифы в {CITY_NAME_PREPOSITIONAL}',
    relatedDetailsButton: 'Подробнее',
    relatedCatalogButton: 'Все тарифы в {CITY_NAME_PREPOSITIONAL}',
    faqTitle: 'Вопросы о тарифе',
  },
  games: {
    lesta: {
      title: 'Леста Игры.\nМир великих сражений',
      intro: 'Игровая платформа с онлайн-играми про военную технику. Включает «Мир танков», «Мир кораблей» и другие проекты с массовыми сражениями.',
      features: [
        'Премиум в «Танках» и «Кораблях»',
        'Уникальный 2D и 3D стиль на танки',
        'Премиальный линкор «Пермь Великая»',
        'Ежедневные и еженедельные задачи',
        'Золото, серебро и скидки на технику',
      ],
    },
    warface: {
      title: 'Игровая опция Warface',
      intro: 'Динамичный командный шутер от первого лица с реалистичной графикой. Режимы для одиночной игры и турниры для профессиональных команд.',
      features: [
        '25 игровых кредитов каждый день',
        '1 единица валюты «Дом.ру дни» ежедневно',
        'Уникальное оружие и снаряжение',
        'Ускорители опыта и эксклюзивные лутбоксы',
      ],
    },
  },
  faq: [
    {
      question: 'Сколько стоит тариф {PROVIDER_NAME} {TARIFF_NAME} в {CITY_NAME_PREPOSITIONAL}?',
      answer: 'Стоимость тарифа {TARIFF_NAME} — {TARIFF_PRICE} ₽ в месяц. Цена актуальна на {PRICE_MONTH_YEAR}. Если вы выбираете дополнительное оборудование или подключаете дополнительные услуги, итоговая сумма может отличаться — точную стоимость специалист озвучит перед оформлением подключения.',
    },
    {
      question: 'Доступен ли тариф по моему адресу в {CITY_NAME_PREPOSITIONAL}?',
      answer: 'Возможность подключения зависит от того, подключён ли ваш дом к сети {PROVIDER_NAME}. Проверить это можно за несколько минут через форму на сайте или по телефону {CONNECTION_PHONE}. Если техническая возможность есть, вам предложат выбрать удобную дату и время подключения.',
    },
    {
      question: 'Сколько времени занимает подключение в {CITY_NAME_PREPOSITIONAL}?',
      answer: 'Обычно подключение в {CITY_NAME_PREPOSITIONAL} выполняется в течение нескольких рабочих дней после подтверждения заявки. Точный срок зависит от технической готовности дома и загруженности монтажной бригады в вашем районе. Сам визит мастера, как правило, занимает 1–2 часа.',
    },
    {
      question: 'Что входит в тариф {TARIFF_NAME} в {CITY_NAME_PREPOSITIONAL}?',
      answer: 'Тариф {PROVIDER_NAME} {TARIFF_NAME} включает услуги связи от {PROVIDER_NAME} согласно его характеристикам — доступ в интернет и, при наличии, телевидение. Подробные параметры подключения, условия и дополнительные опции указаны в описании тарифа на этой странице.',
    },
    {
      question: 'Подойдет ли этот тариф для работы, учебы и просмотра видео?',
      answer: 'Да, тариф рассчитан на повседневные задачи: видеозвонки, стриминг, онлайн-сервисы и одновременную работу нескольких устройств. Фактическая скорость по Wi-Fi может зависеть от роутера, расположения комнат и уровня помех, поэтому для максимальной стабильности рекомендуется проводное подключение.',
    },
    {
      question: 'Можно ли при подключении использовать собственный роутер или другое оборудование?',
      answer: 'Да, при подключении можно использовать свое оборудование, если оно соответствует техническим требованиям провайдера {PROVIDER_NAME}. Специалист подскажет, подходит ли ваше устройство и поможет с настройкой при подключении.',
    },
    {
      question: 'Можно ли изменить тариф после подключения?',
      answer: 'При необходимости вы можете перейти на другой тариф {PROVIDER_NAME}. Условия смены тарифа зависят от действующего договора и выбранного плана — детали можно уточнить в службе поддержки по телефону {SUPPORT_PHONE}.',
    },
    {
      question: 'Как подключить тариф {PROVIDER_NAME} {TARIFF_NAME} в {CITY_NAME_PREPOSITIONAL}?',
      answer: 'Чтобы подключить тариф {PROVIDER_NAME} в {CITY_NAME_PREPOSITIONAL}, оставьте заявку на сайте или позвоните по номеру {CONNECTION_PHONE}. Специалист уточнит адрес, проверит возможность подключения и согласует удобное время визита мастера.',
    },
  ],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function checkText(value: unknown, limit: number, allowEmpty = false, variables = false): boolean {
  if (typeof value !== 'string' || value.length > limit || (!allowEmpty && !value.trim()) || /[<>]/.test(value)) return false;
  if (!variables) return !/[{}]/.test(value);
  return !/[{}]/.test(value.replace(variablePattern, (token, code) => allowedVariables.has(code) ? '' : token));
}

export function tariffDetailContent(value: unknown): TariffDetailContent {
  if (value == null) return defaultTariffDetailContent;
  if (!hasKeys(value, ['tariffDetailVersion', 'texts', 'games', 'faq']) || value.tariffDetailVersion !== 1) {
    throw new Error('Неизвестный формат статичных данных страницы тарифа.');
  }
  const keys = Object.keys(tariffDetailTextFields);
  if (!hasKeys(value.texts, keys) || Object.entries(value.texts).some(([key, text]) =>
    !checkText(text, key.endsWith('Note') ? 1600 : 160, false, key === 'relatedTitle' || key === 'relatedCatalogButton'))) {
    throw new Error('Заполните все заголовки, подписи и пояснения страницы тарифа.');
  }
  if (!hasKeys(value.games, ['lesta', 'warface']) || (['lesta', 'warface'] as const).some(key => {
    const game = value.games as Record<string, unknown>;
    const copy = game[key];
    return !hasKeys(copy, ['title', 'intro', 'features']) || !checkText(copy.title, 160)
      || !checkText(copy.intro, 2000) || !Array.isArray(copy.features)
      || copy.features.length !== defaultTariffDetailContent.games[key].features.length
      || copy.features.some(feature => !checkText(feature, 240));
  })) {
    throw new Error('Проверьте заголовки, описания и преимущества игровых блоков.');
  }
  if (!Array.isArray(value.faq) || value.faq.length !== 8) throw new Error('Для страницы тарифа требуется восемь пар FAQ.');
  value.faq.forEach((item, index) => {
    if (!hasKeys(item, ['question', 'answer']) || !checkText(item.question, 2000, false, true) || !checkText(item.answer, 20000, false, true)) {
      throw new Error(`Проверьте текст и переменные в вопросе FAQ №${index + 1}.`);
    }
  });
  return value as unknown as TariffDetailContent;
}

export function resolveTariffDetailText(text: string, values: TariffDetailVariables) {
  return text.replace(variablePattern, (_token, code: TariffDetailVariableCode) => String(values[code] ?? '—'));
}

export function resolveTariffDetailFaq(faq: TariffDetailContent['faq'], values: TariffDetailVariables) {
  return faq.map(({ question, answer }) => ({
    question: resolveTariffDetailText(question, values),
    answer: resolveTariffDetailText(answer, values),
  }));
}
