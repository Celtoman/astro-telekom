from datetime import datetime
import re
from .cards import REASONS

AXES={"period":"Период","status":"Статус","city":"Город","type":"Тип заявки","category":"Категория",
      "origin":"Источник","tariff":"Тариф","device":"Устройство","reason":"Причина остановки",
      "block":"Блокировка","method":"Способ передачи"}
LABELS={**REASONS,"blocked":"Заблокированы","processing":"В обработке","duplicate":"Дубли","delivered":"Переданы",
        "review":"Требуют решения","reconcile":"Нужна сверка","unconfirmed":"Без подтверждения","closed":"Закрыты без передачи",
        "mobile":"Смартфон","desktop":"Компьютер","tablet":"Планшет","unknown":"Не определено","none":"Без выбранного тарифа",
        "automatic":"Автоматически","approved":"После согласования","confirmed":"Подтверждена вручную","retry":"Ручной повтор",
        "equipment":"Оборудование","connection":"Подключение","consultation":"Консультация",
        "router":"Роутер","movix":"Приставка Movix","callback":"Обратный звонок","help":"Помощь с выбором",
        "callback_tariff":"Вопрос о тарифе","connect_tariff":"Подключение с тарифом","connect_open":"Подбор тарифа"}
PERIODS={"all":"Всё время",1:"Сегодня","yesterday":"Вчера",7:"7 дней",30:"30 дней","month":"Этот месяц","last":"Прошлый месяц"}


def dates(text,year):
    values=[]
    for part in re.split(r"\s*[-–—]\s*",text.strip()):
        if not re.fullmatch(r"\d{1,2}\.\d{1,2}(\.\d{4})?",part):
            raise ValueError()
        if part.count(".")==1:
            part+="."+str(year)
        values.append(datetime.strptime(part,"%d.%m.%Y").date().isoformat())
    if len(values)>2 or values[0]>values[-1]:
        raise ValueError()
    return [values[0],values[-1]]


def caption(period):
    if isinstance(period,list):
        return " – ".join(datetime.fromisoformat(x).strftime("%d.%m.%Y") for x in period)
    return PERIODS[period]
