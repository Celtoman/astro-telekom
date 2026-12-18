import unittest
import tempfile
from pathlib import Path
from unittest.mock import AsyncMock, patch
from types import SimpleNamespace
from bot.cards import card, reason
from bot.__main__ import View
from bot.access import Config
from bot.transport import present

class Reliability(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.dict("os.environ", BOT_STATE_DIR=self.enterContext(tempfile.TemporaryDirectory())))
        self.bot=AsyncMock()
        self.api=AsyncMock()
        self.cfg=Config(42,"101:synthetic","http://localhost:5555","x"*42,"http://api:3000/api/v1")
        self.v=View(self.bot,self.cfg,self.api)
        self.v.bind({"generation":"one"})

    async def test_confirmation_has_full_context(self):
        row=dict(number=4,reference="DR-0004",address="Дом",phone="test",commands=["retry_delivery"],
                 comment="Я"*500,reasons=["unknown","changed"],attempts=2,
                 attemptHistory=[dict(attemptNumber=2,status="FAILED",createdAt="2026-12-17T05:30:00Z")])
        self.api.call.return_value=row
        self.v.show=AsyncMock()
        await self.v.screen(self.v.step("ask",(4,"v","retry_delivery")),11)
        body=self.v.show.await_args.args[0]
        for s in [row["comment"],"08:30","дубль",*reason(row)]:
            self.assertIn(s,body)

    async def test_poll_recovery_invalidates_signed_mutations(self):
        from bot.api import Refused
        first=self.v.step("apply",(4,"v","approve"))
        self.v.received(1)
        self.v.received(122)
        with self.assertRaises(Refused):
            await self.v.screen(first,9)
        self.api.call.assert_not_called()
        self.assertFalse(self.v.checked_connection)

    async def test_forbidden_keeps_single_loop_and_requires_owner_start(self):
        from aiogram.exceptions import TelegramForbiddenError
        from bot.transport import loop
        from bot.__main__ import handlers
        from datetime import datetime,timezone
        import asyncio
        state=dict(mode="verified",generation="one")
        self.v.recovery=AsyncMock()
        self.v.remind=AsyncMock()
        self.v.screen=AsyncMock()
        self.api.call.return_value=state
        router=handlers(self.v)
        with tempfile.TemporaryDirectory() as folder, patch.dict("os.environ",BOT_STATE_DIR=folder):
            marker=Path(folder)/"owner-blocked"
            async def sleep(*args):
                if not marker.exists():
                    return
                for who in [55,42]:
                    event=SimpleNamespace(from_user=SimpleNamespace(id=who),chat=SimpleNamespace(id=42,type="private"),
                        text="/start",date=datetime.now(timezone.utc),answer=AsyncMock())
                    await router.message.handlers[0].callback(event)
                    self.assertEqual(marker.exists(),who!=42)
            with patch("bot.transport.sleep_alive",sleep),patch("bot.transport.deliver",new_callable=AsyncMock) as send:
                send.side_effect=[TelegramForbiddenError(method=None,message="blocked"),asyncio.CancelledError()]
                with self.assertRaises(asyncio.CancelledError):
                    await loop(self.bot,self.cfg,self.api,self.v,Path(folder)/"heartbeat")
                self.assertEqual(send.await_count,2)
                self.assertIn("transportDown",[c.args[0] for c in self.api.call.await_args_list])

    async def test_invalid_token_does_not_consume_restart_budget(self):
        from bot.__main__ import run
        import asyncio
        from aiogram.exceptions import TelegramUnauthorizedError
        with tempfile.TemporaryDirectory() as folder, patch.dict("os.environ",BOT_STATE_DIR=folder):
            self.bot.session=SimpleNamespace(middleware=lambda:lambda fn:fn)
            self.bot.me.side_effect=TelegramUnauthorizedError(method=None,message="invalid")
            with patch("bot.__main__.config",return_value=self.cfg),patch("bot.__main__.telegram",return_value=self.bot),patch("bot.__main__.sleep_alive",side_effect=asyncio.CancelledError()):
                with self.assertRaises(asyncio.CancelledError):
                    await run()
            self.assertTrue((Path(folder)/"invalid-token").exists())

    async def test_api_unavailable_has_no_mutation_and_recovers(self):
        self.v.show=AsyncMock()
        key=self.v.step("apply",(2,"old","finish"))
        await self.v.unavailable()
        self.assertNotIn(key,str(self.v.show.await_args.args))
        self.assertIn("Проверить соединение",str(self.v.show.await_args.args))
        self.api.call.return_value={"count":4}
        await self.v.restore_api()
        self.assertFalse(self.v.api_down)
        self.assertEqual(self.api.call.await_args.args[0],"home")
        self.assertIn("4",self.v.show.await_args.args[0])

    async def test_history_global_result_and_no_matches(self):
        self.v.show=AsyncMock()
        self.api.call.return_value=dict(items=[],count=0,globalCount=5,fullyCleared=True,clearedBefore="2026-01-01T00:00:00Z")
        self.v.filters={"status":"duplicate"}
        self.v.query="DR-0456"
        await self.v.screen("list",12)
        self.assertIn("Во всём журнале · 5",self.v.show.await_args.args[0])
        self.assertIn("Период очищен",self.v.show.await_args.args[0])
        self.api.call.return_value=dict(items=[],total=9,active=2)
        await self.v.screen("incidents:7:telegram:0",12)
        self.assertEqual(self.api.call.await_args.kwargs["period"],7)
        self.assertIn("Устранены · 7",self.v.show.await_args.args[0])

    async def test_alert_slots_not_replayed(self):
        from bot.incidents import slot
        self.assertEqual([slot(t) for t in (0,29,30,59,60,179,180,300)],[0,0,1,1,2,2,3,4])
        from bot.cards import MSK,datetime,timedelta
        self.v.show=AsyncMock(return_value=4)
        now=datetime.now(MSK)
        info=dict(active=[dict(id="abc",level="critical",direction="tarifnik",openedAt=now.isoformat())])
        p=dict(night=False,sound=True,sounds={"technical":True})
        for i in [0,1,30,30,59,60,175,180,180]:
            await self.v.alerts(info,p,False,now+timedelta(minutes=i))
        self.assertEqual(self.v.show.await_count,10)
        self.assertEqual([v.kwargs["filter"] for v in self.api.call.await_args_list],["telegram"]+["reminder"]*3)

    async def test_deleted_alert_does_not_repeat_recovery(self):
        from aiogram.exceptions import TelegramBadRequest
        from bot.cards import MSK,datetime,timedelta
        missing=TelegramBadRequest(method=None,message="message to edit not found")
        self.v.show=AsyncMock(side_effect=[4,missing,5,6,missing])
        now=datetime.now(MSK)
        info=dict(active=[dict(id="abc",level="critical",direction="telegram",openedAt=now.isoformat())])
        p=dict(night=False,sound=True,sounds={"technical":True})
        await self.v.alerts(info,p,False,now)
        await self.v.alerts(info,p,False,now+timedelta(minutes=1))
        self.assertEqual(self.v.incidents["abc"]["mid"],5)
        for _ in range(2):
            await self.v.alerts(dict(resolved=["abc"]),p,False,now+timedelta(minutes=2))
        self.assertEqual(self.v.show.await_count,5)
        self.assertNotIn("abc",self.v.incidents)
        self.assertEqual([v.kwargs["filter"] for v in self.api.call.await_args_list],["telegram","recovered"])

    async def test_funds_are_not_a_service_outage(self):
        from bot.cards import MSK,datetime,timedelta
        self.v.show=AsyncMock(return_value=4)
        now=datetime.now(MSK)
        notice=dict(reason="money",title="Низкий баланс DaData",detail="96,20 ₽ · порог 100 ₽")
        item=dict(id="money",direction="funds",level="critical",openedAt=now.isoformat(),notice=notice)
        p=dict(night=False,sound=True,sounds={"technical":True})
        for i in [0,30]:
            await self.v.alerts(dict(active=[item]),p,False,now+timedelta(minutes=i))
        for call in self.v.show.await_args_list:
            self.assertIn("96,20 ₽",call.args[0])
            self.assertIn("100 ₽",call.args[0])
            self.assertNotIn("сбой",call.args[0].lower())
        await self.v.alerts(dict(resolved=["money"]),p,False,now+timedelta(minutes=31))
        self.assertIn("норме",self.v.show.await_args.args[0])

    async def test_watch_does_not_drop_unacknowledged_timestamps(self):
        from bot.watch import sync
        from concurrent.futures import ThreadPoolExecutor
        with tempfile.TemporaryDirectory() as folder,ThreadPoolExecutor(1) as pool:
            path=Path(folder)/"events.jsonl"
            path.write_text('{"at":123,"failures":1}\n')
            for result,empty in [({},False),({"recorded":1},True)]:
                with patch("bot.watch.report",new_callable=AsyncMock,return_value=result) as report:
                    pool.submit(sync,Path(folder),[123],False).result()
                    self.assertEqual(report.await_args.args[-1],[{"at":123,"failures":1}])
                    self.assertEqual(path.read_text()=="",empty)

    async def test_link_and_part_updates(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict("os.environ",BOT_STATE_DIR=folder,PUBLIC_SITE_URL="https://tarify-dom.ru",BOT_SITE_ALIASES="tv-internet-dom.ru"), patch("asyncio.sleep",new_callable=AsyncMock):
            self.bot.send_message.side_effect=[SimpleNamespace(message_id=i) for i in range(20,40)]
            row=dict(number=1,phone="x",address="Дом",reference="DR-0001",commands=["finish"],
                     page="https://tv-internet-dom.ru/kazan?a=1#b",pages=["/kazan","//bad.example/a"],
                     comment="🌐"*3900,remainingChanges=8)
            text=card(row)
            self.assertNotIn("?a",text)
            self.assertIn("8",text)
            mid=await present(self.bot,42,text,"keys")
            sent=self.bot.send_message.await_args_list
            self.assertGreater(len(sent),1)
            self.assertTrue(all("DR-0001" in x.kwargs["text"] for x in sent))
            self.assertTrue(all(not x.kwargs["reply_markup"] for x in sent[:-1]))
            self.assertEqual(sent[-1].kwargs["reply_markup"],"keys")
            self.assertEqual([e.url for x in sent for e in x.kwargs.get("entities") or [] if e.url],["https://tarify-dom.ru/kazan"])
            await present(self.bot,42,text,"new",19+len(sent))
            self.assertEqual(self.bot.send_message.await_count,len(sent))
            self.assertEqual(self.bot.edit_message_text.await_count,len(sent))
            self.assertEqual(mid,20)
