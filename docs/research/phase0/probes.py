"""Windows Phase 0. Start in .audit with empty profiles. Never request a model turn."""
import asyncio, json, os, tempfile
from pathlib import Path
from importlib.metadata import version

root = Path.cwd()

async def rpc(cmd, gemini=False):
    p = await asyncio.create_subprocess_exec(*cmd, stdin=-1, stdout=-1, stderr=-3)
    async def call(method, params, i=None):
        body = dict(method=method, params=params)
        if gemini:
            body["jsonrpc"] = "2.0"
        if i is not None:
            body["id"] = i
        p.stdin.write(json.dumps(body).encode() + b"\n")
        await p.stdin.drain()
        while i is not None:
            line = await p.stdout.readline()
            if not line:
                raise RuntimeError("stdio closed")
            if not line.startswith(b"{"):
                continue
            result = json.loads(line)
            if result.get("id") == i:
                if "error" in result:
                    error = result["error"]
                    print(method, "error", error["code"],error["message"][:120])
                    return {}
                return result["result"]
    try:
        client = {"name":"agentmeet_probe","version":"0.1"}
        if gemini:
            info = await call("initialize",dict(protocolVersion=1,clientCapabilities={},clientInfo=client),1)
            caps = info.get("agentCapabilities", {})
            print("Gemini ACP",info.get("protocolVersion"),"loadSession",caps.get("loadSession"),
                  [m["id"] for m in info.get("authMethods",[])])
            r = await call("session/new",dict(cwd=os.getcwd(),mcpServers=[]),2)
            print("Gemini session",bool(r.get("sessionId")))
        else:
            info = await call("initialize",dict(clientInfo=client),1)
            print("Codex initialized",bool(info))
            await call("initialized",{})
            acct = await call("account/read",dict(refreshToken=False),2)
            print("account available",bool(acct.get("account")))
            r = await call("thread/start",dict(cwd=os.getcwd(),sandbox="read-only",
                          approvalPolicy="never",ephemeral=True),3)
            print("Codex ephemeral thread",bool(r.get("thread",{}).get("id")),r.get("model"))
    finally:
        p.stdin.close()
        try:
            await asyncio.wait_for(p.wait(),3)
        except TimeoutError:
            p.kill()
            await p.wait()

async def claude():
    from claude_agent_sdk import ClaudeSDKClient, ClaudeAgentOptions
    print("Claude SDK",version("claude-agent-sdk"))
    opts = ClaudeAgentOptions(tools=[], permission_mode="dontAsk",setting_sources=[],
                              include_partial_messages=True, cwd=os.getcwd())
    async with ClaudeSDKClient(options=opts) as c:
        info = await c.get_server_info()
        print("Claude initialized",bool(info),"models advertised",len((info or {}).get("models",[])))

async def main():
    with tempfile.TemporaryDirectory(dir=root, ignore_cleanup_errors=True) as tmp:
        for k in list(os.environ):
            if k not in ("PATH","SYSTEMROOT","WINDIR","COMSPEC","PATHEXT","TEMP","TMP","PROGRAMFILES","PROGRAMFILES(X86)","SYSTEMDRIVE","NUMBER_OF_PROCESSORS","PROCESSOR_ARCHITECTURE"):
                del os.environ[k]
        for k in ("HOME","USERPROFILE","CODEX_HOME","CLAUDE_CONFIG_DIR","GEMINI_CLI_HOME","APPDATA","LOCALAPPDATA","XDG_CONFIG_HOME"):
            os.environ[k] = tmp
        os.environ.update(CI="1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1",NO_BROWSER="1")
        os.chdir(tmp)
        try:
            for name, work in [
                ("Codex",lambda:rpc(["codex.exe","app-server","--listen","stdio://"])),
                ("Claude",claude),
                ("Gemini",lambda:rpc(["node.exe",str(root/"spikes/node_modules/@google/gemini-cli/bundle/gemini.js"),"--acp"],True))
            ]:
                try:
                    await asyncio.wait_for(work(),45)
                except Exception as e:
                    print(name,type(e).__name__,str(e)[:180])
        finally:
            os.chdir(root)

if __name__ == "__main__":
    asyncio.run(main())
