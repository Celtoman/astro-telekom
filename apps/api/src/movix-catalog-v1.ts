import type { MovixModelKey } from './movix-page-model';

export const movixComparisonGroups = [
  { title: 'Изображение и звук', fields: [['resolution', 'Разрешение'], ['hdr', 'HDR'], ['dolbyVision', 'Dolby Vision'], ['dolbyAtmos', 'Dolby Atmos']] },
  { title: 'Подключение', fields: [['wifi', 'Wi-Fi'], ['ethernet', 'Ethernet'], ['bluetooth', 'Bluetooth'], ['hdmi', 'HDMI'], ['spdif', 'S/PDIF'], ['power', 'Питание'], ['powerPort', 'USB для питания']] },
  { title: 'Память и накопители', fields: [['ram', 'Оперативная память'], ['storage', 'Встроенная память'], ['usbStorage', 'USB для накопителей'], ['microSd', 'microSD']] },
  { title: 'Управление и гарантия', fields: [['os', 'Операционная система'], ['voice', 'Голосовой поиск'], ['parental', 'Родительский контроль'], ['warranty', 'Гарантия']] },
] as const;

type ComparisonKey = (typeof movixComparisonGroups)[number]['fields'][number][0];
interface MovixModel {
  name: string;
  revision: string;
  image: string;
  gallery: ReadonlyArray<readonly [asset: string, label: string]>;
  sound: string;
  ports: string;
  values: Record<ComparisonKey, string>;
}

const shared = {
  resolution: '4K', hdr: 'HDR10, HDR10+, HLG', wifi: '2,4 и 5 ГГц', hdmi: '2.1',
  os: 'Android TV 11', voice: 'Есть', parental: 'Есть', warranty: '1 год',
};
const mainsPower = 'От розетки через блок питания';

export const movixCatalogV1: Record<MovixModelKey, MovixModel> = {
  movix: {
    name: 'Movix', revision: 'MVX01A', image: 'movix', sound: 'Многоканальный звук',
    ports: 'HDMI, RJ-45, 2 × USB, microSD',
    gallery: [['detail-movix', 'Приставка и пульт'], ['detail-movix-usb', 'USB и microSD'], ['detail-movix-ports', 'HDMI и Ethernet']],
    values: {
      ...shared, dolbyVision: 'Не заявлен', dolbyAtmos: 'Не заявлен', ethernet: '100 Мбит/с',
      bluetooth: '5.1', spdif: 'Нет', power: mainsPower, powerPort: '—', ram: '2 ГБ',
      storage: '8 ГБ', usbStorage: '2 × USB 2.0', microSd: 'Есть',
    },
  },
  'movix-go': {
    name: 'Movix Go', revision: 'MVX02A / MVX02B', image: 'movix-go', sound: 'Многоканальный звук',
    ports: 'HDMI', gallery: [['detail-movix-go', 'Приставка и пульт']],
    values: {
      ...shared, dolbyVision: 'Не заявлен', dolbyAtmos: 'Не заявлен', ethernet: 'Нет',
      bluetooth: '5.1', spdif: 'Нет', power: 'От USB телевизора или розетки через блок питания',
      powerPort: 'Micro-USB у MVX02A, USB-C у MVX02B', ram: '2 ГБ', storage: '8 ГБ',
      usbStorage: 'Нет', microSd: 'Указан в руководстве¹',
    },
  },
  'movix-pro': {
    name: 'Movix Pro', revision: 'Model 2023 / MVX03A', image: 'movix-pro', sound: 'Dolby Atmos',
    ports: 'HDMI, RJ-45, USB, microSD',
    gallery: [['detail-movix-pro', 'Приставка и пульт'], ['detail-movix-pro-top', 'Вид сверху'], ['detail-movix-pro-ports', 'Разъёмы'], ['detail-movix-pro-remote', 'Пульт и приставка']],
    values: {
      ...shared, dolbyVision: 'Есть', dolbyAtmos: 'Есть', ethernet: '100 Мбит/с', bluetooth: '5.0',
      spdif: 'Оптический выход', power: mainsPower, powerPort: '—', ram: '4 ГБ', storage: '16 ГБ',
      usbStorage: '2 × USB 2.0', microSd: 'Есть',
    },
  },
};
