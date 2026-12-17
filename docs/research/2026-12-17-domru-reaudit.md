# Повторная проверка заявок Дом.ру на этапах 1–6
> Исторический протокол. [Текущий выпуск и оставшиеся проверки](../plans/2026-12-17-domru-remediation-production.md).
17 декабря 2026 года. Проверялся код `22b26bd8a8b2ead052f3c6940c8f4c21c3efc9c6` на защищённом стенде с ревизией CMS 58 и в локальной копии. [План](../archive/plans/2026-12-17-domru-implementation.md) · [Реестр решений](../plans/2026-12-17-domru-decision-inventory.md) · [Прежняя матрица](2026-12-17-domru-acceptance-matrix.md) · [Выпуск](2026-12-17-domru-acceptance.md).

**Итог.** Повторная проверка выявила 16 групп замечаний. У 56 из 329 решений найдено расхождение, в том числе у 21 пункта с прежней отметкой «Сценарий». 12 пунктов связаны с экспериментально воспроизведёнными проблемами, 44 с выводами по коду. Несколько решений могут описывать одно поведение. Ещё по 76 есть положительный сценарий в проверенной части, по 174 подтверждение частичное. Проверка не устанавливает процент готовности.

Семь пунктов относятся к внешнему переходу, четырнадцать к периоду после открытия, С44 вынесено в отдельную задачу, С88 отменено. У смешанных пунктов про отчётность учтены требования к измерениям до открытия. Приоритет имеют поздние уточнения. Реальная передача остаётся в [#756](https://github.com/Celtoman/astro-telekom/issues/756).

## Что удалось проверить

- В изолированной копии на диске D сверены с рабочими исходниками 1137 файлов после нормализации переводов строк. Выборочный запуск на Node 24.22.3 охватил 39 файлов, 306 тестов прошли без пропусков. Включены LEAD_DEDUP_POSTGRES, LEAD_INTAKE_POSTGRES, LEAD_DELIVERY_POSTGRES и LEAD_DECISION_RECOVERY. В отдельном контейнере без сети прошли 17 тестов бота и проверка построения 46 экранов с 198 кнопками. Полный `pnpm check` в этот раз не выполнялся.
- Для [семи типов](../../tests/helpers/lead-intake-cases.cjs) выполнен [сценарий PostgreSQL](../../tests/lead-intake-migration.test.cjs#L773). В каждом случае неверное подтверждение дома дало ноль записей. Правильный повтор с тем же ключом дал одну запись, один запрос к имитатору, исход delivered и ноль внешних оповещений. В XLSX 71 строка с DR, 32 столбца, нет формул.
- Проверены дополнительные варианты на синтетических данных. Для чистой заявки после трёх неизвестных результатов вместо закрытия выбрана команда ручного повтора. Для двух разных телефонов возвращён один UUID. В отдельной базе повреждён годовой итог, затем выполнена следующая партия очистки. В данных семи карточек проверены названия предложений в ответе внутреннего API. Метрика и внешний транспорт бота подменены. Тестовые варианты выполнялись вне репозитория.
- Во встроенном браузере пройдены открытие звонка, ввод 501 символа, переход действующего абонента к поддержке, выбор тарифа из карточки и сравнения, смена роутера, выбор приставки. Для диалога проверены 320×568, 360×780, 390×844, 620×780, 621×780, 768×1024, 834×1024, 1280×720, 1440×900 и 360×320. В Казани для 12 карточек выравнивание внутри ряда по всем семи уровням проверено на 320, 390, 620, 621, 834, 1280 и 1440 px.
- Журнал проверен на 320, 360, 390, 768, 1280 и 1440 px. Пять столбцов, четыре вкладки записи, ширина диалога 818 px на большом экране, полноэкранный режим на телефоне. Escape возвращает фокус к открывшей запись кнопке. Проверены обзор, Тарифник, DaData, Telegram и открытие редактора Метрики. Ссылка сверки открыла журнал с нужным фильтром на пустой выборке.
- На выборке из шести страниц получены 200, один H1, canonical и разбираемый JSON-LD. На стенде сохранены noindex и nofollow. Проверены robots.txt, индекс sitemap и ответ 404. Контент, заявки и параметры стенда не изменялись. Образцы V2 сверены по двум контрольным суммам плана.

## Надёжность и соблюдение контрактов

| Задача | Приоритет | Связанные решения с расхождением |
| --- | --- | --- |
| [#759](https://github.com/Celtoman/astro-telekom/issues/759) После неопределённой автоматической передачи подтверждённый повтор остаётся без отправки | P1 | З37, T01.13 |
| [#760](https://github.com/Celtoman/astro-telekom/issues/760) Две заявки с разными телефонами получают успех по одному внешнему ID | P1 | З39, С07 |
| [#761](https://github.com/Celtoman/astro-telekom/issues/761) При очистке заявок не проверяется целостность итогов за год | P1 | С95, С96 |
| [#762](https://github.com/Celtoman/astro-telekom/issues/762) Паузы проверок теряют результаты и срок повтора, смешиваются ошибки профилей | P1 | С18, С20, С23, С91, С100, С103 |
| [#764](https://github.com/Celtoman/astro-telekom/issues/764) После восстановления приёма Telegram сохраняется прежняя сессия команд | P1 | С68, С70, С106 |
| [#773](https://github.com/Celtoman/astro-telekom/issues/773) Три часовые ошибки статистики DaData не накапливаются | P2 | С41 |
| [#774](https://github.com/Celtoman/astro-telekom/issues/774) После разблокировки Telegram команда /start не запускает завершившуюся отправку | P1 | С55 |

Отдельное наблюдение по коду. Условия допуска проверяются в [решении оператора](../../apps/api/src/lead-review.service.ts#L193) и в [передаче](../../apps/api/src/lead-transfer.service.ts#L63). Возможное дублирование стоит оценить вместе с [#759](https://github.com/Celtoman/astro-telekom/issues/759).

## Соответствие согласованным сценариям

| Задача | Приоритет | Связанные решения с расхождением |
| --- | --- | --- |
| [#763](https://github.com/Celtoman/astro-telekom/issues/763) Telegram пропускает отдельные обязательные карточки после ошибок доставки | P1 | Б4, T01.81, С58 |
| [#765](https://github.com/Celtoman/astro-telekom/issues/765) У технических уведомлений нет согласованных повторов и полного почтового резерва | P1 | З31, З34, T01.47 |
| [#766](https://github.com/Celtoman/astro-telekom/issues/766) Сводка и вкладки интеграций расходятся с утверждённым макетом | P2 | С49, С83, А03, А04, А06, А07, А09 |
| [#767](https://github.com/Celtoman/astro-telekom/issues/767) В карточке Telegram теряются выбранный тариф и часть контекста решения | P2 | Б15, Б19, Б21, Б22, Б23, T01.10, T01.18, T01.90 |
| [#768](https://github.com/Celtoman/astro-telekom/issues/768) Проверки 24 карточек Telegram не покрывают 24 сценария админки V2 | P2 | Дополнительная ведомость этапа 2 или 6 |
| [#769](https://github.com/Celtoman/astro-telekom/issues/769) Поле дома учитывает техническую ошибку как завершённую проверку в Метрике | P2 | Дополнительная ведомость этапа 2 или 6 |
| [#770](https://github.com/Celtoman/astro-telekom/issues/770) Подсказки нового поля дома расходятся с согласованными состояниями поиска | P2 | Дополнительная ведомость этапа 2 или 6 |
| [#771](https://github.com/Celtoman/astro-telekom/issues/771) На защищённом стенде H1 Казани заканчивается числом 222 | P2 | Дополнительная ведомость этапа 2 или 6 |
| [#772](https://github.com/Celtoman/astro-telekom/issues/772) В Telegram не хватает данных перед действием, истории инцидентов и состояний поиска | P2 | Б10, T01.1, T01.11, T01.14, T01.21, T01.45, T01.46, T01.50, T01.51, T01.52, T01.54, T01.55, T01.64, T01.68, T01.70, T01.92, T01.93, T01.94 |

## Пределы проверки

Проверки в интерфейсе и приём через API проходили раздельно. Сквозная отправка с каждой кнопки витрины, физическая клавиатура Galaxy S23, полный аудит доступности, все города, тарифные комбинации, ссылки, новости и девять полей CMS остаются без полного подтверждения. Не воспроизводились все сочетания аварий с реальными поставщиками. История после R04, рабочая привязка Telegram, С98, перевод канала уведомлений и фактическая доставка Тарифнику не проверялись.

## Проверка 24 сценариев макета

Набор [проверок текста карточек](../../services/telegram-bot/tests/test_scenarios.py) охватывает другую задачу. Здесь приведены наблюдения по [исходному перечню интерфейсов](../plans/2026-12-17-domru-release-inventory.md).

| Сценарий | Результат |
| --- | --- |
| Рабочий день | Журнал и возврат проверены на стенде. Поздний ответ проверен локально. Автоматический путь повтора нарушен, #759. |
| Всё работает | Открыты четыре сервиса, нет вымышленного баланса. Состояние всех исправных сервисов не моделировалось. |
| Сбой Тарифника | Проверены одиночная проба и шаги очереди. Неполные счётчики и времена в интерфейсе, #766. |
| Два сбоя | В коде сводка теряет индивидуальные длительности и начала, #766. |
| Нет соединения | Есть тесты порогов связи, запросы к внешним методам не выполнялись. |
| Связь восстановлена | После восстановления TLS требуется подтверждение операцией. Источник сигнала может быть ошибочным, #762. |
| Первый запуск бота | Изолированное одобрение и двустороннее подтверждение пройдены. Внешний бот не подключён. |
| Неполный отчёт | После R04. Учёт повреждённого года требует исправления уже сейчас, #761. |
| API недоступен | Основной экран снимает данные, но общая панель при ошибке сводит число проблем к нулю, #766. |
| Данные изменились | Проверены устаревшие ревизии в API. Возврат к актуальной карточке сокращён, #772. |
| Особые обращения | Текст карточек проверен отдельно. Расхождение в подключении с конкретным тарифом, #767. |
| Группа повторов | Проверены объединение и повторное открытие. Полная визуальная сверка сравнения остаётся, #767. |
| Срок хранения | День исправляется, годовой итог с искажением проходит очистку, #761. |
| Сбой профиля | В изоляции 15 заявок и одна группа. Смешанные ошибки нескольких регионов требуют исправления, #762. |
| Первая ошибка связи | Первая проба даёт предупреждение по тесту состояния. |
| Нет свежих данных | Не хватает длинного периода без запросов с действующим инцидентом. |
| Лимит подсказок | Пороги в тестах. Реальный лимит не расходовали. |
| Общая ошибка DaData | Раздельные индикаторы имеются. Не подтверждено объединение только по доказанной общей причине. |
| Статистика устарела | Воспроизведён сброс счётчика при разнесённых по часу ошибках, #773. |
| Мало истории | На стенде без баланса показано «н/д» и пояснение о трёх сутках. |
| Нет расхода | Алгоритм проверен на синтетической истории. Интерфейс с полными нулевыми сутками не пройден. |
| Сбой отправки бота | Отдельная карточка может остаться вне выдачи. Имитация 403 останавливает цикл, #763 и #774. |
| Пауза уведомлений | Настройки осмотрены на стенде. Приостановка и выход из неё проверены на изолированной БД. |
| Бот не настроен | На стенде бот помечен как ненастроенный, разделы состояния и доступа открываются. |

## Решения по порядку исходного реестра

«Сценарий» относится только к испытанной части. «Частично» обозначает неполное подтверждение или смежное покрытие. «Воспроизведено» означает расхождение в проверенном случае. «Расхождение» означает вывод по коду. Ссылка на материал показывает место для проверки, а не доказательство выполнения всех условий.

| Решение | Этап | Результат | Проверенный участок | Задача |
| --- | --- | --- | --- | --- |
| [З1](../plans/2026-12-17-domru-decision-inventory.md#L27) | 2–3 | Сценарий | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L773) | — |
| [З2](../plans/2026-12-17-domru-decision-inventory.md#L28) | 3 | Сценарий | [lead-group.service.ts](../../apps/api/src/lead-group.service.ts#L95) | — |
| [З3](../plans/2026-12-17-domru-decision-inventory.md#L29) | 3 | Сценарий | [lead-group.service.ts](../../apps/api/src/lead-group.service.ts#L95) | — |
| [З4](../plans/2026-12-17-domru-decision-inventory.md#L30) | 3 | Частично | [lead-group.service.ts](../../apps/api/src/lead-group.service.ts#L95) | — |
| [З5](../plans/2026-12-17-domru-decision-inventory.md#L31) | 3 | Частично | [lead-group.service.ts](../../apps/api/src/lead-group.service.ts#L95) | — |
| [З6](../plans/2026-12-17-domru-decision-inventory.md#L32) | 3 | Частично | [lead-group.service.ts](../../apps/api/src/lead-group.service.ts#L95) | — |
| [З7](../plans/2026-12-17-domru-decision-inventory.md#L33) | 3 | Сценарий | [lead-group.service.ts](../../apps/api/src/lead-group.service.ts#L95) | — |
| [З8](../plans/2026-12-17-domru-decision-inventory.md#L34) | 3 | Сценарий | [lead-group.service.ts](../../apps/api/src/lead-group.service.ts#L95) | — |
| [З9](../plans/2026-12-17-domru-decision-inventory.md#L35) | 3 | Сценарий | [lead-routing-policy.ts](../../apps/api/src/lead-routing-policy.ts#L1) | — |
| [З10](../plans/2026-12-17-domru-decision-inventory.md#L36) | 3 | Сценарий | [lead-routing-policy.ts](../../apps/api/src/lead-routing-policy.ts#L1) | — |
| [З11](../plans/2026-12-17-domru-decision-inventory.md#L37) | 3 | Частично | [lead-routing-policy.ts](../../apps/api/src/lead-routing-policy.ts#L1) | — |
| [З12](../plans/2026-12-17-domru-decision-inventory.md#L38) | 3 | Сценарий | [lead-review.service.ts](../../apps/api/src/lead-review.service.ts#L60) | — |
| [З13](../plans/2026-12-17-domru-decision-inventory.md#L39) | 3 | Частично | [lead-review.service.ts](../../apps/api/src/lead-review.service.ts#L60) | — |
| [З14](../plans/2026-12-17-domru-decision-inventory.md#L40) | 3 | Частично | [lead-review.service.ts](../../apps/api/src/lead-review.service.ts#L60) | — |
| [З15](../plans/2026-12-17-domru-decision-inventory.md#L41) | 3 | Частично | [lead-review.service.ts](../../apps/api/src/lead-review.service.ts#L60) | — |
| [З16](../plans/2026-12-17-domru-decision-inventory.md#L42) | 3 | Сценарий | [lead-group.service.ts](../../apps/api/src/lead-group.service.ts#L95) | — |
| [З17](../plans/2026-12-17-domru-decision-inventory.md#L43) | 2–3 | Частично | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L757) | — |
| [З18](../plans/2026-12-17-domru-decision-inventory.md#L44) | 2–3 | Частично | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L757) | — |
| [З19](../plans/2026-12-17-domru-decision-inventory.md#L45) | 2–3 | Частично | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L757) | — |
| [З20](../plans/2026-12-17-domru-decision-inventory.md#L46) | 3 | Сценарий | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L317) | — |
| [З21](../plans/2026-12-17-domru-decision-inventory.md#L47) | 3 | Сценарий | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L317) | — |
| [З22](../plans/2026-12-17-domru-decision-inventory.md#L48) | 3 → 7 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L214) | — |
| [З23](../plans/2026-12-17-domru-decision-inventory.md#L49) | 3 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L214) | — |
| [З24](../plans/2026-12-17-domru-decision-inventory.md#L50) | 3 | Сценарий | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L214) | — |
| [З25](../plans/2026-12-17-domru-decision-inventory.md#L51) | 3 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L214) | — |
| [З26](../plans/2026-12-17-domru-decision-inventory.md#L52) | 3 | Частично | [lead-transfer.service.ts](../../apps/api/src/lead-transfer.service.ts#L167) | — |
| [З27](../plans/2026-12-17-domru-decision-inventory.md#L53) | 3 | Частично | [lead-transfer.service.ts](../../apps/api/src/lead-transfer.service.ts#L167) | — |
| [З28](../plans/2026-12-17-domru-decision-inventory.md#L54) | 3 | Частично | [lead-transfer.service.ts](../../apps/api/src/lead-transfer.service.ts#L167) | — |
| [З29](../plans/2026-12-17-domru-decision-inventory.md#L55) | 3 | Частично | [lead-transfer.service.ts](../../apps/api/src/lead-transfer.service.ts#L167) | — |
| [З30](../plans/2026-12-17-domru-decision-inventory.md#L56) | 3 | Сценарий | [lead-transfer.service.ts](../../apps/api/src/lead-transfer.service.ts#L167) | — |
| [З31](../plans/2026-12-17-domru-decision-inventory.md#L57) | 4–5 | Расхождение | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L231) | [#765](https://github.com/Celtoman/astro-telekom/issues/765) |
| [З32](../plans/2026-12-17-domru-decision-inventory.md#L58) | 4–5 | Частично | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L231) | — |
| [З33](../plans/2026-12-17-domru-decision-inventory.md#L59) | 4–5 | Частично | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L231) | — |
| [З34](../plans/2026-12-17-domru-decision-inventory.md#L60) | 4–5 | Расхождение | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L231) | [#765](https://github.com/Celtoman/astro-telekom/issues/765) |
| [З35](../plans/2026-12-17-domru-decision-inventory.md#L61) | 5 | Частично | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L231) | — |
| [З36](../plans/2026-12-17-domru-decision-inventory.md#L62) | 5 | Частично | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L362) | — |
| [З37](../plans/2026-12-17-domru-decision-inventory.md#L63) | 3 | Воспроизведено | [lead-transfer.service.ts](../../apps/api/src/lead-transfer.service.ts#L164) | [#759](https://github.com/Celtoman/astro-telekom/issues/759) |
| [З38](../plans/2026-12-17-domru-decision-inventory.md#L64) | 3 | Частично | [lead-transfer.service.ts](../../apps/api/src/lead-transfer.service.ts#L164) | — |
| [З39](../plans/2026-12-17-domru-decision-inventory.md#L65) | 1 → 3 | Воспроизведено | [lead-transfer.service.ts](../../apps/api/src/lead-transfer.service.ts#L331) | [#760](https://github.com/Celtoman/astro-telekom/issues/760) |
| [З40](../plans/2026-12-17-domru-decision-inventory.md#L66) | 3 | Сценарий | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L317) | — |
| [З41](../plans/2026-12-17-domru-decision-inventory.md#L67) | 3 | Частично | [lead-review.service.ts](../../apps/api/src/lead-review.service.ts#L60) | — |
| [З42](../plans/2026-12-17-domru-decision-inventory.md#L68) | 3 | Сценарий | [lead-review.service.ts](../../apps/api/src/lead-review.service.ts#L60) | — |
| [З43](../plans/2026-12-17-domru-decision-inventory.md#L69) | 3 | Сценарий | [lead-group.service.ts](../../apps/api/src/lead-group.service.ts#L95) | — |
| [З44](../plans/2026-12-17-domru-decision-inventory.md#L70) | 1–2 | Сценарий | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L773) | — |
| [З45](../plans/2026-12-17-domru-decision-inventory.md#L71) | 1–2 | Сценарий | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L773) | — |
| [З46](../plans/2026-12-17-domru-decision-inventory.md#L72) | 1 → 8 | Частично | [lead-retention.ts](../../apps/api/src/lead-retention.ts#L94) | — |
| [З47](../plans/2026-12-17-domru-decision-inventory.md#L73) | 1 → 8 | Частично | [lead-retention.ts](../../apps/api/src/lead-retention.ts#L94) | — |
| [З48](../plans/2026-12-17-domru-decision-inventory.md#L74) | 8 | После открытия | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [З49](../plans/2026-12-17-domru-decision-inventory.md#L75) | 1 → 8 | Частично | [lead-retention.ts](../../apps/api/src/lead-retention.ts#L94) | — |
| [З50](../plans/2026-12-17-domru-decision-inventory.md#L76) | 8 | После открытия | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [З51](../plans/2026-12-17-domru-decision-inventory.md#L77) | 8 | После открытия | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [З52](../plans/2026-12-17-domru-decision-inventory.md#L78) | 8 | После открытия | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [З53](../plans/2026-12-17-domru-decision-inventory.md#L79) | 8 | После открытия | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [З54](../plans/2026-12-17-domru-decision-inventory.md#L80) | 8 | После открытия | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [З55](../plans/2026-12-17-domru-decision-inventory.md#L81) | 8 | После открытия | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [З56](../plans/2026-12-17-domru-decision-inventory.md#L82) | 1 → 8 | Частично | [lead-retention.ts](../../apps/api/src/lead-retention.ts#L94) | — |
| [З57](../plans/2026-12-17-domru-decision-inventory.md#L83) | 1 → 8 | Частично | [lead-retention.ts](../../apps/api/src/lead-retention.ts#L94) | — |
| [З58](../plans/2026-12-17-domru-decision-inventory.md#L84) | 1 → 8 | Частично | [lead-retention.ts](../../apps/api/src/lead-retention.ts#L94) | — |
| [З59](../plans/2026-12-17-domru-decision-inventory.md#L85) | 1 → 8 | Частично | [lead-retention.ts](../../apps/api/src/lead-retention.ts#L94) | — |
| [З60](../plans/2026-12-17-domru-decision-inventory.md#L86) | 8 | После открытия | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [З61](../plans/2026-12-17-domru-decision-inventory.md#L87) | 8 | Этап 7 | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [З62](../plans/2026-12-17-domru-decision-inventory.md#L88) | 8 | Этап 7 | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [З63](../plans/2026-12-17-domru-decision-inventory.md#L89) | 6–7 | Этап 7 | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [З64](../plans/2026-12-17-domru-decision-inventory.md#L90) | 6–7 | Частично | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [З65](../plans/2026-12-17-domru-decision-inventory.md#L91) | 3 | Сценарий | [lead-routing-policy.ts](../../apps/api/src/lead-routing-policy.ts#L1) | — |
| [З66](../plans/2026-12-17-domru-decision-inventory.md#L92) | 3 | Сценарий | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L301) | — |
| [З67](../plans/2026-12-17-domru-decision-inventory.md#L93) | 3 | Сценарий | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L214) | — |
| [З68](../plans/2026-12-17-domru-decision-inventory.md#L94) | 3 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L301) | — |
| [З69](../plans/2026-12-17-domru-decision-inventory.md#L95) | 3 | Сценарий | [lead-group.service.ts](../../apps/api/src/lead-group.service.ts#L95) | — |
| [З70](../plans/2026-12-17-domru-decision-inventory.md#L96) | 3 | Сценарий | [lead-group.service.ts](../../apps/api/src/lead-group.service.ts#L95) | — |
| [З71](../plans/2026-12-17-domru-decision-inventory.md#L97) | 3 | Сценарий | [lead-routing-policy.ts](../../apps/api/src/lead-routing-policy.ts#L1) | — |
| [З72](../plans/2026-12-17-domru-decision-inventory.md#L98) | 3 | Сценарий | [lead-group.service.ts](../../apps/api/src/lead-group.service.ts#L95) | — |
| [З73](../plans/2026-12-17-domru-decision-inventory.md#L99) | 3 | Сценарий | [lead-group.service.ts](../../apps/api/src/lead-group.service.ts#L95) | — |
| [З74](../plans/2026-12-17-domru-decision-inventory.md#L100) | 3 | Сценарий | [lead-group.service.ts](../../apps/api/src/lead-group.service.ts#L95) | — |
| [Б1](../plans/2026-12-17-domru-decision-inventory.md#L108) | 5 | Сценарий | [access.py](../../services/telegram-bot/bot/access.py#L1) | — |
| [Б2](../plans/2026-12-17-domru-decision-inventory.md#L109) | 5 | Сценарий | [access.py](../../services/telegram-bot/bot/access.py#L1) | — |
| [Б3](../plans/2026-12-17-domru-decision-inventory.md#L110) | 5 | Сценарий | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [Б4](../plans/2026-12-17-domru-decision-inventory.md#L111) | 5 | Расхождение | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L368) | [#763](https://github.com/Celtoman/astro-telekom/issues/763) |
| [Б5](../plans/2026-12-17-domru-decision-inventory.md#L112) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [Б6](../plans/2026-12-17-domru-decision-inventory.md#L113) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L156) | — |
| [Б7](../plans/2026-12-17-domru-decision-inventory.md#L114) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L156) | — |
| [Б8](../plans/2026-12-17-domru-decision-inventory.md#L115) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L188) | — |
| [Б9](../plans/2026-12-17-domru-decision-inventory.md#L116) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L188) | — |
| [Б10](../plans/2026-12-17-domru-decision-inventory.md#L117) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L221) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [Б11](../plans/2026-12-17-domru-decision-inventory.md#L118) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L188) | — |
| [Б12](../plans/2026-12-17-domru-decision-inventory.md#L119) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L188) | — |
| [Б13](../plans/2026-12-17-domru-decision-inventory.md#L120) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [Б14](../plans/2026-12-17-domru-decision-inventory.md#L121) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [Б15](../plans/2026-12-17-domru-decision-inventory.md#L122) | 5 | Расхождение | [cards.py](../../services/telegram-bot/bot/cards.py#L90) | [#767](https://github.com/Celtoman/astro-telekom/issues/767) |
| [Б16](../plans/2026-12-17-domru-decision-inventory.md#L123) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [Б17](../plans/2026-12-17-domru-decision-inventory.md#L124) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [Б18](../plans/2026-12-17-domru-decision-inventory.md#L125) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [Б19](../plans/2026-12-17-domru-decision-inventory.md#L126) | 5 | Воспроизведено | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L329) | [#767](https://github.com/Celtoman/astro-telekom/issues/767) |
| [Б20](../plans/2026-12-17-domru-decision-inventory.md#L127) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [Б21](../plans/2026-12-17-domru-decision-inventory.md#L128) | 5 | Расхождение | [cards.py](../../services/telegram-bot/bot/cards.py#L98) | [#767](https://github.com/Celtoman/astro-telekom/issues/767) |
| [Б22](../plans/2026-12-17-domru-decision-inventory.md#L129) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L358) | [#767](https://github.com/Celtoman/astro-telekom/issues/767) |
| [Б23](../plans/2026-12-17-domru-decision-inventory.md#L130) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L358) | [#767](https://github.com/Celtoman/astro-telekom/issues/767) |
| [Б24](../plans/2026-12-17-domru-decision-inventory.md#L131) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L358) | — |
| [Б25](../plans/2026-12-17-domru-decision-inventory.md#L132) | 3 → 5 | Частично | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L300) | — |
| [Б26](../plans/2026-12-17-domru-decision-inventory.md#L133) | 3 → 5 | Частично | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L300) | — |
| [Б27](../plans/2026-12-17-domru-decision-inventory.md#L134) | 3 → 5 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L292) | — |
| [Б28](../plans/2026-12-17-domru-decision-inventory.md#L135) | 3 → 5 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L292) | — |
| [Б29](../plans/2026-12-17-domru-decision-inventory.md#L136) | 3 → 5 | Частично | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L300) | — |
| [Б30](../plans/2026-12-17-domru-decision-inventory.md#L137) | 3 → 5 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L292) | — |
| [Б31](../plans/2026-12-17-domru-decision-inventory.md#L138) | 3 → 5 | Сценарий | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L292) | — |
| [Б32](../plans/2026-12-17-domru-decision-inventory.md#L139) | 3 → 5 | Сценарий | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L292) | — |
| [Б33](../plans/2026-12-17-domru-decision-inventory.md#L140) | 3 → 5 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L292) | — |
| [T01.1](../plans/2026-12-17-domru-decision-inventory.md#L148) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L115) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.2](../plans/2026-12-17-domru-decision-inventory.md#L149) | 5 | Сценарий | [__main__.py](../../services/telegram-bot/bot/__main__.py#L112) | — |
| [T01.3](../plans/2026-12-17-domru-decision-inventory.md#L150) | 5 → 8 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L112) | — |
| [T01.4](../plans/2026-12-17-domru-decision-inventory.md#L151) | 5 | Сценарий | [__main__.py](../../services/telegram-bot/bot/__main__.py#L112) | — |
| [T01.5](../plans/2026-12-17-domru-decision-inventory.md#L152) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L112) | — |
| [T01.6](../plans/2026-12-17-domru-decision-inventory.md#L153) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.7](../plans/2026-12-17-domru-decision-inventory.md#L154) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.8](../plans/2026-12-17-domru-decision-inventory.md#L155) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.9](../plans/2026-12-17-domru-decision-inventory.md#L156) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.10](../plans/2026-12-17-domru-decision-inventory.md#L157) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L358) | [#767](https://github.com/Celtoman/astro-telekom/issues/767) |
| [T01.11](../plans/2026-12-17-domru-decision-inventory.md#L158) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L305) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.12](../plans/2026-12-17-domru-decision-inventory.md#L159) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L305) | — |
| [T01.13](../plans/2026-12-17-domru-decision-inventory.md#L160) | 5 | Воспроизведено | [lead-transfer.service.ts](../../apps/api/src/lead-transfer.service.ts#L164) | [#759](https://github.com/Celtoman/astro-telekom/issues/759) |
| [T01.14](../plans/2026-12-17-domru-decision-inventory.md#L161) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L305) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.15](../plans/2026-12-17-domru-decision-inventory.md#L162) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.16](../plans/2026-12-17-domru-decision-inventory.md#L163) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.17](../plans/2026-12-17-domru-decision-inventory.md#L164) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.18](../plans/2026-12-17-domru-decision-inventory.md#L165) | 5 | Воспроизведено | [transport.py](../../services/telegram-bot/bot/transport.py#L32) | [#767](https://github.com/Celtoman/astro-telekom/issues/767) |
| [T01.19](../plans/2026-12-17-domru-decision-inventory.md#L166) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.20](../plans/2026-12-17-domru-decision-inventory.md#L167) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.21](../plans/2026-12-17-domru-decision-inventory.md#L168) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L682) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.22](../plans/2026-12-17-domru-decision-inventory.md#L169) | 5 | Сценарий | [telegram-search.ts](../../apps/api/src/telegram-search.ts#L44) | — |
| [T01.23](../plans/2026-12-17-domru-decision-inventory.md#L170) | 5 | Частично | [telegram-search.ts](../../apps/api/src/telegram-search.ts#L44) | — |
| [T01.24](../plans/2026-12-17-domru-decision-inventory.md#L171) | 5 | Частично | [telegram-search.ts](../../apps/api/src/telegram-search.ts#L44) | — |
| [T01.25](../plans/2026-12-17-domru-decision-inventory.md#L172) | 5 | Сценарий | [telegram-search.ts](../../apps/api/src/telegram-search.ts#L44) | — |
| [T01.26](../plans/2026-12-17-domru-decision-inventory.md#L173) | 5 | Частично | [telegram-search.ts](../../apps/api/src/telegram-search.ts#L44) | — |
| [T01.27](../plans/2026-12-17-domru-decision-inventory.md#L174) | 5 | Частично | [telegram-search.ts](../../apps/api/src/telegram-search.ts#L44) | — |
| [T01.28](../plans/2026-12-17-domru-decision-inventory.md#L175) | 5 | Частично | [telegram-search.ts](../../apps/api/src/telegram-search.ts#L44) | — |
| [T01.29](../plans/2026-12-17-domru-decision-inventory.md#L176) | 5 | Частично | [telegram-search.ts](../../apps/api/src/telegram-search.ts#L44) | — |
| [T01.30](../plans/2026-12-17-domru-decision-inventory.md#L177) | 5 | Частично | [telegram-search.ts](../../apps/api/src/telegram-search.ts#L44) | — |
| [T01.31](../plans/2026-12-17-domru-decision-inventory.md#L178) | 5 | Частично | [telegram-search.ts](../../apps/api/src/telegram-search.ts#L44) | — |
| [T01.32](../plans/2026-12-17-domru-decision-inventory.md#L179) | 5 | Частично | [telegram-search.ts](../../apps/api/src/telegram-search.ts#L44) | — |
| [T01.33](../plans/2026-12-17-domru-decision-inventory.md#L180) | 5 | Частично | [telegram-search.ts](../../apps/api/src/telegram-search.ts#L44) | — |
| [T01.34](../plans/2026-12-17-domru-decision-inventory.md#L181) | 5 | Частично | [telegram-search.ts](../../apps/api/src/telegram-search.ts#L44) | — |
| [T01.35](../plans/2026-12-17-domru-decision-inventory.md#L182) | 5 | Частично | [telegram-search.ts](../../apps/api/src/telegram-search.ts#L44) | — |
| [T01.36](../plans/2026-12-17-domru-decision-inventory.md#L183) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L513) | — |
| [T01.37](../plans/2026-12-17-domru-decision-inventory.md#L184) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L513) | — |
| [T01.38](../plans/2026-12-17-domru-decision-inventory.md#L185) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L513) | — |
| [T01.39](../plans/2026-12-17-domru-decision-inventory.md#L186) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L513) | — |
| [T01.40](../plans/2026-12-17-domru-decision-inventory.md#L187) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L513) | — |
| [T01.41](../plans/2026-12-17-domru-decision-inventory.md#L188) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L513) | — |
| [T01.42](../plans/2026-12-17-domru-decision-inventory.md#L189) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L513) | — |
| [T01.43](../plans/2026-12-17-domru-decision-inventory.md#L190) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L513) | — |
| [T01.44](../plans/2026-12-17-domru-decision-inventory.md#L191) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L513) | — |
| [T01.45](../plans/2026-12-17-domru-decision-inventory.md#L192) | 4–5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L560) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.46](../plans/2026-12-17-domru-decision-inventory.md#L193) | 4–5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L560) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.47](../plans/2026-12-17-domru-decision-inventory.md#L194) | 5 | Расхождение | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L231) | [#765](https://github.com/Celtoman/astro-telekom/issues/765) |
| [T01.48](../plans/2026-12-17-domru-decision-inventory.md#L195) | 4–5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L560) | — |
| [T01.49](../plans/2026-12-17-domru-decision-inventory.md#L196) | 4–5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L560) | — |
| [T01.50](../plans/2026-12-17-domru-decision-inventory.md#L197) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L560) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.51](../plans/2026-12-17-domru-decision-inventory.md#L198) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L560) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.52](../plans/2026-12-17-domru-decision-inventory.md#L199) | 5 | Расхождение | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L310) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.53](../plans/2026-12-17-domru-decision-inventory.md#L200) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L358) | — |
| [T01.54](../plans/2026-12-17-domru-decision-inventory.md#L201) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L305) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.55](../plans/2026-12-17-domru-decision-inventory.md#L202) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L305) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.56](../plans/2026-12-17-domru-decision-inventory.md#L203) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L305) | — |
| [T01.57](../plans/2026-12-17-domru-decision-inventory.md#L204) | 5 | Частично | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L46) | — |
| [T01.58](../plans/2026-12-17-domru-decision-inventory.md#L205) | 4–5 | Частично | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L46) | — |
| [T01.59](../plans/2026-12-17-domru-decision-inventory.md#L206) | 5 | Частично | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L113) | — |
| [T01.60](../plans/2026-12-17-domru-decision-inventory.md#L207) | 5 | Сценарий | [__main__.py](../../services/telegram-bot/bot/__main__.py#L513) | — |
| [T01.61](../plans/2026-12-17-domru-decision-inventory.md#L208) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L513) | — |
| [T01.62](../plans/2026-12-17-domru-decision-inventory.md#L209) | 5 | Частично | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L46) | — |
| [T01.63](../plans/2026-12-17-domru-decision-inventory.md#L210) | 5 | Сценарий | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L46) | — |
| [T01.64](../plans/2026-12-17-domru-decision-inventory.md#L211) | 4–5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L682) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.65](../plans/2026-12-17-domru-decision-inventory.md#L212) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L597) | — |
| [T01.66](../plans/2026-12-17-domru-decision-inventory.md#L213) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L597) | — |
| [T01.67](../plans/2026-12-17-domru-decision-inventory.md#L214) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L597) | — |
| [T01.68](../plans/2026-12-17-domru-decision-inventory.md#L215) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L560) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.69](../plans/2026-12-17-domru-decision-inventory.md#L216) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.70](../plans/2026-12-17-domru-decision-inventory.md#L217) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L221) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.71](../plans/2026-12-17-domru-decision-inventory.md#L218) | 5 | Частично | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L113) | — |
| [T01.72](../plans/2026-12-17-domru-decision-inventory.md#L219) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L597) | — |
| [T01.73](../plans/2026-12-17-domru-decision-inventory.md#L220) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L597) | — |
| [T01.74](../plans/2026-12-17-domru-decision-inventory.md#L221) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L597) | — |
| [T01.75](../plans/2026-12-17-domru-decision-inventory.md#L222) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L597) | — |
| [T01.76](../plans/2026-12-17-domru-decision-inventory.md#L223) | 5 | Сценарий | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L737) | — |
| [T01.77](../plans/2026-12-17-domru-decision-inventory.md#L224) | 5 | Сценарий | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L737) | — |
| [T01.78](../plans/2026-12-17-domru-decision-inventory.md#L225) | 5 | Сценарий | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L737) | — |
| [T01.79](../plans/2026-12-17-domru-decision-inventory.md#L226) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L305) | — |
| [T01.80](../plans/2026-12-17-domru-decision-inventory.md#L227) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L305) | — |
| [T01.81](../plans/2026-12-17-domru-decision-inventory.md#L228) | 4–5 | Расхождение | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L365) | [#763](https://github.com/Celtoman/astro-telekom/issues/763) |
| [T01.82](../plans/2026-12-17-domru-decision-inventory.md#L229) | 4–5 | Сценарий | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L226) | — |
| [T01.83](../plans/2026-12-17-domru-decision-inventory.md#L230) | 5 | Сценарий | [__main__.py](../../services/telegram-bot/bot/__main__.py#L358) | — |
| [T01.84](../plans/2026-12-17-domru-decision-inventory.md#L231) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L358) | — |
| [T01.85](../plans/2026-12-17-domru-decision-inventory.md#L232) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.86](../plans/2026-12-17-domru-decision-inventory.md#L233) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.87](../plans/2026-12-17-domru-decision-inventory.md#L234) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.88](../plans/2026-12-17-domru-decision-inventory.md#L235) | 5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L305) | — |
| [T01.89](../plans/2026-12-17-domru-decision-inventory.md#L236) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.90](../plans/2026-12-17-domru-decision-inventory.md#L237) | 5 | Расхождение | [lead-review-policy.ts](../../apps/api/src/lead-review-policy.ts#L62) | [#767](https://github.com/Celtoman/astro-telekom/issues/767) |
| [T01.91](../plans/2026-12-17-domru-decision-inventory.md#L238) | 1 → 5 | Частично | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L281) | — |
| [T01.92](../plans/2026-12-17-domru-decision-inventory.md#L239) | 1 → 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L494) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.93](../plans/2026-12-17-domru-decision-inventory.md#L240) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L494) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.94](../plans/2026-12-17-domru-decision-inventory.md#L241) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L494) | [#772](https://github.com/Celtoman/astro-telekom/issues/772) |
| [T01.95](../plans/2026-12-17-domru-decision-inventory.md#L242) | 8 | После открытия | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [T01.96](../plans/2026-12-17-domru-decision-inventory.md#L243) | 8 | После открытия | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [T01.97](../plans/2026-12-17-domru-decision-inventory.md#L244) | 8 | После открытия | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [T01.98](../plans/2026-12-17-domru-decision-inventory.md#L245) | 8 | После открытия | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [T01.99](../plans/2026-12-17-domru-decision-inventory.md#L246) | 1 → 8 | Частично | [lead-retention.ts](../../apps/api/src/lead-retention.ts#L74) | — |
| [T01.100](../plans/2026-12-17-domru-decision-inventory.md#L247) | 8 | После открытия | [2026-12-16-domru-leads-reports.md](../../docs/plans/2026-12-16-domru-leads-reports.md#L1) | — |
| [T01.101](../plans/2026-12-17-domru-decision-inventory.md#L248) | 5 | Сценарий | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.102](../plans/2026-12-17-domru-decision-inventory.md#L249) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.103](../plans/2026-12-17-domru-decision-inventory.md#L250) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.104](../plans/2026-12-17-domru-decision-inventory.md#L251) | 5 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [T01.105](../plans/2026-12-17-domru-decision-inventory.md#L252) | 5–7 | Частично | [cards.py](../../services/telegram-bot/bot/cards.py#L59) | — |
| [С01](../plans/2026-12-17-domru-decision-inventory.md#L268) | 1 | Сценарий | [migration.sql](../../prisma/migrations/0096_lead_number/migration.sql#L1) | — |
| [С02](../plans/2026-12-17-domru-decision-inventory.md#L269) | 1 | Сценарий | [migration.sql](../../prisma/migrations/0096_lead_number/migration.sql#L1) | — |
| [С03](../plans/2026-12-17-domru-decision-inventory.md#L270) | 1 | Сценарий | [migration.sql](../../prisma/migrations/0096_lead_number/migration.sql#L1) | — |
| [С04](../plans/2026-12-17-domru-decision-inventory.md#L271) | 1 → 5 | Частично | [migration.sql](../../prisma/migrations/0096_lead_number/migration.sql#L1) | — |
| [С05](../plans/2026-12-17-domru-decision-inventory.md#L272) | 1 → 3 | Сценарий | [lead-reconciliation.service.ts](../../apps/api/src/lead-reconciliation.service.ts#L12) | — |
| [С06](../plans/2026-12-17-domru-decision-inventory.md#L273) | 1 → 3 | Сценарий | [lead-reconciliation.service.ts](../../apps/api/src/lead-reconciliation.service.ts#L12) | — |
| [С07](../plans/2026-12-17-domru-decision-inventory.md#L274) | 1 → 3 | Расхождение | [lead-transfer.service.ts](../../apps/api/src/lead-transfer.service.ts#L332) | [#760](https://github.com/Celtoman/astro-telekom/issues/760) |
| [С08](../plans/2026-12-17-domru-decision-inventory.md#L275) | 3 | Сценарий | [lead-review-policy.ts](../../apps/api/src/lead-review-policy.ts#L14) | — |
| [С09](../plans/2026-12-17-domru-decision-inventory.md#L276) | 3 | Сценарий | [lead-review-policy.ts](../../apps/api/src/lead-review-policy.ts#L14) | — |
| [С10](../plans/2026-12-17-domru-decision-inventory.md#L277) | 3 | Сценарий | [lead-review-policy.ts](../../apps/api/src/lead-review-policy.ts#L14) | — |
| [С11](../plans/2026-12-17-domru-decision-inventory.md#L278) | 3 | Сценарий | [lead-review-policy.ts](../../apps/api/src/lead-review-policy.ts#L14) | — |
| [С12](../plans/2026-12-17-domru-decision-inventory.md#L279) | 3 | Частично | [lead-review-policy.ts](../../apps/api/src/lead-review-policy.ts#L5) | — |
| [С13](../plans/2026-12-17-domru-decision-inventory.md#L280) | 3 | Частично | [lead-review-policy.ts](../../apps/api/src/lead-review-policy.ts#L5) | — |
| [С14](../plans/2026-12-17-domru-decision-inventory.md#L281) | 3 | Частично | [lead-review-policy.ts](../../apps/api/src/lead-review-policy.ts#L5) | — |
| [С15](../plans/2026-12-17-domru-decision-inventory.md#L282) | 3 | Частично | [lead-review-policy.ts](../../apps/api/src/lead-review-policy.ts#L5) | — |
| [С16](../plans/2026-12-17-domru-decision-inventory.md#L283) | 3 | Частично | [lead-review-policy.ts](../../apps/api/src/lead-review-policy.ts#L5) | — |
| [С17](../plans/2026-12-17-domru-decision-inventory.md#L284) | 3–4 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L203) | — |
| [С18](../plans/2026-12-17-domru-decision-inventory.md#L285) | 3–4 | Расхождение | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L217) | [#762](https://github.com/Celtoman/astro-telekom/issues/762) |
| [С19](../plans/2026-12-17-domru-decision-inventory.md#L286) | 3–4 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L203) | — |
| [С20](../plans/2026-12-17-domru-decision-inventory.md#L287) | 3–4 | Расхождение | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L303) | [#762](https://github.com/Celtoman/astro-telekom/issues/762) |
| [С21](../plans/2026-12-17-domru-decision-inventory.md#L288) | 3–4 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L203) | — |
| [С22](../plans/2026-12-17-domru-decision-inventory.md#L289) | 3–4 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L203) | — |
| [С23](../plans/2026-12-17-domru-decision-inventory.md#L290) | 3–4 | Расхождение | [integration-policy.ts](../../apps/api/src/integration-policy.ts#L35) | [#762](https://github.com/Celtoman/astro-telekom/issues/762) |
| [С24](../plans/2026-12-17-domru-decision-inventory.md#L291) | 3–4 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L203) | — |
| [С25](../plans/2026-12-17-domru-decision-inventory.md#L292) | 2 → 4 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L203) | — |
| [С26](../plans/2026-12-17-domru-decision-inventory.md#L293) | 2 → 4 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L203) | — |
| [С27](../plans/2026-12-17-domru-decision-inventory.md#L294) | 2 → 4 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L203) | — |
| [С28](../plans/2026-12-17-domru-decision-inventory.md#L295) | 2 → 4 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L203) | — |
| [С29](../plans/2026-12-17-domru-decision-inventory.md#L296) | 2 → 4 | Частично | [lead-recheck.service.ts](../../apps/api/src/lead-recheck.service.ts#L203) | — |
| [С30](../plans/2026-12-17-domru-decision-inventory.md#L297) | 4 | Сценарий | [integration-policy.ts](../../apps/api/src/integration-policy.ts#L44) | — |
| [С31](../plans/2026-12-17-domru-decision-inventory.md#L298) | 4 | Сценарий | [integration-policy.ts](../../apps/api/src/integration-policy.ts#L44) | — |
| [С32](../plans/2026-12-17-domru-decision-inventory.md#L299) | 4 | Сценарий | [integration-policy.ts](../../apps/api/src/integration-policy.ts#L44) | — |
| [С33](../plans/2026-12-17-domru-decision-inventory.md#L300) | 4 | Частично | [integration-policy.ts](../../apps/api/src/integration-policy.ts#L44) | — |
| [С34](../plans/2026-12-17-domru-decision-inventory.md#L301) | 4 | Сценарий | [integration-policy.ts](../../apps/api/src/integration-policy.ts#L44) | — |
| [С35](../plans/2026-12-17-domru-decision-inventory.md#L302) | 4 | Сценарий | [integration-policy.ts](../../apps/api/src/integration-policy.ts#L44) | — |
| [С36](../plans/2026-12-17-domru-decision-inventory.md#L303) | 4 | Сценарий | [integration-policy.ts](../../apps/api/src/integration-policy.ts#L44) | — |
| [С37](../plans/2026-12-17-domru-decision-inventory.md#L304) | 4 → 8 | Частично | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L122) | — |
| [С38](../plans/2026-12-17-domru-decision-inventory.md#L305) | 4 → 8 | Частично | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L122) | — |
| [С39](../plans/2026-12-17-domru-decision-inventory.md#L306) | 4 | Частично | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L122) | — |
| [С40](../plans/2026-12-17-domru-decision-inventory.md#L307) | 4–5 | Частично | [__main__.py](../../services/telegram-bot/bot/__main__.py#L175) | — |
| [С41](../plans/2026-12-17-domru-decision-inventory.md#L308) | 4 | Воспроизведено | [integration-policy.ts](../../apps/api/src/integration-policy.ts#L35) | [#773](https://github.com/Celtoman/astro-telekom/issues/773) |
| [С42](../plans/2026-12-17-domru-decision-inventory.md#L309) | 4 | Частично | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L122) | — |
| [С43](../plans/2026-12-17-domru-decision-inventory.md#L310) | 4 | Частично | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L247) | — |
| [С44](../plans/2026-12-17-domru-decision-inventory.md#L311) | Отдельно | Отдельно | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L247) | — |
| [С45](../plans/2026-12-17-domru-decision-inventory.md#L312) | 4 | Частично | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L247) | — |
| [С46](../plans/2026-12-17-domru-decision-inventory.md#L313) | 5 | Частично | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L247) | — |
| [С47](../plans/2026-12-17-domru-decision-inventory.md#L314) | 5 | Сценарий | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L654) | — |
| [С48](../plans/2026-12-17-domru-decision-inventory.md#L315) | 4–5 | Частично | [IntegrationApp.tsx](../../apps/admin/src/components/IntegrationApp.tsx#L92) | — |
| [С49](../plans/2026-12-17-domru-decision-inventory.md#L316) | 4–5 | Расхождение | [IntegrationApp.tsx](../../apps/admin/src/components/IntegrationApp.tsx#L92) | [#766](https://github.com/Celtoman/astro-telekom/issues/766) |
| [С50](../plans/2026-12-17-domru-decision-inventory.md#L317) | 4–5 | Частично | [IntegrationApp.tsx](../../apps/admin/src/components/IntegrationApp.tsx#L92) | — |
| [С51](../plans/2026-12-17-domru-decision-inventory.md#L318) | 5 | Сценарий | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L113) | — |
| [С52](../plans/2026-12-17-domru-decision-inventory.md#L319) | 5 | Частично | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L113) | — |
| [С53](../plans/2026-12-17-domru-decision-inventory.md#L320) | 5 | Сценарий | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L654) | — |
| [С54](../plans/2026-12-17-domru-decision-inventory.md#L321) | 5 | Сценарий | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L654) | — |
| [С55](../plans/2026-12-17-domru-decision-inventory.md#L322) | 5 | Воспроизведено | [transport.py](../../services/telegram-bot/bot/transport.py#L108) | [#774](https://github.com/Celtoman/astro-telekom/issues/774) |
| [С56](../plans/2026-12-17-domru-decision-inventory.md#L323) | 5 | Частично | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L113) | — |
| [С57](../plans/2026-12-17-domru-decision-inventory.md#L324) | 5 | Частично | [transport.py](../../services/telegram-bot/bot/transport.py#L48) | — |
| [С58](../plans/2026-12-17-domru-decision-inventory.md#L325) | 5 | Расхождение | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L368) | [#763](https://github.com/Celtoman/astro-telekom/issues/763) |
| [С59](../plans/2026-12-17-domru-decision-inventory.md#L326) | 5 | Частично | [transport.py](../../services/telegram-bot/bot/transport.py#L48) | — |
| [С60](../plans/2026-12-17-domru-decision-inventory.md#L327) | 5 | Частично | [transport.py](../../services/telegram-bot/bot/transport.py#L48) | — |
| [С61](../plans/2026-12-17-domru-decision-inventory.md#L328) | 5 | Частично | [transport.py](../../services/telegram-bot/bot/transport.py#L48) | — |
| [С62](../plans/2026-12-17-domru-decision-inventory.md#L329) | 5 | Частично | [transport.py](../../services/telegram-bot/bot/transport.py#L48) | — |
| [С63](../plans/2026-12-17-domru-decision-inventory.md#L330) | 5 | Сценарий | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L113) | — |
| [С64](../plans/2026-12-17-domru-decision-inventory.md#L331) | 5 | Частично | [transport.py](../../services/telegram-bot/bot/transport.py#L48) | — |
| [С65](../plans/2026-12-17-domru-decision-inventory.md#L332) | 5 | Частично | [transport.py](../../services/telegram-bot/bot/transport.py#L48) | — |
| [С66](../plans/2026-12-17-domru-decision-inventory.md#L333) | 5 | Частично | [transport.py](../../services/telegram-bot/bot/transport.py#L48) | — |
| [С67](../plans/2026-12-17-domru-decision-inventory.md#L334) | 5 | Частично | [watch.py](../../services/telegram-bot/bot/watch.py#L37) | — |
| [С68](../plans/2026-12-17-domru-decision-inventory.md#L335) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L707) | [#764](https://github.com/Celtoman/astro-telekom/issues/764) |
| [С69](../plans/2026-12-17-domru-decision-inventory.md#L336) | 5 | Частично | [watch.py](../../services/telegram-bot/bot/watch.py#L37) | — |
| [С70](../plans/2026-12-17-domru-decision-inventory.md#L337) | 5 | Расхождение | [__main__.py](../../services/telegram-bot/bot/__main__.py#L703) | [#764](https://github.com/Celtoman/astro-telekom/issues/764) |
| [С71](../plans/2026-12-17-domru-decision-inventory.md#L338) | 5 | Частично | [watch.py](../../services/telegram-bot/bot/watch.py#L37) | — |
| [С72](../plans/2026-12-17-domru-decision-inventory.md#L339) | 5 | Частично | [watch.py](../../services/telegram-bot/bot/watch.py#L37) | — |
| [С73](../plans/2026-12-17-domru-decision-inventory.md#L340) | 5 → 7 | Этап 7 | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L269) | — |
| [С74](../plans/2026-12-17-domru-decision-inventory.md#L341) | 5 → 7 | Этап 7 | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L269) | — |
| [С75](../plans/2026-12-17-domru-decision-inventory.md#L342) | 5 → 7 | Этап 7 | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L269) | — |
| [С76](../plans/2026-12-17-domru-decision-inventory.md#L343) | 5 | Сценарий | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L269) | — |
| [С77](../plans/2026-12-17-domru-decision-inventory.md#L344) | 5 → 7 | Сценарий | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L654) | — |
| [С78](../plans/2026-12-17-domru-decision-inventory.md#L345) | 5 → 7 | Сценарий | [lead-intake-migration.test.cjs](../../tests/lead-intake-migration.test.cjs#L654) | — |
| [С79](../plans/2026-12-17-domru-decision-inventory.md#L346) | 5 → 7 | Этап 7 | [telegram.controller.ts](../../apps/api/src/telegram.controller.ts#L269) | — |
| [С80](../plans/2026-12-17-domru-decision-inventory.md#L347) | 4–5 | Частично | [AdminShell.tsx](../../apps/admin/src/components/AdminShell.tsx#L50) | — |
| [С81](../plans/2026-12-17-domru-decision-inventory.md#L348) | 4 | Частично | [AdminShell.tsx](../../apps/admin/src/components/AdminShell.tsx#L50) | — |
| [С82](../plans/2026-12-17-domru-decision-inventory.md#L349) | 4 | Сценарий | [AdminShell.tsx](../../apps/admin/src/components/AdminShell.tsx#L50) | — |
| [С83](../plans/2026-12-17-domru-decision-inventory.md#L350) | 4 | Расхождение | [AdminShell.tsx](../../apps/admin/src/components/AdminShell.tsx#L57) | [#766](https://github.com/Celtoman/astro-telekom/issues/766) |
| [С84](../plans/2026-12-17-domru-decision-inventory.md#L351) | 4 | Частично | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L157) | — |
| [С85](../plans/2026-12-17-domru-decision-inventory.md#L352) | 4 | Частично | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L157) | — |
| [С86](../plans/2026-12-17-domru-decision-inventory.md#L353) | 4 | Частично | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L157) | — |
| [С87](../plans/2026-12-17-domru-decision-inventory.md#L354) | 4 | Частично | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L157) | — |
| [С88](../plans/2026-12-17-domru-decision-inventory.md#L355) | — | Отменено | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L157) | — |
| [С89](../plans/2026-12-17-domru-decision-inventory.md#L356) | 3–4 | Частично | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L157) | — |
| [С90](../plans/2026-12-17-domru-decision-inventory.md#L357) | 3–4 | Частично | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L157) | — |
| [С91](../plans/2026-12-17-domru-decision-inventory.md#L358) | 4 | Расхождение | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L81) | [#762](https://github.com/Celtoman/astro-telekom/issues/762) |
| [С92](../plans/2026-12-17-domru-decision-inventory.md#L359) | 2 → 4 | Сценарий | [house-field.mjs](../../apps/web/src/lib/house-field.mjs#L79) | — |
| [С93](../plans/2026-12-17-domru-decision-inventory.md#L360) | 1 → 5 | Частично | [lead-retention.ts](../../apps/api/src/lead-retention.ts#L149) | — |
| [С94](../plans/2026-12-17-domru-decision-inventory.md#L361) | 1 | Сценарий | [lead-retention.ts](../../apps/api/src/lead-retention.ts#L149) | — |
| [С95](../plans/2026-12-17-domru-decision-inventory.md#L362) | 1 → 8 | Воспроизведено | [lead-retention.ts](../../apps/api/src/lead-retention.ts#L10) | [#761](https://github.com/Celtoman/astro-telekom/issues/761) |
| [С96](../plans/2026-12-17-domru-decision-inventory.md#L363) | 1 → 5 | Воспроизведено | [lead-retention.ts](../../apps/api/src/lead-retention.ts#L10) | [#761](https://github.com/Celtoman/astro-telekom/issues/761) |
| [С97](../plans/2026-12-17-domru-decision-inventory.md#L364) | 8 | После открытия | [lead-retention.ts](../../apps/api/src/lead-retention.ts#L10) | — |
| [С98](../plans/2026-12-17-domru-decision-inventory.md#L365) | 3 → 7 | Частично | [tarifnik-appeal-result.ts](../../apps/api/src/tarifnik-appeal-result.ts#L1) | — |
| [С99](../plans/2026-12-17-domru-decision-inventory.md#L366) | 4 | Сценарий | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L157) | — |
| [С100](../plans/2026-12-17-domru-decision-inventory.md#L367) | 4 | Расхождение | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L81) | [#762](https://github.com/Celtoman/astro-telekom/issues/762) |
| [С101](../plans/2026-12-17-domru-decision-inventory.md#L368) | 4 | Сценарий | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L157) | — |
| [С102](../plans/2026-12-17-domru-decision-inventory.md#L369) | 4 | Сценарий | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L157) | — |
| [С103](../plans/2026-12-17-domru-decision-inventory.md#L370) | 4 | Расхождение | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L81) | [#762](https://github.com/Celtoman/astro-telekom/issues/762) |
| [С104](../plans/2026-12-17-domru-decision-inventory.md#L371) | 4 | Сценарий | [integration-monitor.service.ts](../../apps/api/src/integration-monitor.service.ts#L157) | — |
| [С105](../plans/2026-12-17-domru-decision-inventory.md#L372) | 5 | Частично | [watch.py](../../services/telegram-bot/bot/watch.py#L37) | — |
| [С106](../plans/2026-12-17-domru-decision-inventory.md#L373) | 5 | Расхождение | [watch.py](../../services/telegram-bot/bot/watch.py#L22) | [#764](https://github.com/Celtoman/astro-telekom/issues/764) |
| [С107](../plans/2026-12-17-domru-decision-inventory.md#L374) | 5 | Частично | [watch.py](../../services/telegram-bot/bot/watch.py#L37) | — |
| [С108](../plans/2026-12-17-domru-decision-inventory.md#L375) | 5 | Частично | [watch.py](../../services/telegram-bot/bot/watch.py#L37) | — |
| [А01](../plans/2026-12-17-domru-decision-inventory.md#L383) | 4 | Сценарий | [AdminShell.tsx](../../apps/admin/src/components/AdminShell.tsx#L69) | — |
| [А02](../plans/2026-12-17-domru-decision-inventory.md#L384) | 4 | Частично | [AdminShell.tsx](../../apps/admin/src/components/AdminShell.tsx#L180) | — |
| [А03](../plans/2026-12-17-domru-decision-inventory.md#L385) | 4 | Расхождение | [AdminShell.tsx](../../apps/admin/src/components/AdminShell.tsx#L57) | [#766](https://github.com/Celtoman/astro-telekom/issues/766) |
| [А04](../plans/2026-12-17-domru-decision-inventory.md#L386) | 4 | Расхождение | [AdminShell.tsx](../../apps/admin/src/components/AdminShell.tsx#L57) | [#766](https://github.com/Celtoman/astro-telekom/issues/766) |
| [А05](../plans/2026-12-17-domru-decision-inventory.md#L387) | 4 | Частично | [AdminShell.tsx](../../apps/admin/src/components/AdminShell.tsx#L180) | — |
| [А06](../plans/2026-12-17-domru-decision-inventory.md#L388) | 4 | Воспроизведено | [IntegrationApp.tsx](../../apps/admin/src/components/IntegrationApp.tsx#L142) | [#766](https://github.com/Celtoman/astro-telekom/issues/766) |
| [А07](../plans/2026-12-17-domru-decision-inventory.md#L389) | 4 | Воспроизведено | [IntegrationApp.tsx](../../apps/admin/src/components/IntegrationApp.tsx#L142) | [#766](https://github.com/Celtoman/astro-telekom/issues/766) |
| [А08](../plans/2026-12-17-domru-decision-inventory.md#L390) | 4 | Сценарий | [IntegrationApp.tsx](../../apps/admin/src/components/IntegrationApp.tsx#L140) | — |
| [А09](../plans/2026-12-17-domru-decision-inventory.md#L391) | 4 | Воспроизведено | [IntegrationApp.tsx](../../apps/admin/src/components/IntegrationApp.tsx#L142) | [#766](https://github.com/Celtoman/astro-telekom/issues/766) |
