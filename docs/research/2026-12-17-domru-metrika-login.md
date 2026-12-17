# Метрика, вход и предупреждение DaData · 17 декабря 2026 года

Выпущен [d624fc8a](https://github.com/Celtoman/astro-telekom/commit/d624fc8a36efd59e592e730b65cacf6888dbf276) в защищённом контуре. Трафик не открывали. Сохранены кампания `test`, Basic Auth и общий noindex.

## Проверки выпуска

- Локально pnpm check прошёл. Из 1 549 тестов пропущен один из-за прав Windows на символические ссылки. Отдельно прошли 30 тестов бота, [CI](https://github.com/Celtoman/astro-telekom/actions/runs/50118676368), [сборка](https://github.com/Celtoman/astro-telekom/actions/runs/50119931140), проверка шести подписей и запуск в изолированной сети.
- [Compose 3138af04](https://github.com/Celtoman/astro-telekom-release/commit/3138af04c80d80f8c6438aaa03deb5cb45bf80f4) закреплён в прежнем приложении. Coolify `mnfoe1hyvekeckznjj9guonu` с 21:03:53 до 21:05:54 МСК, finished, running:healthy. Совпали образы, метки, пять томов, 98 миграций. Бот привязан и включён, очередь писем пуста. Число попыток передачи и карточек не изменилось.
- CODE сохранил публикацию 44, ревизию сайта 58 и digest каталога. Квитанция подтверждает артефакт `320a6b0aefa356d6f11f938a7db58e1912cdad0b0f39b974d316f7b8d0095d1a`. Отдельная публикация 45 завершена в 21:41:40 МСК. Ревизия сайта 58 сохранена. Подтверждены артефакт `ebdf1637a6e7b07366fb3365f3a5891255c33bfe498501601059d4a9af32e64a`, целевой renderer и операция `cmxrw2tgl000501od8veu95ks`. В каталоге изменились только metrika и время расчёта переменных. На диске после публикации оставалось 9 787 МиБ.
- При проверке статуса временный клиент завершился до вызова logout. Токен был только в памяти завершившегося процесса. Серверная запись истекает через 12 часов. При повторном чтении клиент завершил сеанс штатно.

## Что увидит пользователь

- На /login остались «Логин», «Пароль», «Войти». Заголовок вкладки «Вход». Проверены локальный экран, внешний HTML, авторизация через API, отсутствие счётчика на входе. После деплоя проверены ответы 13 URL с доступом и 11 без доступа.
- В админке и ответе внутреннего API для бота «Низкий баланс DaData», 96,20 ₽ при пороге 100 ₽. У баланса и статистики нет ошибок. Реальные сообщения и заявки для проверки не создавались.
- Счётчик 68053837, редакция 1 и 20 событий совпали с сохранёнными настройками. Выборочно проверены /, /kazan, /kazan/proverka-podklyucheniya-k-domru-po-adresu и /wifi-router. На каждой странице сохранён H1, присутствуют один загрузчик, пиксель и разрешения CSP. Код страницы Казани при повторном выполнении дал один init и 20 уникальных вызовов reachGoal с локальным перехватом. Дубль lead_created отброшен. URL и реферер очищаются. Вебвизор выключен. Проверка приёма в кабинете и трёх воронок остаётся в [#577](https://github.com/Celtoman/astro-telekom/issues/577).

## Образы

- `ghcr.io/celtoman/astro-telekom-release-admin@sha256:64af49cef531f086d78507f7261e532077e56f75191768de4794aac29f518fad`
- `ghcr.io/celtoman/astro-telekom-release-api@sha256:893562e0f2739690720a8715ce9d7af34ca32828abd1db4bbe79bc012cdc6aef`
- `ghcr.io/celtoman/astro-telekom-release-bot@sha256:37e9c257ec6c7f15eabc036cb1954b3cdfe6ffaa5f493e58e7c0d41b1338aab8`
- `ghcr.io/celtoman/astro-telekom-release-migration@sha256:dc73e61e7c6908c1833aa2814f0e1238f206dc5324517beef1673a3dfbb188ac`
- `ghcr.io/celtoman/astro-telekom-release-web@sha256:816383bdf77ad5d40c14c2653a7e444dc665b26a8270647165946a0979b949bf`
- `ghcr.io/celtoman/astro-telekom-release-worker@sha256:5631dc1db9546b048ead05bdaf5aa7529c23882b6c281862f385d03811f405be`
