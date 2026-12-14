"""Private, single-user development server. Bind only to loopback."""
import argparse
import asyncio
import os
from pathlib import Path

from aiohttp import web

from adapters.base import Unavailable
from adapters.provider_auth import Providers
from conference.account_manager import AccountManager
from conference.session_manager import Room
from storage.accounts import Accounts
from conference.speech import Speech
from server import commands, minutes
from server.briefing import NAMES, SPEAKERS, introduction
from server.gemini_voice import GeminiCall
from server.browser_voice import BrowserCall, WEB_NAMES
from server.codex_voice import CodexCall
from server.desktop_call import DesktopCall

STATIC = Path(__file__).resolve().parents[1] / "frontend"


def create_app(root, providers=None, speech=None):
    speech = speech or Speech()
    store = Accounts(root)
    accounts = AccountManager(store, providers or Providers(root))
    room = Room(accounts)
    call = desktop = gemini = None
    browsers = {}
    floor_active = peer_active = command_active = recording = refining = False

    @web.middleware
    async def local_only(request, handler):
        port = request.transport.get_extra_info("sockname")[1]
        host = f"127.0.0.1:{port}"
        if request.host != host:
            raise web.HTTPForbidden()
        if request.path.startswith("/api/"):
            if request.headers.get("X-AgentMeet") != "local":
                raise web.HTTPForbidden()
            content_type = ("application/octet-stream" if request.path in ("/api/floor", "/api/peer-speech")
                            else "application/json")
            if request.method == "POST" and (request.headers.get("Origin") != f"http://{host}"
                                              or request.content_type != content_type):
                raise web.HTTPForbidden()
        if request.path.startswith("/web-voice/") or request.path in ("/codex-voice", "/gemini-voice", "/claude-desktop", "/commands", "/minutes"):
            if request.headers.get("Origin") != f"http://{host}":
                raise web.HTTPForbidden()
            return await handler(request)
        response = await handler(request)
        response.headers.update({
            "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; "
                                       f"connect-src 'self' ws://{host}; worker-src 'self'; "
                                       "object-src 'none'; base-uri 'none'; form-action 'none'",
            "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
        })
        return response

    app = web.Application(middlewares=[local_only], client_max_size=32_768)

    async def assets(request):
        name = "index.html" if request.path in ("/", "/calls") else request.path.lstrip("/")
        suffix = Path(name).suffix
        if suffix == ".png":
            return web.Response(body=(STATIC/name).read_bytes(), content_type="image/png")
        types = {".html": "text/html", ".js": "text/javascript", ".css": "text/css"}
        return web.Response(text=(STATIC/name).read_text(encoding="utf-8"),
                            content_type=types[suffix])

    def snapshot():
        active = set(browsers)
        for name, leg in (("claude", desktop), ("gemini", gemini), ("codex", call)):
            if leg:
                active.add(name)
        return room.snapshot(active, refining=refining)

    async def state(request):
        return web.json_response(snapshot())

    voices = asyncio.Semaphore(3)

    labels = {}

    async def speaker_label(request):
        # Fixed local vocabulary only. No audio or transcript from the meeting.
        key = request.match_info["speaker"]
        english = request.query.get("lang") == "en"
        if key in SPEAKERS:
            name = "Host" if key == "host" else NAMES.get(key, "Number " + key)
            phrase = name + " says." if english else SPEAKERS[key] + "说。"
        elif key.startswith("join-") and key[5:] in NAMES:
            phrase = (NAMES[key[5:]] + " has joined. No reply needed." if english
                      else "会议通知，" + SPEAKERS[key[5:]] + "已加入，无需回复。")
        else:
            raise web.HTTPNotFound()
        key = (english, key)
        try:
            async with voices:
                if key not in labels:
                    labels[key] = await asyncio.wait_for(
                        speech.synthesize("briefing", phrase), 6)
        except Exception:
            raise web.HTTPServiceUnavailable() from None
        return web.Response(body=labels[key], content_type="audio/wav")

    async def briefing(request):
        try:
            data = await request.json()
            if not isinstance(data, dict) or data.get("target") not in ("claude", "gemini", "muse", "chatgpt"):
                raise web.HTTPBadRequest()
            if data.get("room") != room.id or room.ending:
                raise web.HTTPConflict()
            target = data["target"]
            text = introduction("codex" if target == "chatgpt" else target, data.get("briefing"),
                                chatgpt=target == "chatgpt")
        except (ValueError, Unavailable):
            raise web.HTTPBadRequest()
        try:
            async with voices:
                audio = await asyncio.wait_for(speech.synthesize("briefing-en" if data["briefing"].get("lang") == "en" else "briefing", text), 8)
        except Exception:
            # Never log the invitation text or interrupt the existing calls.
            raise web.HTTPServiceUnavailable() from None
        return web.Response(body=audio, content_type="audio/wav")

    async def action(request):
        nonlocal room
        try:
            data = await request.json()
        except (ValueError, UnicodeError):
            raise web.HTTPBadRequest()
        if not isinstance(data, dict) or data.get("room") != room.id or room.ending:
            return web.json_response({"error": "会议已结束，请刷新。"}, status=409)
        op, provider = data.get("op"), data.get("provider")
        try:
            if op == "end":
                room.ending = True
                await close_browsers()
                if gemini:
                    await gemini.close()
                if desktop:
                    await desktop.close()
                if call:
                    await call.close()
                await room.close()
                room = Room(accounts)
            elif provider != "codex":
                raise Unavailable("仅支持管理 Codex 账号。")
            elif call or refining:
                raise Unavailable("Codex 正在通话或整理纪要，请稍后重试。")
            elif op == "stop":
                await room.stop()
            else:
                room.start(op)
        except Unavailable as exc:
            return web.json_response({"error": str(exc)}, status=409)
        return web.json_response(snapshot())

    async def voice_commands(request):
        nonlocal command_active
        if command_active or room.ending or request.query.get("room") != room.id:
            raise web.HTTPConflict()
        command_active = True
        try:
            return await commands.listen(request, speech)
        finally:
            command_active = False

    async def floor_target(request):
        # At most the first four seconds of one open-mic host utterance.
        # Only complete phrases from clients opting into controls can yield an intent.
        nonlocal floor_active
        if floor_active or room.ending:
            raise web.HTTPConflict()
        size = request.content_length
        if size is None or size % 2 or size > 128000:
            raise web.HTTPBadRequest()
        raw = await request.clone(client_max_size=128001).read()
        if len(raw) != size or floor_active:
            raise web.HTTPBadRequest()
        floor_active = True
        try:
            import numpy as np
            if getattr(speech, "recognizer", None) is None:
                await asyncio.to_thread(speech.open)
            if not size:  # Warm up on entering a multi-agent room, without any microphone data.
                return web.json_response({"ready": True})
            samples = np.frombuffer(raw, dtype="<i2").astype("float32") / 32768
            text = await asyncio.to_thread(speech.transcribe, samples)
            if request.headers.get("X-AgentMeet-Commands") == "1" and size < 128000:
                return web.json_response(commands.open_mic_intent(text))
            return web.json_response({"target": commands.floor_target(text)})
        except Exception:
            raise web.HTTPServiceUnavailable() from None
        finally:
            floor_active = False

    async def peer_speech(request):
        # Temporary assistant speech only. Never feed peer audio to host commands,
        # minutes, provider accounts, or the stored room state.
        nonlocal peer_active
        if peer_active or room.ending:
            raise web.HTTPConflict()
        size = request.content_length
        if not size or size % 2 or size > 8 * 32000:
            raise web.HTTPBadRequest()
        raw = await request.clone(client_max_size=8 * 32000 + 1).read()
        if size != len(raw) or peer_active:
            raise web.HTTPBadRequest()
        peer_active = True
        try:
            import numpy as np
            if getattr(speech, "recognizer", None) is None:
                await asyncio.to_thread(speech.open)
            samples = np.frombuffer(raw, dtype="<i2").astype("float32") / 32768
            text = await asyncio.to_thread(speech.transcribe, samples)
            return web.json_response({"text": text[:400]})
        except Exception:
            raise web.HTTPServiceUnavailable() from None
        finally:
            peer_active = False

    async def transcript(request):
        nonlocal recording
        if recording or room.ending or request.query.get("room") != room.id:
            raise web.HTTPConflict()
        recording = True
        try:
            return await minutes.listen(request, speech)
        finally:
            recording = False

    async def refine(request):
        nonlocal refining
        if room.ending or refining or recording or call or room.busy:
            return web.json_response({"error": "请先结束记录和 Codex 通话，或等待整理完成。"}, status=409)
        refining = True
        try:
            # Bound the text before allocating or passing it to a provider.
            if request.content_length is None or request.content_length > 120000:
                raise Unavailable("转写太长，请导出后分段整理。")
            body = await request.clone(client_max_size=120001).json()
            if not isinstance(body, dict) or body.get("sendToCodex") is not True:
                raise web.HTTPBadRequest()
            async with asyncio.timeout(100):
                return web.json_response(await minutes.refine(accounts, body.get("lines"), english=body.get("lang") == "en"))
        except Unavailable as exc:
            return web.json_response({"error": str(exc)}, status=409)
        except web.HTTPException:
            raise
        except Exception:
            return web.json_response({"error": "Codex 未返回完整纪要，已保留原有内容。"}, status=502)
        finally:
            refining = False

    async def codex_voice(request):
        nonlocal call
        if (call or "codex" in browsers or room.ending or request.query.get("room") != room.id
                or room.busy or refining):
            raise web.HTTPConflict()
        call = CodexCall(accounts)
        try:
            return await call.run(request)
        finally:
            call = None

    async def claude_desktop(request):
        nonlocal desktop
        room_id = request.query.get("room")
        if room.ending or room_id != room.id:
            raise web.HTTPConflict()
        if desktop and desktop.stop.is_set():
            try:
                await asyncio.wait_for(desktop.released.wait(), 10)
            except TimeoutError:
                raise web.HTTPConflict()
        # A concurrent invitation may have won the seat while we waited.
        if "claude" in browsers or (desktop and not desktop.released.is_set()) or room.ending or room_id != room.id:
            raise web.HTTPConflict()
        desktop = owner = DesktopCall()
        try:
            return await owner.run(request)
        finally:
            if desktop is owner:
                desktop = None

    async def gemini_voice(request):
        nonlocal gemini
        if room.ending or request.query.get("room") != room.id:
            raise web.HTTPConflict()
        if gemini and gemini.line.stop.is_set():
            try:
                await asyncio.wait_for(gemini.finished.wait(), 5)
            except TimeoutError:
                raise web.HTTPConflict()
        if gemini or "gemini" in browsers or room.ending or request.query.get("room") != room.id:
            raise web.HTTPConflict()
        gemini = GeminiCall()
        try:
            return await gemini.run(request)
        finally:
            gemini.finished.set()
            gemini = None

    async def close_browsers():
        await asyncio.gather(*(leg.close() for leg in list(browsers.values())))

    async def browser_voice(request):
        key = request.match_info["provider"]
        if key not in WEB_NAMES:
            raise web.HTTPNotFound()
        room_id = request.query.get("room")
        if room.ending or room_id != room.id:
            raise web.HTTPConflict()
        previous = browsers.get(key)
        if previous and previous.stop.is_set():
            try:
                await asyncio.wait_for(previous.done.wait(), 7)
            except TimeoutError:
                raise web.HTTPConflict()
        native = {"claude": desktop, "codex": call, "gemini": gemini}
        if key in browsers or native.get(key) or room.ending or room_id != room.id:
            raise web.HTTPConflict()
        browsers[key] = leg = BrowserCall(root, key)
        try:
            return await leg.run(request)
        finally:
            browsers.pop(key, None)

    async def shutdown(_):
        await close_browsers()
        if gemini:
            await gemini.close()
        if desktop:
            await desktop.close()
        if call:
            await call.close()

    async def cleanup(_):
        await room.close()
        store.close()

    for path in ["/", "/calls", "/icon.png", "/style.css", "/calls.css", "/repetition.js",
                 "/i18n.js", "/calls.js", "/floor.js", "/floor-worklet.js", "/briefing.js", "/minutes.js", "/mixer.js", "/browser-line.js", "/gemini-line.js", "/gemini-mic.js", "/gemini-playback.js", "/audio-quality.js", "/codex-line.js", "/commands.js", "/command-mic.js"]:
        app.router.add_get(path, assets)
    app.router.add_get("/api/state", state)
    app.router.add_post("/api/action", action)
    app.router.add_get("/api/speakers/{speaker}", speaker_label)
    app.router.add_post("/api/briefing", briefing)
    app.router.add_post("/api/floor", floor_target)
    app.router.add_post("/api/peer-speech", peer_speech)
    app.router.add_get("/commands", voice_commands)
    app.router.add_get("/minutes", transcript)
    app.router.add_post("/api/minutes/refine", refine)
    app.router.add_get("/claude-desktop", claude_desktop)
    app.router.add_get("/gemini-voice", gemini_voice)
    app.router.add_get("/web-voice/{provider}", browser_voice)
    app.router.add_get("/codex-voice", codex_voice)
    app.on_shutdown.append(shutdown)
    app.on_cleanup.append(cleanup)
    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8721)
    args = parser.parse_args()
    if custom := os.environ.get("AGENTMEET_HOME"):
        root = Path(custom).resolve()
    elif local := os.environ.get("LOCALAPPDATA"):
        root = Path(local) / "AgentMeet"
    else:
        root = Path.home() / ".agentmeet"
    web.run_app(create_app(root), host="127.0.0.1", port=args.port, access_log=None)
