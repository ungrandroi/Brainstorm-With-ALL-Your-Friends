"""One private browser profile per provider. Only local WebRTC signalling crosses this socket."""
import asyncio
import contextlib
import json
import os
from pathlib import Path
import subprocess

from aiohttp import web, WSMsgType

ROOT = Path(__file__).resolve().parents[1]


async def launch(profile):
    node = ROOT / ".tools/node/node.exe"
    return await asyncio.create_subprocess_exec(
        str(node) if node.exists() else "node", "adapters/voice_browser.cjs", str(profile),
        cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )


WEB_NAMES = {"claude": "Claude", "codex": "ChatGPT", "gemini": "Gemini", "muse": "Muse"}


class BrowserCall:
    def __init__(self, root, provider):
        self.name = WEB_NAMES[provider]
        self.provider = provider
        self.profile = root / f"{provider}-chrome"
        self.stop = asyncio.Event()
        self.done = asyncio.Event()

    async def close(self):
        self.stop.set()
        await self.done.wait()

    async def forward(self, proc, ws):
        while line := await proc.stdout.readline():
            event = json.loads(line)
            await ws.send_json(event)
            if event["type"] in ("closed", "error"):
                return
        raise RuntimeError("Voice browser closed")

    async def run(self, request):
        ws = web.WebSocketResponse(heartbeat=15, max_msg_size=32768)
        proc = None
        tasks = []
        try:
            await ws.prepare(request)
            msg = await ws.receive(timeout=10)
            data = msg.json() if msg.type == WSMsgType.TEXT else None
            if not isinstance(data, dict) or self.stop.is_set():
                return ws
            if data != {"type": "login"}:
                sdp = data.get("sdp")
                if (data.get("type") != "join" or not isinstance(sdp, str)
                        or not sdp.startswith("v=0\r\n") or sdp.count("\nm=") != 1
                        or "\nm=audio " not in sdp or "\na=candidate:" not in sdp):
                    return ws
                data = {"type": "join", "sdp": sdp}
            data["provider"] = self.provider
            proc = await launch(self.profile)
            proc.stdin.write(json.dumps(data).encode() + b"\n")
            await proc.stdin.drain()
            forward = asyncio.create_task(self.forward(proc, ws))
            tasks = [forward, asyncio.create_task(ws.receive()), asyncio.create_task(self.stop.wait())]
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            if forward.done():
                await forward
        except (ValueError, RuntimeError, OSError, TimeoutError, KeyError):
            if ws.prepared and not ws.closed:
                await ws.send_json({"type":"error", "message":f"{self.name} 专用窗口已关闭或无法启动，请检查 Chrome 和项目依赖。"})
        finally:
            try:
                self.stop.set()
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
                if proc:
                    proc.stdin.close()
                    try:
                        await asyncio.wait_for(proc.wait(), 6)
                    except TimeoutError:
                        with contextlib.suppress(ProcessLookupError):
                            proc.kill()
                        await proc.wait()
                if ws.prepared:
                    await ws.close()
            finally:
                self.done.set()
        return ws
