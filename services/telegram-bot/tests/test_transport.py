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
