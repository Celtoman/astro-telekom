import asyncio
from .parts import group, split_message
from pathlib import Path
from datetime import datetime
from aiogram import Bot
from aiogram.client.session.aiohttp import AiohttpSession
from aiogram.exceptions import (TelegramBadRequest, TelegramRetryAfter, TelegramUnauthorizedError,
                                 TelegramForbiddenError, TelegramNetworkError, TelegramServerError)
from .api import Refused, Unavailable
from .cards import MSK, card, quiet


def telegram(cfg):
    # All Bot methods, including getMe, polling and callback replies, share this session.
    return Bot(token=cfg.token,session=AiohttpSession(proxy=cfg.proxy,timeout=40))


async def present(bot, owner, text, markup, message_id=None, silent=True):
    parts=list(split_message(text))
    ids=group(owner,message_id)
    for i,(piece,entities) in enumerate(parts):
        opts=dict(chat_id=owner,reply_markup=markup if i==len(parts)-1 else None,
                  text=piece,disable_web_page_preview=True)
        if entities:
            opts["entities"]=entities
        for plain in (False,True):
            try:
                if i<len(ids):
                    await bot.edit_message_text(message_id=ids[i],**opts)
                else:
                    sent=await bot.send_message(disable_notification=silent or i>0,**opts)
                    ids.append(sent.message_id)
                    if len(ids)>1:
                        group(owner,ids[0],ids)
                break
            except TelegramBadRequest as exc:
                if "message is not modified" in str(exc):
                    break
                if plain or not opts.pop("entities",None):
                    raise
    for extra in ids[len(parts):]:
        try:
            await bot.edit_message_text(chat_id=owner,message_id=extra,text="См. обновлённую карточку выше.",reply_markup=None)
        except TelegramBadRequest as exc:
            if "not found" not in str(exc) and "not modified" not in str(exc):
                raise
    if len(ids)>1:
        group(owner,ids[0],ids[:len(parts)])
    return ids[0]


async def deliver(bot,cfg,api,view,state):
    generation=state["generation"]
    item=await api.call("next",generation=generation)
    if item.get("resumed"):
        return await view.recovery()
    if not item.get("number"):
        return
    row=await api.call("card",number=item["number"],generation=generation)
    ack={k:item[k] for k in ("lease","number","version")}
    prefs=item["settings"]
    night=prefs["night"] and quiet(prefs["nightStart"],prefs["nightEnd"],datetime.now(MSK).strftime("%H:%M"))
    category={"review":"decision","reconcile":"decision","duplicate":"duplicate","delivered":"accepted"}.get(row["outcome"],"blocked")
    if row.get("externalStatus")=="created_duplicate":
        category="duplicate"
    audible=prefs.get("sounds",{}).get(category,category not in ("duplicate","blocked"))
    if item.get("waitingIncident"):
        row["commands"]=[]
        row["waitingIncident"]=item["waitingIncident"]
    try:
        try:
            msg=await present(bot,cfg.owner,card(row),view.actions(row),item.get("messageId"),
                              bool(item.get("silent")) or night or not prefs["sound"] or not audible)
        except TelegramBadRequest as exc:
            if "message to edit not found" not in str(exc):
                raise
            if row["outcome"] not in ("review","reconcile"):
                await api.call("ack",generation=generation,messageId=item["messageId"],**ack)
                return
            msg=await present(bot,cfg.owner,card(row),view.actions(row))
    except TelegramBadRequest:
        result=await api.call("ack",generation=generation,failure=True,format=True,**ack)
        if result.get("exhausted"):
            await bot.send_message(chat_id=cfg.owner,text="Карточку не удалось показать. Проверьте журнал заявок в админке.")
        return
    except TelegramRetryAfter as exc:
        await api.call("ack",generation=generation,defer=max(1,int(exc.retry_after)),**ack)
        raise
    except (TelegramNetworkError, TelegramServerError):
        await api.call("ack",generation=generation,failure=True,**ack)
        raise
    await api.call("ack",generation=generation,messageId=msg,**ack)


async def sleep_alive(heartbeat,seconds):
    for _ in range(max(1,int(seconds))):
        heartbeat.touch()
        await asyncio.sleep(1)


async def loop(bot,cfg,api,view,heartbeat:Path):
    tested=None
    failures=0
    offline=False
    blocked=heartbeat.parent/"owner-blocked"
    wait=2
    while True:
        heartbeat.touch()
        try:
            if blocked.exists():
                if view.binding is None or blocked.read_text()==view.binding:
                    state=await api.call("status")
                    view.bind(state)
                    if blocked.exists() and blocked.read_text()==view.binding:
                        await sleep_alive(heartbeat,5)
                        continue
                blocked.unlink(missing_ok=True)
            if offline:
                await bot.get_me()
                view.rotate()
                offline=False
                failures=0
            state=await api.call("status")
            view.bind(state)
            if state["mode"]=="testing" and tested!=state["generation"]:
                await view.show_test()
                tested=state["generation"]
            elif state["mode"]=="verified":
                if not view.checked_connection:
                    await view.recovery()
                if view.api_down and view.last_api:
                    await view.restore_api()
                await deliver(bot,cfg,api,view,state)
                await view.remind()
            failures=0
            wait=2
        except Unavailable:
            if not view.api_down:
                view.rotate()
            view.api_down=True
            wait=10
        except Refused:
            wait=10
        except TelegramRetryAfter as exc:
            wait=max(1,exc.retry_after)
        except (TelegramUnauthorizedError, TelegramForbiddenError) as exc:
            forbidden=isinstance(exc,TelegramForbiddenError)
            if forbidden:
                blocked.write_text(view.binding or "")
            else:
                offline=True
            view.checked_connection=False
            try:
                await api.call("transportDown",generation=view.binding,filter="owner" if forbidden else "token")
            except (Refused,Unavailable):
                pass
            wait=5 if forbidden else 300
        except (TelegramNetworkError, TelegramServerError):
            failures+=1
            if offline:
                wait=[30,60,120,300][min(max(failures-2,0),3)]
                for _ in range(wait):
                    heartbeat.touch()
                    await asyncio.sleep(1)
                continue
            wait=10
            if failures>=2:
                try:
                    await bot.get_me()
                    failures=0
                except TelegramRetryAfter as exc:
                    wait=max(1,exc.retry_after)
                except (TelegramNetworkError, TelegramServerError, TelegramUnauthorizedError, TelegramForbiddenError):
                    offline=True
                    wait=30
                    try:
                        await api.call("transportDown",generation=view.binding)
                    except (Refused,Unavailable):
                        pass
        except Exception:
            wait=10
        await sleep_alive(heartbeat,wait)
