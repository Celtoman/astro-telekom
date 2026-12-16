# Фоновые задачи

Задача `integration-monitor` в очереди `maintenance` раз в пять минут обращается к закрытому API. PostgreSQL хранит время последней пробы и аренду. При `INTEGRATION_MONITOR_ENABLED=false` внешних обращений нет. Повторный запуск планировщика не воспроизводит пропущенные интервалы. Доставка карточек Telegram использует отдельный опрос из сервиса бота. Для активного критического инцидента при включённом флаге технической почты задача обслуживания запрашивает у API письмо с ключом инцидента.

## Локальные заявки Дом.ру v2

Включение описано в [настройках API](deployment.md). Рабочие очереди `lead-decisions` и `lead-deliveries` передают ID и номер проверки или попытки. Вторая версия проверяет в БД принадлежность сайту, версию, основание, срок и аренду задачи. Устаревший сигнал пропускается. Ежеминутное восстановление читает сохранённые задания. Без Redis первичный вызов возможен в процессе API, для восстановления после остановки нужен следующий запуск сверки.

При технической ошибке телефона интервалы между вызовами составляют 5 и 30 минут, для договора 1 и 5 минут. Отдельная команда запускает одну ручную проверку. Потеря подтверждения доставки допускает всего три автоматических попытки с интервалами 5 и 30 минут. Успех отменяет оставшиеся повторы. Утрата ответа может привести к дублю у партнёра. Ручная попытка требует подтверждения риска и интервала 30 минут с прошлого ручного повтора.

Состояние канала хранится в `LeadChannel`. После трёх последовательных технических ошибок или ответа 429 канал ожидает подходящую заявку. Паузы между проверками составляют 1, 5, 10, затем 15 минут с учётом Retry-After. Ошибка ключа или кампании требует изменения настроек. При восстановлении следующие пять отправок разделены минимум пятью секундами, затем двумя. Таймер лишь ускоряет пробуждение. Время следующей попытки и право на неё определяет БД. Очередь старше часа проходит перепроверку дома и договора, свыше суток требуется свежая проверка телефона. Старый путь и его политика повтора описаны ниже.

Coolify Compose закрепляет `REBUILD_PROVIDER=static` с закрытым `STATIC_PUBLICATION_URL`. Он сначала читает immutable receipt по rebuild ID/revision, затем при необходимости вызывает controller `/publish` с exact publication/site identity. Coolify этим provider не вызывается. Неопределённый ответ, недоступный start или SQL acknowledgment переносят ту же job через BullMQ `moveToDelayed`/`DelayedError`, не расходуя bounded failure attempts и не сообщая SQL FAILED; это восстановление уже запрошенной публикации, без планирования новых публикаций. Доказанный отказ сборки/активации использует обычную retry-политику. Coolify Compose закрепляет static для API/worker; прямой prod Compose сохраняет прежний provider. На test-контуре `fbf2fb4` static runtime/CODE и две CMS-публикации без deployment подтверждены ([приёмка](research/2026-10-06-static-publication-live-acceptance.md)).

Worker запускается из `services/worker/src/index.mjs`. Ему нужен доступный Redis: `REDIS_URL` задаёт адрес, при отсутствии переменной используется `redis://localhost:6379`. Через `ioredis` создаётся общее соединение; worker запускает шесть BullMQ consumers и одну maintenance queue с двумя минутными Job Scheduler и отдельным расписанием очистки PII.

В Coolify worker имеет отдельный container healthcheck `services/worker/src/healthcheck.mjs`. Проверка создает короткоживущее Redis-соединение с отключенными бесконечными retry и требует ответ `PONG`; она не выполняет business job и не зависит от очереди, но не позволяет считать worker здоровым при потере Redis.

| Queue | Consumer | Текущий producer | Фактический статус |
| --- | --- | --- | --- |
| `lead-decisions` | POST `/api/v1/internal/lead-decisions/:id` с `ADMIN_API_TOKEN` | `LeadDecisionService` после сохранения sales-заявки | DB-backed маршрут: причина → DaData Phone → проверка абонента → решение → доставка. Минутная сверка возвращает незавершенные решения после сбоя очереди или процесса. |
| `lead-deliveries` | POST `/api/v1/internal/lead-deliveries/:id` с `ADMIN_API_TOKEN` | `LeadDeliveryService` в API | Работает при настроенном Redis и отдельном worker. |
| `lead-notifications` | POST `/api/v1/internal/lead-notifications/:id` с `ADMIN_API_TOKEN` | `LeadNotificationOutboxService` в API | Persistent outbox: три DB-accounted попытки с exponential backoff 30 секунд, periodic recovery и revision/attempt job ID. |
| `tariff-imports` | Legacy route удален | В коде не найден | Listener остался без producer и не используется; админка вызывает versioned validate/apply напрямую. |
| `site-rebuilds` | POST deployment provider, затем `/api/v1/internal/site-rebuilds/:id/result` | `RebuildQueueService` в API | Persistent job в PostgreSQL, три попытки BullMQ с exponential backoff 30 секунд. |
| `maintenance` | POST `/api/v1/internal/pii-retention`, `/api/v1/internal/lead-decisions/reconcile` и `/api/v1/internal/lead-deliveries/reconcile` с `ADMIN_API_TOKEN` | Job Scheduler `pii-retention-daily`, `lead-decision-reconcile-every-minute` и `lead-delivery-reconcile-every-minute` | PII job регистрируется только при валидном `PII_RETENTION_DAYS`; reconciler заявок запускается каждую минуту. |

## Восстановление проверки заявки

Каждую минуту API выбирает до 100 заявок, которые ожидают решения, достигли срока повторной проверки телефона или остались с истёкшим сроком выполнения. Следующая страница начинается после последней пары `createdAt` и `id`. По завершении обхода сверка возвращается к началу.

Если задание проверки отсутствует, API создаёт его с номером попытки из PostgreSQL. Если BullMQ сохранил задание в состоянии `failed` после трёх ошибок обработчика, API возвращает это же задание в очередь. Номер проверки телефона сохраняется. Worker передаёт этот номер в API, включая ручные попытки №4 и далее. Несовпадающий номер и повтор уже принятого задания не запускают дополнительную проверку. Задания, которые уже ожидают или выполняются, продолжают работу. В ответе сверки `queued` равен сумме созданных (`created`) и возвращённых в очередь (`reactivated`) заданий. `existing` показывает, сколько заданий уже были в очереди, а `errors` — сколько записей не удалось сверить.

## Доставка заявок

1. `POST /leads` атомарно сохраняет `Lead` и notification outbox. Sales-заявка получает `DECISION_PENDING`, а не выполняет внешнюю проверку в HTTP-запросе; несбытовые причины (`existing_subscriber_support`, `billing`), ручные причины (`relocation`, `other`), противоречащий комментарий и дубликаты сразу сохраняются без постановки в очередь. Фоновый `LeadDecisionService` сперва проверяет снимок причины/комментария, затем DaData Phone: только `qc=0` и совпадающий нормализованный номер ведут к проверке договора. Финальный иной `qc` блокирует передачу, после технической ошибки автоматические повторы идут через 5 и затем 30 минут. После третьей ошибки оператор может сразу запустить одну новую попытку. Финальный результат по телефону переиспользуется 24 часа; полный ответ DaData не сохраняется. Затем проверка Dom.ru выбирает профиль по фактическим данным DaData адреса. Лишь `contacts: []` с `NOT_FOUND` переводит заявку в delivery `PENDING`; прочее остается без автоматической передачи. Минутный reconciler восстанавливает сохраненные pending/due retry/истекший lease. Delivery worker повторно проверяет телефон, coverage, причину и отрицательный ответ по договору.
2. API ставит задачу в BullMQ с идентификатором `lead-delivery-<leadId>-attempt-<attemptNumber>`. PostgreSQL хранит разрешение на повтор отдельно от очереди. Наличие задачи в Redis само по себе не даёт разрешения на отправку.
3. Worker вызывает внутренний endpoint; тот запускает `LeadDeliveryService.process`. До внешнего запроса API атомарно переводит лид из `PENDING` в `DELIVERY_API_OUTCOME_UNKNOWN` и сохраняет API attempt со статусом `OUTCOME_UNKNOWN`. Если этот маркер не записан, запрос в Tarifnik не отправляется. Повторный job не отправляет заявку при неизвестном исходе.
4. Успехом считаются только `created` или `created_duplicate` с непустым `appeal_id`; тогда в одной транзакции attempt становится `SUCCEEDED`, а лид — `DELIVERED`. Если Tarifnik принял заявку, но эта транзакция упала, оба маркера неизвестного исхода остаются для проверки оператором; failed attempt, автоматический retry и резервное письмо не создаются.
5. Только подтверждённый отказ прямого TCP-соединения до POST допускает автоматический повтор через 5, затем 30 минут. API сохраняет основание, срок, глобальный номер следующей попытки и её номер внутри цикла в той же транзакции, что и результат предыдущей. Только один обработчик может использовать разрешение. Внутренний ключ доставки не передаётся партнёру.
6. Тайм-аут, разрыв при чтении, любой HTTP-ответ без подтверждённого исхода и неполный успешный ответ оставляют заявку на сверке с Tarifnik. Автоматический повтор и резервное письмо в этих случаях заблокированы. Документированный отказ 422 с ошибкой телефона требует исправления данных. Резервный канал допускается после исчерпания попыток с доказанным отказом до подключения.

Один `deliveryKey` связывает локальную историю заявки. При ответе `created_duplicate` партнёр уже сохранил обращение.

Каждая завершенная попытка DaData Phone и выбранный маршрут фиксируются отдельным `LeadDecisionEvent` в той же транзакции, что и текущий статус; проверка абонента добавляет собственное событие без копирования полного ответа интеграции. После трех технических ошибок оператор может запросить одну новую попытку через защищенный `/crm/leads/:id/retry-phone-check`: событие сохраняет автора и предыдущий результат, следующий глобальный номер не сбрасывается. Повторный технический сбой этой ручной попытки снова остается финальным до нового явного действия. Reconciler после сбоя очереди восстанавливает номер ожидаемой попытки, а при истекшем lease — `decisionAttemptNumber` уже выполнявшегося job.

Оператор сверяет API и резервный канал по истории в карточке. Найденное обращение закрывает доставку с внешним ID. Подтверждённое отсутствие разрешает одну следующую попытку. Неустановленный результат сохраняет паузу. Основание и автор записываются в журнал решений. Обновление использует версию открытой карточки. Старые попытки без доказательства безопасного повтора проходят ту же сверку. Для первой отправки без внешней истории доступно отдельное действие восстановления очереди.

Минутная сверка доставки читает созревшие разрешения из PostgreSQL. Если задание потеряно, она возвращает в очередь сохранённые номера попытки и цикла. Если задание уже выполняется или ожидает запуска, его продолжает штатный consumer. Перед внешним POST API ещё раз проверяет основание и атомарно забирает разрешение. Исторический срок в журнале без разрешения на заявке не вызывает отправку.

## Оповещение оператора о новой заявке

1. `POST /leads` в одной транзакции создает `Lead` и связанную `LeadNotification`; outbox не копирует телефон, адрес, email или текст письма.
2. После commit API ставит отдельный job `lead-notification-<notificationId>-revision-<revision>-attempt-<attempt>`. Сбой producer возвращает запись в `PENDING` с безопасным `queue_error`; startup и минутный reconciler повторно ставят незавершенные записи. Счетчик попыток хранится в PostgreSQL и не сбрасывается при потере Redis.
3. Worker вызывает защищенный `/internal/lead-notifications/:id` с 30-секундным timeout. API атомарно переводит запись в `RUNNING`, поэтому второй worker не может одновременно отправить то же оповещение. Свежий `RUNNING` не отбирается при rolling restart; только запись старше двухминутного lease возвращается в очередь.
4. Resend success требует HTTP 2xx и непустой message ID; webhook success требует HTTP 2xx. Внешний запрос ограничен 15 секундами. В outbox сохраняются transport, provider ID, число попыток, безопасный error code и HTTP status, но не response body.
5. Типизированные ошибки сети/чтения ответа и HTTP 408/425/429/5xx повторяются не более трех раз с exponential backoff. Постоянные 4xx, неверный response contract, отсутствие transport и неизвестный implementation exception завершаются `FAILED` без бессмысленных повторов; последний сохраняется только как безопасный `internal_error`.
6. Admin показывает статус в журнале и карточке. `POST /crm/leads/:id/retry-notification` разрешен только для `FAILED`, через compare-and-swap увеличивает revision и ставит новый job, поэтому два параллельных оператора не запускают две отправки.

Доставка имеет at-least-once семантику: если внешний transport принял сообщение, а API завершился до записи `SUCCEEDED`, возможен повтор. Все автоматические попытки одного revision передают Resend/webhook общий idempotency header `lead-notification-<leadId>-revision-<revision>`, чтобы transport подавил дубль; manual retry увеличивает revision и получает новый ключ для нового цикла.

## Удаление просроченных PII

1. Worker проверяет, что `PII_RETENTION_DAYS` — число 366. При отсутствии или ошибке scheduler не создается, а `/admin/readiness` остается `blocked`.
2. Scheduler ежедневно создает `pii-retention` job. Cron можно изменить через `PII_RETENTION_CRON`; timezone фиксирован UTC.
3. Worker вызывает worker-only endpoint и повторяет до 100 batches по `PII_RETENTION_BATCH_SIZE` (default 500, максимум 5000). Непогашенный backlog приводит к retry job, а не к ложному success.
4. API в serializable transaction сверяет календарные показатели, откладывает проблемные данные до предела в 373 дня, архивирует итоги удаляемой партии, отвязывает более свежие duplicates и физически удаляет старые лиды. FK cascade удаляет status history, activity, delivery payloads, notification evidence и access tokens.
5. Истекшие fallback tokens удаляются независимо, а старые `AddressCheck` — только если на них больше не ссылается ни один лид. Ответ содержит только cutoff и счетчики, без удаленных данных.

Hard-delete выбран, чтобы PII не осталось в JSON payloads. Владелец выбрал основной [срок 366 дней](plans/2026-12-16-domru-telegram-ux.md#хранение-заявок-на-сервере) для всех заявок. Владелец подтвердил завершение дополнительной сверки юридического основания обработки и текста согласия в [#144](https://github.com/Celtoman/astro-telekom/issues/144). Решение о допуске реального трафика принимает владелец.

По [С93–97](plans/2026-12-16-domru-server-decisions.md) требуются ночная сверка и проверка итогов до удаления. Если расхождение не устранено, только затронутые заявки сохраняются дополнительно до 7 дней с ежедневной сверкой. После исправления удалить сразу, предельный возраст — 373 дня. Для этого нужно исключить повторную выборку отложенных строк в одном проходе, продолжить очистку остальных и не продвигать подтверждённую границу через пропуск. Это будущая доработка. Действующее расписание само по себе не гарантирует соблюдение предельного возраста.

Снимок атрибуции `Lead.attributionSnapshot` содержит серверные IP/User-Agent и удаляется тем же hard-delete всего Lead; отдельной очереди и копии этих полей в notification outbox нет.

Локальная runtime-проверка подтвердила scheduler metadata `key=pii-retention-daily`, `name=pii-retention`, pattern `0 3 * * *`, timezone UTC в отдельной Redis DB; test DB после проверки очищена.

## Переход к ручной публикации

Публикации запускаются только явным действием администратора. Worker при запуске удаляет legacy scheduler публикаций из Redis до создания consumers. Остаточные maintenance jobs прежней функции завершаются без обращения к API публикации; lead reconciler и PII scheduler продолжают работу. Миграция `0057` отменяет ожидавшие снимки, сохраняет их историю и удаляет поля расписания. Уже переданный в сборку отложенный снимок должен завершиться до применения миграции.

## Поведение без Redis

Если API запущен без `REDIS_URL`, lead decision, delivery и lead notification выполняются в памяти процесса через `queueMicrotask` или `setTimeout`. Это удобно для локального прототипа; restart может потерять in-memory job, но состояние решения и notification остаются в PostgreSQL. При следующем запуске полноценного worker минутный reconciler восстанавливает pending/retry решения. Rebuild без Redis не вызывает deployment напрямую: запись остается в PostgreSQL со статусом `PENDING`. Отсутствие `REDIS_URL` не отключает Redis в worker: используется localhost fallback. Без доступного Redis полноценные consumers не работают, поэтому production требует корректно настроенное соединение и отдельный worker.

## Пересборка статического сайта

1. После ручного сохранения тарифа API в одной serializable-транзакции создает только рабочую ревизию и audit event. Явная ручная публикация отдельно фиксирует неизменяемый `SitePublication` и передаёт его ID в `SiteRebuild`. Ответ CRUD означает, что рабочая версия сохранена, но не что сайт опубликован.
2. Дедупликация идет по `site:<siteId>`. Поскольку текущая публикация выпускает весь static artifact, `affectedPaths` честно равен `["/*"]`; точечная пересборка не вводилась.
3. `requestedPublicationId` может обновиться во время сборки, но `/start` фиксирует его как `processingPublicationId`. Static builder читает только этот exact снимок; legacy `web-publish` использует его processing catalog; следующий job получает более новый requested snapshot. Совместимый rebuild без snapshot по-прежнему явно очищает stale IDs и временно собирает текущий каталог, но текущие content mutators такие jobs не создают.
4. API ставит BullMQ job с тремя попытками и exponential backoff 30 секунд. Worker получает через внутренний `/start` endpoint номер ревизии и payload, затем вызывает private static controller в Coolify либо legacy deployment provider в альтернативном режиме.
5. При `REBUILD_PROVIDER=static` controller строит exact CMS snapshot, атомарно меняет Caddy и сохраняет durable receipt; API отдельно проверяет serving/receipt identity и подтверждает SQL. Неопределённый исход сохраняет ту же job для восстановления. При `REBUILD_PROVIDER=webhook` worker отправляет в `REBUILD_WEBHOOK_URL` поля `rebuildId`, `siteId`, `dedupeKey`, `affectedPaths`, `revision` и idempotency header `<rebuildId>:<revision>`; HTTP 2xx без финального `SUCCEEDED` считается ошибкой. При `REBUILD_PROVIDER=coolify` worker делает авторизованный `POST /api/v1/deploy` по resource UUID, сразу сохраняет полученный `deployment_uuid` через `/provider-progress`, затем ограниченно опрашивает `GET /api/v1/deployments/{uuid}`.
6. В static-режиме проверенный receipt и независимый SQL acknowledgment атомарно помечают rebuild/processing publication как `SUCCEEDED` и подтверждают соответствующий scope: legacy продвигает `Site.publishedRevision`, редакционный выпуск — выбранные revisions в ledger; финальная ошибка помечает только этот snapshot как `FAILED`. Static public API следует фактически обслуживаемому exact snapshot, в том числе пока его SQL acknowledgment восстанавливается; legacy provider использует последний SUCCEEDED.
7. Статусы rebuild, счетчик попыток, ошибка и ответ провайдера сохраняются в PostgreSQL и читаются через `/admin/rebuilds`. Экран `/publication` показывает общий review, текущую операцию и её фактические фазы; отдельного полного журнала всех SitePublication нет.

В Coolify-режиме `queued` и `in_progress` — промежуточные состояния, `finished` преобразуется в `SUCCEEDED`, а `failed`/cancelled/неизвестный статус и timeout приводят к ошибке попытки без продвижения `publishedRevision`. UUID и последний provider status сохраняются, поэтому retry продолжает незавершенный deployment; новый запуск создается только после финального failure или при отсутствии UUID. В БД сохраняется сокращенный provider payload без logs и API token. Реализация [#57](https://github.com/Celtoman/astro-telekom/issues/57) подтверждена реальным Coolify polling rehearsal до `finished` на точном deployment commit.

## Остановка процесса

Worker перехватывает `SIGINT`/`SIGTERM`: закрывает все шесть `Worker` и maintenance queue (дожидаясь текущих задач через `close()`), затем завершает Redis-соединение. Live-проверка под реальной нагрузкой (`docker compose stop worker` с активной задачей) не выполнена — см. [workaround-audit.md](research/2026-09-07-workaround-audit.md), W-08.

## Оставшийся неиспользуемый listener

У `tariff-imports` по-прежнему нет producer: admin вызывает validate/apply через API напрямую. До отдельного решения этот listener не является частью надежного import-процесса.


## Фактический ход static CMS-публикации

`/start` выдаёт новый `progressRunId`, связанный с точными publication/revision; recovery сохраняет исходный elapsed, но не используется для ETA. Worker передаёт ID private controller. Builder сообщает PREPARING/BUILDING/CHECKING, реальные уникальные HTML-счётчики Astro и проверок; controller сообщает ACTIVATING/CONFIRMING и heartbeat. Machine-only `/publication-progress` сохраняет whitelisted JSON с серверными timestamps и CAS. Сбой telemetry не меняет исход публикации. История успешных timing сохраняется вместе с receipt в SitePublication; SUCCEEDED появляется после независимой сверки receipt/SQL acknowledgment.

После code deployment runtime автоматически завершает CODE для обслуживаемого snapshot, используя deployed `SOURCE_COMMIT` и provider checks. Ожидающая CMS job продолжает работу; WAITING_DEPLOYMENT/CODE_BUILDING/CODE_UNAVAILABLE объясняют подготовку. Недоступный provider и потерянный activation ответ сохраняют предыдущую выдачу/ту же job для восстановления, не создавая новую CMS-публикацию.
