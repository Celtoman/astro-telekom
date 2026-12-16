from dataclasses import dataclass
from os import environ
from urllib.parse import urlsplit


@dataclass(frozen=True, repr=False)
class Config:
    owner: int
    token: str
    proxy: str
    key: str
    api: str


def config():
    owner = environ.get("TELEGRAM_OWNER_ID", "")
    token = environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    key = environ.get("TELEGRAM_INTERNAL_KEY", "")
    api = environ.get("BOT_API_URL", "http://api:3000/api/v1").rstrip("/")
    proxy = environ.get("TELEGRAM_PROXY_URL", "")
    try:
        parts = urlsplit(proxy)
        safe = (parts.scheme in ("socks5", "http") and parts.hostname and parts.port
                and parts.path in ("", "/") and not parts.fragment and not parts.query)
    except ValueError:
        safe = False
    if not (safe and owner.isascii() and owner.isdigit() and int(owner)>0 and token
            and len(key)>=32 and api in ("http://api:3000/api/v1","http://127.0.0.1:3000/api/v1")):
        raise ValueError("Invalid private bot configuration")
    return Config(int(owner), token, proxy, key, api)


def allowed(event, owner):
    message = getattr(event, "message", event)
    chat = getattr(message, "chat", None)
    return bool(chat and chat.type=="private" and chat.id==owner
                and getattr(getattr(event,"from_user",None),"id",None)==owner)
