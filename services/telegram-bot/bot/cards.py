import hashlib
import hmac
from datetime import datetime, timedelta, timezone

MSK = timezone(timedelta(hours=3))
ACTIONS = {"approve":"Разрешить передачу","approve_exception":"Исключение по профилю",
           "finish":"Завершить без передачи","confirm_delivery":"Заявка есть в Тарифнике",
           "close_unknown":"Завершить без подтверждения","retry_delivery":"Повторить отправку",
           "refresh_checks":"Обновить проверки","reopen_duplicate":"Рассмотреть повторно",
           "recheck_phone":"Проверить телефон","recheck_contract":"Проверить договор","recheck_house":"Проверить дом"}
TITLES = {"reconcile":"⚠️ Требуется сверка","review":"🔴 Требуется решение",
          "duplicate":"🔁 Локальный дубль","delivered":"✅ Заявка передана","pending":"⏳ Проверяем заявку",
          "ready":"🕓 Ожидает передачи","sending":"🕓 Передаём заявку","waiting":"⏳ Ждём результата первой заявки",
          "closed":"Завершена без передачи","unconfirmed":"Передача не подтверждена"}
REASONS = {"unknown":"Результат передачи неизвестен","contract_failed":"Ошибка проверки договора",
           "comment":"Проверьте вопрос клиента","duplicate":"Повторное обращение",
           "reopened":"Дубль открыт повторно","changed":"Изменились данные",
           "missing_profile":"Нет профиля для региона","active_contract":"Есть действующий договор",
           "invalid_phone":"Телефон не подтверждён","phone_failed":"Ошибка проверки телефона",
           "no_coverage":"Нет покрытия","house_failed":"Не удалось проверить дом",
           "customer_refusal":"Отмена обращения","regional_not_found":"Проверка по резервному профилю",
           "follow_up":"Повторный вопрос","unconfirmed":"Предыдущая передача не подтверждена",
           "phone_pending":"Проверяем телефон","house_pending":"Проверяем дом","contract_pending":"Проверяем договор",
           "primary_pending":"Дождитесь результата первой заявки","pre_connect_failure":"Не удалось установить соединение",
           "phone_rejected":"Получатель отклонил телефон","closed":"Предыдущая заявка закрыта","address_refused":"Получатель отклонил адрес"}
def clock(value):
    if not value:
        return "н/д"
    if isinstance(value,str):
        date=datetime.fromisoformat(value)
    else:
        date=datetime.fromtimestamp(value/1000,MSK)
    return date.astimezone(MSK).strftime("%d.%m %H:%M")


def quiet(start, end, now):
    return start<=now<end if start<end else now>=start or now<end


def action_key(secret, action, number, generation):
    value=f"{action}:{number}"
    tag=hmac.new(secret.encode(),(generation+":"+value).encode(),hashlib.sha256).hexdigest()[:20]
    return value+":"+tag


def decode(secret, value, generation):
    fields=value.split(":")
    if len(fields)!=3 or not fields[1].isascii() or not fields[1].isdigit():
        return None
    if not hmac.compare_digest(action_key(secret,fields[0],fields[1],generation).encode(),value.encode()):
        return None
    return fields[0],int(fields[1])


def reason(row):
    return [REASONS.get(r,"Требуется проверка") for r in row.get("reasons",[]) if r not in {"first","refresh"}]


def card(row):
    title=TITLES.get(row.get("outcome"),"🚫 Заявка заблокирована")
    if row.get("externalStatus")=="operator_verified":
        title="✅👤 Приём подтверждён вручную"
    if row.get("externalStatus")=="created_duplicate":
        title="✅🔁 Дубль у имитатора" if row.get("recipient")=="simulator" else "✅🔁 Дубль у Тарифника"
    lines=[title,f"{row['reference']} · {clock(row.get('createdAt'))} МСК"]
    def add(label,value):
        if value:
            lines.append(label+" · "+str(value))
    if row.get("outcome")=="delivered":
        add("Получатель", "Имитатор" if row.get("recipient")=="simulator" else "Тарифник")
    add("Внешний номер",row.get("externalLeadId"))
    if row.get("receiptConflict"):
        add("Сверьте два номера. Второй номер",row["receiptConflict"])
    elif row.get("externalStatus")=="created_duplicate" and row.get("externalLeadId"):
        lines.append("Повторная передача не требуется.")
    if row.get("lateReceipt"):
        lines.append("Поздний ответ получен. Решение сохранено.")
    if row.get("notificationFailed"):
        lines.append("Сбой оповещения")
    lines.extend(reason(row))
    lines.extend(["","Данные клиента",row["phone"],row["address"] or "Адрес не указан","","Подключение"])
    for key,label in [("interest","Выбор"),("form","Форма"),("placement","Размещение")]:
        add(label,row.get(key))
    if row.get("offerCity") and row.get("connectionCity"):
        add("Город выбора тарифа",row["offerCity"])
        add("Город подключения",row["connectionCity"])
        lines.append("Условия в городе подключения могут отличаться.")
    if row.get("comment"):
        lines.extend(["","Вопрос клиента",row["comment"]])
    lines.extend(["","Источник"])
    for key,label in [("source","Переход"),("first","Вход"),("page","Страница заявки"),("device","Устройство")]:
        add(label,row.get(key))
    if row.get("utm"):
        lines.extend(["","UTM первого перехода"])
        for k,v in row["utm"].items():
            add(k,v)
    lines.extend(["","История"])
    add("Исходная заявка",row.get("primaryReference"))
    if row.get("repeats"):
        lines.append("Обращений · "+str(len(row["repeats"])+1))
        lines.append(row["reference"]+" · "+clock(row["createdAt"]))
        for copy in row["repeats"]:
            lines.append(copy["reference"]+" · "+clock(copy["createdAt"]))
    if row.get("profileCount",0)>1:
        add("Ожидают профиль",row["profileCount"])
    if row.get("commands"):
        for recent in row.get("changes",[])[:3]:
            outcome=recent["outcome"]
            lines.append(clock(recent["createdAt"])+" · "+(ACTIONS.get(outcome) or TITLES.get(outcome)
                or REASONS.get(outcome) or {"not_found":"Договор не найден","valid":"Телефон проверен",
                "available":"Подключение доступно","same":"Данные совпадают"}.get(outcome,"Проверка обновлена")))
    add("Более поздняя передача",row.get("laterReference"))
    add("Попытки передачи",row.get("attempts"))
    for attempt in row.get("attemptHistory",[]):
        status={"SUCCEEDED":"Принято","FAILED":"Ошибка","SKIPPED":"Пропущено","OUTCOME_UNKNOWN":"Результат неизвестен"}.get(attempt["status"],"Проверьте результат")
        lines.append(f"№{attempt['attemptNumber']} · {clock(attempt['createdAt'])} · {status}")
    for entry in row.get("history",[]):
        lines.append(entry)
    add("Следующая проверка",clock(row["nextAt"]) if row.get("nextAt") else None)
    if row.get("outcome")=="reconcile":
        lines.append("Сверьте телефон, дом и время в кабинете. При повторе возможен дубль.")
    if title.startswith("🚫"):
        lines.append("В Тарифник не передана. Ваше решение не требуется.")
    pages=row.get("pages",[])
    if pages:
        lines.extend(["","Просмотренные страницы",*pages])
    return "\n".join(lines)
