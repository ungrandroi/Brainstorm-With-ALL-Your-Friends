"""Room identity and the one in-flight Codex account operation.

The voice transports own their calls. No text conversations are stored here.
"""
import asyncio
import secrets

from adapters.base import Reauthenticate, Unavailable


class Room:
    def __init__(self, accounts):
        self.accounts = accounts
        self.id = secrets.token_hex(12)
        self.ending = False
        self.busy = None
        self.error = None
        self._job = None

    def snapshot(self, active=(), *, refining=False):
        ref = self.accounts.saved("codex")
        agents = {key: {"joined": key in active} for key in ("claude", "gemini", "muse", "codex")}
        agents["codex"].update(
            saved=bool(ref), ref=self.accounts.verified.get("codex"),
            alias=ref[:6].upper() if ref else "",
            busy="minutes" if refining else self.busy, error=self.error,
        )
        return {"room": self.id, "agents": agents}

    def start(self, op):
        if self.ending or self.busy:
            raise Unavailable("正在处理其他请求。")
        if op not in ("login", "check", "forget"):
            raise Unavailable("未知操作。")
        self.error = None
        self.busy = op
        self._job = asyncio.create_task(self._run(op))
        # Also runs if the user cancels before the coroutine gets its first turn.
        self._job.add_done_callback(self._finished)
        return self._job

    def _finished(self, job):
        if self._job is job:
            self._job = self.busy = None

    async def _run(self, op):
        try:
            if op == "forget":
                self.accounts.forget("codex")
            else:
                async with asyncio.timeout(300 if op == "login" else 45):
                    await self.accounts.connect("codex", op == "login")
        except asyncio.CancelledError:
            self.error = "已取消。"
            raise
        except TimeoutError:
            self.error = "操作超时，请重新尝试。"
        except Unavailable as exc:
            if isinstance(exc, Reauthenticate):
                self.accounts.verified.pop("codex", None)
            self.error = str(exc)
        except Exception:
            self.error = "连接失败，请检查本机运行环境。"

    async def stop(self):
        if job := self._job:
            job.cancel()
            await asyncio.gather(job, return_exceptions=True)

    async def close(self):
        self.ending = True
        await self.stop()
