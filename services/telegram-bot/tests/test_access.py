import os
import unittest
from unittest.mock import patch
from types import SimpleNamespace
from bot.access import config, allowed
from bot.cards import card, quiet, action_key, decode
from bot.watch import retry_allowed


class TestBot(unittest.TestCase):
    def test_proxy_and_owner(self):
        env = dict(TELEGRAM_OWNER_ID="42", TELEGRAM_BOT_TOKEN="42:secret",
                   TELEGRAM_INTERNAL_KEY="a"*42, BOT_API_URL="http://api:3000/api/v1")
        with patch.dict(os.environ, env, clear=True):
            for value in ("", "https://proxy:80", "socks5://host", "http://host:8/path"):
                os.environ["TELEGRAM_PROXY_URL"] = value
                with self.assertRaises(ValueError):
                    config()
            for scheme in ("socks5", "http"):
                os.environ["TELEGRAM_PROXY_URL"] = scheme+"://user:password@proxy:1234"
                self.assertEqual(config().owner,42)
        for sender, chat, kind, expected in [(42,42,"private",True),(11,42,"private",False),(42,42,"group",False),(42,11,"private",False)]:
            event=SimpleNamespace(from_user=SimpleNamespace(id=sender),chat=SimpleNamespace(id=chat,type=kind))
            self.assertEqual(allowed(event,42),expected)

    def test_cards(self):
        row={"reference":"DR-0123","phone":"+70000000000","address":"Тестовый дом 9","outcome":"reconcile",
             "comment":"<текст>"+"ы"*493,"reasons":["unknown","contract_failed"],"utm":{"utm_source":"example"}}
        result=card(row)
        self.assertIn(row["phone"],result)
        self.assertIn(row["comment"],result)
        self.assertIn("сверка",result.lower())
        self.assertIn("utm_source",result)
        self.assertTrue(quiet("23:00","08:00","01:00"))
        self.assertFalse(quiet("23:00","08:00","08:00"))
        key=action_key("x"*40,"approve",123,"generation")
        self.assertLessEqual(len(key.encode()),64)
        self.assertEqual(decode("x"*40,key,"generation"),("approve",123))
        self.assertIsNone(decode("x"*40,key,"next"))
        self.assertIsNone(decode("x"*40,key.replace("123","124"),"generation"))

    def test_watcher(self):
        self.assertFalse(retry_allowed([100,200,300],400))
        self.assertTrue(retry_allowed([100,200,300],1001))
