import asyncio
import os
import shutil
from contextlib import asynccontextmanager
from tempfile import TemporaryDirectory

from .base import Reauthenticate, Unavailable
from .rpc import Rpc


def runtime_env():
    allowed = {"HOME", "USERPROFILE", "PATH", "PATHEXT", "SYSTEMROOT", "WINDIR",
               "LOCALAPPDATA", "APPDATA", "PROGRAMFILES", "TEMP", "TMP", "TMPDIR",
               "SYSTEMDRIVE", "COMSPEC", "LANG", "DISPLAY", "WAYLAND_DISPLAY",
               "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"}
    return {k: v for k, v in os.environ.items() if k.upper() in allowed}


async def launch(home, cwd, *args):
    exe = shutil.which("codex")
    if not exe:
        raise Unavailable("需要先安装官方 Codex CLI。")
    home.mkdir(exist_ok=True, parents=True, mode=0o700)
    return await asyncio.create_subprocess_exec(
        exe, *args, env={**runtime_env(), "CODEX_HOME": str(home)}, cwd=cwd,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL, limit=4_194_304)


async def login(home):
    with TemporaryDirectory() as work:
        proc = await launch(home, work, "login")
        try:
            await proc.communicate()
            if proc.returncode:
                raise Reauthenticate("未完成 Codex 登录，请重试。")
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()


@asynccontextmanager
async def connection(home, *, realtime=False):
    with TemporaryDirectory(ignore_cleanup_errors=True) as work:
        proc = await launch(home, work, "app-server", "--stdio", "--disable", "shell_tool",
                            "--disable", "apps", "--disable", "plugins",
                            "-c", 'web_search="disabled"')
        rpc = Rpc(proc)
        try:
            params = {"clientInfo": {"name": "agentmeet", "version": "0.1"}}
            if realtime:
                params["capabilities"] = {"experimentalApi": True}
            await rpc.call("initialize", params)
            await rpc.send({"method": "initialized", "params": {}})
            yield rpc, work
        finally:
            await rpc.close()


async def identity(rpc):
    result = await rpc.call("account/read", {"refreshToken": False})
    account = result.get("account") or {}
    if account.get("type") != "chatgpt" or not account.get("email"):
        raise Reauthenticate("请用 ChatGPT 登录 Codex。")
    return account["email"].casefold()


class CodexAdapter:
    """One ephemeral, text-only turn for user-requested minutes."""

    def __init__(self, home, expected):
        self.connection = connection(home)
        self.expected = expected
        self.rpc = None
        self.turn = None

    async def open(self):
        self.rpc, work = await self.connection.__aenter__()
        await self.verify()
        reply = await self.rpc.call("thread/start", {
            "cwd": work, "sandbox": "read-only", "approvalPolicy": "never",
            "ephemeral": True, "developerInstructions": "Text only. Do not run tools or read files."
        })
        self.thread = reply["thread"]["id"]

    async def verify(self):
        if await identity(self.rpc) != self.expected:
            raise Reauthenticate("Codex 账号发生变化，请重新连接。")

    async def respond(self, question):
        await self.verify()
        result = await self.rpc.call("turn/start", {
            "threadId": self.thread, "input": [{"type": "text", "text": question}]
        })
        self.turn = result["turn"]["id"]
        final = ""
        while True:
            event = await self.rpc.events.get()
            if event is None:
                raise Unavailable("Codex 已断开。")
            method = event["method"]
            data = event.get("params", {})
            if method == "account/updated" and data.get("authMode") != "chatgpt":
                raise Reauthenticate("Codex 登录方式已变化，请重新验证。")
            if data.get("threadId") != self.thread:
                continue
            if method == "item/completed" and data.get("turnId") == self.turn:
                item = data["item"]
                if item["type"] == "agentMessage" and item.get("phase") in (None, "final_answer"):
                    final = item["text"]
            if method == "turn/completed" and data["turn"]["id"] == self.turn:
                self.turn = None
                if data["turn"]["status"] == "failed":
                    raise Reauthenticate("Codex 请求未成功，请检查额度并重新验证。")
                if data["turn"]["status"] != "completed" or not final:
                    raise Unavailable("Codex 未返回完整答复，请检查账号或额度。")
                yield final
                return

    async def close(self):
        if self.rpc:
            await self.connection.__aexit__(None, None, None)
            self.rpc = None
