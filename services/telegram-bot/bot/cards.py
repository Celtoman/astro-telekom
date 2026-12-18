from urllib.parse import urlsplit
from os import environ
import re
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


class CardText(str):
    """Plain content plus trusted entity spans, never parsed as user markup."""


def site_origin():
    # Only deployment settings may choose the destination of a Telegram link.
    origin=environ.get("PUBLIC_SITE_URL","").removesuffix("/")
    if not re.fullmatch(r"https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}",origin):
        return None
    return origin


def page_path(value,origin):
    if not origin or not isinstance(value,str) or not value or value.startswith("//") or "\\" in value:
        return None
    if any(ord(c)<32 or ord(c)==127 for c in value) or value[0].isspace():
        return None
    try:
        url=urlsplit(value)
    except ValueError:
        return None
    if url.scheme or url.netloc:
        hosts={urlsplit(origin).netloc,*environ.get("BOT_SITE_ALIASES","").split(",")}
        if url.scheme!="https" or not url.netloc or url.netloc.lower() not in hosts:
            return None
    if not url.path.startswith("/") or url.path.startswith("//") or any(c.isspace() for c in url.path):
        return None
    return url.path


def card(row):
    title=TITLES.get(row.get("outcome"),"🚫 Заявка заблокирована")
    if row.get("externalStatus")=="operator_verified":
        title="✅👤 Приём подтверждён вручную"
    if row.get("externalStatus")=="created_duplicate":
        title="✅🔁 Дубль у имитатора" if row.get("recipient")=="simulator" else "✅🔁 Дубль у Тарифника"
    lines=[title,f"{row['reference']} · {clock(row.get('createdAt'))} МСК"]
    origin=site_origin()
    links={}
    def page(label,value):
        path=page_path(value,origin)
        if path and path not in links:
            links[path]=len(lines)
            lines.append(label+" · "+path)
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
    add("Состав",(row.get("context") or {}).get("equipment"))
    if row.get("offerCity") and row.get("connectionCity"):
        add("Город выбора тарифа",row["offerCity"])
        add("Город подключения",row["connectionCity"])
        lines.append("Условия в городе подключения могут отличаться.")
    if row.get("comment"):
        question_index=len(lines)+2
        lines.extend(["","Вопрос клиента",row["comment"]])
    lines.extend(["","Источник"])
    source=row.get("source")
    if source and "://" in source:
        try:
            source=urlsplit(source).hostname
        except ValueError:
            source=None
    add("Переход",source)
    add("Устройство",row.get("device"))
    page("Вход",row.get("first"))
    page("Страница заявки",row.get("page"))
    for value in row.get("pages") or []:
        page("Просмотр",value)
    add("Страниц",len(links))
    add("На сайте, с",row.get("seconds"))
    if row.get("waitingIncident"):
        lines.append("Задержка · "+row["waitingIncident"]+". Дождитесь восстановления.")
    if row.get("phoneCheck"):
        add("Телефон",{"PASSED":"проверен","FAILED":"ошибка","REJECTED":"не подтверждён"}.get(row["phoneCheck"],"нет результата"))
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
        if row.get("remainingChanges"):
            lines.append(f"Ещё изменений в истории · {row['remainingChanges']}")
    add("Более поздняя передача",row.get("laterReference"))
    add("Попытки передачи",row.get("attempts"))
    attempts=row.get("attemptHistory",[])
    if attempts and all("manual" in attempt for attempt in attempts):
        manual=sum(1 for attempt in attempts if attempt["manual"])
        lines.append(f"Автоматических · {len(attempts)-manual}   Ручных · {manual}")
    for attempt in attempts:
        status={"SUCCEEDED":"Принято","FAILED":"Ошибка","SKIPPED":"Пропущено","OUTCOME_UNKNOWN":"Результат неизвестен"}.get(attempt["status"],"Проверьте результат")
        status={"limited":"Превышен лимит","invalid":"Ошибка данных","config":"Проверьте настройки",
                "unknown":"Нет подтверждения","offline":"Нет связи"}.get(attempt.get("result"),status)
        lines.append(f"№{attempt['attemptNumber']} · {clock(attempt['createdAt'])} · {status}")
    for entry in row.get("history",[]):
        lines.append(entry)
    add("Следующая проверка",clock(row["nextAt"]) if row.get("nextAt") else None)
    if row.get("outcome")=="reconcile":
        lines.append("Сверьте телефон, дом и время в кабинете. При повторе возможен дубль.")
    if title.startswith("🚫"):
        lines.append("В Тарифник не передана. Ваше решение не требуется.")
    text=CardText("\n".join(lines))
    text.reference=row["reference"]
    text.spans=[]
    for path,index in links.items():
        end=len("\n".join(lines[:index+1]))
        text.spans.append((end-len(path),end,origin+path))
    if row.get("comment"):
        first=question_index
        end=len("\n".join(lines[:first+1]))
        text.spans.append((end-len(row["comment"]),end,None))
    return text
