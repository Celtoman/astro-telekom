-- Initialize only working EQUIPMENT_TV_BOX data; immutable snapshots and serving activation stay unchanged.
BEGIN;
LOCK TABLE "Site", "Page", "SeoTemplate", "ContentRevision", "AuditEvent" IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE "Page" DROP CONSTRAINT "Page_global_scope_check";
ALTER TABLE "Page" ADD CONSTRAINT "Page_global_scope_check" CHECK (
  ("type" IN ('COVERAGE','CITIES','PRIVACY','PERSONAL_DATA_CONSENT','COOKIE_POLICY','ACCOUNT','OFFICIAL_SITE','SPEED_TEST','EQUIPMENT_ROUTER','EQUIPMENT_TV_BOX') AND "cityId" IS NULL)
  OR ("type" NOT IN ('COVERAGE','CITIES','PRIVACY','PERSONAL_DATA_CONSENT','COOKIE_POLICY','ACCOUNT','OFFICIAL_SITE','SPEED_TEST','EQUIPMENT_ROUTER','EQUIPMENT_TV_BOX') AND "cityId" IS NOT NULL)
  OR ("type" = 'FAQ' AND "cityId" IS NULL AND slug = 'faq')
);
CREATE UNIQUE INDEX IF NOT EXISTS "Page_movix_site_key" ON "Page" ("siteId") WHERE "type"='EQUIPMENT_TV_BOX' AND "cityId" IS NULL;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='Page_movix_scope_check' AND conrelid='"Page"'::regclass) THEN
  ALTER TABLE "Page" ADD CONSTRAINT "Page_movix_scope_check" CHECK ("type"<>'EQUIPMENT_TV_BOX' OR ("cityId" IS NULL AND "slug"='movix'));
 END IF;
END $$;
CREATE TEMP TABLE _movix_sites ON COMMIT DROP AS
SELECT s."id",s."workingRevision"+1 AS revision FROM "Site" s JOIN "Provider" p ON p."id"=s."providerId"
WHERE p."slug"='domru' AND NOT EXISTS (SELECT 1 FROM "Page" a WHERE a."siteId"=s."id" AND a."type"='EQUIPMENT_TV_BOX');
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM "City" c JOIN _movix_sites s ON s."id"=c."siteId" WHERE c.slug='movix')
 OR EXISTS (SELECT 1 FROM "Page" p JOIN _movix_sites s ON s."id"=p."siteId" WHERE p."cityId" IS NULL AND p.slug='movix')
 OR EXISTS (SELECT 1 FROM "Redirect" r JOIN _movix_sites s ON s."id"=r."siteId" WHERE r."sourcePath"='/movix')
 THEN RAISE EXCEPTION 'EQUIPMENT_TV_BOX canonical URL is occupied; preserve authored content and resolve collision'; END IF;
END $$;
INSERT INTO "Page" (id,"siteId",type,slug,status,title,content,"createdAt","updatedAt")
SELECT 'movix_page_'||md5(s.id),s.id,'EQUIPMENT_TV_BOX','movix','PUBLISHED','ТВ-приставки Movix от Дом.ру',$movix$
{
  "version": "1.0.0",
  "hero": {
    "eyebrow": "ТЕЛЕВИДЕНИЕ ДОМ.РУ",
    "h1": "ТВ-приставки Movix\nот Дом.ру",
    "intro": "Смотрите телеканалы, фильмы и сериалы, устанавливайте приложения Android TV даже на телевизор без Smart TV.",
    "models": "Три модели на выбор",
    "resolution": "Поддержка видео в 4K",
    "warranty": "Гарантия 1 год",
    "choose": "Выбрать приставку"
  },
  "catalog": {
    "title": "Выберите приставку Movix",
    "intro": "Три приставки на Android TV с поддержкой видео в 4K. Они различаются объёмом памяти, набором разъёмов и технологиями изображения и звука.",
    "hint": "3 модели · Листайте",
    "compare": "Сравнить модели",
    "details": "Характеристики",
    "order": "Заказать"
  },
  "offers": {
    "movix": {
      "title": "Для повседневного просмотра",
      "body": "Базовая приставка для телеканалов, фильмов, сериалов и приложений Android TV.",
      "price": "4 950 ₽",
      "installment": "Рассрочка от 825 ₽/мес. × 6 мес.",
      "terms": "Рассрочка до 6 месяцев, кредит до 36 месяцев"
    },
    "movix-go": {
      "title": "Компактная приставка",
      "body": "Помещается за телевизором. Удобно брать с собой на дачу или в поездки.",
      "price": "4 950 ₽",
      "installment": "Рассрочка от 825 ₽/мес. × 6 мес.",
      "terms": "Рассрочка до 6 месяцев, кредит до 36 месяцев"
    },
    "movix-pro": {
      "title": "Для домашнего кинотеатра",
      "body": "Больше памяти, поддержка Dolby Vision и объёмного звука Dolby Atmos.",
      "price": "5 600 ₽",
      "installment": "Рассрочка от 933 ₽/мес. × 6 мес.",
      "terms": "Рассрочка до 6 месяцев, кредит до 36 месяцев"
    }
  },
  "comparison": {
    "title": "Сравнение ТВ‑приставок Movix",
    "intro": "Сравните память, способы подключения и форматы изображения и звука у трёх моделей.",
    "differences": "Только отличия",
    "note": "¹ Наличие слота microSD у Movix Go уточняйте по ревизии. Для Dolby Vision и Dolby Atmos нужны совместимые контент и техника."
  },
  "about": {
    "title": "Что такое Movix от Дом.ру",
    "intro": "Movix — видеосервис Дом.ру, который объединяет телевидение, фильмы, сериалы и мультфильмы из разных онлайн-кинотеатров. Смотрите любимые телеканалы, находите фильмы и возвращайтесь к пропущенным передачам.",
    "devices": "Movix доступен на ТВ‑приставках, совместимых телевизорах Smart TV, смартфонах, планшетах и компьютерах.",
    "channels": {
      "title": "200+",
      "body": "Телеканалов"
    },
    "films": {
      "title": "100 000+",
      "body": "Фильмов и сериалов"
    },
    "archive": {
      "title": "До 7 дней",
      "body": "Телеархив",
      "note": "С услугой «Управляй просмотром»."
    }
  },
  "features": {
    "title": "Больше возможностей для вашего телевизора",
    "voice": {
      "title": "Голосовой поиск",
      "body": "Нажмите кнопку микрофона на пульте и назовите фильм, сериал или приложение."
    },
    "android": {
      "title": "Приложения Android TV",
      "body": "Устанавливайте совместимые видеосервисы, музыкальные приложения и игры из Google Play."
    },
    "parental": {
      "title": "Родительский контроль",
      "body": "Ограничивайте доступ к фильмам и передачам по возрасту ребёнка."
    },
    "ultraHd": {
      "title": "Изображение в 4K",
      "body": "Смотрите фильмы в 4K на совместимом телевизоре, если контент доступен в этом разрешении."
    },
    "bluetooth": {
      "title": "Подключение по Bluetooth",
      "body": "Подключайте совместимые наушники, колонки, клавиатуры и геймпады."
    }
  },
  "entertainment": {
    "title": "Онлайн‑кинотеатры и телеканалы в Movix",
    "intro": "Фильмы, сериалы, мультфильмы, спортивные трансляции и телепередачи в одном сервисе.",
    "cinemasTitle": "Популярные онлайн‑кинотеатры",
    "categoryTitle": "Телеканалы по темам",
    "categoryIntro": "Примеры спортивных, детских, познавательных и других каналов из каталога Movix.",
    "cinemas": [
      {
        "title": "Иви",
        "body": "Российские и зарубежные фильмы, сериалы и мультфильмы."
      },
      {
        "title": "Кинопоиск",
        "body": "Фильмы и сериалы в составе Яндекс Плюса."
      },
      {
        "title": "Okko",
        "body": "Кино, сериалы и собственные проекты."
      },
      {
        "title": "START",
        "body": "Российские сериалы и эксклюзивные премьеры."
      },
      {
        "title": "PREMIER",
        "body": "Сериалы, телешоу и оригинальные проекты."
      },
      {
        "title": "Амедиатека",
        "body": "Зарубежные сериалы и фильмы."
      },
      {
        "title": "viju",
        "body": "Кино, сериалы и документальные фильмы."
      },
      {
        "title": "Дорама",
        "body": "Азиатские сериалы и фильмы."
      }
    ],
    "categories": [
      {
        "title": "Основные",
        "body": "Первый канал HD, Россия 1, НТВ"
      },
      {
        "title": "Спортивные",
        "body": "Матч ТВ, КХЛ HD"
      },
      {
        "title": "Киноканалы",
        "body": "Дом кино, Кино ТВ HD"
      },
      {
        "title": "Детские",
        "body": "Карусель, СОЛНЦЕ, Topotoon"
      },
      {
        "title": "Познавательные",
        "body": "Живая Планета, Galaxy HD"
      },
      {
        "title": "Музыкальные",
        "body": "Муз ТВ"
      }
    ]
  },
  "faq": {
    "title": "Вопросы о приставках Movix",
    "items": [
      {
        "question": "Подойдёт ли приставка Movix для телевизора без Smart TV?",
        "answer": "Да, если у телевизора есть вход HDMI. Для просмотра телеканалов, фильмов и сериалов также нужны интернет и питание."
      },
      {
        "question": "Можно ли смотреть Movix без приставки?",
        "answer": "Да. На совместимом Smart TV можно установить приложение Movix, а на компьютере — открыть movix.ru."
      },
      {
        "question": "Чем Movix Go отличается от Movix Pro?",
        "answer": "Movix Go — компактная приставка с подключением по Wi-Fi. У Movix Pro (MVX03A) больше памяти, есть Ethernet и поддержка Dolby Vision и Dolby Atmos."
      },
      {
        "question": "Можно ли подключить приставку по Wi-Fi?",
        "answer": "Да. Movix, Movix Go и Movix Pro поддерживают Wi-Fi. Если хотите подключиться кабелем, выбирайте Movix или Movix Pro с портом Ethernet."
      },
      {
        "question": "Входят ли фильмы и телеканалы в цену приставки?",
        "answer": "Доступ к телеканалам и фильмам зависит от вашего тарифа, пакета телеканалов и подписок. Платные пакеты и подписки подключаются отдельно."
      },
      {
        "question": "Как поставить эфир на паузу или посмотреть пропущенную передачу?",
        "answer": "С услугой «Управляй просмотром» можно ставить эфир на паузу, перематывать и смотреть передачи из архива за последние семь дней. Функции доступны на поддерживаемых каналах."
      }
    ]
  },
  "order": {
    "intro": "Оставьте телефон. Уточним наличие и условия заказа выбранной приставки.",
    "confirmation": "Свяжемся с вами, чтобы уточнить наличие и условия заказа выбранной приставки.",
    "kit": "Приставка и пульт. Состав кабелей и питания уточняется для поставки."
  }
}
$movix$::jsonb,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP FROM _movix_sites s;
INSERT INTO "SeoTemplate" (id,"siteId",kind,"titleTemplate","descriptionTemplate","indexState","createdAt","updatedAt")
SELECT 'movix_seo_'||md5(s.id),s.id,'EQUIPMENT_TV_BOX','ТВ-приставки Movix от Дом.ру — модели, цены и характеристики','Сравните приставки Movix, Movix Go и Movix Pro от Дом.ру. Характеристики, цены, заказ приставки и проверка подключения по адресу.','INDEX',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP FROM _movix_sites s ON CONFLICT ("siteId",kind) DO NOTHING;
UPDATE "Site" s SET "workingRevision"=a.revision,"updatedAt"=CURRENT_TIMESTAMP FROM _movix_sites a WHERE a.id=s.id;
INSERT INTO "ContentRevision" (id,"siteId","entityType","entityId","entityRevision","siteRevision",action,snapshot,"changedFields",source,"createdAt")
SELECT 'movix_revision_'||md5(p.id),p."siteId",'PAGE',p.id,1,a.revision,'CREATE',to_jsonb(p),'["content","slug","status"]'::jsonb,'migration:0084:movix',CURRENT_TIMESTAMP FROM "Page" p JOIN _movix_sites a ON a.id=p."siteId" WHERE p.type='EQUIPMENT_TV_BOX';
INSERT INTO "AuditEvent" (id,"siteId","siteRevision","entityType","entityId",action,"changedFields",changes,source,"createdAt")
SELECT 'movix_audit_'||md5(a.id),a.id,a.revision,'SITE',a.id,'UPDATE','["pages","seoTemplates"]'::jsonb,'{"initializedMovixPage":true,"preservedPublishedSnapshots":true}'::jsonb,'migration:0084:movix',CURRENT_TIMESTAMP FROM _movix_sites a;
COMMIT;
