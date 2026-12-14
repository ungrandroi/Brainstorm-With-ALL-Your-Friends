"""Phase 0 upstream smoke from .audit. Local services, synthetic participant, static greetings and optional local SSE fixture."""
import json
from aiohttp import web
import asyncio, os, secrets, subprocess, sys, time, socket, shutil
from pathlib import Path
import aiohttp, psutil
from livekit import rtc

root = Path.cwd()
room = "audit" + secrets.token_hex(4)
admin = secrets.token_hex(20)
base = "http://127.0.0.1:3210"
procs = []
env = {k:v for k,v in os.environ.items() if k.upper() in
       "PATH SYSTEMROOT WINDIR TEMP TMP PATHEXT SYSTEMDRIVE COMSPEC PROGRAMFILES NUMBER_OF_PROCESSORS PROCESSOR_ARCHITECTURE".split()}
home = root / "room-home"
home.mkdir(exist_ok=True)
secret = secrets.token_hex(24)
env.update(USERPROFILE=str(home),HOME=str(home),APPDATA=str(home),LOCALAPPDATA=str(home),
           LIVEKIT_API_KEY="localtest",LIVEKIT_API_SECRET=secret,LIVEKIT_KEYS="localtest: "+secret,
           LIVEKIT_URL="ws://127.0.0.1:7880",ADMIN_API_SECRET=admin,
           AGORA_CACHE_DIR=str(home),PYTHONUTF8="1",PYTHONUNBUFFERED="1")
def launch(name, cwd, cmd, **kw):
    with open(root/(name+".log"),"wb") as log:
        p = subprocess.Popen(cmd,cwd=root/cwd,env={**env,**kw},stdout=log,stderr=subprocess.STDOUT,
                             stdin=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
        procs.append(p)
        print("started", name)

async def wait_port(port):
    for _ in range(100):
        try:
            _,w=await asyncio.open_connection("127.0.0.1",port)
            w.close()
            return
        except OSError:
            await asyncio.sleep(.2)
    raise TimeoutError(port)

fixture = "--fixture" in sys.argv
requests = []
runner = None

async def canned(req):
    name = req.match_info["name"]
    data = await req.json()
    requests.append((name,req.headers.get("X-Hermes-Session-Id"),data["stream"]))
    msg = json.dumps({"choices":[{"delta":{"content":name+" confirms the audio test."}}]})
    return web.Response(content_type="text/event-stream",text=f"data: {msg}\n\ndata: [DONE]\n\n")

async def main():
    global runner
    assert not (root/"Agora/.env").exists()
    for port in (3210,7880,7881,9090):
        with socket.socket() as s:
            s.bind(("127.0.0.1",port))
    if fixture:
        app=web.Application()
        app.router.add_post("/{name}/v1/chat/completions",canned)
        runner=web.AppRunner(app)
        await runner.setup()
        await web.TCPSite(runner,"127.0.0.1",18429).start()
        env.update(ACP_LAIRA_URL="http://127.0.0.1:18429/Laira",
                   ACP_LOKI_URL="http://127.0.0.1:18429/Loki",
                   ACP_BUS_HOST="127.0.0.1",ACP_BUS_SECRET=secrets.token_hex(20))
        launch("bus","Agora/agent",[sys.executable,"acp_bus.py"])
        await wait_port(9090)
    launch("lk",".",[str(root/"livekit-server.exe"),"--config","Agora/server/livekit.yaml","--node-ip","127.0.0.1"])
    launch("token","Agora/frontend",[shutil.which("node"),"--import","tsx","server.ts"])
    await asyncio.gather(wait_port(7880), wait_port(3210))
    client=rtc.Room()
    audio=set()
    echoes=set()
    messages=[]
    phase=["greeting"]
    tasks=set()
    async def read_audio(track,name):
        stream=rtc.AudioStream(track)
        try:
            async for e in stream:
                if max(e.frame.data)>100:
                    key=(name,phase[0])
                    if key not in audio:
                        audio.add(key)
                        print("non-silent PCM",*key)
        finally:
            await stream.aclose()
    @client.on("track_subscribed")
    def on_track(track,pub,who):
        print("track",who.name,track.kind)
        if track.kind==rtc.TrackKind.KIND_AUDIO:
            tasks.add(asyncio.create_task(read_audio(track,who.name)))
    def chat(reader,who):
        async def read_chat():
            msg=await reader.read_all()
            if msg:
                messages.append(msg)
                echoes.add(who)
                print("chat bytes",len(msg.encode()))
        tasks.add(asyncio.create_task(read_chat()))
    client.register_text_stream_handler("lk.chat",chat)
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=15)) as http:
        async def post(route,**data):
            async with http.post(base+"/api/"+route,json={"room":room,**data},headers={"x-api-key":admin}) as res:
                print(route,res.status)
                res.raise_for_status()
                return await res.json()
        token=(await post("token",identity="audit-human"))["token"]
        await asyncio.wait_for(client.connect(env["LIVEKIT_URL"],token),20)
        print("joined",client.name)
        try:
            for name in ("Laira","Loki"):
                launch(name,"Agora/agent",[sys.executable,"agent.py","dev","--no-reload","--log-level","info"],AGENT_NAME=name)
            for _ in range(60):
                if all("registered worker" in Path(n+".log").read_text(errors="ignore") for n in ("Laira","Loki")):
                    break
                if any(p.poll() is not None for p in procs):
                    break
                await asyncio.sleep(1)
            for name in ("Laira","Loki"):
                print(name,await post("agent/dispatch",agentName=name))
            for _ in range(65):
                if len(audio)>=2 and len(echoes)>=2:
                    break
                if all(p.poll() is not None for p in procs[-2:]):
                    break
                await asyncio.sleep(1)
            print("remote participants",[(p.name,p.kind,len(p.track_publications)) for p in client.remote_participants.values()])
            print("audio sources",len(audio),"chat senders",len(echoes))
            assert len(client.remote_participants)==len(audio)==len(echoes)==2
            if fixture:
                for n in ("Laira","Loki"):
                    await asyncio.sleep(2)
                    phase[0]=n
                    await client.local_participant.send_text(n+", please confirm audio.",topic="lk.chat")
                    for _ in range(25):
                        if n+" confirms the audio test." in messages and (n,n) in audio:
                            break
                        await asyncio.sleep(1)
                    print(n,"echo",n+" confirms the audio test." in messages,"PCM",(n,n) in audio)
                print("requests",[(n,stream) for n,_,stream in requests],
                      "distinct session headers",len({s for _,s,_ in requests if s}))
                assert [(n,stream) for n,_,stream in requests]==[("Laira",True),("Loki",True)]
                assert len({s for _,s,_ in requests if s})==2
                assert all((n,n) in audio and n+" confirms the audio test." in messages for n in ("Laira","Loki"))
        finally:
            if runner:
                await runner.cleanup()
            await client.disconnect()
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks,return_exceptions=True)

if __name__=="__main__":
    try:
        asyncio.run(main())
    finally:
        for proc in reversed(procs):
            if proc.poll() is None:
                try:
                    parent=psutil.Process(proc.pid)
                    for child in reversed(parent.children(recursive=True)):
                        try: child.kill()
                        except psutil.NoSuchProcess: pass
                    parent.kill()
                except psutil.NoSuchProcess:
                    pass
            proc.wait(timeout=10)
