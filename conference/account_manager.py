from adapters.base import Reauthenticate, Unavailable


class AccountManager:
    def __init__(self, store, providers):
        self.store = store
        self.providers = providers
        self.verified = {}

    def saved(self, provider):
        row = self.store.get(provider)
        return row[0] if row else None

    async def connect(self, provider, login=False):
        if provider != "codex":
            raise Unavailable("无效的服务商登录方式。")
        self.verified.pop(provider, None)
        identity = await self.providers.identify(provider, login)
        old = self.store.get(provider)
        if old and old[1] != self.store.fingerprint(provider, identity):
            raise Reauthenticate("账号已变更。请先解绑之前的账号，再确认新账号。")
        self.verified[provider] = self.store.bind(provider, identity)

    async def check(self, provider, ref):
        if not ref or self.verified.get(provider) != ref:
            raise Reauthenticate("请先验证当前服务商账号。")
        identity = await self.providers.identify(provider)
        expected = (ref, self.store.fingerprint(provider, identity))
        if self.store.get(provider) != expected or self.verified.get(provider) != ref:
            raise Reauthenticate("账号已变更，已停止共享。")
        return identity

    def forget(self, provider):
        self.verified.pop(provider, None)
        self.store.forget(provider)
