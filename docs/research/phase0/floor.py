"""Isolate the actual upstream nested function with a simulated peer and virtual sleeps."""
import ast
import asyncio
import os
from pathlib import Path
import sys
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock

from livekit import rtc

agent = Path("Agora/agent")
sys.path.insert(0, str(agent.resolve()))
os.environ["ACP_EXTRA_AGENTS"] = "Nova:http://127.0.0.1:3134:en-US-Test:true"
import agent_registry

print("Nova:",agent_registry.get_agent("Nova"))
tree = ast.parse((agent/"agent.py").read_text(encoding="utf-8"))
fn, = [n for n in ast.walk(tree) if isinstance(n,ast.AsyncFunctionDef) and n.name == "_acquire_speaking_turn"]
peer = NS(kind=rtc.ParticipantKind.PARTICIPANT_KIND_AGENT, identity="other", attributes={"agent_state":"speaking"})
set_meta=AsyncMock()
pause=AsyncMock()
scope=dict(rtc=rtc,ctx=NS(room=NS(remote_participants={"other":peer})),
           _identity_ref=["self"],agent_name="Loki",_is_primary=agent_registry.is_primary,
           _set_agent_meta=set_meta,asyncio=NS(sleep=pause))
exec(compile(ast.Module(body=[fn],type_ignores=[]),"agent.py","exec"),scope)
result=asyncio.run(scope["_acquire_speaking_turn"]())
print("peer",peer.attributes["agent_state"],"granted",result,"local",set_meta.await_args,
      "sleep calls",pause.await_count)
