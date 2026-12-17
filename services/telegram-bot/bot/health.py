"""Fresh local worker, successful API heartbeat and successful Telegram polling."""
import os
import time
from pathlib import Path


def healthy(state, now):
    try:
        return all(0 <= now-(state/name).stat().st_mtime < limit
                   for name, limit in (("heartbeat", 150), ("api-ok", 100), ("received", 120)))
    except OSError:
        return False


if __name__ == "__main__":
    raise SystemExit(0 if healthy(Path(os.environ.get("BOT_STATE_DIR", "/state")), time.time()) else 1)
