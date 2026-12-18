# Дом.ру. Навигация по декабрьским планам

[Единый план запуска](../launch-plan.md) задаёт порядок работ. [Методика приёмки](2026-12-17-domru-remediation-production.md) содержит подробные сценарии. [Задача #776](https://github.com/Celtoman/astro-telekom/issues/776) связывает замечания. [Протоколы](../research/README.md) показывают, что проверено на каждой версии. Статус открытых задач смотрим в [GitHub](https://github.com/Celtoman/astro-telekom/issues?q=is%3Aissue%20is%3Aopen).

## Заявки и Telegram

| Область | Спецификация | Фактический результат |
| --- | --- | --- |
| A01–A08 | [Приём семи типов и атрибуция](2026-12-16-domru-leads-intake.md) | [Пять форм и два пути подключения](../research/2026-12-17-domru-package-2.md) |
| D01–D09 | [Дубли, проверки, отправка и сверка](2026-12-16-domru-leads-delivery.md) | [API Тарифника](../research/2026-12-17-domru-package-1.md) · [Журнал и XLSX](../research/2026-12-17-domru-issue-review.md) |
| T01–T07 | [Личный бот и уведомления](2026-12-16-domru-leads-bot.md) | [Привязка](../research/2026-12-17-domru-telegram-deploy.md) · [карточки](../research/2026-12-17-domru-telegram-auto.md) · [восстановление и почта](../research/2026-12-17-domru-telegram-six.md) |
| R01–R05 | [Измерения и отчёты](2026-12-16-domru-leads-reports.md) | До запуска [R01, R02, R04 и сверка R05](https://github.com/Celtoman/astro-telekom/issues/794). Экран аналитики R03 после открытия. |

Исходные решения по порядку уточнений — [Б1–33](2026-12-16-domru-telegram-decisions.md), [З1–74](2026-12-16-domru-leads.md), [T01.1–105](2026-12-16-domru-telegram-ux.md), [С01–108](2026-12-16-domru-server-decisions.md). При расхождениях применять позднее уточнение к конкретному вопросу. [Реестр 329 решений](2026-12-17-domru-decision-inventory.md) включает также А01–09 по интерфейсу админки. [Ведомость выпуска](2026-12-17-domru-release-inventory.md) содержит отдельную таблицу 24 сценариев V2.

## Витрина и эксплуатация

- [Формы и тексты](2026-12-15-domru-public-forms.md) · [панели поиска](2026-12-15-domru-mobile-search-panels.md) · [Movix](../archive/plans/2026-12-04-movix-implementation-plan.md).
- [Цели и воронки Метрики](2026-12-08-metrika-launch.md) · [микроразметка](2026-12-13-domru-schema.md) · [редактор robots.txt](2026-12-14-domru-robots-editor.md).
- [Импорт тарифов](2026-12-14-domru-tariff-import.md) · [регламент выпуска](../runbooks/ghcr-release.md).
- После открытия отдельно проверить [сдвиг при поиске города](2026-12-16-domru-home-city-layout.md). #775 закрыта. Общая проверка форм остаётся до открытия.

## Архив прежних этапов

[Указатель архива](../archive/plans/README.md). Исторические планы сохраняют примеры, исходные требования и методику. Открытые проверки перенесены в основной план или соответствующие задачи.

| Тема | Исходные материалы | Где продолжать |
| --- | --- | --- |
| Порядок работ | [Разбивка на 29 задач](../archive/plans/2026-12-16-domru-leads-implementation.md) · [этапы 1–8 и исходные макеты](../archive/plans/2026-12-17-domru-implementation.md) | [Единый план](../launch-plan.md) |
| Журнал | [Передача](../archive/plans/2026-12-09-admin-leads-transfer.md) · [план #716](../archive/plans/2026-12-09-leads-journal-716.md) | #716 закрыта. Приёмка V2 в [#768](https://github.com/Celtoman/astro-telekom/issues/768). |
| Витрина | [Формы 9 декабря](../archive/plans/2026-12-09-public-forms-implementation.md) · [13 пунктов](../archive/plans/2026-12-10-domru-prelaunch-tasks.md) · [внедрение](../archive/plans/2026-12-13-domru-prelaunch-implementation.md) | [Перекрытие кнопки и фокус согласия исправлены](../research/2026-12-17-domru-appeals-seo-forms.md). Остались [ссылки в новостях](https://github.com/Celtoman/astro-telekom/issues/748) и повторная проверка форм на телефоне. |
| Адрес | [Тайм-аут Тарифника](../archive/plans/2026-12-14-tarifnik-address-timeout.md) | #750 и #751 закрыты. Порядок проверок в D03 и D07. |
| Метрика и скорость | [Медиа и Метрика](../archive/plans/2026-12-08-metrika-media-implementation.md) · [производительность](../archive/plans/2026-12-09-public-performance.md) | [#577](https://github.com/Celtoman/astro-telekom/issues/577), [#622](https://github.com/Celtoman/astro-telekom/issues/622) и [#683](https://github.com/Celtoman/astro-telekom/issues/683) остаются открыты. |
