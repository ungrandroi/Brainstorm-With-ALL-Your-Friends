from dataclasses import dataclass, field

from . import codex_adapter
from .base import Unavailable


@dataclass(frozen=True)
class Identity:
    mode: str
    subject: str = field(repr=False)


class Providers:
    def __init__(self, root):
        self.home = root / "codex"

    async def identify(self, provider, login=False):
        if provider != "codex":
            raise Unavailable("该服务商不使用本机账号绑定。")
        if login:
            await codex_adapter.login(self.home)
        async with codex_adapter.connection(self.home) as (rpc, _):
            return Identity("chatgpt", await codex_adapter.identity(rpc))

    def build(self, provider, identity):
        if provider != "codex":
            raise Unavailable("仅支持 Codex 整理纪要。")
        return codex_adapter.CodexAdapter(self.home, identity.subject)
