"""Local control channel only. Claude audio stays in the browser's mixer."""
import asyncio
import json
import os
import sys
import subprocess
from pathlib import Path

from aiohttp import web, WSMsgType


async def launch(*, attach=False):
    return await asyncio.create_subprocess_exec(
        sys.executable, "-B", "-u", "-m", "adapters.claude_desktop",
        *(["--attach"] if attach else []),
        cwd=Path(__file__).resolve().parents[1],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )


class DesktopCall:
    def __init__(self):
        self.stop = asyncio.Event()
        self.released = asyncio.Event()
        self.done = asyncio.Event()

    async def close(self):
        self.stop.set()
        await self.done.wait()

    async def receive(self, ws):
        try:
            # Any additional message, disconnect or failed heartbeat stops this call.
            await ws.receive()
        finally:
            self.stop.set()

    async def forward(self, proc, ws):
        while line := await proc.stdout.readline():
            event = json.loads(line)
            if event["type"] == "closed":
                return
            if not ws.closed:
                await ws.send_json(event)
        raise RuntimeError("Desktop worker exited")

    async def run(self, request):
        ws = web.WebSocketResponse(heartbeat=10, max_msg_size=256)
        proc = receiver = events = stopping = None
        try:
            await ws.prepare(request)
            message = await ws.receive(timeout=5)
            command = message.json() if message.type == WSMsgType.TEXT else None
            if command not in ({"type": "join"}, {"type": "attach"}) or self.stop.is_set():
                return ws
            proc = await launch(attach=command["type"] == "attach")
            receiver = asyncio.create_task(self.receive(ws))
            events = asyncio.create_task(self.forward(proc, ws))
            stopping = asyncio.create_task(self.stop.wait())
            await asyncio.wait((events, stopping), return_when=asyncio.FIRST_COMPLETED)
            proc.stdin.close()
            await asyncio.wait_for(events, 15)
        except (TimeoutError, RuntimeError, ValueError, OSError):
            if not ws.closed and ws.prepared:
                await ws.send_json({"type": "warning", "message": "桌面控制中断，请检查 Claude 是否仍在通话。"})
        finally:
            self.stop.set()
            try:
                if proc:
                    proc.stdin.close()
                    try:
                        await asyncio.wait_for(proc.wait(), 12)
                    except TimeoutError:
                        proc.kill()
                        await proc.wait()
                for task in (receiver, events, stopping):
                    if task and not task.done():
                        task.cancel()
                # Ownership ends with the worker, before waiting for the old
                # browser to acknowledge the WebSocket close handshake.
                self.released.set()
                if not ws.closed and ws.prepared:
                    await ws.send_json({"type": "closed"})
                    await ws.close()
            finally:
                self.done.set()
        return ws
