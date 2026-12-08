# Текущее состояние проекта

Статус — **прототип с защищённым внешним тестовым контуром**. Только владелец определяет готовность к реальному трафику.

Документ описывает реализованное поведение и известные ограничения. Целевой замысел хранится в [продуктовом контракте](product-contract.md) и [решениях](decisions.md), порядок работы — в [плане релизов](release-plan.md). Статусы задач ведутся в [GitHub Issues](https://github.com/Celtoman/astro-telekom/issues). Для датированных проверок см. [исторические протоколы](#исторические-протоколы).

## Реализовано и остаётся

| Область | Реализовано | Ограничения и отдельный остаток |
| --- | --- | --- |
| Инфраструктура | pnpm monorepo, статические web/admin, NestJS/Fastify API, PostgreSQL/Redis и BullMQ worker. В production Compose миграции — one-shot перед API; readiness проверяет зависимости. CI выполняет `pnpm check`. | Защищённый test-контур и локальные/изолированные проверки не являются автоматическим допуском реального трафика. Полный прямой production stack не объявляется проверенным по одному migration rehearsal. |
| Схема и начальные данные | Схема хранится в `prisma/schema.prisma`, миграции — в `prisma/migrations`. Единственный клиент генерируется в `apps/api/generated`. Seed атомарно создаёт недостающие начальные данные, сохраняет контент и учётные данные. Текущая цепочка описана в [технологической базе](technology-baseline.md#prisma-и-postgresql). | Число файлов не доказывает применение всех миграций на конкретной внешней БД. Seed требует `ADMIN_EMAIL`/`ADMIN_PASSWORD`, не создаёт публикацию и не заменяет штатную миграцию действующего контура. |
| Доступ и защита | HttpOnly-cookie admin session, отдельные machine/worker границы, login/public DTO validation, honeypot, rate limit и CORS. Test-контур закрыт Basic Auth и noindex. В коде CSP использует точные hashes; manifest задаёт credentials policy. | Нет scoped service accounts и полного Agent diagnostics API ([#34](https://github.com/Celtoman/astro-telekom/issues/34)). Остатки dependency advisories ведутся в [#570](https://github.com/Celtoman/astro-telekom/issues/570); старый audit без advisories не считается текущей гарантией. |
| Города и тарифы | Канонический городской XLSX, серверные каталоги и поиск, create/edit/archive/restore, slug и 301. Тарифный импорт — строгий full-snapshot с validate/apply, business identity и guarded undo. Детальная страница использует адаптивный расчёт, проверку адреса с текущей комплектацией, общие карточки и FAQ с подстановками. | Общие тексты детальной страницы доступны в редакторе шаблона и применяются после публикации. Отдельные редакторы карты покрытия, списка городов и юридических документов отменены. [Решение владельца](decisions.md#2-страницы-и-cms). |
| Главные страницы и CMS | Полная управляемая HOME, CITY_HOME 3 с фиксированной композицией, каталогом/фильтрами/сравнением, отдельными текстами и общими фактами/телефонами/графиками/футером. Есть read-only реестр паспортов и специализированные редакторы. | Реестр объединяет несколько типов блоков; его размер и готовность каждого редактора берутся из кода/админки. В HOME ранее разрешены временные демо-FAQ; это не подтверждённые реальные условия. |
| ADDRESS и ACCOUNT | Городской ADDRESS с source-контекстом, CMS и preview; ACCOUNT — информационный гид партнёра с ограниченным редактором, иллюстрациями и FAQ. Оба внедрены в test-контуре. | Собственная абонентская авторизация в ACCOUNT не реализуется: вход/управление договором выполняются у провайдера. Состав страниц текущего релиза подтверждён владельцем в [#348](https://github.com/Celtoman/astro-telekom/issues/348#issuecomment-7480218354). |
| Метрика | В «Интеграциях» оператор управляет счётчиком и 20 событиями, проверяет и публикует отдельную редакцию. Событие заявки требует подтверждённого ID. | Владелец проверяет цели и три воронки на живом сайте после открытия трафика. Цели создаются вручную в кабинете Яндекса. |
| Новости и 404 | Отдельная редакционная модель, ограниченный редактор, изображения/кадрирование, autosave/recovery/history, категории, SEO/social, независимые настройки списка и 404, общие public/preview renderers. Пакет допускает выбранные DRAFT и CHANGED. | Неподготовленный материал блокирует выбранный набор целиком; неизменённые PUBLISHED и WITHDRAWN недоступны для пакета. Владелец закрыл [#534](https://github.com/Celtoman/astro-telekom/issues/534#issuecomment-6709102393) с оговорками о ручных проверках доступности. [#562](https://github.com/Celtoman/astro-telekom/issues/562) фиксирует исходный замер реального пакета и синтетическое сравнение после оптимизации. Внешний выпуск поправок CSP и пакетного процесса описан в [#564](https://github.com/Celtoman/astro-telekom/issues/564). |
| Preview и админка | Каталоги, импорты, заявки, redirects, audit, корзина и publication progress работают через API. Внутренние переходы переключают экран в одном React-root без запроса HTML. Прямые ссылки ведут на статические страницы Astro. Сохраняются ограниченный кэш с revalidation и защита несохранённых форм. [Маршрутизация админки](admin-design-system.md#переходы-между-разделами). Экран общего выпуска использует краткое состояние и отдельное действие полной проверки. Preview использует рабочий каталог и общие public renderers/styles/assets. | Preview — безопасный неинтерактивный документ: формы, ссылки, поиск и расчёт не выполняются. Он не заменяет E2E сайта. Ошибка сохранения города за модалкой остаётся в [#273](https://github.com/Celtoman/astro-telekom/issues/273); общей медиатеки и универсального per-entity rollback нет. |
| SEO и подстановки | Типизированные SEO/OG-шаблоны, проверка всех URL перед публикацией, post-build SEO gate, sitemap/noindex. Новости имеют отдельные редакционные SEO/social и графы Article/NewsArticle, CollectionPage, BreadcrumbList и ItemList поверх базового WebPage. Есть typed registry переменных, usage, вставка и guarded migration API. | Product/FAQ-разметка тарифов и FAQ-блоков не реализована. V3 остаётся частичной: интеграция/миграция новых разрешённых полей и реальная согласованная пара замены — [#190](https://github.com/Celtoman/astro-telekom/issues/190). |
| Адрес и заявки | Глобальные DaData suggest/clean, мягкое IPLocate-ранжирование, фактический город/регион адреса и Tarifnik address/check. FLOW1 принимает обращение/выбранный тариф; FLOW2 проверяет адрес. Лид сохраняет source, согласие, конфигурацию и evidence, затем проходит фоновую проверку и доставку. Проверка дубля и сохранение заявки с outbox выполняются в одной транзакции PostgreSQL. [Контракт заявок](api-contracts.md#post-leads) | Source-город не ограничивает поиск адреса. Недоступная интеграция даёт ошибку/ручной маршрут, а не ложное покрытие или доставку. Раздельный учёт расхода DaData — [#353](https://github.com/Celtoman/astro-telekom/issues/353). |
| Worker и PII | Очереди решений/доставки/оповещений/rebuild, reconciler и policy-driven purge через worker-only HTTP API. Согласованный срок сырых заявок — 180 дней; выполнение purge требует валидной конфигурации. | Только API работает с PostgreSQL. Без Redis rebuild остаётся PENDING, локальный fallback заявок не является durable production-очередью. Исторический tariff-import listener не участвует в текущем штатном импорте. |
| Эксплуатация и архивы | Публикационные артефакты имеют receipts/recovery; GC старого HTML защищает действующие/rollback/недавние версии и требует внешний архив с readback/restore. Для редакционных DB/media реализован отдельный backup/restore-контур. | Это не универсальный backup всей платформы. Утраченный пограничный journal 30 октября не восстановлен: потеряно около 11 ч 44 мин внутри требовавшихся 30 суток. Владелец 7 ноября принял это ограничение; [#443](https://github.com/Celtoman/astro-telekom/issues/443)/[#444](https://github.com/Celtoman/astro-telekom/issues/444) закрыты, дальнейшее восстановление отменено. Следующий запуск планового резервного копирования с подтверждением восстановления отслеживается в [#645](https://github.com/Celtoman/astro-telekom/issues/645). |

## Публичные маршруты

7 декабря 2026 года детальную страницу тарифа из принятых Screens выпустили в защищённом тестовом контуре на `567a47ae`. CODE пересобрал обслуживаемый снимок ревизии 39. На 1440, 834, 390 и 320 px проверены расчёт, состав платежей и переход к адресу. Проверены игровые варианты, тариф без игровой услуги и общие тексты с восемью парами FAQ. CMS-публикация изменённых общих текстов в протоколе не зафиксирована. [Протокол #669](https://github.com/Celtoman/astro-telekom/issues/669#issuecomment-7478782541).

5 декабря 2026 года код `36d66e96` выпущен на защищённый тестовый стенд. CODE пересобрал ревизию 38 с прежним ID и дайджестом каталога. Затем CMS-публикация активировала ревизию 39. На стенде `/politika-obrabotki-faylov-cookie` возвращает HTTP 200, прежний URL политики и карта покрытия возвращают HTTP 404. В XML sitemap один URL добавлен и два убраны, состав городов и тарифов совпал. [Проверка двух снимков в #348](https://github.com/Celtoman/astro-telekom/issues/348), [CI кода](https://github.com/Celtoman/astro-telekom/actions/runs/47523177419).

Витрина собирает статический HTML по перечню маршрутов опубликованного снимка. Новый рабочий набор Release 1 использует `/politika-obrabotki-faylov-cookie`. Миграция 0085 переводит карту покрытия в черновик, переносит slug политики cookie и записывает одну рабочую ревизию на сайт. Переключение обслуживаемого HTML происходит при CMS-публикации. Исторический снимок сохраняет карту покрытия, прежний URL политики cookie и соответствующие ссылки при CODE-пересборке.

В коде поддерживаются следующие маршруты.

- `/`, `/{location}` и `/{location}/{tariffSlug}` опубликованных городов/тарифов;
- городской `/{location}/proverka-podklyucheniya-k-domru-po-adresu`, если снимок поддерживает ADDRESS;
- справочник городов `/goroda-obsluzhivaniya` и три юридических документа. Политика конфиденциальности и согласие сохраняют `/politika-konfidencialnosti` и `/soglasie-na-obrabotku-personalnyh-dannyh`. Исторические снимки с `/politika-obrabotki-faylov-kuki` включают `/karta-pokrytiya-provaydera`;
- городской `/{location}/tehpodderzhka` при наличии шаблона CITY_SUPPORT в снимке;
- шесть общих маршрутов при наличии опубликованных записей в выбранном снимке — `/faq`, `/lichnyy-kabinet-dom-ru`, `/official-site-domru`, `/proverit-skorost-interneta`, `/wifi-router`, `/movix`;
- `/news`, опубликованные статьи/категории и path-пагинация; недоступные материалы и номера страниц сохраняют 404;
- системные robots, XML sitemap, redirects и общий ответ 404 для неизвестных URL.

Три городские категории не создают отдельные посадочные: действующая навигация использует фильтры CITY_HOME. Общий справочник городов реализован; историческая страница покрытия содержит список городов и адресную проверку.

Исходный inventory `N + T + 6`, варианты с ADDRESS/ACCOUNT и редакционными маршрутами относятся к разным версиям снимков. Одну старую формулу нельзя применять ко всем текущим и историческим публикациям. Источники: [route policy](../apps/api/src/public-route-policy.ts), [news projection](../apps/api/src/news-projection.ts), [структура сайта](site-structure.md).

7 декабря владелец подтвердил, что все нужные страницы текущего релиза опубликованы. Состав и URL указаны в [структуре сайта](site-structure.md#состав-release-1). [Приёмка #348](https://github.com/Celtoman/astro-telekom/issues/348#issuecomment-7480218354). [Срез от 7 ноября](plans/2026-10-16-missing-pages-analysis-plan.md) сохраняет историю ранней сверки. Задачи по страницам начинаются по отдельным поручениям владельца.

### Шапка, меню и футер Release 1

От 621 px витрина показывает настольную строку навигации и телефон. До 620 px включительно кнопка меню открывает полноэкранную навигацию. Ссылки на каталог открывают страницу выбранного города с нужной категорией и прокруткой к началу страницы. Состав остальных ссылок зависит от маршрутов снимка. Сквозной футер содержит три группы ссылок. Предпросмотр использует ту же разметку шапки и футера. [Правила дизайна и поведения](web-design-system.md), [проверки #668](https://github.com/Celtoman/astro-telekom/issues/668).

## Контракт данных и публикации

Сохранение в админке меняет рабочие данные, ревизию и audit, но не обслуживаемый HTML. Есть два разных процесса:

1. **Общая CMS-публикация** проверяет рабочий каталог сайта, фиксирует immutable snapshot и запускает его сборку/активацию.
2. **Редакционная публикация** выпускает явно выбранные изменения статьи, категории, настроек списка/404 или пакета материалов поверх serving baseline. Она сохраняет точные revisions, зависимости, CAS и operation recovery; посторонние рабочие правки не захватываются.

В Coolify контент собирает private static controller, активация Caddy атомарна и не требует redeploy приложений. Успех подтверждается durable receipt и SQL acknowledgment; неопределённый исход сохраняет ту же rebuild job для восстановления. Выпуск кода пересобирает уже обслуживаемый снимок новым renderer и не публикует рабочие черновики. Публикации по расписанию нет. Подробный контракт — [publication.md](publication.md).

Общие legacy-страницы ещё используют Provider → Site → Page content resolution; CITY_HOME использует общий PageTemplate. Типизированные шаблоны и паспорта приняты в [#167](https://github.com/Celtoman/astro-telekom/issues/167). Удаление deep merge ведётся отдельно и требует доказанной миграции непустых данных и эквивалентности ([#196](https://github.com/Celtoman/astro-telekom/issues/196)).

## Проверки и окружение

Точный состав и числовой baseline тестов ведутся только в [TEST_COVERAGE.md](TEST_COVERAGE.md). Зелёный demo build доказывает сборку кода; наличие env — конфигурацию, а не фактическую работу внешнего сервиса. Browser E2E, HTTP smoke, SQL rehearsal и Figma-приёмка имеют разные границы доказательств.

Локальные сбои и ограничения ресурсов описаны в GitHub. Прерывание репетиции публикации остаётся в [#517](https://github.com/Celtoman/astro-telekom/issues/517), отдельные нестабильные проверки Windows — в [#662](https://github.com/Celtoman/astro-telekom/issues/662) и [#663](https://github.com/Celtoman/astro-telekom/issues/663). История локальных инцидентов сохранена в [#455](https://github.com/Celtoman/astro-telekom/issues/455), [#496](https://github.com/Celtoman/astro-telekom/issues/496) и [#567](https://github.com/Celtoman/astro-telekom/issues/567).

Синтетическая доставка в Tarifnik и email ранее подтверждена отдельным [протоколом](research/2026-09-25-release-one-synthetic-lead-acceptance.md). Production campaign Tarifnik не меняется агентом без отдельного решения. Владелец подтвердил завершение дополнительной сверки правового основания, оператора и согласия. Задача [#144](https://github.com/Celtoman/astro-telekom/issues/144) закрыта с приоритетом P3 вне milestone Release 1.

С 18 ноября 2026 года защищённый внешний контур запускает готовые GHCR-образы через Coolify. Compose закреплён в `Celtoman/astro-telekom-release`. В первом выпуске сохранены SHA кода `bf230692`, четыре тома и обслуживаемый снимок ревизии 34. Сборка образов, обновление Compose и запуск Coolify выполняются по отдельным шагам. [Порядок выпуска и проверка первого деплоя](runbooks/ghcr-release.md).

Окружение/секреты и процедура агента с Coolify — [deployment.md](deployment.md); API — [api-contracts.md](api-contracts.md); worker — [worker.md](worker.md). Результаты проверок относятся к версиям кода и снимкам, указанным в протоколах.

## Исторические протоколы

7 ноября 2026 года владелец принял организационную работу [#349](https://github.com/Celtoman/astro-telekom/issues/349) с историческим исключением [#350](https://github.com/Celtoman/astro-telekom/issues/350). Полное сравнение Movix Review 1592:565 с прежним деревом слоёв и prototype reactions не подтверждено. Обе задачи закрыты; дальнейшее восстановление отменено владельцем.

В таблице приведены доказательства на дату операции. SHA, идентификаторы снимков, объём каталога и количество черновиков относятся к указанному выпуску.

| Область | Протокол |
| --- | --- |
| Общая HOME | [Полная интеграция и внешний выпуск 16 октября](research/2026-10-16-general-home-external-acceptance.md) |
| CITY_HOME | [Внедрение 28 октября](research/2026-10-28-city-home-live-acceptance.md), [сверка со Screens](research/2026-10-28-city-screens-layout-acceptance.md) |
| Общая оболочка и legal | [Стабильность публичной оболочки](research/2026-10-29-public-shell-stability.md), [выпуск исправлений и legal-блока](research/2026-10-29-city-shell-release.md) |
| Города обслуживания | [Выпуск и выравнивание справочника 3 ноября](research/2026-11-03-cities-directory-alignment.md) |
| ADDRESS | [Внедрение 4 ноября](research/2026-11-04-address-page-implementation.md), [отступы и H1](research/2026-11-04-address-page-spacing.md) |
| Тарифные условия | [Три согласованные коррекции 4 ноября](research/2026-11-04-tariff-contract-release.md) |
| ACCOUNT | [Выпуск 5 ноября](research/2026-11-05-account-test-release.md), [мобильная проверка](research/2026-11-05-account-mobile-scroll.md) |
| Проверка скорости | [Тестовый выпуск 14 ноября](research/2026-11-14-speedtest-code-and-test.md), [закрытие сетевого инцидента владельцем](https://github.com/Celtoman/astro-telekom/issues/605#issuecomment-6881263760) |
| CITY_SUPPORT | [Выпуск для 207 городов и проверки #613/#614](research/2026-11-17-support-implementation.md) |
| Производительность админки | [Ревью публикации](research/2026-11-20-admin-performance-first-package.md), [навигация](research/2026-11-20-admin-client-navigation.md), [общий предпросмотр](research/2026-11-20-working-preview-performance.md), [SEO и Sitemap](research/2026-11-20-seo-sitemap-opening-performance.md), [компактные чтения](research/2026-11-20-compact-admin-release.md), [SEO-настройки](research/2026-11-20-seo-settings-navigation.md), [переменные](research/2026-11-20-variable-catalog-performance.md), [проекции опубликованного каталога](research/2026-11-20-serving-catalog-projections.md) |
| Заявки и импорт тарифов | [Поиск дублей](research/2026-11-20-lead-duplicate-read-performance.md), [пакетные обновления и отмена импорта](research/2026-11-20-tariff-import-performance.md) |
| Роутеры и Movix | [Контракт роутеров](plans/2026-11-23-router-implementation-plan.md), [контракт Movix](plans/2026-12-04-movix-implementation-plan.md), [изображения и интервалы в `408a2021`](https://github.com/Celtoman/astro-telekom/commit/408a2021), [логотип первого экрана Movix](https://github.com/Celtoman/astro-telekom/issues/664) |
| Новости и 404 | [Первый внешний выпуск](research/2026-11-07-news-external-release.md), [карточки и пакетный review](research/2026-11-07-news-fix-test-release.md) |
| CSP, пакетный выпуск и производительность | [Выпуск #564](research/2026-11-07-csp-manifest-and-changed-batch.md), [исходный замер реального пакета](plans/2026-11-07-news-publication-performance.md), [проверки оптимизации #562](research/2026-11-07-news-performance-implementation.md) |
| Иконки шапки | [Внешняя адресная проверка 7 ноября](research/2026-11-07-issues-352-493-435-reconciliation.md) |
| Публикационные архивы | [Внедрение и restore-проверки](research/2026-10-29-publication-retention.md), [runbook](runbooks/publication-retention.md) |
| Инцидент journal | [Очистка 30 октября и невосстановленная утрата](research/2026-10-30-vps-cleanup.md) |

Полный индекс — [research/README.md](research/README.md). При расхождении датированных документов текущие технические утверждения сверяются с owning кодом и актуальным issue; статус Figma не переносится автоматически на код, публикацию или владельческую приёмку сайта.

## OFFICIAL_SITE — 13 ноября2026

Реализованы модель OFFICIAL_SITE, рабочая инициализация0071/0072, guarded CMS-редактор, optional global route, единый runtime/preview, семь immutable изображений и полный GLOBAL FLOW2. Страница активирована в защищённом test-контуре; CI/deployment/CODE/CMS успешны. Четыре ширины и все мобильные области прокрутки проверены во встроенном браузере. Внешняя визуальная проверка CMS ограничена его Basic Auth; редактор/API и preview проверены локально, рабочее содержимое и публикация сверены через HTTP. Принятый Screens и «Плюсы и минусы» сохранены. Неподтверждённые коммерческие сведения разрешены владельцем только для защищённого test; публичная актуализация отдельно. [Результат и ограничения](research/2026-11-13-official-site-code-and-test.md).

Согласованные владельцем правки OFFICIAL_SITE (Hero2, тексты/alt, корпоративный телефон, внешние интервалы24px) выпущены в защищённый test: код35446c5, CI1107pass, CODE и CMS32/32/rebuild35 SUCCEEDED. Четыре фактические ширины и18native scrolling cases проверены в Codex IAB; каталог и защищённые области сохранены. [Область и проверки](research/2026-11-13-official-site-owner-fixes.md).


### Сквозной футер: выпуск 13 ноября 2026 года

На момент выпуска в public/preview использовался один BLK-0016 с тремя группами и 13 пунктами при полном inventory, включая ACCOUNT, NEWS, OFFICIAL_SITE и COVERAGE. Page-specific профиль OFFICIAL_SITE удалён, ссылки отсутствующих страниц отфильтрованы по snapshot routes. Figma: исходные три варианта обновлены, 34 активных Screens экземпляра сохранили связи и остальные блоки. Контакты/CTA/legal сохранены. Внешний CODE99404968 подтверждён SUCCEEDED, exact-SHA CI зелёный;9страниц прошли36проверок четырёх ширин и12реальных переходов в Codex IAB. CMS32/32 и каталог сохранены, normalised asset scope comparison подтвердил неизменность header/main. [Протокол](research/2026-11-13-shared-footer.md). Это техническая приёмка защищённого test, не решение о публичном запуске.

13 ноября2026 завершён технический Figma QA #584: FAQ-привязки source/Screens исправлены без изменения дизайна, четыре PNG совпали попиксельно,8сценариев открытия/закрытия в четырёх Screens player прошли. Код и CMS не менялись. [Протокол](research/2026-11-13-official-site-faq-bindings.md).

## Проверка скорости, роутеры и Movix

- `/proverit-skorost-interneta` использует OpenSpeedTest и отдельные CMS, SEO и предпросмотр. Миграции `0073` и `0074` создают рабочую запись. На тестовом выпуске 14 ноября агент зафиксировал TLS-сбой из своей сети. Владелец подтвердил работу виджета и закрыл инцидент. 7 декабря владелец подтвердил работу виджета на опубликованной странице и принял результат. [Приёмка #601](https://github.com/Celtoman/astro-telekom/issues/601#issuecomment-7480220527) · [Решение по #605](https://github.com/Celtoman/astro-telekom/issues/605#issuecomment-6881263760).
- `/wifi-router` показывает три модели. Тексты и SEO доступны в CMS, цены и характеристики берутся из справочника V1. Кнопки открывают FLOW 1 с названием модели в интерфейсе и общим контрактом обратного звонка. [Контракт](plans/2026-11-23-router-implementation-plan.md).
- `/movix` показывает три приставки. Тексты, FAQ, SEO, цены и условия редактируются в CMS. Заявка поступает на ручную обработку с моделью для оператора. В коде `408a2021` восстановлены отдельные изображения и интервал 24 px между секциями Movix и роутеров. [Контракт Movix](plans/2026-12-04-movix-implementation-plan.md), [изменения кода и ресурсов](https://github.com/Celtoman/astro-telekom/commit/408a2021).

## FAQ и уведомление cookie

Общая страница `/faq` и уведомление OVL-0008 выпущены в защищённом тестовом контуре 19 ноября 2026 года. Выборочная публикация активировала демонаполнение. На стенде проверили HTML и Schema из одного источника, навигацию и скрытие уведомления. Редактор FAQ управляет группами, порядком и форматированными ответами. Уведомление редактируется в «Переменные → Значения сайта». Браузер запоминает закрытие на 30 дней. Обе настройки можно публиковать вместе или по отдельности. [Приёмка #623](https://github.com/Celtoman/astro-telekom/issues/623).
