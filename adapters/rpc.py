"""Private stdio connection to one local Codex process."""
import asyncio
import itertools
import json

from .base import Unavailable


def voice_error(detail, connected=False):
    """Map service errors to safe hints. Never forward raw headers or response bodies."""
    value = str(detail or "").lower()
    if "requires api key" in value:
        return "Codex 当前线路要求 API Key，请刷新页面并使用 WebRTC 账号通话。"
    if "quicksilver" in value or "version" in value or "unsupported" in value:
        return "Codex 实时语音协议不兼容，请检查本机 Codex CLI 是否支持 WebRTC v3。"
    if "quota" in value or "usage_limit" in value:
        return "Codex 报告当前账号额度已用尽，请检查用量。"
    if "429" in value or "rate_limit" in value:
        return "Codex 暂时限制请求频率，请稍后再试。"
    if "401" in value or "unauthorized" in value or "token_expired" in value:
        return "Codex 登录已失效，请在「账号设置」重新登录 ChatGPT。"
    if "403" in value or "forbidden" in value:
        return "Codex 服务拒绝了本次语音请求，请检查账号能否使用实时语音。"
    if any(word in value for word in ("timeout", "timed out", "network", "tls", "dns", "connect error")):
        return "Codex 无法连接语音服务，请检查网络后重试。"
    return "Codex 已结束实时语音连接。" if connected else "Codex 未能建立 WebRTC 语音连接。"


class Rpc:
    def __init__(self, proc):
        self.proc = proc
        self.ids = itertools.count(1)
        self.pending = {}
        self.methods = {}
        self.events = asyncio.Queue()
        self.reader = asyncio.create_task(self._read())

    async def send(self, msg):
        self.proc.stdin.write(json.dumps(msg).encode() + b"\n")
        await self.proc.stdin.drain()

    async def call(self, method, params):
        if self.reader.done():
            raise Unavailable("Codex 连接已关闭。")
        key = next(self.ids)
        self.methods[key] = method
        future = self.pending[key] = asyncio.get_running_loop().create_future()
        try:
            await self.send(dict(id=key, method=method, params=params))
            return await asyncio.wait_for(future, 25)
        finally:
            self.pending.pop(key, None)
            self.methods.pop(key, None)

    async def _read(self):
        try:
            while line := await self.proc.stdout.readline():
                msg = json.loads(line)
                key = msg.get("id")
                if "method" in msg:
                    if key is None:
                        await self.events.put(msg)
                    else:
                        # Reject every reverse request including tools and permissions.
                        await self.send({"id": key, "error": {"code": -32601, "message": "Disabled"}})
                elif (future := self.pending.get(key)) and not future.done():
                    if "result" in msg:
                        future.set_result(msg["result"])
                    else:
                        error = "Codex 拒绝了本次请求。"
                        if self.methods.get(key, "").startswith("thread/realtime/"):
                            error = voice_error(msg.get("error"))
                        future.set_exception(Unavailable(error))
        except (ValueError, OSError, AttributeError):
            pass
        finally:
            for future in self.pending.values():
                if not future.done():
                    future.set_exception(Unavailable("Codex 已断开。"))
            await self.events.put(None)

    async def close(self):
        self.proc.stdin.close()
        try:
            await asyncio.wait_for(self.proc.wait(), 3)
        except asyncio.TimeoutError:
            if self.proc.returncode is None:
                self.proc.kill()
            await self.proc.wait()
        self.reader.cancel()
        await asyncio.gather(self.reader, return_exceptions=True)
