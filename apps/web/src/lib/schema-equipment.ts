import { movixCatalogV1 } from '../../../api/src/movix-catalog-v1.ts';
import { movixModelKeys, type MovixModelKey, type MovixPageContent } from '../../../api/src/movix-page-model.ts';
import { routerAssetsV1, routerModelsV1 } from '../data/router-catalog-v1.ts';
import { movixAssetsV1 } from './movix-page-render.ts';

type ModelKey = (typeof routerModelsV1)[number]['id'] | MovixModelKey;

// Keep retired numbers reserved. Model identity is independent of page URL and display order.
const equipmentSku: Record<ModelKey, string> = {
  wave: '10001',
  'wave-plus': '10002',
  'wave-mesh': '10003',
  movix: '10004',
  'movix-go': '10005',
  'movix-pro': '10006',
};

/** A CMS price is free text. Only a single, complete rouble amount is a purchase offer. */
function purchasePrice(value: string) {
  if (typeof value !== 'string') return null;
  const match = /^([1-9]\d{0,2}(?:[ \u00a0\u202f]\d{3})+|[1-9]\d*)(?:[.,](\d{1,2}))?\s*(?:₽|руб\.?|рубль|рубля|рублей|р\.|RUB)$/iu.exec(value.trim());
  if (!match) return null;
  const kopecks = Number(match[1].replace(/\s/g, '') + (match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(kopecks) ? kopecks / 100 : null;
}

export function equipmentProducts(
  kind: string, content: unknown, url: string, image: (path: string) => string,
): Record<string, unknown>[] {
  function product(
    key: ModelKey, name: string, description: string, path: string, price: number | null,
    facts: [string, string][],
  ) {
    return {
      '@type': 'Product',
      '@id': url + '#product-' + key,
      url, name, description,
      image: image(path),
      sku: equipmentSku[key],
      additionalProperty: facts.map(([label, value]) => ({ '@type': 'PropertyValue', name: label, value })),
      ...(price !== null && Number.isFinite(price) && price > 0 ? {
        offers: {
          '@type': 'Offer',
          '@id': url + '#offer-' + key,
          url, price, priceCurrency: 'RUB', availability: 'https://schema.org/InStock',
        },
      } : {}),
    };
  }

  if (kind === 'EQUIPMENT_ROUTER') {
    return routerModelsV1.map(model => product(
      model.id, model.name, model.description, routerAssetsV1 + '/' + model.id + '.webp', model.price, [
        ['Стандарт Wi-Fi', model.standard],
        ['Скорость Wi-Fi', 'до ' + model.speed + ' Мбит/с'],
        ['Диапазоны', model.bands],
        ['Покрытие', 'до ' + model.coverage + ' м²'],
        ['Устройства', 'до ' + model.devices],
      ],
    ));
  }
  if (kind === 'EQUIPMENT_TV_BOX') {
    const offers = (content as MovixPageContent)?.offers;
    return movixModelKeys.map(key => {
      const { name, image: photo, values } = movixCatalogV1[key];
      const offer = offers?.[key];
      if (!offer?.body?.trim()) throw new Error('В снимке отсутствует описание модели ' + name);
      return product(key, name, offer.body, movixAssetsV1 + '/' + photo + '.webp', purchasePrice(offer.price), [
        ['Разрешение', values.resolution],
        ['Оперативная память', values.ram],
        ['Встроенная память', values.storage],
        ['Подключение', values.ethernet === 'Нет' ? 'Wi-Fi' : 'Wi-Fi, Ethernet'],
        ['HDR', values.hdr],
      ]);
    });
  }
  return [];
}
