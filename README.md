# Платформа партнёрских сайтов провайдеров

[Проверка админки от 17 декабря](docs/research/2026-12-17-domru-package-3.md) описывает журнал, интеграции и отдельную сверку с макетом V2. Самостоятельный раздел «Аналитика» запланирован после запуска.

[Проверка витрины и форм от 17 декабря](docs/research/2026-12-17-domru-package-2.md) охватывает общий адресный поиск, семь типов обращения и встроенную помощь.

Для локальной приёмки доступны семь проверок пути заявки с имитатором и 24 сценария карточек. См. [покрытие](docs/TEST_COVERAGE.md) и [изолированный запуск бота](services/telegram-bot/README.md). Приём имитатором отображается отдельно от результата Тарифника.

**Заявки Дом.ру, 17 декабря.** Миграции 0094–0097 добавляют приём с подтверждением дома, группы, номер DR и архив итогов. Для ежедневной очистки API и worker требуют `PII_RETENTION_DAYS=366`. Ручная сверка в журнале обходится без внешнего ID. Код проверок, группировки повторов и решений оператора [развёрнут на защищённом стенде](docs/research/2026-12-17-domru-acceptance.md). В исходном Compose три флага v2 включены вместе. [Проверка передачи](docs/research/2026-12-17-domru-package-1.md) подтвердила приём семи типов API Тарифника в кампании test из отдельной базы. В [выпуске a5e91142](docs/research/2026-12-17-domru-protected-deploy.md) передача включена в кампании test на защищённом домене. Миграции 0098 и 0099 добавляют мониторинг и привязку карточек. В админке открыт раздел `/integrations`. [Telegram](services/telegram-bot/README.md) [запущен в Coolify](docs/research/2026-12-17-domru-telegram-deploy.md) отдельным шестым образом. Личный чат подтверждён. В CI его тесты выполняются без сети. Мониторинг интеграций включён. [Автоматические карточки Telegram](docs/research/2026-12-17-domru-telegram-auto.md) включены на вкладке «Доступ» для новых заявок. [Правила доставки и восстановления](services/telegram-bot/README.md) описывают отложенные карточки, технические письма и историю сбоев. Проверка адреса учитывает расхождение часов устройства и сервера. [105 решений по интерфейсу и хранению](docs/plans/2026-12-16-domru-telegram-ux.md) и [108 серверных решений](docs/plans/2026-12-16-domru-server-decisions.md) задают требования. [Итоговая проверка 320 решений](docs/research/2026-12-16-domru-server-review.md) показывает расхождения с кодом и порядок будущей приёмки. См. [состояние](docs/current-state.md#обратные-звонки-до-запуска) и [контракт](docs/api-contracts.md#приём-с-подтверждённым-домом).

Монорепозиторий партнёрского сайта Дом.ру: статическая витрина, API, административный интерфейс, импорт городов и тарифов, приём и фоновая обработка заявок. В админке раздел **SEO → Robots.txt** позволяет просмотреть файл, сохранить черновик и [опубликовать только правила обхода](docs/publication.md).

Статус — **прототип с защищённым внешним test-контуром**. Решение о готовности к реальному трафику принимает владелец. Проверенная реализация и ограничения описаны в [current-state.md](docs/current-state.md); доказательства конкретных выпусков — в [индексе исследований](docs/research/README.md).

[План подготовки витрины](docs/plans/2026-12-13-domru-prelaunch-implementation.md) описывает проверки ссылок, заголовков и JSON-LD при сборке, изменения шаблона поддержки и навигации. Параметры сайта и организаций для разметки находятся в `/settings`, заголовки тарифов — в шаблонах SEO.

Администратор работает с заявками в разделе `/leads`. Сводка за период, причины блокировки, разбор дублей и выгрузка XLSX описаны в [правилах журнала](docs/plans/2026-12-09-admin-leads-transfer.md).

## Состав репозитория

| Каталог | Назначение |
| --- | --- |
| `apps/web` | Статическая витрина Astro из опубликованного снимка и его точного состава маршрутов |
| `apps/admin` | Статические входные страницы Astro, клиентские переходы между рабочими разделами в React, Tailwind/shadcn/React Aria. Каталоги, редакторы, заявки, медиабиблиотека, настройки Метрики, preview и управление публикацией |
| `apps/api` | NestJS + Fastify; данные, контракты, авторизация, импорты, заявки и публикации |
| `services/worker` | BullMQ: обработка заявок, доставка, оповещения, пересборки и обслуживание |
| `prisma`, `packages/database` | Единственные схема/миграции Prisma и команды работы с ними; клиент генерируется в `apps/api/generated` |
| `data/imports`, `deploy`, `tests`, `docs` | Источники импорта, инфраструктура, проверки и документация |

Админка открывает «Публикацию сайта» со сводкой ревизий и текущего состояния. Отчёт по каталогу запускается действием «Проверить изменения». [Контракт и предохранители](docs/publication.md#экран-публикации-и-запуск-проверки).

Работа с PostgreSQL сосредоточена в API. Web, admin и worker используют HTTP API. Контент становится видимым после ручной публикации; выпуск кода и публикация данных — разные операции. Подробности — в [архитектуре](docs/architecture.md) и [контракте публикации](docs/publication.md). Порядок архивирования, восстановления и хранения описан в [регламенте хранения публикаций](docs/runbooks/publication-retention.md).

## Локальный запуск

Проверяемый runtime — Node.js **22.23.5**, менеджер пакетов — pnpm **11.29.0**. Нужны Docker с Compose и доступный в `PATH` pnpm. Версии закреплены в manifests, Dockerfile и CI; пояснения — в [технологической базе](docs/technology-baseline.md).

Из корня репозитория создайте локальную конфигурацию, если её ещё нет:

```powershell
Copy-Item .env.example .env
```

Заполните `ADMIN_EMAIL` и `ADMIN_PASSWORD`, замените шаблонные `ADMIN_API_TOKEN` и `SUBSCRIBER_COOKIE_SECRET`. Проверьте `DATABASE_URL`, `REDIS_URL` и локальные origins. Настройки внешних интеграций описаны в [deployment.md](docs/deployment.md); запуск интерфейса сам по себе не подтверждает их доступность.

API, worker и импорт CLI читают переменные процесса. Для PowerShell загрузите корневой `.env` **в каждом терминале**, из которого запускаете команды проекта:

```powershell
$projectEnv = node -e "console.log(JSON.stringify(require('node:util').parseEnv(require('node:fs').readFileSync('.env','utf8'))))" | ConvertFrom-Json
$projectEnv.PSObject.Properties | ForEach-Object {
  [Environment]::SetEnvironmentVariable($_.Name, [string]$_.Value, 'Process')
}
```

Затем подготовьте локальную инфраструктуру и данные:

```powershell
docker compose up -d postgres redis
pnpm install --frozen-lockfile
pnpm db:generate
pnpm --filter @provider/database migrate:deploy
pnpm --filter @provider/database seed
```

Локальный Compose публикует PostgreSQL и Redis на `127.0.0.1` с портами 5432 и 6379.

Seed требует credentials до записи, создаёт отсутствующие начальные данные и сохраняет существующий контент и пароль администратора. Тарифные примеры остаются без выдуманных цен в DRAFT. Seed не создаёт публикацию или rebuild; действующий внешний контур не следует переинициализировать вместо миграций и штатного импорта.

Запускайте приложения в отдельных терминалах из корня, после загрузки окружения:

| Команда | Адрес или роль |
| --- | --- |
| `pnpm dev:api` | API: `http://localhost:3000/api/v1` |
| `pnpm dev:web` | Витрина: `http://localhost:4321`; script явно включает demo mode |
| `pnpm --filter @provider/admin dev` | Админка: `http://localhost:3001` |
| `pnpm dev:worker` | Фоновые задачи, без отдельного HTTP-порта |

В терминале worker перед запуском задайте полный API prefix; API и worker должны использовать одинаковый `ADMIN_API_TOKEN`:

```powershell
$env:API_URL = 'http://localhost:3000/api/v1'
pnpm dev:worker
```

Полный справочник и тарифы загружаются штатными импортами после запуска API. Источники и правила применения — в [data/imports/README.md](data/imports/README.md). Сохранение импорта меняет рабочую версию, а не уже опубликованный сайт.

## Проверки перед коммитом и push

| Команда | Назначение |
| --- | --- |
| `pnpm check` | Полный gate: lint → Prisma validate → demo build → tests; тот же порядок в CI |
| `pnpm lint` | Общий lint/typecheck; во время работы выбираются профильные workspace-проверки |
| `pnpm db:validate` | Проверка Prisma-схемы |
| `pnpm run build:ci` | Сборка с явным `ALLOW_DEMO_DATA=true` |
| `pnpm test:build` | Пересборка API перед тестами, которые импортируют `apps/api/dist` |
| `git diff --check` | Whitespace-проверка; для документации также проверяются ссылки и фактические утверждения |

Обычный `pnpm build` требует действующего API и корректного production origin. Тихого fallback на demo нет. Точный состав тестов — в [TEST_COVERAGE.md](docs/TEST_COVERAGE.md), выбор проверок и правила commit/push — в [AGENTS.md](AGENTS.md). Исторический зелёный прогон не заменяет проверку изменённого кода.

## Внешний деплой

Коммит и разрешённый push в `master` запускают CI. После зелёного CI выбранного SHA GitHub Actions собирает образы, передаёт их в зашифрованном виде отдельным заданиям публикации и подписывает связь каждого digest в GHCR с собранным SHA. Подписи сверяют перед публикацией закреплённого Compose в `Celtoman/astro-telekom-release`. Обновление Compose и запуск деплоя Coolify выполняются по [runbook GHCR](docs/runbooks/ghcr-release.md).

Выпуск кода проверяется по SHA образов и Compose, состоянию приложения, сохранности томов и обслуживаемого снимка. Публикация правок из CMS запускается отдельно. [Контракт публикации](docs/publication.md).

## Документация

| Нужно узнать | Источник |
| --- | --- |
| Что реализовано и какие ограничения остаются | [Текущее состояние](docs/current-state.md) |
| Границы релиза и порядок работы | [План релизов](docs/release-plan.md) |
| Где ведутся задачи и их статусы | [Task management](docs/task-management.md), [GitHub Issues](https://github.com/Celtoman/astro-telekom/issues) |
| Целевой продукт, решения и URL | [Продуктовый контракт](docs/product-contract.md), [решения](docs/decisions.md), [структура сайта](docs/site-structure.md) |
| Состав страниц и предыстория | [Реестр URL Release 1](docs/site-structure.md#состав-release-1), [срез от 7 ноября](docs/plans/2026-10-16-missing-pages-analysis-plan.md) |
| Модули, HTTP и данные | [Архитектура](docs/architecture.md), [API](docs/api-contracts.md), [модель данных](docs/data-model.md) |
| Окружение и эксплуатация | [Выпуск через GHCR](docs/runbooks/ghcr-release.md), [настройка и процедура Coolify MCP](docs/deployment.md), [публикация](docs/publication.md), [worker](docs/worker.md) |
| Дизайн и Figma | [Admin](docs/admin-design-system.md), [public web](docs/web-design-system.md), [регламент Figma](docs/figma-design-rules.md), [паспорта](docs/block-passports.md) |
| Проверки, находки и исторические доказательства | [Покрытие тестами](docs/TEST_COVERAGE.md), [product findings](docs/product-findings.md), [индекс долга](docs/technical-debt.md), [исследования](docs/research/README.md) |

## Безопасность и данные

Секретные значения и реальные данные заявок не добавляются в Git. `.env.example` содержит шаблон конфигурации, `.env` — локальные значения, внешний контур получает окружение из Coolify. Правила доступа, readiness и подготовки внешнего контура приведены в [deployment.md](docs/deployment.md).

## Версионирование

Единая версия ведётся в корневом `package.json`. `pnpm release:dry-run` показывает предполагаемые изменения; `pnpm release` вручную создаёт version/changelog commit и тег в `master`. Push, выпуск кода и допуск трафика выполняются по правилам [AGENTS.md](AGENTS.md) и [плана релизов](docs/release-plan.md).
