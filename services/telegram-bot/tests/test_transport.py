import unittest
from unittest.mock import AsyncMock, patch
from types import SimpleNamespace
from bot.access import Config
from bot.transport import telegram, deliver
from bot.__main__ import View, handlers
from bot.api import Refused


class Transport(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.cfg=Config(42,"101:synthetic","socks5://127.0.0.1:10101","x"*42,"http://api:3000/api/v1")
        self.api=AsyncMock()
        self.bot=AsyncMock()
        self.view=View(self.bot,self.cfg,self.api)
        self.view.bind({"generation":"one"})

    async def test_proxy_is_required_for_both_schemes(self):
        for scheme in ("socks5","http"):
            cfg=Config(42,"101:synthetic",scheme+"://127.0.0.1:10101","x"*42,self.cfg.api)
            bot=telegram(cfg)
            try:
                self.assertEqual(bot.session.proxy,cfg.proxy)
                with patch.object(bot.session,"make_request",AsyncMock(side_effect=OSError("proxy offline"))) as call:
                    with self.assertRaises(OSError):
                        await bot.get_me()
                    call.assert_awaited_once()
                    self.assertIs(bot.session.proxy,cfg.proxy)
            finally:
                await bot.session.close()

    async def test_unrelated_actor_cannot_trigger_http(self):
        router=handlers(self.view)
        event=SimpleNamespace(from_user=SimpleNamespace(id=77),chat=SimpleNamespace(id=42,type="private"),text="/start")
        await router.message.handlers[0].callback(event)
        self.api.call.assert_not_awaited()

    async def test_existing_card_is_edited_and_the_receipt_acknowledged(self):
        row={"reference":"DR-0003","number":3,"version":"a"*64,"phone":"+70000000000",
             "address":"Тестовый дом","commands":["finish"],"outcome":"review"}
        self.api.call.side_effect=[{"lease":"test","messageId":111,"version":"v","number":3,
          "settings":{"night":False,"sound":True}},row,{"ok":True}]
        await deliver(self.bot,self.cfg,self.api,self.view,{"generation":"one"})
        self.bot.send_message.assert_not_awaited()
        self.bot.edit_message_text.assert_awaited_once()
        self.assertEqual(self.api.call.await_args.kwargs["messageId"],111)
        self.assertNotIn("phone",self.api.call.await_args.kwargs)

    async def test_confirm_requires_server_rights_and_a_current_session(self):
        self.api.call.return_value={"commands":[],"number":3,"phone":"123","address":"Тестовый дом","reference":"DR-0003"}
        key=self.view.step("ask",(3,"v","approve"))
        await self.view.screen(key,1)
        self.assertEqual([x.args[0] for x in self.api.call.await_args_list],["card","card"])
        self.view.bind({"generation":"two"})
        with self.assertRaises(Refused):
            await self.view.screen(key,1)

    async def test_change_needs_a_second_press_and_is_never_replayed(self):
        row={"commands":["approve"],"createdAt":"2026-12-17T00:00:00Z","number":3,"phone":"123","address":"Тестовый дом","reference":"DR-0003"}
        self.api.call.return_value=row
        key=self.view.step("ask",(3,"v","approve"))
        await self.view.screen(key,13)
        self.assertEqual(self.api.call.await_count,1)
        confirm=self.bot.edit_message_text.await_args.kwargs["reply_markup"].inline_keyboard[0][0].callback_data
        self.api.call.side_effect=[{"ok":True},{**row,"commands":[],"version":"new"},{"items":[]}]
        await self.view.screen(confirm,13)
        with self.assertRaises(Refused):
            await self.view.screen(confirm,13)
        self.assertEqual([x.args[0] for x in self.api.call.await_args_list].count("decision"),1)

    async def test_signed_receipt_time_and_expired_data(self):
        row={"number":179,"createdAt":"2025-12-01T04:05:06.010Z"}
        key=self.view.receipt(row)
        self.assertLessEqual(len(key.encode()),64)
        self.api.call.return_value={"expired":True}
        self.bot.send_message.return_value=SimpleNamespace(message_id=7)
        await self.view.screen(key,13)
        self.bot.edit_message_text.assert_not_awaited()
        self.assertIn("удалены",self.bot.send_message.await_args.kwargs["text"])
        with self.assertRaises(Refused):
            await self.view.screen(key.replace("179","1790"),13)

    def test_identifies_actual_receiver_on_acceptance_and_partner_duplicate(self):
        from bot.cards import card
        for status in ("created","created_duplicate","operator_verified"):
            rendered=card(dict(outcome="delivered",reference="DR-123",externalStatus=status,
                               recipient="simulator",phone="test",address="test",externalLeadId="abc"))
            self.assertIn("Имитатор",rendered)
            self.assertNotIn("Тарифник",rendered)

    async def test_skip_is_scoped_to_the_current_pass_and_survives_restart(self):
        state=dict(total=1,remaining=1,completed=0,skipped=0,queued=1,added=0,next=7,revision=3)
        row=dict(commands=["approve"],version="v",createdAt="2026-12-17T00:00:00Z",
                 number=7,phone="test",address="test",reference="DR-7",outcome="review")
        self.api.call.side_effect=[state,row,{**state,"next":None,"skipped":1,"remaining":0}]
        with patch("bot.__main__.present",new_callable=AsyncMock) as output:
            await self.view.screen("resume",9)
            markup=output.await_args.args[3]
            skip=next(b.callback_data for line in markup.inline_keyboard for b in line if b.text=="Пропустить")
            await self.view.screen(skip,9)
            self.assertIn("Пропущено · 1",output.await_args.args[2])
            self.assertEqual(self.api.call.await_args.args[0],"passSkip")
            self.assertEqual(self.api.call.await_args.kwargs["revision"],3)
            self.assertNotIn("Пропустить",str(self.view.actions(row)))
            with self.assertRaises(Refused):
                await self.view.screen(skip,9)

    async def test_technical_incident_updates_once_and_only_closes_with_evidence(self):
        from datetime import datetime
        p=dict(sound=True,sounds={"technical":True},night=False)
        now=datetime.now()
        self.view.show=AsyncMock(return_value=4)
        incident=dict(id="signal",openedAt="2026-12-17T00:00:00Z",direction="tarifnik",level="critical")
        for state in ({"active":[incident]},{"active":[incident]},{}):
            await self.view.alerts(state,p,False,now)
        self.view.show.assert_awaited_once()
        await self.view.alerts({"resolved":["signal"]},p,False,now)
        self.assertEqual(self.view.show.await_args.args[2],4)

    async def test_recovery_choice_is_signed_and_does_not_send_a_decision(self):
        self.api.call.side_effect=[dict(choice="pending",revision=7,total=101),
            dict(count=2,settings=dict(night=False,sound=False,sounds={})),dict(choice="day")]
        self.view.show=AsyncMock()
        await self.view.recovery()
        rows=self.view.show.await_args.args[1]
        day=next(key for line in rows for title,key in line if title=="За последние сутки")
        await self.view.screen(day,15)
        self.assertEqual(self.api.call.await_args.args[0],"catchup")
        self.assertEqual(self.api.call.await_args.kwargs["revision"],7)
        with self.assertRaises(Refused):
            await self.view.screen(day,15)

    async def test_probe_needs_explicit_confirmation_and_no_method_probes(self):
        info=dict(checkedAt=1750000000000,capabilities={"tarifnik":True},signals={},waiting=0,incidents=0,count=0)
        self.api.call.return_value=info
        self.view.show=AsyncMock()
        await self.view.screen("direction:contract")
        self.assertNotIn("Проверить соединение",str(self.view.show.await_args.args))
        await self.view.screen("direction:tarifnik")
        key=self.view.show.await_args.args[1][0][0][1]
        await self.view.screen(key)
        self.assertEqual(self.api.call.await_count,2)
        await self.view.screen(self.view.show.await_args.args[1][0][0][1])
        self.assertEqual(self.api.call.await_args_list[2].args[0],"probe")
        self.assertEqual(self.api.call.await_args_list[2].kwargs["filter"],"tarifnik")

    async def test_duplicate_can_only_be_reopened_from_comparison(self):
        row={"commands":["reopen_duplicate"],"version":"v","number":8,"reference":"new","primaryReference":"DR-7"}
        self.assertNotIn("Рассмотреть повторно",str(self.view.actions(row)))
        self.view.show=AsyncMock()
        self.api.call.return_value=row
        await self.view.screen("compare:8")
        self.assertIn("Рассмотреть повторно",str(self.view.show.await_args.args))
        row["commands"]=[]
        await self.view.screen("compare:8")
        self.assertNotIn("Рассмотреть повторно",str(self.view.show.await_args.args))

    async def test_custom_range_is_inclusive_and_unambiguous(self):
        from bot.filters import dates
        self.assertEqual(dates("1.12–13.12",2026),["2026-12-01","2026-12-13"])
        self.assertEqual(dates("29.02.2024",2026),["2024-02-29","2024-02-29"])
        for value in ("31.02.2025","17.12 - 01.01","19.02.2023abc","1.1 - 2.1 - 3.1"):
            with self.assertRaises(ValueError):
                dates(value,2026)
