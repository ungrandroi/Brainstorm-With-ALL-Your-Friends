"""Room-scoped Gemini Live bridge. The browser owns all mixing decisions."""
import asyncio
import contextlib

from aiohttp import web, WSMsgType

from adapters.gemini_live import GeminiLive, LiveDisconnected, LiveError


class GeminiCall:
    def __init__(self):
        self.line = GeminiLive()
        self.finished = asyncio.Event()
        self.ws = web.WebSocketResponse(heartbeat=15, max_msg_size=1024, compress=False)
        self.worker = None

    async def run(self, request):
        ws = self.ws
        await ws.prepare(request)
        tasks = []
        events = asyncio.Queue(maxsize=40)
        loop = asyncio.get_running_loop()

        def enqueue(kind, payload):
            if events.full():
                self.line.stop.set()
            else:
                events.put_nowait((kind, payload))

        def emit(kind, payload):
            if not self.line.stop.is_set():
                loop.call_soon_threadsafe(enqueue, kind, payload)

        async def forward():
            while True:
                kind, payload = await events.get()
                if kind == "audio":
                    await asyncio.wait_for(ws.send_bytes(payload), 3)
                else:
                    await ws.send_json({"type": kind, "message": payload})

        async def receive():
            async for msg in ws:
                if msg.type == WSMsgType.BINARY:
                    self.line.submit(msg.data)
                elif msg.type == WSMsgType.TEXT and msg.data == "pause":
                    self.line.flush()
                elif msg.type == WSMsgType.TEXT and msg.data == "stop":
                    return
                else:
                    raise LiveError("Gemini 连接收到无效数据。")

        error = None
        retryable = False
        try:
            if await ws.receive_str(timeout=6) != "join":
                raise LiveError("Gemini 邀请无效。")
            self.worker = asyncio.create_task(asyncio.to_thread(self.line.run, emit))
            tasks = [asyncio.create_task(receive()), asyncio.create_task(forward())]
            done, _ = await asyncio.wait([*tasks, self.worker], return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
            if self.worker in done and not ws.closed:
                error = "Gemini Live 已断开，请重新邀请。"
        except LiveError as exc:
            error = str(exc)
            retryable = isinstance(exc, LiveDisconnected) and not self.line.stop.is_set()
        except Exception:
            error = "Gemini 语音连接失败，请检查本机 Antigravity CLI 和网络。"
        finally:
            self.line.stop.set()
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            if error and not ws.closed:
                with contextlib.suppress(ConnectionError, RuntimeError):
                    await ws.send_json({"type": "error", "message": error, "retryable": retryable})
            await self.close()
        return ws

    async def close(self):
        self.line.stop.set()
        if self.worker:
            await asyncio.gather(asyncio.shield(self.worker), return_exceptions=True)
        await self.ws.close()
