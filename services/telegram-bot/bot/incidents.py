from datetime import datetime
import json
import os
from pathlib import Path
from aiogram.exceptions import TelegramBadRequest
from .cards import clock, quiet, MSK
from .keyboard import HOME

LABELS={"coverage":"Проверка дома","contract":"Договор","phone":"Проверка телефона",
        "suggest":"Подсказки адреса","delivery":"Передача","tarifnik":"Соединение с Тарифником",
        "telegram":"Доставка в Telegram","telegram-process":"Получение команд",
        "telegram-card":"Отдельные карточки","receipt-conflict":"Конфликт ID Тарифника",
        "phone-unverified":"Неподтверждённый отказ по телефону","retention":"Сверка итогов перед удалением",
        "balance":"Баланс DaData","statistics":"Статистика DaData","funds":"Остаток и лимиты DaData"}
SYSTEMS={"all":"Все","telegram":"Telegram","tarifnik":"Тарифник","dadata":"DaData","domru":"Дом.ру"}
EVENTS={"telegram":"Оповещение в Telegram","reminder":"Напоминание","recovered":"Восстановление в Telegram",
        "mail":"Техническое письмо","mail-recovery":"Письмо о восстановлении","affected":"Ошибка обработки",
        "critical":"Критический сбой","warning":"Предупреждение","empty":"Лимит исчерпан","low":"Низкий остаток"}


def minutes(item,now):
    end=datetime.fromisoformat(item["closedAt"]) if item.get("closedAt") else now
    return max(0,int((end.timestamp()-datetime.fromisoformat(item["openedAt"]).timestamp())//60))


def slot(elapsed):
    if elapsed<30:
        return 0
    return 1 if elapsed<60 else 2+(elapsed-60)//120


def restore(binding):
    path=Path(os.environ.get("BOT_STATE_DIR","/state"))/"alerts.json"
    if path.exists():
        saved=json.loads(path.read_text())
        if saved.get("binding")==binding:
            return saved["active"]
    return {}


async def remember(view,key,kind):
    if os.environ.get("BOT_STATE_DIR"):
        path=Path(os.environ["BOT_STATE_DIR"])/"alerts.json"
        tmp=path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"binding":view.binding,"active":view.incidents}))
        tmp.replace(path)
    await view.api_call("alertReceipt",incident=key,filter=kind)


async def notify(view,info,p,paused,now):
    active={x["id"]:x for x in info.get("active",[])}
    night=p["night"] and quiet(p["nightStart"],p["nightEnd"],now.strftime("%H:%M"))
    waiting=info.get("waiting",0)
    for key,item in active.items():
        previous=view.incidents.get(key,{})
        critical=item["level"] in ("critical","empty")
        if paused and not critical:
            continue
        elapsed=minutes(item,now)
        current=slot(elapsed) if critical else 0
        changed=previous.get("level")!=item["level"]
        remind=not changed and current>previous.get("slot",0)
        notice=item.get("notice") or {}
        funds=item["direction"]=="funds"
        if not (changed or remind or previous.get("notice")!=item.get("notice") or previous.get("waiting")!=waiting or previous.get('elapsed')!=elapsed):
            continue
        direction=item["direction"]
        title=LABELS.get(direction,"Интеграция")
        body=("🔴 Сбой" if critical else "🟡 Предупреждение")+" · "+title+"\nС "+clock(item["openedAt"])+" МСК"
        body+=f"\nПрошло, мин · {elapsed}   В ожидании · {waiting}"
        if funds:
            title=notice.get("title",title)
            detail=notice.get("detail","Проверьте баланс и суточный лимит.")
            body=("🔴 " if critical else "🟡 ")+title+"\n"+detail+"\nС "+clock(item["openedAt"])+" МСК"
        if direction=="tarifnik":
            body+="\nПроверка соединения сама по себе не останавливает передачу."
        audible=p["sound"] and p["sounds"]["technical"] and (not night or
                (p["nightCritical"] if critical else p["nightBalance"] and direction in ("balance","funds")))
        buttons=[[("Подробнее","incident:"+key),("Очередь","waiting")],HOME]
        try:
            mid=await view.show(body,buttons,previous.get("mid"),silent=not audible)
        except TelegramBadRequest as exc:
            if not previous or "message to edit not found" not in str(exc):
                raise
            mid=await view.show(body,buttons,silent=not audible or not (changed or remind))
        if mid==previous.get("mid") and (remind or (changed and previous and critical)):
            reminder=f"{title} · {detail}" if funds else f"{title} · сбой продолжается {elapsed} мин. В ожидании · {waiting}"
            await view.show(reminder,buttons,silent=not audible)
        view.incidents[key]={**item,"mid":mid,"slot":current,"waiting":waiting,"elapsed":elapsed}
        if changed or remind:
            await remember(view,key,"reminder" if remind else "telegram")
    for key in list(view.incidents):
        if key not in info.get("resolved",[]) or paused:
            continue
        previous=view.incidents[key]
        title=LABELS.get(previous["direction"],"Интеграция")
        text=f"Восстановлено · {title}\nДлительность, мин · {minutes(previous,now)}   В ожидании · {waiting}"
        if previous["direction"]=="funds":
            text="Остаток и лимиты DaData в норме."
        nav=[[("Интеграция","integration")],HOME]
        if previous.get("level") in ("critical","empty"):
            await view.show(text,nav,silent=night or not (p["sound"] and p["sounds"].get("recovery")))
        try:
            await view.show(text,nav,previous["mid"])
        except TelegramBadRequest as exc:
            if "message to edit not found" not in str(exc):
                raise
        del view.incidents[key]
        await remember(view,key,"recovered")


async def history(view,action,raw,mid):
    if action=="incident":
        key,_,page=raw.partition(":")
        offset=int(page) if page.isdigit() else 0
        data=await view.api_call("incidents",incident=key,offset=offset)
        item=data["item"]
        title=LABELS.get(item["direction"],"Интеграция")
        text=[title,EVENTS.get(item["level"],"Событие"),"С "+clock(item["openedAt"])+" МСК",
              "До "+clock(item["closedAt"]) if item.get("closedAt") else "Ещё не устранено",
              f"Длительность, мин · {minutes(item,datetime.now(MSK))}",
              f"Связанных заявок в журнале · {data['affected']}"]
        if item["direction"]=="funds":
            text[1]="Предупреждение о запасе"
            if not item.get("closedAt"):
                info=await view.api_call("home")
                notice=next((x.get("notice") for x in info.get("active",[]) if x["id"]==key),None)
                if notice:
                    text[:2]=[notice["title"],notice["detail"]]
        rows=[]
        for e in data["events"]:
            ref=e.get("reference")
            label="Критический порог" if item["direction"]=="funds" and e["event"]=="critical" else EVENTS.get(e["event"],"Изменение")
            text.append(clock(e["at"])+" · "+label+(" · "+ref if ref else ""))
            if ref:
                rows.append([(ref,"card:"+ref[3:])])
        if offset:
            rows.append([("Ранее",f"incident:{key}:{offset-5}")])
        if data["more"]:
            rows.append([("Дальше",f"incident:{key}:{offset+5}")])
        return await view.show("\n".join(text),rows+[[("К истории",view.incident_return)],HOME],mid)
    pieces=raw.split(":") if raw else ["30","all","0"]
    period,system,index=pieces
    page=int(index)
    view.incident_return=f"incidents:{period}:{system}:{page}"
    data=await view.api_call("incidents",filter=system,period=int(period),offset=page)
    rows=[]
    for row in data["items"]:
        title=("🟢 " if row["closedAt"] else "🔴 " if row["level"]=="critical" else "🟡 ")+LABELS.get(row["direction"],"Интеграция")
        rows.append([(title+" · "+clock(row["openedAt"]),"incident:"+row["id"])])
    nav=[]
    if page:
        nav.append(("Назад",f"incidents:{period}:{system}:{page-5}"))
    if page+5<data["total"]:
        nav.append(("Дальше",f"incidents:{period}:{system}:{page+5}"))
    rows.append(nav)
    rows.append([(f"{days} дн.",f"incidents:{days}:{system}:0") for days in (1,7,30)])
    choices=[(title,f"incidents:{period}:{k}:0") for k,title in SYSTEMS.items()]
    rows.extend([choices[:3],choices[3:],[("Интеграция","integration")],HOME])
    return await view.show(f"История сбоев · {SYSTEMS[system]} · {period} дн.\nВсего · {data['total']}   Активные · {data['active']}   Устранены · {data['total']-data['active']}",rows,mid)
