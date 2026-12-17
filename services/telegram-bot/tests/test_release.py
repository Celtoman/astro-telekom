import json
import os
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from bot.access import config
from bot.health import healthy
from bot.__main__ import handlers


class Launch(unittest.IsolatedAsyncioTestCase):
    def test_isolated_config_and_freshness(self):
        with TemporaryDirectory() as folder:
            state = Path(folder)
            file = state / "bot.json"
            with patch.dict(os.environ, {"BOT_CONFIG_FILE": str(file)}, clear=True):
                with self.assertRaises(FileNotFoundError):
                    config()
                file.write_text(json.dumps(dict(TELEGRAM_OWNER_ID="42", TELEGRAM_BOT_TOKEN="101:secret",
                    TELEGRAM_INTERNAL_KEY="k"*40, TELEGRAM_PROXY_URL="http://proxy:1234")))
                self.assertEqual(config().owner, 42)
            for name in ("heartbeat", "api-ok", "received"):
                self.assertFalse(healthy(state, time.time()))
                (state / name).touch()
            self.assertTrue(healthy(state, time.time()))
            self.assertFalse(healthy(state, time.time()+121))

    async def test_old_start_is_never_replayed(self):
        view = SimpleNamespace(cfg=SimpleNamespace(owner=42), api=AsyncMock())
        router = handlers(view)
        event = SimpleNamespace(from_user=SimpleNamespace(id=42), chat=SimpleNamespace(id=42,type="private"),
                                text="/start", date=datetime.fromtimestamp(100, timezone.utc))
        await router.message.handlers[0].callback(event)
        view.api.call.assert_not_awaited()
