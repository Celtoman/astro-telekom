# Технологическая база

В дереве 94 каталога миграций. Локальная миграция `0095_lead_groups_and_review` добавляет необязательные поля групп повторных обращений и ограничение уникальности активного варианта. Она также сохраняет состояние канала, версию проверки и уникальный ключ команды оператора. Применение на рабочей базе не выполнялось. Локальная миграция `0094_lead_intake_context` добавляет необязательные поля заявок, проверок и истории решений без изменения существующих строк. Миграция `0093_robots_settings` создаёт хранилище редактора robots.txt без начальных записей. `0091_tariff_public_sku` назначает уникальные артикулы в том числе архивным тарифам. `0092_tariff_h1_support_faq` добавляет H1 тарифов и обновляет штатные шаблоны, сохраняя ручные правки. Применить миграции до запуска нового API. Для перехода на новые артикулы, H1 и FAQ нужна отдельная публикация CMS с просмотром состава изменений. Миграция `0090_lead_journal` добавляет ручной разбор дублей и индекс по дате поступления. Для выпуска применить миграции до запуска обновлённых API и worker, затем обновить админку. Миграция `0089_lead_delivery_retry_intent` сохраняет разрешение на повторную доставку заявки и срок следующей попытки. У ранее созданных заявок эти поля остаются пустыми. Миграция `0086_metrika_revisions` добавляет версии настроек Метрики. Миграция `0087_media_library_metadata` добавляет данные для поиска изображений. Миграция `0088_media_library_card` добавляет сведения о файле, ревизию карточки и подтверждение публичной ссылки. Миграция `0085_release_one_routes` меняет рабочий каталог. Миграция переносит URL политики cookie и переводит карту покрытия в черновик. HTML обновляется при CMS-публикации, а CODE сохраняет маршруты обслуживаемого снимка. [Проверка двух снимков](https://github.com/Celtoman/astro-telekom/issues/348).

На 17 ноября 2026 в коде 76 каталогов миграций, последняя — `0076_support_page`. Миграция 0075 добавляет enum CITY_SUPPORT, а 0076 инициализирует рабочие данные. В защищённом тестовом контуре отдельная CMS-публикация ревизии 34 добавила 207 URL. Последующая CODE-пересборка сохранила состав и digest этого снимка. [Протокол выпуска](research/2026-11-17-support-implementation.md).

В репозитории на 7 ноября 2026 года 70 каталогов миграций, последний — `0070_editorial_redirect_approval`. Число каталогов не доказывает применение всех миграций на конкретной внешней БД. Датированные проверки 0068–0070, публикации новостей и последующего CSP/CHANGED-выпуска описаны в [первом протоколе новостей](research/2026-11-07-news-external-release.md), [последующей приёмке](research/2026-11-07-news-fix-test-release.md) и [протоколе #564](research/2026-11-07-csp-manifest-and-changed-batch.md). Исторические revisions и deployments не являются постоянным состоянием контура.

Версии сверяются по manifest-файлам, lockfile, Dockerfile и Compose. Доказательства внешних выпусков собраны в [исследованиях](research/README.md), текущие возможности и ограничения — в [сводке](current-state.md).

## Зафиксированные версии

| Технология | Версия в проекте | Использование |
| --- | --- | --- |
| Node.js | 22.23.5 в Dockerfiles и локальной проверке | API, worker, Astro build, Prisma CLI. |
| pnpm | 11.29.0 | package manager, указан в root `packageManager`. |
| TypeScript | 6.0.3 | API и web; API не повышается до TypeScript 7, пока Nest CLI требует Compiler API. |
| Astro | 7.4.7 | Static web и admin. |
| React | 19.2.8 | Интерактивные страницы admin как React-roots внутри Astro. |
| Tailwind CSS | 4.3.3 | Стили shadcn/ui в admin. |
| Vite | 8 через Astro | Сборка Astro-приложений. |
| NestJS | 12.1.2 (manifest `^12.0.3`, resolved lockfile) | HTTP API. |
| Fastify | 5.12.8 через adapter NestJS 12 и корневой `overrides` в `pnpm-workspace.yaml` | HTTP transport API, body limit 35 MB. |
| @fastify/rate-limit | 11.2.0 | Redis-backed IP rate limiting login, public writes и остальных routes. |
| class-validator / class-transformer | 0.15.1 / 0.5.1 | Runtime DTO validation и transform в NestJS. |
| PostgreSQL | 18.7-alpine | Основное persistent store. |
| Prisma | 7.10.0 | Схема, миграции и `@prisma/adapter-pg`. |
| pg | 8.23.0 (manifest и resolved lockfile) | Pool для Prisma PostgreSQL driver adapter. |
| Redis | 8.10.3-alpine | Backend очередей. |
| BullMQ | 6.3.4 | Очереди доставки лидов и пересборки сайта; import listener пока без producer. |
| ioredis | 6.0.0 | Redis connections для API и worker. |
| read-excel-file | 9.3.4 | Безопасный разбор первого листа XLSX в API; лимиты 25 МБ, 10 000 строк и 256 столбцов. |
| Tabler Icons Webfont | 3.46.0 | Пиктограммы admin. |
| Caddy | 2.11.9-alpine | Reverse proxy и static file server. Образ закреплён по digest в Dockerfile витрины и админки. |

Диапазоны с `^` в manifests разрешаются lockfile при локальной установке. Production Dockerfiles применяют `pnpm install --frozen-lockfile --trust-lockfile` через единый bounded retry wrapper вместе с root `.dockerignore`, исключающим `node_modules`, `.git` и build-артефакты из build context. `--trust-lockfile` ограничен Docker-сборкой из прошедшего CI `master`: обычный CI/local install сохраняет полную supply-chain проверку, а production не повторяет сетевой проход по каждой lockfile-записи в каждом target. Root/workspace manifests, lockfile и retry-script копируются до install отдельным кешируемым слоем, все install stages разделяют BuildKit cache mount `pnpm-store`, а исходники копируются после: изменение исходника, Caddy или документации не переустанавливает зависимости; transient failure повторяет install в уже заполненном store; изменение любого manifest/lockfile корректно инвалидирует слой. API build/runtime, web, admin и worker фильтруют install по нужным workspace, migration target переиспользует API build dependencies; worker копирует только собственный source tree.

## Принципы использования стека

Контейнер витрины с контроллером статических публикаций использует Node.js 22.23.5. Runtime-образы API, worker, витрины и админки и образ миграций требуют системный zlib не ниже `1.4-r0`. В Node-образах этих ролей удаляется глобальный npm; контроллер публикации сохраняет Corepack и pnpm.

### Astro

Оба Astro-приложения имеют `output: 'static'`. Public web использует проверенный `PUBLIC_SITE_URL` как `site`, `PUBLIC_SITE_SLUG` — для выбора сайта, server-only `SITE_DATA_API_URL` — для чтения build-time каталога и нормализованный `PUBLIC_API_URL` — для browser-форм; если отдельный build-time URL не задан, сохраняется совместимый fallback на публичный. Production принимает только чистый HTTPS site origin и внешний HTTPS browser API с path `/api/v1`; loopback разрешён лишь при явном `ALLOW_DEMO_DATA=true`.

Точный набор HTML задаёт inventory конкретного immutable snapshot. Он связывает корень, общие и городские страницы с опубликованными тарифами. Исторический снимок с прежним URL политики cookie включает карту покрытия. Новый снимок содержит политику cookie по адресу /politika-obrabotki-faylov-cookie и исключает карту покрытия. Редакционная projection добавляет список новостей, статьи, категории и существующие страницы пагинации. Исторические `N + T + 6` и `2N + T + 6` описывают прежние варианты состава, а не универсальное число всех нынешних маршрутов. Другие service detail не получают URL автоматически. Источники — [route policy](../apps/api/src/public-route-policy.ts), [news projection](../apps/api/src/news-projection.ts) и [current-state.md](current-state.md).

Title, description и canonical выводятся в исходный HTML. Базовые страницы используют JSON-LD `WebPage`; новости дополнительно используют `CollectionPage`, `ItemList`, `BreadcrumbList` и `Article`/`NewsArticle` по типу материала ([renderer](../apps/web/src/lib/news-seo.ts)). Служебная 404 получает `noindex` без canonical. JavaScript обслуживает точечную интерактивность публичных страниц.

Static mode означает, что контентные API-данные, authoritative `routes`, sitemap exclusions и redirect source paths читаются при `astro build`. Web повторно сверяет точный inventory, формирует sitemap index и отдельные карты pages/cities/tariffs и допускает redirect только к тому же набору URL. Контент становится HTML, а redirects — валидируемым `redirects.caddy`, который container image переносит из публичного `/srv` в `/etc/caddy`; совпавший runtime-запрос обращается к API только для живой проверки правила, учета перехода и HTTP 301. Затем обязательный Node verifier проверяет индекс и дочерние sitemap, каждый заявленный URL, raw metadata/H1 всех публичных HTML, robots, loopback-утечки, production origin и 404. Для прототипа допустим fallback только при явном demo-флаге; production-сборка требует обязательные общие страницы конкретной версии снимка. Новый набор требует четыре страницы. Исторический набор добавляет карту покрытия и использует прежний slug политики cookie.

### NestJS и Fastify

API имеет глобальный prefix `/api/v1`, включенный CORS из `CORS_ORIGINS` или `PUBLIC_SITE_URL`, Fastify body limit 35 MB для импорта, глобальный строгий `ValidationPipe` и `@fastify/rate-limit`. Class-based DTO сейчас покрывают наиболее атакуемые login/public write endpoints; admin CRUD с interface-body продолжает собственную ручную валидацию и должен мигрировать отдельно. При `REDIS_URL` лимиты разделяются между экземплярами API через Redis и fail closed при ошибке backend; без Redis локальная разработка использует in-memory store. Production Compose включает доверие proxy headers только для API за Caddy. Глобальные телефоны подключения и техподдержки хранятся в `Site`, изменяются через revision-aware admin API и обязательны для публикации сайта.

### Prisma и PostgreSQL

Datasource URL описан в `prisma.config.ts`, клиент генерируется только в `apps/api/generated`. `PrismaService` использует `PrismaPg` поверх `pg.Pool`. Seed также принадлежит API (`apps/api/src/seed.ts`), а database package сохраняет совместимую команду-делегат. Seed соответствует текущей schema; свежий PostgreSQL 18 rehearsal подтверждает атомарный bootstrap, publication preflight и точную идемпотентность (#240). Локальная seed-команда сначала выполняет штатную API-сборку, затем загружает корневой `.env` через Node `--env-file` и запускает CommonJS `apps/api/dist/seed.js`; production runtime выполняет тот же собранный entrypoint с окружением Compose. Поколения проекций опубликованного каталога добавлены в `0080_serving_catalog_projection`, общие страницы роутеров и Movix — в `0081`–`0084`. Миграция `0077_faq_seo_kind` добавляет тип SEO-шаблона FAQ. Миграция `0078_global_faq` разрешает одну общую запись FAQ на сайт и сохраняет городские записи. Полная цепочка хранится в [`prisma/migrations`](../prisma/migrations).

<details>
<summary>Исторические проверки миграций до 6 октября 2026 года</summary>

На этапе 6 октября дерево доходило до `0058_home_composition_tariff_collection`; применение предыдущего SEO head `0048` подтверждено через live admin API, а `0049` подтверждена успешным one-shot `migrate` в deployment `k1osuggjvvr9qpx8cyv68lnk`; `0050` проверена на изолированном PostgreSQL 18 и развернута через успешный one-shot `migrate` в Coolify deployment `tuszecyovtkywimzjebxajwo` exact-SHA `71fac3e5cee30906bc4e1171d7244cc6feb4d657`. `0021`–`0026` вводят site-global scope и каркас Release 1, `0027`–`0031` — рабочие ревизии, неизменяемые publication snapshots, before/after audit, безопасный import undo, корзину блоков и расписание публикаций. `0032`–`0036` нормализуют HOME, sitemap exclusions, Site и City, `0037`–`0041` закрепляют business identity тарифа, lifecycle, revision repair, согласие и комплектацию лида, `0042`–`0044` добавляют delivery uncertainty, причину и комментарий, `0045` — nullable phone evidence и статусы фонового решения, `0046` — историю решений и номер активной попытки, `0047` — типизированные SEO-шаблоны с аддитивным backfill, `0048` — nullable OG-поля, `0049` — маркеры неопределенного исхода API-доставки, `0050` — отчёт preflight-публикации, `0051` — nullable снимок атрибуции заявки, `0052`/`0053` — типизированный PageTemplate и fail-closed перенос городских HOME к одному шаблону, `0054` — fail-closed удаление пустых legacy SEO JSON-полей (test-deployment `an9luoln52zeadmoymlwrrle` завершился exact-SHA `9709c6f0c40f5099ca0c05f15774b942c2e0c526`; API после обязательного one-shot `migrate` здоров, прямой SQL-аудит отдельно не проводился), `0055` — действие аудита `PURGE` и FK `Lead.tariffId ON DELETE RESTRICT` для проверенной очистки архивных тарифов (локальный PostgreSQL 18 rehearsal и test-deployment `yyvf3pqlvc1hgfpows9fqs9t` exact-SHA `3611b5f56c280a06056dbd8d5df9eb016bcd6522`; прямой SQL-аудит миграции не проводился). `0056` добавляет редактируемый контент первых экранов, а `0057` удаляет расписание публикаций с сохранением истории; все 58 миграций применены в изолированном PostgreSQL 18 rehearsal, на внешнем exact SHA `d440ec4` one-shot migrate успешно завершился до здорового API, удалённые schedule routes вернули 404; прямой SQL-аудит migrations не проводился. См. [приёмку 6 октября](research/2026-10-06-manual-publication-rollout.md). На live Site уже существовала совместимая publication ревизии 5, поэтому `0039` отработала как no-op без нового audit event; #202 закрыта после CI, rollout и live smoke.

</details>

### Redis и BullMQ

API создает `lead-decisions`, `lead-deliveries` и `site-rebuilds` при наличии `REDIS_URL`. Worker владеет очередью `maintenance`: постоянный минутный scheduler восстанавливает незавершённые решения по заявкам через worker-only API; при валидном `PII_RETENTION_DAYS` второй scheduler ежедневно ставит bounded PII purge. Без Redis lead decision/delivery используют process-local fallback, rebuild остаётся в PostgreSQL как `PENDING`. Production требует Redis и отдельный worker. Публикации запускаются только вручную; legacy scheduler удаляется worker при обновлении.

В Coolify API/worker закреплены на `REBUILD_PROVIDER=static` и private controller: CMS строит immutable snapshot и активирует Caddy без redeploy. CODE автоматически проверяет exact finished deployment и сохраняет serving snapshot; progress и recovery описаны в [publication.md](publication.md). Альтернативный rebuild provider выбирается через `REBUILD_PROVIDER`. Режим `webhook` сохраняет прежний синхронный контракт; `coolify` использует HTTPS API token/resource UUID, сохраняет полученный deployment UUID в PostgreSQL и выполняет bounded polling статусов. Повтор BullMQ продолжает уже сохраненный `queued`/`in_progress` deployment, а не запускает второй. Live Coolify API подтвержден polling rehearsal до `finished`; issue [#57](https://github.com/Celtoman/astro-telekom/issues/57) закрыта.

### Docker и Caddy

`docker-compose.yml` поднимает только PostgreSQL и Redis для разработки. Прямой `docker-compose.prod.yml` описывает PostgreSQL, Redis, one-shot Prisma migrate, API, worker, web, admin и внешний Caddy. Целевой `docker-compose.coolify.yml` отдает edge routing/TLS Coolify, не публикует host ports и оставляет API внутри stack network; web/admin Caddy проксируют same-origin `/api/*`. Coolify runtime-цепочка `migrate → api → bootstrap-seed → web` запускает постоянный Node controller/builder и Caddy на прежнем publication volume, а Basic Auth middleware навешивается на оба публичных сервиса. One-shot services явно исключены из Coolify health-оценки; API проверяет DB/Redis readiness, worker — Redis PING, web/admin — локальный Caddy. API/seed разделяют filtered production runtime image, оба migration service используют отдельный target `migration` с Prisma CLI `apps/api/node_modules/prisma/build/index.js`; publication runtime и worker устанавливают workspace-зависимости. Direct migration packaging (#236) проверен через resolved Compose на отдельной PostgreSQL 18: все миграции применяются, повтор не меняет историю. Команда проверки — `node scripts/rehearse-direct-migration.mjs`; она не разворачивает полный direct web stack. Все Compose-файлы монтируют PostgreSQL 18 volume в `/var/lib/postgresql` — корневой layout, обязательный для major-specific data directory PG18.

Обе контейнерные схемы конфигурационно валидны через `docker compose ... config --no-interpolate`; Caddy-конфигурации проходят `caddy validate`. Coolify-вариант локально покрыт тестом порядка, health policy, workspace-filtered images, shared API/seed image, same-origin API, runtime-only API token и отсутствия открытого Basic Auth credential. На Coolify v4.3.18 подтверждены DNS/TLS, volumes, migrations, one-shot lifecycle, `running:healthy` без рестартов и парольная граница web/admin; это test deployment, не production certification.

## Неподключенные или ограниченные возможности

| Возможность | Текущее решение |
| --- | --- |
| Astro SSR, route caching, CDN adapter | Не используются. |
| React UI layer | Интерактивные admin-редакторы и каталоги используют React-roots: в том числе CMS, новости, переменные, тарифы, города, заявки и redirects. Public web остаётся Astro pages с точечной клиентской интерактивностью. |
| Schema.org | Общие Product/FAQ/Organization-графы не реализованы. Базовый `WebPage` и новостные `CollectionPage`, `ItemList`, `BreadcrumbList`, `Article`/`NewsArticle` реализованы; это не подтверждает завершение всей целевой спецификации. |
| Queue для import | Worker слушает `tariff-imports`, но API не публикует jobs: validate/apply выполняются напрямую. |
| Monitoring, tracing, error tracker | Не подключены. |
| CI/CD | `.github/workflows/ci.yml` запускает `pnpm check` на push и pull request в `master`; JavaScript actions используют Node 24 majors (`actions/checkout@v7`, `actions/setup-node@v7`, `pnpm/action-setup@v6`). Отдельный workflow собирает готовые образы точного SHA и публикует в приватном GHCR. Coolify запускается вручную на закреплённом SHA Compose. `.github/workflows/release.yml` создаёт GitHub Release после push тега `v*`. [Инструкция выпуска](runbooks/ghcr-release.md), [CODE/CMS](publication.md). |

Переходить на другие major-версии или включать экспериментальные возможности Astro/Nest/Prisma можно только с отдельной проверкой compatibility, migration plan и rollback.

## Исторический этап первых экранов: миграция 0056, 6 октября 2026

`0056_first_screen_content` добавляет общий HOME с `home.hero` и дополняет существующий CITY_HOME утверждёнными полями. Она сохраняет городской заголовок и описание, остальные блоки, прежние опубликованные снимки; повышает рабочую ревизию сайта один раз и записывает before/after аудит каждого шаблона. Неизвестная композиция HOME или отсутствие единственного городского Hero останавливает транзакцию. Повторное выполнение сохраняет последующие редакционные изменения. Проверка `node scripts/rehearse-first-screen-content.mjs` использует изолированный PostgreSQL 18; результат внешнего применения фиксируется отдельно в #193. После штатного one-shot migrate нужны read-only проверки двух редакторов, их ревизий и preview. Публикация рабочего контента выполняется отдельно.

## Security dependency baseline

4 декабря 2026 года в рамках [#603](https://github.com/Celtoman/astro-telekom/issues/603) обновлены образы Node и Compose, менеджер пакетов и зависимости. Fastify, обе ветки fast-uri, ip-address, cross-spawn, effect и terser остаются в своих основных версиях. Исключения для tar 8 ограничены цепочками cacache и node-gyp. Проверка lockfile на уровне high пройдена. Три записи moderate относятся к glob/minimatch в сборке иконок админки и Nest CLI. Эти цепочки проверяются отдельно от runtime-образов.

PostgreSQL 18.7 сохраняет layout тома. Перед обновлением с более ранней версии нужно проверить применимость [рекомендаций PostgreSQL 18.7](https://www.postgresql.org/docs/18/release-18-7.html) к индексам и используемому режиму резервирования. Для Redis 8.10.3 повторно сверяется состав пакетов официального образа.

На 6 октября после #258 `pnpm audit --json` возвращает ноль advisory entries (раньше 31: 15 high, 15 moderate, 1 low). NestJS/Fastify обновлены в существующих major; lodash, fast-uri, ip-address, brace-expansion, devalue, http-cache-semantics, smol-toml и source-map-js закреплены overrides с ограничением диапазона. Prisma остаётся 7.10.0; mysql2 обновлён только в CLI-графе, deepmerge-ts 8.0.0 — только под `@prisma/config`. Его совместимость с plain-object Prisma config и реальными migrate/generate проверяется отдельно. Регрессии проверяют absolute request target у Nest middleware и циклический граф deepmerge. Собственная классификация rate-limit для absolute target исправлена в закрытой [#259](https://github.com/Celtoman/astro-telekom/issues/259): `f70cc164`, [зелёный exact CI37471585298](https://github.com/Celtoman/astro-telekom/actions/runs/37471585298), raw TCP/TLS проверки в [приёмке 6 октября](research/2026-10-06-admin-navigation-and-rate-limits.md). Это датированное доказательство; audit 6 октября не гарантирует отсутствие новых advisory в будущем. Новые advisory проверяются при каждом изменении зависимостей.

Исторический срез 4 ноября 2026: в дереве 65 миграций до `0065_tvbox_availability`. Миграция 0062 готовит рабочую CITY_HOME из десяти блоков и общий источник фактов/графиков/футера, сохраняя Hero, каталог и immutable publications. Предыдущая 0061 ввела независимую полную HOME; её внешняя приёмка датирована 16 октября в current-state.md. Применение 0062 и публикация нового снимка 24 во внешнем test-контуре подтверждены [приёмкой 28 октября](research/2026-10-28-city-home-live-acceptance.md).


## CITY_HOME 3: миграция 0062 и внешний выпуск

Миграция `0062_city_home_composition` обновляет рабочий CITY_HOME до десяти фиксированных блоков. Сохраняет ID/контент Hero и каталога, скрытые исторические блоки, чужие providers и immutable SitePublication; добавляет централизованные графики/факты/футер, перенося четыре владельческих факта HOME. Рабочая ревизия повышается один раз. Изолированный PostgreSQL rehearsal проверяет повтор, атомарный rollback и optimistic concurrency. Live seed не запускается. Миграция применена в защищённом test-контуре; CMS snapshot24 успешно активирован, рабочая/публичная ревизии24/24. Полное сравнение подтвердило сохранность 207 городов, 3805 тарифов, Hero/каталога и четырёх общих фактов. Код a9569b55 прошёл exact-SHA CI/deployment, CODE и live-проверки. [Доказательства и предел проверки](research/2026-10-28-city-home-live-acceptance.md).

Новая публикация CITY_HOME 3 блокируется при отсутствии опубликованного тарифа у любого опубликованного города. Исторические v2 snapshots сохраняют совместимость кода; само обновление CITY_HOME сохраняло inventory N + T + 6. Новая ADDRESS-публикация расширяет его до 2N + T + 6. [Полный контракт](plans/2026-10-28-city-home-contract.md).

## ADDRESS 1.0.0 — 4 ноября 2026

65 миграций до `0065_tvbox_availability`; отдельная0063 вводит CITY_ADDRESS_CHECK в PageTemplateKind/SeoTemplateKind. Новый ADDRESS snapshot добавляет по одному URL для каждого опубликованного города, всего `2N + T + 6`. Исторический inventory `N + T + 6` поддерживается для CODE rebuild прежних снимков без ADDRESS. Явный `[city]/proverka-podklyucheniya-k-domru-po-adresu.astro` строится только из inventory; `[city]/[slug]` продолжает обслуживать тарифы. Тот же inventory покрывают SEO, sitemap и redirects. Новых runtime-зависимостей нет.

## OFFICIAL_SITE — 13 ноября2026

В коде 72 каталога миграций, последний — `0072_official_site_page`; предшествующий `0071_official_site_kind` вводит enum. Общая страница `/official-site-domru` добавляется только при наличии опубликованной валидной OFFICIAL_SITE в snapshot. Старые serving snapshots не меняются и не получают этот маршрут при CODE rebuild. Это число каталогов в репозитории; применение во внешнем test-контуре подтверждается отдельно. Новых runtime-зависимостей нет.
