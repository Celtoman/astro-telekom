import asyncio
import logging
import os
import secrets
import time
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4

from aiogram import Dispatcher, Router
from aiogram.types import CallbackQuery, Message
from .access import allowed, config
from . import incidents
from .api import Internal, Refused, Unavailable
from .cards import ACTIONS, MSK, TITLES, action_key, card, clock, decode, quiet, reason
from .filters import AXES, LABELS, PERIODS, caption, dates
from .keyboard import HOME, MENU, QUEUE, bottom, buttons
from .transport import telegram, present, loop, sleep_alive
from aiogram.exceptions import TelegramAPIError, TelegramRetryAfter, TelegramUnauthorizedError


MANUAL_PAUSE=253402214400000


def pause_label(until):
    return "до возобновления" if until==MANUAL_PAUSE else "до "+clock(until)+" МСК"


def age(date):
    minutes=max(0,int((time.time()-datetime.fromisoformat(date).timestamp())//60))
    return f"{minutes//60} ч {minutes%60} мин" if minutes>=60 else f"{minutes} мин"


class View:
    def __init__(self,bot,cfg,api):
        self.bot,self.cfg,self.api=bot,cfg,api
        self.session=secrets.token_hex(16)
        self.binding=None
        self.api_down=False
        self.last_api=None
        self.last_poll=None
        self.reset()

    def rotate(self):
        self.session=secrets.token_hex(16)
        self.steps={}
        self.search_until=0
        self.checked_connection=False

    def received(self,now):
        if self.last_poll is not None and now-self.last_poll>120:
            self.rotate()
        self.last_poll=now

    async def restore_api(self):
        info=await self.api_call("home")
        await self.show(f"Связь с сервером восстановлена. В очереди решений · {info['count']}. Проверьте результат последнего действия.",
                        [[("Очередь","queue")],HOME])
        self.api_down=False

    async def unavailable(self):
        self.api_down=True
        self.rotate()
        await self.show("Нет связи с сервером. Состояние приёма и передачи неизвестно. Последняя связь · "+
                        clock(self.last_api)+" МСК. Проверьте результат последнего действия перед повтором.",
                        [[("Проверить соединение","home")]])

    async def stale(self,route,mid):
        # A stale callback may navigate to current data only. Never replay a mutation.
        number=self.targets.get(route)
        try:
            if number:
                data=await self.api_call("card",number=number)
                await self.show("Заявка изменилась или подтверждение устарело. Решение не повторялось.",[HOME])
                return await present(self.bot,self.cfg.owner,card(data),self.actions(data),mid)
            await self.show("Команда устарела. Выберите действие заново.",[HOME],mid)
        except Unavailable:
            await self.unavailable()
        except Refused:
            await self.show("Данные недоступны. Обновите журнал.",[[("Журнал","list")],HOME],mid)

    def reset(self):
        self.steps={}
        self.targets={}
        self.query=""
        self.search_until=0
        self.days=366
        self.period="all"
        self.filters={}
        self.city_query=""
        self.search_field="search"
        self.filter=""
        self.return_to="home"
        self.next_reminder=0
        self.next_read=0
        self.expiry_day=None
        self.checked_connection=False
        self.incidents={}
        self.incident_return="incidents"
        self.before_search=None
        self.cadence=None

    def bind(self,state):
        if self.binding!=state["generation"]:
            self.reset()
            self.binding=state["generation"]
            self.incidents=incidents.restore(self.binding)

    def key(self,action,n=0):
        return action_key(self.cfg.key,action,n,self.session+self.binding)

    def step(self,action,value):
        n=secrets.randbelow(10**9)
        self.steps={k:v for k,v in self.steps.items() if v[0]>time.monotonic()}
        self.steps[n]=(time.monotonic()+900,action,value)
        key=self.key(action,n)
        if action in ("ask","apply"):
            self.targets[key]=value[0]
            if len(self.targets)>500:
                self.targets.pop(next(iter(self.targets)))
        return key

    async def api_call(self,action,**kw):
        result=await self.api.call(action,generation=self.binding,**kw)
        self.last_api=time.time()*1000
        return result

    async def show(self,text,rows,mid=None,silent=True):
        return await present(self.bot,self.cfg.owner,text,buttons(rows),mid,silent)

    async def show_test(self):
        return await self.show("Проверка связи с Дом.ру. Подтвердите получение в течение 15 минут.",
                               [[("Получил сообщение",self.key("test"))]])

    def receipt(self,item):
        if not item.get("createdAt"):
            return f"card:{item['number']}"
        stamp=int(datetime.fromisoformat(item["createdAt"]).timestamp()*1000)
        return action_key(self.cfg.key,"c"+str(item["number"]),stamp,self.binding)

    def actions(self,item,progress=None):
        number=item["number"]
        rows=[]
        for action in item["commands"]:
            if action in ACTIONS and action!="reopen_duplicate":
                rows.append([(ACTIONS[action],self.step("ask",(number,item["version"],action,progress)))])
        if item.get("primaryReference"):
            rows.append([("Сравнить",f"compare:{number}")])
        rows.append([("История",f"history:{number}:0")])
        if progress is not None:
            rows.append([("Пропустить",self.step("skip",(number,progress))),("К очереди","queue")])
            return buttons(rows+[HOME])
        rows.extend([[("Обновить",self.receipt(item)),("К списку",self.return_to)],HOME])
        return buttons(rows)

    async def detail(self,number,mid=None):
        data=await self.api_call("card",number=number)
        return await present(self.bot,self.cfg.owner,card(data),self.actions(data),mid)

    async def receipt_detail(self,number,mid,created):
        data=await self.api_call("card",number=number,created=created)
        if data.get("expired"):
            return await self.show("Срок хранения заявки истёк. Данные удалены с сервера. Действие недоступно.",[HOME])
        return await present(self.bot,self.cfg.owner,card(data),self.actions(data),mid)

    async def home(self,mid=None):
        data=await self.api_call("home")
        count=data["count"]
        text=["Дом.ру",f"Требуют решения · {count}" if count else "Нет заявок, требующих решения"]
        for reason_group in data["reasons"]:
            text.append(("Сверка" if reason_group["groupOutcome"]=="reconcile" else "Проверка")+f" · {reason_group['_count']}")
        if data.get("oldest"):
            text.append("Самая старая ждёт "+age(data["oldest"]))
        statuses={"critical":"🔴 Сбой","warning":"🟡 Нестабильно","ok":"🟢 Работает","restored":"🟡 Соединение восстановлено",
                  "connected":"Есть соединение"}
        text.extend(["Тарифник · "+statuses.get(data.get("status"),"⚪ Нет свежих данных"),
                     "Обновлено "+clock(time.time()*1000)+" МСК"])
        p=data["settings"]
        active=[]
        if p["pauseUntil"]>time.time()*1000:
            text.append("Пауза "+pause_label(p["pauseUntil"])+". Важные сбои и обязательные заявки поступают.")
            active.append([("Возобновить уведомления",self.step("setting",("pauseUntil",0,data["revision"])))])
        if p["night"] and quiet(p["nightStart"],p["nightEnd"],datetime.now(MSK).strftime("%H:%M")):
            text.append("Ночной режим до "+p["nightEnd"]+" МСК")
        await self.show("\n".join(text),[[("Требуют решения · "+str(count),"queue")],[("Заявки","list"),("Интеграция","integration")],
                                         [("Настройки","settings"),("Обновить","home")]]+active,mid)

    async def recovery(self):
        state=await self.api_call("connected")
        if state.get("choice"):
            rows=[]
            info=await self.api_call("home")
            prefs=info["settings"]
            title="Уведомления возобновлены" if state.get("manual") else "Связь восстановлена"
            text=title+f". В очереди уведомлений · {state['total']}."
            if state.get("oldest"):
                text+="\nСтарейшая заявка · "+clock(state["oldest"])+" МСК"
            if state["choice"]=="pending":
                text+="\nОбязательные заявки поступят автоматически. Как получить остальные?"
                for value,title in (("all","Получить все"),("day","За последние сутки"),("skip","Пропустить остальные")):
                    rows.append([(title,self.step("catchup",(state["revision"],value)))])
            else:
                text+="\nНакопленные карточки поступят без звука."
            text+=f"\nТребуют решения · {info['count']}"
            night=prefs["night"] and quiet(prefs["nightStart"],prefs["nightEnd"],datetime.now(MSK).strftime("%H:%M"))
            audible=info["count"] and prefs["sound"] and prefs["sounds"]["recovery"] and not night
            await self.show(text,rows+[[("Очередь","queue"),("Журнал","list")],HOME],silent=not audible)
        self.checked_connection=True

    async def alerts(self,info,p,paused,now):
        await incidents.notify(self,info,p,paused,now)

    async def remind(self):
        if self.next_read>time.time():
            return
        self.next_read=time.time()+30
        info=await self.api_call("home")
        p=info["settings"]
        if not info.get("enabled"):
            return
        now=datetime.now(MSK)
        paused=p["pauseUntil"]>time.time()*1000
        if self.cadence!=(p["first"],p["repeat"]):
            self.cadence=(p["first"],p["repeat"])
            self.next_reminder=0
        await self.alerts(info,p,paused,now)
        if now.hour>=8 and self.expiry_day!=now.date():
            expiry=await self.api_call("expiry")
            for window in expiry["windows"]:
                days=window["days"]
                groups=[TITLES.get(g["groupOutcome"],"В обработке")+" · "+str(g["_count"]) for g in window["groups"]]
                await self.show(f"До удаления · {days} дн.\nНезавершённых заявок · {window['count']}\n"+"\n".join(groups),
                                [[("Открыть список",f"expiry:{days}")],HOME])
                await asyncio.sleep(1)
            self.expiry_day=now.date()
        if not info["count"] or not p["first"]:
            self.next_reminder=0
            return
        if not self.next_reminder:
            self.next_reminder=datetime.fromisoformat(info["oldest"]).timestamp()+p["first"]*60
        if self.next_reminder>time.time() or p["pauseUntil"]>time.time()*1000:
            return
        if p["night"] and quiet(p["nightStart"],p["nightEnd"],datetime.now(MSK).strftime("%H:%M")):
            return
        self.next_reminder=time.time()+p["repeat"]*60 if p["repeat"] else float("inf")
        await self.show(f"Требуют решения · {info['count']}\nСамая старая ждёт "+age(info["oldest"]),
                        [[("Открыть очередь","queue")],[("Напомнить позже","snooze")]],silent=not p["sound"] or not p["sounds"]["reminder"])

    async def review_pass(self,operation,mid,**kwargs):
        state=await self.api_call(operation,**kwargs)
        if state.get("expired"):
            return await self.show("Прошлый разбор завершён. Откройте очередь заново.",[[("Очередь","queue")],HOME],mid)
        summary=(f"Разобрано · {state['completed']} из {state['total']}\n"
                 f"Пропущено · {state['skipped']}   Новых · {state['added']}")
        if state.get("next"):
            item=await self.api_call("card",number=state["next"])
            if item.get("commands") and item["outcome"] in ("review","reconcile"):
                return await present(self.bot,self.cfg.owner,summary+"\n\n"+card(item),
                                     self.actions(item,state["revision"]),mid)
            return await self.show("Заявка уже изменилась.",[[("Продолжить","resume")],HOME],mid)
        buttons_=[]
        if state["skipped"]:
            buttons_.append([("Вернуться к пропущенным",self.step("backpass",state["revision"]))])
        if state["added"]:
            buttons_.append([("Начать новый разбор",self.step("begin",None))])
        return await self.show("Разбор завершён\n"+summary,buttons_+[[("Вся очередь · "+str(state["queued"]),"queue")],HOME],mid)

    async def screen(self,route,mid=None):
        self.search_until=0
        action,_,raw=route.partition(":")
        n=int(raw) if raw.isdigit() else 0
        if action in ("incidents","incident"):
            return await incidents.history(self,action,raw,mid)
        if action=="resume":
            return await self.review_pass("passContinue",mid)
        if action in {"ask","apply","test","setting","delay","disable","skip","backpass","begin","catchup","probe","checkprobe"}:
            decoded=decode(self.cfg.key,route,self.session+self.binding)
            if not decoded:
                raise Refused()
            action,n=decoded
            if action=="test":
                self.bind(await self.api_call("confirm"))
                return await self.home(mid)
            if action=="delay":
                self.next_reminder=time.time()+n*60
                return await self.show("Напомню в "+clock(self.next_reminder*1000)+" МСК",[HOME],mid)
            expires,expected,value=self.steps.pop(n,(0,None,None))
            if expires<time.monotonic() or expected!=action:
                raise Refused()
            if action=="probe":
                label="Проверить соединение с Тарифником без вызова методов?" if value=="tarifnik" else "Обновить данные DaData?"
                return await self.show(label,[[("Подтверждаю",self.step("checkprobe",value)),("Назад","integration")]],mid)
            if action=="checkprobe":
                try:
                    await self.api_call("probe",filter=value,confirmed=True)
                except Refused:
                    return await self.show("Проверка недоступна или выполнялась меньше минуты назад.",[[("Назад","integration")]],mid)
                return await self.screen("integration",mid)
            if action=="catchup":
                rev,choice=value
                result=await self.api_call("catchup",revision=rev,filter=choice)
                if result.get("choice")!=choice:
                    raise Refused()
                return await self.show({"all":"Остальные карточки поступят без звука.",
                                        "day":"Пришлю остальные за последние сутки без звука.",
                                        "skip":"Остальные доступны в журнале."}[choice],[[("Очередь","queue"),("Журнал","list")],HOME],mid)
            if action=="begin":
                return await self.review_pass("passStart",mid)
            if action=="backpass":
                return await self.review_pass("passReturn",mid,revision=value)
            if action=="skip":
                return await self.review_pass("passSkip",mid,number=value[0],revision=value[1])
            if action in {"setting","disable"}:
                pref,new,revision=value
                if action=="setting" and (pref=="pauseUntil" or (not new and pref in {"sound","first"})):
                    message=("Приостановить уведомления "+pause_label(new)+"?" if new else "Возобновить уведомления?") if pref=="pauseUntil" else "Подтвердите отключение."
                    return await self.show(message,[[("Подтверждаю",self.step("disable",value)),("Назад","settings")]],mid)
                await self.api_call("settings",preference=pref,value=new,revision=revision,confirmed=action=="disable")
                return await self.screen("sounds" if pref=="sounds" else "settings",mid)
            number,version,command,*progress=value
            in_pass=bool(progress and progress[0] is not None)
            if action=="apply":
                await self.api_call("decision",number=number,review=dict(version=version,command=command,
                                    confirmed=True,key=str(uuid4()),acknowledgeDuplicate=command=="retry_delivery"))
                if in_pass:
                    return await self.review_pass("passContinue",mid)
                await self.detail(number,mid)
                remaining=await self.api_call("queue")
                if remaining.get("items"):
                    await self.show("Решение сохранено",[[("Следующая заявка · "+str(remaining["count"]),self.receipt(remaining["items"][0]))],HOME])
                return
            data=await self.api_call("card",number=number)
            if command not in data["commands"]:
                return await self.detail(number,mid)
            version=data.get("version",version)
            value=(number,version,command,*progress)
            lines=[ACTIONS[command]+"?",card(data)]
            if data.get("changed"):
                names={"houseKey":"дом","tariff":"тариф","equipment":"оборудование","services":"услуги","comment":"вопрос"}
                lines.append("Изменения · "+", ".join(names.get(v,v) for v in data["changed"]))
            if data.get("primaryReference"):
                lines.append("Исходная заявка · "+TITLES.get(data.get("sourceOutcome"),"Нет подтверждения"))
            if len(version)==64:
                lines.append("Подтверждение до "+clock(int(version[:12],16)+900000)+" МСК")
            lines.append({"retry_delivery":"Возможен дубль. Подтверждая, вы разрешаете ещё одну передачу.",
                          "confirm_delivery":"Сверьте телефон, дом и время в кабинете. Повторы прекратятся.",
                          "reopen_duplicate":"Можно открыть один раз. После проверок потребуется отдельное решение.",
                          "approve_exception":"Исключение по профилю действует только для этой заявки.",
                          "close_unknown":"Передача останется неподтверждённой. Повторы и напоминания прекратятся.",
                          "finish":"Закроется только эта заявка. Проверки и передача прекратятся."}.get(command))
            return await self.show("\n".join(x for x in lines if x),[[("Подтверждаю",self.step("apply",value)),("Отмена","resume" if in_pass else f"card:{number}")]],mid)
        if action.startswith("c") and action[1:].isdigit():
            parsed=decode(self.cfg.key,route,self.binding)
            if not parsed:
                raise Refused()
            return await self.receipt_detail(int(action[1:]),mid,parsed[1])
        if action=="expiry":
            self.filter="expiry"
            self.query=""
            self.days=n
            action,n="list",0
        if action=="home":
            return await self.home(mid)
        if action=="snooze":
            tomorrow=(datetime.now(MSK)+timedelta(days=1)).replace(hour=8,minute=0,second=0,microsecond=0)
            rows=[[(str(v)+" мин",self.key("delay",v))] for v in (15,30,60,120,180,360)]
            rows.extend([[("Завтра в 08:00",self.key("delay",int((tomorrow.timestamp()-time.time()+59)//60)))],[("Своё время","customdelay")],HOME])
            return await self.show("Когда напомнить обо всей очереди?",rows,mid)
        if action=="card":
            return await self.detail(n,mid)
        if action=="history":
            number,_,page=raw.partition(":")
            if not number.isdigit() or not page.isdigit():
                raise Refused()
            offset=int(page)
            data=await self.api_call("history",number=int(number),offset=offset)
            labels={"INTAKE":"Сохранение","HOUSE_RECHECK":"Адрес","PHONE_CHECK":"Телефон","PHONE_CACHE":"Телефон из кеша",
                    "CONTRACT_CHECK":"Договор","OWNER_DECISION":"Решение","ROUTE_DECISION":"Маршрут",
                    "GROUP_RESULT":"Результат","RECEIPT_CONFLICT":"Расхождение ID"}
            lines=["История · "+data["reference"]]
            for event in data["events"]:
                stamp=datetime.fromisoformat(event["createdAt"]).astimezone(MSK).strftime("%d.%m %H:%M:%S")
                value=event["outcome"]
                title=labels.get(event["type"],event["type"])
                who={"TELEGRAM":"Telegram","ADMIN":"Админка"}.get(event["decisionSource"],"Автоматически")
                lines.append(stamp+" · "+who+"\n"+title+" · "+(ACTIONS.get(value) or LABELS.get(value) or value))
            rows=[]
            if offset:
                rows.append([("Назад",f"history:{number}:{offset-10}")])
            if data["more"]:
                rows.append([("Дальше",f"history:{number}:{offset+10}")])
            return await self.show("\n".join(lines),rows+[[("К заявке",f"card:{number}")],HOME],mid)
        if action=="compare":
            row=await self.api_call("card",number=n)
            columns={"houseKey":"дом","tariff":"тариф","equipment":"оборудование","services":"услуги","comment":"вопрос"}
            lines=[row["reference"]+" и "+(row.get("primaryReference") or "исходная заявка")]
            if row.get("previousTime"):
                lines.append("Ранее · "+clock(row["previousTime"])+" · "+TITLES.get(row.get("sourceOutcome"),"Завершена"))
                lines.append("Адрес · "+(row.get("previousAddress") or "н/д"))
                prior=row.get("previousInterest") or {}
                lines.append("Выбор · "+(prior.get("modelName") or prior.get("tariffName") or row.get("previousTariff") or "без тарифа"))
                if row.get("previousExternalId"):
                    lines.append("Внешний номер · "+row["previousExternalId"])
                lines.append("Сейчас · "+(row.get("address") or "н/д")+" · "+(row.get("interest") or "без тарифа"))
            for k,label in [("changed","Изменено"),("omitted","Больше не указано")]:
                if row.get(k):
                    lines.append(label+" · "+", ".join(columns.get(v,v) for v in row[k]))
            for name,key in [("Ранее","previousContext"),("Сейчас","context")]:
                ctx=row.get(key) or {}
                values=[]
                for field,label in [("form","Форма"),("placement","Размещение"),("device","Устройство"),("source","Источник"),("page","Страница"),("equipment","Состав"),("utm","UTM")]:
                    if ctx.get(field):
                        values.append(label+" · "+str(ctx[field]))
                if values:
                    lines.extend(["",name,*values])
            lines.extend(["Ранее · "+(row.get("previousComment") or "без вопроса"),"Сейчас · "+(row.get("comment") or "без вопроса")])
            buttons_back=[[("К заявке",f"card:{n}")],HOME]
            if "reopen_duplicate" in row.get("commands",[]):
                buttons_back.insert(0,[(ACTIONS["reopen_duplicate"],self.step("ask",(n,row["version"],"reopen_duplicate")))])
            if row.get("primaryReference"):
                ref=row["primaryReference"]
                buttons_back.insert(0,[("Открыть "+ref,"card:"+ref.split("-")[-1])])
            return await self.show("\n".join(lines),buttons_back,mid)
        if action in ("search","date","findcity"):
            if action=="search" and not self.before_search:
                self.before_search=(self.period,dict(self.filters),self.query,self.return_to if self.return_to.startswith("list") else "list")
            self.search_until=time.time()+900
            self.search_field=action
            prompt={"search":"Введите телефон, номер DR, ID Тарифника или адрес.",
                    "date":"Введите дату или интервал, например 01.12–12.12.2026.",
                    "findcity":"Введите часть названия города."}
            return await self.show(prompt[action]+" Жду 15 минут.",[[("Отмена","list")]],mid)
        if action=="returnlist" and self.before_search:
            self.period,self.filters,self.query,target=self.before_search
            self.before_search=None
            return await self.screen(target,mid)
        if action=="global":
            self.filters={}
            self.period="all"
            action="list"
        if action=="clear":
            self.query,self.filter,self.city_query="","",""
            self.period="all"
            self.filters={}
            action="list"
        if action=="pick":
            parsed=decode(self.cfg.key,route,self.session+self.binding)
            if not parsed:
                raise Refused()
            expires,expected,value=self.steps.pop(parsed[1],(0,None,None))
            if expires<time.monotonic() or expected!="pick":
                raise Refused()
            field,option=value
            self.filter=""
            self.city_query=""
            if field=="period":
                self.period=option
            else:
                if field in ("type","category"):
                    self.filters.pop("type",None)
                    self.filters.pop("category",None)
                if option is None:
                    self.filters.pop(field,None)
                else:
                    self.filters[field]=option
            action,n="list",0
        if action=="filters":
            rows=[]
            for field,title in AXES.items():
                current=caption(self.period) if field=="period" else self.filters.get(field,"")
                label=title+(" · "+LABELS.get(current,current) if current else "")
                rows.append([(label[:60],"axis:"+field)])
            return await self.show("Фильтры заявок",rows+[[("Сбросить","clear"),("К заявкам","list")],HOME],mid)
        if action=="axis":
            field,_,page=raw.partition(":")
            if field not in AXES:
                raise Refused()
            offset=int(page) if page.isdigit() else 0
            if field=="period":
                rows=[[(v,self.step("pick",(field,k)))] for k,v in PERIODS.items()]
                rows.append([("Своя дата или период","date")])
            else:
                options=await self.api_call("browse",facet=field,period=self.period,offset=offset,
                                            filters=self.filters,query=self.query,cityQuery=self.city_query)
                rows=[[("Все",self.step("pick",(field,None)))]]
                if field=="city":
                    rows.append([("Найти город","findcity")])
                for pair in options["options"][:10]:
                    value=pair["value"]
                    rows.append([(LABELS.get(value,value)[:48]+" · "+str(pair["count"]),self.step("pick",(field,value)))])
                nav=[]
                if offset:
                    nav.append(("Назад",f"axis:{field}:{offset-10}"))
                if len(options["options"])>10:
                    nav.append(("Дальше",f"axis:{field}:{offset+10}"))
                rows.append(nav)
            return await self.show(AXES[field],rows+[[("К фильтрам","filters")],HOME],mid)
        if action=="waiting":
            self.return_to=f"waiting:{n}"
            info=await self.api_call("waiting",offset=n)
            lines=["Очередь обработки · "+str(info["count"])]
            rows=[]
            for item in info["items"]:
                title=item["reference"]+" · "+age(item["createdAt"])
                lines.append(title+" · "+{"full":"полная проверка","address":"дом и договор",
                             "none":"без дополнительных проверок"}[item["checks"]])
                rows.append([(title,self.receipt(item))])
            if not rows:
                lines.append("Нет заявок в ожидании.")
            nav=[]
            if n:
                nav.append(("Назад",f"waiting:{n-5}"))
            if n+5<info["count"]:
                nav.append(("Дальше",f"waiting:{n+5}"))
            if nav:
                rows.append(nav)
            rows.extend([[("Обновить",self.return_to),("Интеграция","integration")],HOME])
            return await self.show("\n".join(lines),rows,mid)
        if action in ("list","queue"):
            self.return_to=f"{action}:{n}"
            if action=="queue":
                info=await self.api_call("queue",offset=n)
            elif self.filter=="expiry":
                info=await self.api_call("list",offset=n,days=self.days,filter="expiry")
            else:
                info=await self.api_call("browse",offset=n,period=self.period,filters=self.filters,query=self.query)
            if action=="list" and self.query and info["count"]==1 and mid is None and not self.filters and self.period=="all":
                return await self.detail(info["items"][0]["number"])
            rows=[]
            day=None
            for row in info["items"]:
                reasons=reason(row)
                label=(reasons[0]+(f" +{len(reasons)-1}" if len(reasons)>1 else "")) if reasons else TITLES.get(row["outcome"],"Заблокирована")
                date=clock(row["createdAt"])[:5]
                prefix=date+" · " if action=="list" and day!=date else ""
                day=date
                suffix=age(row["createdAt"]) if action=="queue" else clock(row["createdAt"])[6:]
                rows.append([(prefix+row["reference"]+" · "+label+" · "+suffix,self.receipt(row))])
            nav=[]
            if n:
                nav.append(("Назад",f"{action}:{n-5}"))
            if n+5<info["count"]:
                nav.append(("Дальше",f"{action}:{n+5}"))
            rows.append(nav)
            title="Требуют решения" if action=="queue" else "Заявки"
            label=title+" · "+str(info["count"])
            if action=="list":
                rows.append([("Поиск","search"),("Фильтры","filters")])
                label+="\n"+("До удаления · "+str(self.days)+" дн." if self.filter=="expiry" else caption(self.period))
                if self.query:
                    if self.before_search:
                        rows.append([("К прежней выборке","returnlist")])
                    label+="\nПоиск · "+self.query
                    label+=f"\nВо всём журнале · {info.get('globalCount',info['count'])}   С условиями · {info['count']}"
                    if self.filters or self.period!="all":
                        rows.append([("Искать во всём журнале","global")])
                for field,value in self.filters.items():
                    label+="\n"+AXES[field]+" · "+LABELS.get(value,value)
                if self.filters or self.query or self.period!="all" or self.filter:
                    rows.append([("Сбросить условия","clear")])
            if action=="queue" and not n:
                state=await self.api_call("passStatus")
                if state.get("remaining") or state.get("skipped"):
                    label+=f"\nРазобрано · {state['completed']} из {state['total']}\nПропущено · {state['skipped']}   Новых · {state['added']}"
                    rows.insert(0,[("Продолжить","resume"),("Начать заново",self.step("begin",None))])
                elif info["count"]:
                    rows.insert(0,[("Разобрать по порядку",self.step("begin",None))])
            if info.get("clearedBefore"):
                label+="\nДанные до "+clock(info["clearedBefore"])+" МСК удалены по сроку хранения."
            if not info["count"]:
                label+="\nПериод очищен." if info.get("fullyCleared") else "\nСовпадений нет."
                if self.query:
                    rows.append([("Новый поиск","search"),("Журнал","clear")])
                rows.extend([[(AXES[k],"axis:"+k)] for k in self.filters])
            return await self.show(label,rows+[HOME],mid)
        if action=="sounds":
            info=await self.api_call("home")
            prefs=info["settings"]["sounds"]
            rows=[]
            names={"accepted":"Передачи","decision":"Обязательные решения","blocked":"Блокировки","duplicate":"Дубли",
                   "reminder":"Напоминания","technical":"Сбои","recovery":"Восстановление"}
            for k,title in names.items():
                key=self.step("setting",("sounds",{**prefs,k:not prefs[k]},info["revision"]))
                rows.append([(("🔔 " if prefs[k] else "🔕 ")+title,key)])
            return await self.show("Звук по категориям",rows+[[("К настройкам","settings")],HOME],mid)
        if action in ("pause","first","repeat"):
            d=await self.api_call("home")
            p=d["settings"]
            if action=="pause":
                options=[(str(h)+" ч" if h<24 else str(h//24)+" дн.",int(time.time()*1000)+3600000*h) for h in (1,3,6,12,24,72,168)]
                options.append(("До возобновления",MANUAL_PAUSE))
                if p["pauseUntil"]>time.time()*1000:
                    options.append(("Возобновить",0))
                field="pauseUntil"
                title="Пауза уведомлений. Сохраняются обязательные заявки и важные сбои."
            else:
                options=[(str(v)+" мин" if v<60 else str(v//60)+" ч",v) for v in
                         ((5,10,15,30,45,60) if action=="first" else (15,30,60,120,180,360))]
                options.append(("Отключить",0))
                field=action
                title="Первое напоминание" if action=="first" else "Повторять каждые"
            rows=[[(label,self.step("setting",(field,v,d["revision"])))] for label,v in options]
            if action=="pause":
                rows.append([("До даты","custompause")])
            return await self.show(title,rows+[[("Назад","settings")]],mid)
        if action in ("custompause","customdelay","nightStart","nightEnd"):
            self.search_until=time.time()+900
            self.search_field=action
            return await self.show("Укажите по Москве "+("дату и время ДД.ММ.ГГГГ ЧЧ:ММ" if action=="custompause" else "время ЧЧ:ММ"),[HOME],mid)
        if action=="settings":
            d=await self.api_call("home")
            p=d["settings"]
            def choice(title,key,value):
                return (title,self.step("setting",(key,value,d["revision"])))
            return await self.show(f"Настройки · МСК\nНочной режим {p['nightStart']}–{p['nightEnd']}\nПервое напоминание · {p['first']} мин. Повтор · {p['repeat']} мин.",
                [[choice("Звук · "+("вкл" if p["sound"] else "выкл"),"sound",not p["sound"]),
                  choice("Ночь · "+("вкл" if p["night"] else "выкл"),"night",not p["night"])],
                 [("Звук по категориям","sounds")],
                 [choice("Отключить напоминания" if p["first"] else "Включить напоминания","first",0 if p["first"] else 15)],
                 [("Первое напоминание","first"),("Повтор","repeat")],
                 [("Начало ночи","nightStart"),("Конец ночи","nightEnd")],
                 [("Пауза уведомлений","pause")],HOME],mid)
        if action in ("integration","direction"):
            info=await self.api_call("home")
            directions={"tarifnik":"Тарифник","delivery":"Передача","coverage":"Покрытие","contract":"Договор",
                        "suggest":"Адрес","phone":"Телефон","balance":"Баланс DaData","statistics":"Статистика DaData",
                        "telegram":"Доставка в Telegram","telegram-process":"Получение команд"}
            icons={"ok":"🟢","critical":"🔴","warning":"🟡","empty":"🔴","low":"🟡","restored":"🟡","connected":"🟡"}
            signals=info.get("signals",{})
            stamp="Обновлено "+clock(info.get("checkedAt"))+" МСК"
            if action=="direction" and raw in directions:
                entry=signals.get(raw,{})
                level=entry.get("level")
                title=icons.get(level,"⚪")+" "+directions[raw]
                lines=[title,stamp,"Последний успех · "+clock(entry.get("lastSuccess"))]
                if entry.get("checked"):
                    lines.append("Последняя проверка · "+clock(entry["checked"]))
                if entry.get("failures"):
                    lines.append("Неудач подряд · "+str(entry["failures"]))
                if raw=="tarifnik":
                    lines.append("Успешное соединение не подтверждает работу методов.")
                rows=[]
                key="dadata" if raw in ("balance","statistics") else raw
                if key in ("tarifnik","dadata") and info.get("capabilities",{}).get(key):
                    rows.append([("Проверить соединение" if key=="tarifnik" else "Обновить статистику",self.step("probe",key))])
                return await self.show("\n".join(lines),rows+[[("Назад","integration")],HOME],mid)
            lines=["Интеграция",stamp,"Ожидают обработки · "+str(info["waiting"]),
                   "Требуют решения · "+str(info["count"]),"Открытые инциденты · "+str(info["incidents"]),
                   "Последняя передача · "+clock(info.get("latest"))]
            for active in info.get("active",[]):
                if active["direction"]=="funds" and active.get("notice"):
                    lines.append(active["notice"]["title"]+" · "+active["notice"]["detail"])
            if not info.get("processing") or not info.get("transfer"):
                lines.append("⏸️ Автоматическая обработка или передача выключена")
            nav=[(icons.get(signals.get(key,{}).get("level"),"⚪")+" "+title,"direction:"+key) for key,title in directions.items()]
            rows=[nav[i:i+2] for i in range(0,len(nav),2)]
            return await self.show("\n".join(lines),rows+[[("История сбоев","incidents")],[("Очередь обработки","waiting")],[("Требуют решения","queue"),("Обновить","integration")],HOME],mid)
        return await self.show("Помощь\n/queue — решения и сверка\n/leads — все заявки\n/search — поиск по DR, телефону и адресу\n"
            "/integration — состояние сервисов и история сбоев\n/settings — звук и напоминания\n/cancel — отмена\n"
            "Ожидание означает, что проверка продолжается. Если требуется решение, откройте карточку. "
            "Для дубля выберите «Сравнить» и сверьте изменения. Перед повтором проверьте заявку в кабинете Тарифника. "
            "Если ответ не пришёл, сначала обновите журнал.",
            [[("Очередь","queue"),("Поиск","search")],[("Сбои","incidents"),("Уведомления","settings")],HOME],mid)


def handlers(view):
    router=Router()
    owner=view.cfg.owner
    started=int(time.time())

    @router.message()
    async def message(event:Message):
        if not allowed(event,owner) or event.date.timestamp()<started:
            return
        try:
            text=(event.text or "").strip()
            command=text.split("@")[0]
            is_start=command=="/start"
            state=await view.api.call("start" if is_start else "status")
            view.bind(state)
            if state["mode"]!="verified":
                return await event.answer("Доступ закрыт. Проверьте запрос в разделе «Интеграции → Telegram» в админке.")
            if is_start:
                marker=Path(os.environ.get("BOT_STATE_DIR","/state"))/"owner-blocked"
                if marker.exists():
                    view.rotate()
                    marker.unlink(missing_ok=True)
                await event.answer("Дом.ру",reply_markup=bottom())
            route={"/queue":"queue",QUEUE:"queue",MENU:"home","/start":"home","/menu":"home","/help":"help",
                   "/leads":"list","/search":"search","/settings":"settings","/integration":"integration","/cancel":"home"}.get(command)
            if not route and (view.search_until>time.time() or any(ch.isdigit() for ch in text)):
                if time.time()-event.date.timestamp()>900:
                    return await view.screen("search")
                if view.search_until>time.time() and view.search_field in ("custompause","customdelay","nightStart","nightEnd"):
                    field=view.search_field
                    now=datetime.now(MSK)
                    try:
                        if field=="custompause":
                            pause=datetime.strptime(text,"%d.%m.%Y %H:%M").replace(tzinfo=MSK)
                            if pause<=now:
                                raise ValueError()
                            value=int(pause.timestamp()*1000)
                            field="pauseUntil"
                        else:
                            value=datetime.strptime(text,"%H:%M").strftime("%H:%M")
                            if field=="customdelay":
                                hour,minute=map(int,value.split(":"))
                                target=now.replace(hour=hour,minute=minute,second=0,microsecond=0)
                                view.next_reminder=(target if target>now else target+timedelta(days=1)).timestamp()
                                view.search_until=0
                                return await view.show("Напомню "+clock(view.next_reminder*1000)+" МСК",[[("Изменить","snooze")],HOME])
                    except ValueError:
                        return await event.answer("Проверьте дату и время по Москве.")
                    d=await view.api_call("home")
                    return await view.screen(view.step("setting",(field,value,d["revision"])))
                if view.search_until>time.time() and view.search_field=="date":
                    try:
                        view.period=dates(text,datetime.now(MSK).year)
                    except ValueError:
                        return await event.answer("Проверьте даты. Например, 01.12–12.12.2026.")
                    view.filter=""
                    route="list"
                elif view.search_until>time.time() and view.search_field=="findcity":
                    view.city_query=text[:80]
                    route="axis:city"
                else:
                    view.query=text[:200]
                    if view.search_until<=time.time():
                        view.period="all"
                        view.filters={}
                    view.filter=""
                    route="list"
            elif route:
                view.query=""
                view.filter=""
                view.days=366
                view.filters={}
                view.period="all"
                view.city_query=""
            if view.api_down:
                view.rotate()
                await view.restore_api()
            await view.screen(route or "help")
        except Refused:
            await event.answer("Доступ закрыт. Используйте /start.")
        except Unavailable:
            await view.unavailable()

    @router.callback_query()
    async def callback(event:CallbackQuery):
        if not allowed(event,owner):
            return
        state=None
        await event.answer()
        try:
            state=await view.api.call("status")
            view.bind(state)
            if state["mode"]!="verified" and not (state["mode"]=="testing" and (event.data or "").startswith("test:")):
                raise Refused()
            if view.api_down and state["mode"]=="verified":
                await view.restore_api()
            await view.screen(event.data or "home",event.message.message_id)
        except Refused:
            if view.binding and state and state.get("mode")=="verified":
                return await view.stale(event.data or "",event.message.message_id)
            await event.message.answer("Команда устарела или доступ закрыт. Обновите меню через /start.")
        except Unavailable:
            await view.unavailable()

    return router


async def run():
    state_dir=Path(os.environ.get("BOT_STATE_DIR","/state"))
    while True:
        try:
            cfg=config()
            bot=telegram(cfg)
            break
        except (ValueError,OSError):
            (state_dir/"invalid-token").touch()
            await sleep_alive(state_dir/"heartbeat",60)
    outgoing=asyncio.Lock()
    view_next=[0.0]
    @bot.session.middleware()
    async def on_response(make_request, bot, method):
        if method.__api_method__ in ("sendMessage","editMessageText"):
            async with outgoing:
                await asyncio.sleep(max(0,view_next[0]-time.monotonic()))
                view_next[0]=time.monotonic()+1
        try:
            result=await make_request(bot,method)
        except TelegramUnauthorizedError:
            (state_dir/"invalid-token").touch()
            raise
        except TelegramRetryAfter as exc:
            view_next[0]=max(view_next[0],time.monotonic()+exc.retry_after)
            raise
        if method.__api_method__=="getUpdates":
            view.received(time.monotonic())
            (state_dir/"invalid-token").unlink(missing_ok=True)
            (state_dir/"received").touch()
        return result
    async with bot:
        # A failed proxy, webhook or token is not a local process crash.
        while True:
            try:
                me=await bot.me()
                if not (await bot.get_webhook_info()).url:
                    break
                wait=60
            except TelegramRetryAfter as exc:
                wait=exc.retry_after
            except TelegramUnauthorizedError:
                (state_dir/"invalid-token").touch()
                wait=300
            except (TelegramAPIError,OSError,TimeoutError):
                wait=30
            await sleep_alive(state_dir/"heartbeat",wait)
        (state_dir/"invalid-token").unlink(missing_ok=True)
        api=Internal(cfg,me.id)
        view=View(bot,cfg,api)
        dp=Dispatcher()
        dp.include_router(handlers(view))
        task=asyncio.create_task(loop(bot,cfg,api,view,Path(os.environ.get("BOT_STATE_DIR","/state"))/"heartbeat"))
        try:
            await dp.start_polling(bot,allowed_updates=["message","callback_query"],handle_as_tasks=False,close_bot_session=False)
        finally:
            task.cancel()
            await asyncio.gather(task,return_exceptions=True)
            await api.client.close()


if __name__=="__main__":
    logging.disable(logging.CRITICAL)
    try:
        asyncio.run(run())
    except Exception:
        raise SystemExit("Bot stopped. Check connectivity and configuration.") from None
