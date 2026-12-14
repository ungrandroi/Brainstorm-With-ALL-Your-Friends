"""Synthetic desktop process used only by the browser test server."""
import asyncio
import sys


async def launch(*, attach=False):
    return await asyncio.create_subprocess_exec(
        sys.executable, '-B', '-u', '-c',
        "import sys, time; from adapters.claude_desktop import emit; "
        "emit('progress','正在检查 Claude'); time.sleep(.35); emit('ready'); "
        "sys.stdin.buffer.read(1); emit('closed')",
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
