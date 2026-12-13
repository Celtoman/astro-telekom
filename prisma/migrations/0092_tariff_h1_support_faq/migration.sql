-- Update only the working Dom.ru catalog. Captured snapshots remain immutable.
BEGIN;
LOCK TABLE "Site", "PageTemplate", "PageTemplateBlock", "SeoTemplate", "ContentRevision", "AuditEvent" IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE "SeoTemplate" ADD COLUMN IF NOT EXISTS "h1Template" TEXT;

-- Title and H1 are independent. In particular a custom Title must survive the first H1 backfill.
CREATE TEMP TABLE _tariff_headings ON COMMIT DROP AS
SELECT t.id, t."siteId", to_jsonb(t) AS previous,
  CASE WHEN t."titleTemplate" = '{TARIFF_NAME} в {CITY_NAME_PREPOSITIONAL} — подключить {PROVIDER_NAME}'
       THEN 'Тариф {PROVIDER_NAME} {TARIFF_NAME} {CITY_NAME_WITH_PREPOSITION} — цена и подключение'
       ELSE t."titleTemplate" END AS title,
  COALESCE(t."h1Template", 'Тариф {TARIFF_NAME} от {PROVIDER_NAME} {CITY_NAME_WITH_PREPOSITION}') AS h1
FROM "SeoTemplate" t JOIN "Site" s ON s.id = t."siteId" JOIN "Provider" p ON p.id = s."providerId"
WHERE t.kind = 'CITY_TARIFF_DETAIL' AND p.slug = 'domru';

-- 0076 could copy edited CITY_HOME answers. Match the entire original block, including answers.
CREATE TEMP TABLE _support_faq ON COMMIT DROP AS
SELECT t.id, t."siteId", b.id AS block_id,
  to_jsonb(t) || jsonb_build_object('blocks', (SELECT jsonb_agg(to_jsonb(block) ORDER BY block.position)
                                             FROM "PageTemplateBlock" block WHERE block."templateId" = t.id)) AS previous
FROM "PageTemplate" t JOIN "PageTemplateBlock" b ON b."templateId" = t.id
JOIN "Site" s ON s.id = t."siteId" JOIN "Provider" p ON p.id = s."providerId"
WHERE p.slug = 'domru' AND t.kind = 'CITY_SUPPORT' AND t.content->>'supportVersion' = '1.0.0'
  AND b."blockType" = 'support.faq' AND b.position = 130
  AND b.data = $old_faq${
  "title": "Популярные вопросы",
  "items": [
    {
      "question": "Куда звонить для подключения интернета и ТВ Дом.ру в {CITY_NAME_PREPOSITIONAL}?",
      "answer": "Для подключения позвоните по номеру {CONNECTION_PHONE}. Приём звонков: {CONNECTION_HOURS}. Если вы уже пользуетесь услугами и нужна помощь, обратитесь в поддержку: {SUPPORT_PHONE}."
    },
    {
      "question": "Как оставить заявку на подключение Дом.ру?",
      "answer": "Нажмите «Оставить заявку» или «Подключить» у выбранного тарифа и укажите телефон. Онлайн-заявки принимаются: {ONLINE_APPLICATIONS_HOURS}. Срок обратного звонка — {CALLBACK_WITHIN_MINUTES} минут. Чтобы отдельно проверить дом, воспользуйтесь проверкой адреса."
    },
    {
      "question": "Можно ли подключить только интернет?",
      "answer": "Выберите в каталоге категорию «Домашний интернет»: она показывает предложения без телевидения. Доступность подключения по вашему адресу можно проверить отдельно; условия выбранного предложения уточнит оператор."
    },
    {
      "question": "Какой самый доступный тариф в {CITY_NAME_PREPOSITIONAL}?",
      "answer": "Минимальная стоимость среди опубликованных тарифов города — {CITY_MIN_PRICE} ₽ в месяц. Посмотрите состав предложения, срок акции и последующую цену в карточке тарифа."
    },
    {
      "question": "Какая максимальная скорость доступна в тарифах Дом.ру?",
      "answer": "В опубликованных тарифах города максимальная заявленная скорость — {CITY_MAX_SPEED} Мбит/с. Доступность конкретного тарифа зависит от адреса подключения."
    },
    {
      "question": "Сколько цифровых каналов входит в пакеты с ТВ?",
      "answer": "В опубликованных пакетах города с телевидением — до {CITY_MAX_CHANNELS} каналов. Точное количество и состав включённых подписок указаны в карточке выбранного тарифа."
    }
  ]
}$old_faq$::jsonb;

CREATE TEMP TABLE _prelaunch_changes (
  site_id TEXT, entity_type "ContentEntityType", entity_id TEXT, field TEXT, previous JSONB, current_snapshot JSONB
) ON COMMIT DROP;

WITH updated AS (
  UPDATE "SeoTemplate" t SET "titleTemplate" = h.title, "h1Template" = h.h1, "updatedAt" = CURRENT_TIMESTAMP
  FROM _tariff_headings h WHERE t.id = h.id
    AND (t."titleTemplate", t."h1Template") IS DISTINCT FROM (h.title, h.h1)
  RETURNING t.*
)
INSERT INTO _prelaunch_changes
SELECT h."siteId", 'SITE', h."siteId", 'seoTemplate',
  jsonb_build_object('seoTemplate', h.previous), jsonb_build_object('seoTemplate', to_jsonb(u))
FROM updated u JOIN _tariff_headings h ON h.id = u.id;

UPDATE "PageTemplateBlock" b SET source = 'migration:0092:tariff-h1-support-faq',
  data = $new_faq${
  "title": "Вопросы о техподдержке {PROVIDER_NAME} {CITY_NAME_WITH_PREPOSITION}",
  "items": [
    {
      "question": "Что подготовить перед звонком в техподдержку?",
      "answer": "Найдите номер договора в [личном кабинете](account) и запишите адрес подключения. Если связь пропадает время от времени, отметьте, когда это происходило. Позвоните в поддержку {PROVIDER_NAME} по номеру [{SUPPORT_PHONE}](support-phone)."
    },
    {
      "question": "Что проверить, если дома пропал интернет?",
      "answer": "Попробуйте открыть несколько сайтов на разных устройствах. На телефоне отключите мобильные данные, чтобы проверить именно домашний Wi-Fi. Убедитесь, что роутер включен и кабели плотно вставлены в разъемы. Выключите роутер и снова включите его, не нажимая кнопку сброса настроек."
    },
    {
      "question": "Когда можно позвонить в поддержку и сколько ждать ответа?",
      "answer": "{SUPPORT_HOURS}. Время ожидания зависит от того, сколько абонентов сейчас обращаются в поддержку. Пока вы ждете, послушайте сообщение автоинформатора. Если {PROVIDER_NAME} проводит работы {CITY_NAME_WITH_PREPOSITION}, в сообщении может быть информация о вашем доме."
    },
    {
      "question": "Как описать неполадку, чтобы специалисту было проще найти причину?",
      "answer": "Скажите, что именно перестало работать, когда вы это заметили и на каких устройствах. Если интернет работает по кабелю, а по Wi-Fi связь обрывается, так и расскажите. Назовите код ошибки и уточните, что уже пробовали сделать."
    },
    {
      "question": "Как написать в поддержку, если неудобно звонить?",
      "answer": "На официальном сайте {PROVIDER_NAME} нажмите на значок чата в правом нижнем углу. В приложении откройте раздел «Помощь» и выберите чат. Если домашний интернет не работает, зайдите в чат с телефона через мобильную сеть."
    },
    {
      "question": "Может ли специалист настроить оборудование удаленно?",
      "answer": "Сначала специалист уточнит, какое у вас оборудование, и подскажет, что проверить. Если для настройки понадобится удаленный доступ, обсудите, какие действия выполнит специалист. Подключиться к устройству он сможет только с вашего согласия."
    },
    {
      "question": "Как вызвать мастера {CITY_NAME_WITH_PREPOSITION}?",
      "answer": "Обратитесь в поддержку и сообщите адрес подключения и суть проблемы. Если понадобится выезд, согласуйте со специалистом день и время визита. До оформления заявки уточните, какие работы входят в обслуживание и за что нужно будет заплатить."
    },
    {
      "question": "Как приостановить услуги на время отъезда?",
      "answer": "Уточните в поддержке {PROVIDER_NAME}, доступна ли приостановка по вашему договору. Назовите даты отъезда и возвращения, спросите о плате за услуги и аренду оборудования в этот период. Узнайте, возобновится ли обслуживание автоматически или нужно будет обратиться повторно."
    }
  ]
}$new_faq$::jsonb
FROM _support_faq f WHERE b.id = f.block_id;

UPDATE "PageTemplate" t SET "updatedAt" = CURRENT_TIMESTAMP FROM _support_faq f WHERE t.id = f.id;
INSERT INTO _prelaunch_changes
SELECT f."siteId", 'PAGE_TEMPLATE', f.id, 'blocks', f.previous,
  to_jsonb(t) || jsonb_build_object('blocks', (SELECT jsonb_agg(to_jsonb(b) ORDER BY b.position)
                                             FROM "PageTemplateBlock" b WHERE b."templateId" = t.id))
FROM _support_faq f JOIN "PageTemplate" t ON t.id = f.id;

-- One atomic site revision, with separate before/after history for each changed entity.
UPDATE "Site" SET "workingRevision" = "workingRevision" + 1, "updatedAt" = CURRENT_TIMESTAMP
WHERE id IN (SELECT site_id FROM _prelaunch_changes);

INSERT INTO "ContentRevision" (
  id, "siteId", "entityType", "entityId", "entityRevision", "siteRevision", action,
  "previousSnapshot", snapshot, "changedFields", source
)
SELECT gen_random_uuid()::text, c.site_id, c.entity_type, c.entity_id,
  COALESCE((SELECT max(r."entityRevision") FROM "ContentRevision" r
            WHERE r."entityType" = c.entity_type AND r."entityId" = c.entity_id), 0) + 1,
  s."workingRevision", 'UPDATE', c.previous, c.current_snapshot, jsonb_build_array(c.field),
  'migration:0092:tariff-h1-support-faq'
FROM _prelaunch_changes c JOIN "Site" s ON s.id = c.site_id;

INSERT INTO "AuditEvent" (id, "siteId", "siteRevision", "entityType", "entityId", action, "changedFields", changes, source)
SELECT gen_random_uuid()::text, c.site_id, s."workingRevision", c.entity_type, c.entity_id, 'UPDATE', jsonb_build_array(c.field),
  jsonb_build_object(c.field, jsonb_build_object('before', c.previous->c.field, 'after', c.current_snapshot->c.field)),
  'migration:0092:tariff-h1-support-faq'
FROM _prelaunch_changes c JOIN "Site" s ON s.id = c.site_id;
COMMIT;
