import aiohttp


class Unavailable(Exception):
    pass


class Refused(Exception):
    pass


class Internal:
    def __init__(self, config, bot_id):
        self.identity={"owner":str(config.owner),"bot":str(bot_id)}
        self.base=config.api+"/internal/bot/"
        self.client=aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=12),trust_env=False,
                                          headers={"x-telegram-key":config.key})

    async def call(self, operation, **kwargs):
        try:
            async with self.client.post(self.base+operation,json={**kwargs,**self.identity},
                                        allow_redirects=False) as response:
                if response.status in (400,401,403,404,409):
                    raise Refused()
                if response.status not in (200,201):
                    raise Unavailable()
                return await response.json()
        except (aiohttp.ClientError,TimeoutError,ValueError):
            raise Unavailable() from None
