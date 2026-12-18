# Доказательства трех коррекций тарифов

Задача#495; отчет: ../../2026-11-04-tariff-contract-implementation.md. Данные и результаты относятся к04.11.2026. Внешняя БД и публикация не менялись этим локальным прогоном.

- full-check.txt —полный успешный `pnpm check`; предыдущая нестабильность среды остается в#496.
- checks.json — агрегат расчета,сборки,миграции,импорта и визуального контроля.
- source-tvbox-presence.json —1441 точное совпадение исходной страницы,HTTP200,шаблонесть,карточки приставки нет;SHA256 HTML сохранен без копирования полногоHTML.
- wordpress-tariff-index.json —3861 опубликованная исходная запись WordPress для сопоставления URL.
- withheld-unverified.json —29 тарифов,где владелец разрешил не предлагать приставку до подтверждения.
- tvbox-transfer.json —3805 строк,только изменяемые поля оборудования,before/after и основание.
- tariffs-3805-updated.xlsx —полный обновленный38-колоночный snapshot. Импорт полного snapshot архивирует отсутствующие тарифы;файл подготовлен на каталоге04.11,перед применением важна штатная revalidation.
- tariffs-38-template.xlsx —пустой шаблон новых колонок.
- xlsx-validation.json —настоящий валидатор:3805 valid,0 errors/warnings,0 create/archive,3805 update;источник чтения для валидации подставлен изaudit-capture.
- migration-rehearsal.json —настоящий PostgreSQL18,история,сохранение цен/publication,идемпотентность.
- audit-data.cjs / data-validation.json —3805 преобразований и25405 допустимых комплектаций с независимым сложением сумм,без расхождений.
- html-validation.json —каждый из3805 тарифныхHTMLпроверен HTMLParser. Скрипт: verify-html.py.
- source-recheck.json —живой опубликованный каталог повторно прочитан,проверенные тарифные поля не изменились.
- legacy-snapshot-validation.json / validate-legacy-snapshot.cjs —3805 тарифов прежнего immutable snapshot проверены новым public view и quote до публикации переноса; ошибки и неподтвержденные бесплатные предложения отсутствуют.
- figma-operations.json —IDs исходных компонентов и измененных экземпляров/состояний.
- desktop.png,tablet-t06.png,mobile390.png,quote320.png —успешные экспортыFigma. Полные Mobile390/320 и детализация320 дополнительно проверены в интерфейсеFigma черезCUAпосле сбоев экспорта. Прототипные связи не изменялись;полный Present-E2Eне заявлен.

Данные доступа, cookies и полный HTML в репозиторий не входят. Временная сборка удалена. См. [протокол проверки](../../2026-11-04-tariff-contract-implementation.md) и [выпуск](../../2026-11-04-tariff-contract-release.md).
