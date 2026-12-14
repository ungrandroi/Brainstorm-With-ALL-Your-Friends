"""An opt-in, single Codex audio leg. No bearer tokens cross the local socket."""
import asyncio
from contextlib import suppress

from aiohttp import web

from adapters import codex_adapter
from server.briefing import introduction
from adapters.base import Unavailable
from adapters.rpc import voice_error
from adapters.provider_auth import Identity

PREFIX = "thread/realtime/"
PROMPT = ("你是语音会议中的 Codex，主持人和其他 AI 可能同时在场。"
          "用简短中文回答。只参与讨论，不执行操作、不读文件、不调用工具。"
          "根据报出的名字区分主持人和其他助手。有新观点时可以接着讨论，无需自动追问。")


ENGLISH_PROMPT = ("You are Codex in a voice meeting with the host and possibly other AI assistants. "
                  "Answer briefly in English. Discuss only. Never perform actions, read files or use tools. "
                  "Use speaker cues to distinguish the host from assistants. Contribute new ideas without "
                  "automatically asking follow-up questions.")


class CodexCall:
    def __init__(self, accounts):
        self.accounts = accounts
        self.ws = web.WebSocketResponse(max_msg_size=32768, heartbeat=15)
        self.tasks = []

    async def incoming(self):
        # Audio travels over WebRTC. Never forward browser commands to the CLI.
        async for _ in self.ws:
            raise Unavailable("Codex 通话控制消息格式不正确。")

    async def verify(self, rpc, saved):
        store = self.accounts.store
        identity = Identity("chatgpt", await codex_adapter.identity(rpc))
        if saved[1] != store.fingerprint("codex", identity) or store.get("codex") != saved:
            raise Unavailable("Codex 账号与绑定不一致，请重新验证。")

    async def receive(self, rpc, thread, saved):
        started, answer, connected = False, None, False
        while True:
            event = await rpc.events.get()
            if not event:
                raise Unavailable("Codex 客户端已退出。")
            method, data = event["method"], event.get("params", {})
            if method == "account/updated":
                if connected:
                    await self.ws.send_json({"type": "hold"})
                await self.verify(rpc, saved)
                if connected:
                    await self.ws.send_json({"type": "resume"})
                continue
            if data.get("threadId") != thread:
                continue
            if method == PREFIX+"started":
                started = True
            elif method == PREFIX+"sdp":
                answer = data.get("sdp")
            elif method in (PREFIX+"error", PREFIX+"closed"):
                raise Unavailable(voice_error(data.get("message") or data.get("reason"), connected))
            if started and answer and not connected:
                await self.verify(rpc, saved)
                await self.ws.send_json({"type": "answer", "sdp": answer})
                connected = True

    async def call(self, offer, prompt, instructions):
        store = self.accounts.store
        saved = store.get("codex")
        if not saved:
            raise Unavailable("请先在「账号设置」里绑定 Codex。")
        async with codex_adapter.connection(self.accounts.providers.home, realtime=True) as (rpc, work):
            await self.verify(rpc,saved)
            result = await rpc.call("thread/start", {"cwd":work, "ephemeral":True,
                "sandbox":"read-only", "approvalPolicy":"never", "developerInstructions":instructions})
            thread = result["thread"]["id"]
            try:
                # ChatGPT account sessions use the CLI's WebRTC v3 flow.
                # Its separate realtime WebSocket transport requires an API key.
                await rpc.call(PREFIX+"start", {
                    "threadId": thread, "version": "v3", "outputModality": "audio",
                    "includeStartupContext": False, "prompt": prompt,
                    "transport": {"type": "webrtc", "sdp": offer}})
                await self.receive(rpc, thread, saved)
            finally:
                with suppress(Exception):
                    await asyncio.wait_for(rpc.call(PREFIX+"stop",{"threadId":thread}),2)

    async def run(self, request):
        await self.ws.prepare(request)
        try:
            request_data = await self.ws.receive_json(timeout=8)
            if not isinstance(request_data, dict) or request_data.get("type") != "join":
                raise Unavailable("请从会议页面发起邀请。")
            offer = request_data.get("sdp")
            if not isinstance(offer, str) or not offer.startswith("v=0") or "m=audio " not in offer or "m=video " in offer:
                raise Unavailable("缺少 WebRTC 音频协商信息，请刷新会议页面再试。")
            instructions = ENGLISH_PROMPT if request_data.get("lang") == "en" else PROMPT
            prompt = instructions
            if "briefing" in request_data:
                prompt += introduction("codex", request_data["briefing"])
            self.tasks = [asyncio.create_task(self.incoming()), asyncio.create_task(self.call(offer, prompt, instructions))]
            done, _ = await asyncio.wait(self.tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                if not task.cancelled():
                    task.result()
        except (Exception, asyncio.CancelledError) as exc:
            if not self.ws.closed:
                message = str(exc) if isinstance(exc, Unavailable) else "Codex 实时语音连接失败，请检查本机客户端。"
                with suppress(ConnectionError):
                    await self.ws.send_json({"type":"error", "message":message})
        finally:
            await self.close()
        return self.ws

    async def close(self):
        tasks, self.tasks = self.tasks, []
        for task in tasks:
            task.cancel()
        if self.ws.prepared and not self.ws.closed:
            await self.ws.close()
        await asyncio.gather(*tasks, return_exceptions=True)
