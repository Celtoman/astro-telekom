import asyncio
import logging
import os
import secrets
import time
from datetime import datetime
from pathlib import Path
from uuid import uuid4

from aiogram import Dispatcher, Router
from aiogram.types import CallbackQuery, Message
from .access import allowed, config
from .api import Internal, Refused, Unavailable
from .cards import ACTIONS, MSK, TITLES, action_key, card, clock, decode, quiet, reason
from .keyboard import HOME, MENU, QUEUE, bottom, buttons
from .transport import telegram, present, loop


def age(date):
    minutes=max(0,int((time.time()-datetime.fromisoformat(date).timestamp())//60))
    return f"{minutes//60} ч {minutes%60} мин" if minutes>=60 else f"{minutes} мин"


class View:
    def __init__(self,bot,cfg,api):
        self.bot,self.cfg,self.api=bot,cfg,api
        self.session=secrets.token_hex(16)
        self.binding=None
        self.reset()

    def reset(self):
        self.steps={}
        self.query=""
        self.search_until=0
        self.days=7
        self.filter=""
        self.return_to="home"
        self.next_reminder=0
        self.next_read=0
        self.expiry_day=None

    def bind(self,state):
        if self.binding!=state["generation"]:
            self.reset()
            self.binding=state["generation"]

    def key(self,action,n=0):
        return action_key(self.cfg.key,action,n,self.session+self.binding)

    def step(self,action,value):
        n=secrets.randbelow(10**9)
        self.steps={k:v for k,v in self.steps.items() if v[0]>time.monotonic()}
        self.steps[n]=(time.monotonic()+900,action,value)
        return self.key(action,n)

    async def api_call(self,action,**kw):
        return await self.api.call(action,generation=self.binding,**kw)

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

    def actions(self,item):
        number=item["number"]
        rows=[]
        for action in item["commands"]:
            if action in ACTIONS:
                rows.append([(ACTIONS[action],self.step("ask",(number,item["version"],action)))])
        if item.get("primaryReference"):
            rows.append([("Сравнить",f"compare:{number}")])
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
        if data["settings"]["pauseUntil"]>time.time()*1000:
            text.append("Пауза до "+clock(data["settings"]["pauseUntil"]))
        await self.show("\n".join(text),[[("Требуют решения · "+str(count),"queue")],[("Заявки","list"),("Интеграция","integration")],
                                         [("Настройки","settings"),("Обновить","home")]],mid)

    async def remind(self):
        if self.next_read>time.time():
            return
        self.next_read=time.time()+30
        info=await self.api_call("home")
        p=info["settings"]
        if not info.get("enabled"):
            return
        now=datetime.now(MSK)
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
                        [[("Открыть очередь","queue")],[("Напомнить позже","snooze")]],silent=not p["sound"])

    async def screen(self,route,mid=None):
        self.search_until=0
        action,_,raw=route.partition(":")
        n=int(raw) if raw.isdigit() else 0
        if action in {"ask","apply","test","setting","delay","disable"}:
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
            if action in {"setting","disable"}:
                pref,new,revision=value
                if action=="setting" and not new and pref in {"sound","first"}:
                    return await self.show("Подтвердите отключение.",[[("Подтверждаю",self.step("disable",value)),("Назад","settings")]],mid)
                await self.api_call("settings",preference=pref,value=new,revision=revision,confirmed=action=="disable")
                return await self.screen("settings",mid)
            number,version,command=value
            if action=="apply":
                await self.api_call("decision",number=number,review=dict(version=version,command=command,
                                    confirmed=True,key=str(uuid4()),acknowledgeDuplicate=command=="retry_delivery"))
                await self.detail(number,mid)
                remaining=await self.api_call("queue")
                if remaining.get("items"):
                    await self.show("Решение сохранено",[[("Следующая заявка · "+str(remaining["count"]),self.receipt(remaining["items"][0]))],HOME])
                return
            data=await self.api_call("card",number=number)
            if command not in data["commands"]:
                return await self.detail(number,mid)
            lines=[ACTIONS[command]+"?",data["reference"]+" · "+clock(data["createdAt"])+" МСК",data["phone"],data["address"],data.get("interest")]
            if len(version)==64:
                lines.append("Подтверждение до "+clock(int(version[:12],16)+900000)+" МСК")
            lines.append({"retry_delivery":"Возможен дубль. Подтверждая, вы разрешаете ещё одну передачу.",
                          "confirm_delivery":"Сверьте телефон, дом и время в кабинете. Повторы прекратятся.",
                          "reopen_duplicate":"Можно открыть один раз. После проверок потребуется отдельное решение.",
                          "approve_exception":"Исключение по профилю действует только для этой заявки.",
                          "finish":"Заявка будет закрыта без передачи."}.get(command))
            return await self.show("\n".join(x for x in lines if x),[[("Подтверждаю",self.step("apply",value)),("Отмена",f"card:{number}")]],mid)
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
            return await self.show("Когда напомнить обо всей очереди?",[[(str(v)+" мин",self.key("delay",v))] for v in (15,30,60,120,180,360)]+[HOME],mid)
        if action=="card":
            return await self.detail(n,mid)
        if action=="compare":
            row=await self.api_call("card",number=n)
            columns={"houseKey":"дом","tariff":"тариф","equipment":"оборудование","services":"услуги","comment":"вопрос"}
            lines=[row["reference"]+" и "+(row.get("primaryReference") or "исходная заявка")]
            if row.get("previousTime"):
                lines.append("Ранее · "+clock(row["previousTime"])+" · "+TITLES.get(row.get("sourceOutcome"),"Завершена"))
                lines.append("Адрес · "+(row.get("previousAddress") or "н/д"))
                prior=row.get("previousInterest") or {}
                lines.append("Выбор · "+(prior.get("modelName") or prior.get("tariffName") or "без тарифа"))
                if row.get("previousExternalId"):
                    lines.append("Номер Тарифника · "+row["previousExternalId"])
                lines.append("Сейчас · "+(row.get("address") or "н/д")+" · "+(row.get("interest") or "без тарифа"))
            for k,label in [("changed","Изменено"),("omitted","Больше не указано")]:
                if row.get(k):
                    lines.append(label+" · "+", ".join(columns.get(v,v) for v in row[k]))
            lines.extend(["Ранее · "+(row.get("previousComment") or "без вопроса"),"Сейчас · "+(row.get("comment") or "без вопроса")])
            buttons_back=[[("К заявке",f"card:{n}")],HOME]
            if row.get("primaryReference"):
                ref=row["primaryReference"]
                buttons_back.insert(0,[("Открыть "+ref,"card:"+ref.split("-")[-1])])
            return await self.show("\n".join(lines),buttons_back,mid)
        if action=="search":
            self.search_until=time.time()+900
            return await self.show("Введите телефон, номер DR или адрес. Жду 15 минут.",[[("Отмена","list")]],mid)
        if action=="days":
            self.days=n
            self.query=""
            action,n="list",0
        if action=="filter":
            self.filter=raw
            self.query=""
            action,n="list",0
        if action in ("list","queue"):
            self.return_to=f"{action}:{n}"
            info=await self.api_call(action,offset=n,**(dict(days=self.days,query=self.query,filter=self.filter) if action=="list" else {}))
            rows=[]
            for row in info["items"]:
                reasons=reason(row)
                label=(reasons[0]+(f" +{len(reasons)-1}" if len(reasons)>1 else "")) if reasons else TITLES.get(row["outcome"],"Заблокирована")
                rows.append([(row["reference"]+" · "+label+" · "+age(row["createdAt"]),self.receipt(row))])
            nav=[]
            if n:
                nav.append(("Назад",f"{action}:{n-5}"))
            if n+5<info["count"]:
                nav.append(("Дальше",f"{action}:{n+5}"))
            rows.append(nav)
            if action=="list":
                rows.extend([[("Сегодня","days:1"),("7 дней","days:7"),("30 дней","days:30")],
                             [("Переданы","filter:delivered"),("Дубли","filter:duplicate"),("Все","filter:")],[("Поиск","search")]])
            title="Требуют решения" if action=="queue" else "Заявки"
            label=title+" · "+str(info["count"])
            if action=="list":
                label+="\n"+("Поиск по заявкам" if self.query else f"Период · {self.days} дн.")
            return await self.show(label,rows+[HOME],mid)
        if action=="settings":
            d=await self.api_call("home")
            p=d["settings"]
            def choice(title,key,value):
                return (title,self.step("setting",(key,value,d["revision"])))
            return await self.show(f"Настройки · МСК\nНочной режим {p['nightStart']}–{p['nightEnd']}\nПервое напоминание · {p['first']} мин. Повтор · {p['repeat']} мин.",
                [[choice("Звук · "+("вкл" if p["sound"] else "выкл"),"sound",not p["sound"]),
                  choice("Ночь · "+("вкл" if p["night"] else "выкл"),"night",not p["night"])],
                 [choice("Отключить напоминания" if p["first"] else "Включить напоминания","first",0 if p["first"] else 15)],
                 [choice("Пауза на час","pauseUntil",int(time.time()*1000)+3600000),choice("Возобновить","pauseUntil",0)],HOME],mid)
        if action=="integration":
            info=await self.api_call("home")
            return await self.show(f"Интеграция\nОжидают обработки · {info['waiting']}\nОткрытые инциденты · {info['incidents']}",
                                   [[("Очередь","queue"),("Обновить","integration")],HOME],mid)
        return await self.show("Помощь\n/queue — решения и сверка\n/leads — все заявки\n/search — поиск по DR, телефону и адресу\n"
            "/integration — состояние сервисов\n/settings — звук и напоминания\n/cancel — отмена\n"
            "При неизвестном результате сначала сверьте заявку в кабинете. Повтор возможен только после подтверждения.",[HOME],mid)


def handlers(view):
    router=Router()
    owner=view.cfg.owner

    @router.message()
    async def message(event:Message):
        if not allowed(event,owner):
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
                await event.answer("Дом.ру",reply_markup=bottom())
            route={"/queue":"queue",QUEUE:"queue",MENU:"home","/start":"home","/menu":"home","/help":"help",
                   "/leads":"list","/search":"search","/settings":"settings","/integration":"integration","/cancel":"home"}.get(command)
            if not route and (view.search_until>time.time() or any(ch.isdigit() for ch in text)):
                if time.time()-event.date.timestamp()>60:
                    return await view.screen("search")
                view.query=text
                view.days=366
                view.filter=""
                route="list"
            elif route:
                view.query=""
                view.filter=""
                view.days=7
            await view.screen(route or "help")
        except Refused:
            await event.answer("Доступ закрыт. Используйте /start.")
        except Unavailable:
            await event.answer("Нет связи с сервером. Состояние приёма и передачи неизвестно.")

    @router.callback_query()
    async def callback(event:CallbackQuery):
        if not allowed(event,owner):
            return
        await event.answer()
        try:
            state=await view.api.call("status")
            view.bind(state)
            if state["mode"]!="verified" and not (state["mode"]=="testing" and (event.data or "").startswith("test:")):
                raise Refused()
            await view.screen(event.data or "home",event.message.message_id)
        except Refused:
            await event.message.answer("Команда устарела или доступ закрыт. Обновите меню через /start.")
        except Unavailable:
            await event.message.answer("Нет связи с сервером. Проверьте результат перед повтором.")

    return router


async def run():
    cfg=config()
    bot=telegram(cfg)
    state_dir=Path(os.environ.get("BOT_STATE_DIR","/state"))
    @bot.session.middleware()
    async def on_response(make_request, bot, method):
        result=await make_request(bot,method)
        if method.__api_method__=="getUpdates":
            (state_dir/"received").touch()
        return result
    async with bot:
        me=await bot.get_me()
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
