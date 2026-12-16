import asyncio
from pathlib import Path
from datetime import datetime
from aiogram import Bot
from aiogram.client.session.aiohttp import AiohttpSession
from aiogram.exceptions import TelegramBadRequest, TelegramRetryAfter
from .api import Refused, Unavailable
from .cards import MSK, card, quiet


def telegram(cfg):
    # All Bot methods, including getMe, polling and callback replies, share this session.
    return Bot(token=cfg.token,session=AiohttpSession(proxy=cfg.proxy,timeout=40))


async def present(bot, owner, text, markup, message_id=None, silent=True):
    # Plain text deliberately leaves imported questions and URLs uninterpreted.
    parts=[]
    current=""
    for line in text.splitlines(keepends=True):
        while line:
            free=2000-len(current)
            current+=line[:free]
            line=line[free:]
            if len(current)==2000:
                parts.append(current)
                current=""
    if current.strip():
        parts.append(current)
    opts=dict(chat_id=owner,reply_markup=markup,disable_web_page_preview=True)
    if message_id:
        try:
            await bot.edit_message_text(text=parts[0],message_id=message_id,**opts)
        except TelegramBadRequest as exc:
            if "message is not modified" not in str(exc):
                raise
    else:
        sent=await bot.send_message(text=parts[0],disable_notification=silent,**opts)
        message_id=sent.message_id
    for part in parts[1:]:
        await asyncio.sleep(1)
        await bot.send_message(owner,part,disable_notification=True,disable_web_page_preview=True)
    return message_id


async def deliver(bot,cfg,api,view,state):
    generation=state["generation"]
    item=await api.call("next",generation=generation)
    if not item.get("number"):
        return
    row=await api.call("card",number=item["number"],generation=generation)
    ack={k:item[k] for k in ("lease","number","version")}
    prefs=item["settings"]
    night=prefs["night"] and quiet(prefs["nightStart"],prefs["nightEnd"],datetime.now(MSK).strftime("%H:%M"))
    try:
        msg=await present(bot,cfg.owner,card(row),view.actions(row),item.get("messageId"),
                          night or not prefs["sound"] or row["outcome"]=="duplicate")
    except TelegramBadRequest as exc:
        if "message to edit not found" in str(exc) and row["outcome"] in ("review","reconcile"):
            msg=await present(bot,cfg.owner,card(row),view.actions(row))
        else:
            await api.call("ack",generation=generation,failure=True,**ack)
            return
    await api.call("ack",generation=generation,messageId=msg,**ack)


async def loop(bot,cfg,api,view,heartbeat:Path):
    tested=None
    failures=0
    wait=2
    while True:
        heartbeat.touch()
        try:
            state=await api.call("status")
            view.bind(state)
            if state["mode"]=="testing" and tested!=state["generation"]:
                await view.show_test()
                tested=state["generation"]
            elif state["mode"]=="verified":
                await deliver(bot,cfg,api,view,state)
                await view.remind()
            failures=0
            wait=2
        except (Refused,Unavailable):
            wait=10
        except TelegramRetryAfter as exc:
            wait=max(1,exc.retry_after)
        except Exception:
            failures+=1
            wait=10
            if failures>=2:
                try:
                    await bot.get_me()
                    failures=0
                except Exception:
                    wait=[30,60,120,300][min(failures-2,3)]
        for _ in range(wait):
            heartbeat.touch()
            await asyncio.sleep(1)
