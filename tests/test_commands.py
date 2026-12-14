import tempfile
import unittest
from pathlib import Path

from aiohttp import WSServerHandshakeError
from aiohttp.test_utils import TestClient, TestServer

from server.app import create_app
from server.commands import parse_command, floor_target


class Commands(unittest.TestCase):
    def test_english_commands(self):
        from server.commands import open_mic_intent
        for phrase, kind, target in [
            ("Claude, you go first.", "address", "claude"),
            ("KodeX, what do you think?", "address", "codex"),
            ("Focus on number one", "focus", 1),
            ("Mute Gemini", "mute", "gemini"),
            ("Unmute number two", "unmute", 2),
            ("Remove Codex", "leave", "codex"),
            ("Muse, please leave the meeting", "leave", "muse"),
        ]:
            self.assertEqual(open_mic_intent(phrase), {"type": kind, "target": target})
        self.assertEqual(open_mic_intent("Pause discussion."), {"type": "pause"})
        self.assertEqual(parse_command("Confirm removal."), {"type": "confirm"})
        self.assertEqual(parse_command("Cancel."), {"type": "cancel"})
        for phrase in ("Do not remove Codex", "She said mute Gemini", "Confirm removal", "Remove everyone"):
            self.assertEqual(open_mic_intent(phrase), {"type": "unknown"})

    def test_spoken_targets(self):
        for phrase, target in [
            ("Claude，你可以退出了。", "claude"), ("克劳德，请退出会议", "claude"),
            ("请 Codex 退出", "codex"), ("Gemini，退出会议", "gemini"),
            ("缪斯退出", "muse"), ("一号，请退出会议。", 1)
        ]:
            self.assertEqual(parse_command(phrase), {"type":"leave", "target":target})
        self.assertEqual(parse_command("静音２号。"), {"type":"mute","target":2})
        self.assertEqual(parse_command("解除静音 Muse"), {"type":"unmute","target":"muse"})
        self.assertEqual(parse_command("确认退出。"), {"type":"confirm"})
        self.assertEqual(parse_command("取消"), {"type":"cancel"})

    def test_floor_names_have_no_destructive_intents(self):
        for phrase, target in [("Claude，你怎么看？", "claude"), ("克劳德你先说", "claude"),
                               ("一号，你先说", 1), ("Gmini，你来回答", "gemini"),
                               ("科德克斯，你怎么看", "codex"), ("点名缪斯", "muse")]:
            self.assertEqual(floor_target(phrase), target)
            self.assertEqual(parse_command(phrase), {"type": "focus", "target": target})
        for phrase in ["Claude和Gemini你怎么看", "让Claude退出", "静音一号", "确认退出",
                       "我觉得Claude不错", "不要点名Codex", "你怎么看", ""]:
            self.assertIsNone(floor_target(phrase))

    def test_open_mic_phrases(self):
        from server.commands import open_mic_intent
        for phrase, expected in [
            ("大家先暂停一下。", {"type": "pause"}),
            ("Gemini，先静音。", {"type": "mute", "target": "gemini"}),
            ("Claude，你先说。", {"type": "address", "target": "claude"}),
            ("点名一号", {"type": "focus", "target": 1}),
            ("Codex，你可以退出会议了。", {"type": "leave", "target": "codex"}),
            ("不要暂停讨论", {"type": "unknown"}),
            ("确认退出", {"type": "unknown"}),
            ("他说大家先暂停一下", {"type": "unknown"}),
            ("Gemini，先静音可以吗？", {"type": "unknown"}),
        ]:
            self.assertEqual(open_mic_intent(phrase), expected)

    def test_only_exact_commands(self):
        for phrase in ["请不要让 Claude 退出", "退出", "Claude 和 Codex 退出",
                       "他刚才说确认退出", "Claude 你可以退出了吗", "所有人退出", ""]:
            self.assertEqual(parse_command(phrase), {"type":"unknown"})


class Offline:
    def open(self):
        return self

    def reset(self):
        pass

    def feed(self, frame):
        return False, frame

    def transcribe(self, frame):
        return {1:"静音一号", 2:"Claude，你可以退出了", 3:"确认退出"}.get(frame[0], "私人发言")


class CommandSocket(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.client = TestClient(TestServer(create_app(root, speech=Offline())))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.origin = str(self.client.make_url('/')).rstrip('/')
        state = await (await self.client.get('/api/state',headers={'X-AgentMeet':'local'})).json()
        self.url = '/commands?room='+state['room']

    async def test_private_peer_speech_cannot_trigger_commands(self):
        headers = {"Origin": self.origin, "X-AgentMeet": "local",
                   "Content-Type": "application/octet-stream"}
        async def post(data, **extra):
            return await self.client.post("/api/peer-speech", data=data, headers={**headers, **extra})
        self.assertEqual((await post(b"xx", Origin="https://example.invalid")).status, 403)
        self.assertEqual((await post(b"xx", **{"X-AgentMeet": ""})).status, 403)
        for invalid in (b"", b"x", bytes(256002)):
            self.assertEqual((await post(invalid)).status, 400)
        from unittest.mock import patch
        with patch.object(Offline, "transcribe", return_value="静音一号"):
            result = await post(bytes(256000), **{"X-AgentMeet-Commands": "1"})
            self.assertEqual(result.headers["Cache-Control"], "no-store")
            self.assertEqual(await result.json(), {"text": "静音一号"})

    async def test_floor_api_is_bounded_and_does_not_emit_commands_or_transcripts(self):
        headers = {"Origin": self.origin, "X-AgentMeet": "local",
                   "Content-Type": "application/octet-stream"}
        async def post(data, extra=None):
            return await self.client.post("/api/floor", data=data, headers={**headers, **(extra or {})})
        self.assertEqual((await post(b"", {"Origin": "https://example.invalid"})).status, 403)
        self.assertEqual((await post(b"", {"X-AgentMeet": ""})).status, 403)
        self.assertEqual((await post(b"", {"Content-Type": "text/plain"})).status, 403)
        self.assertEqual((await post(b"a")).status, 400)
        self.assertEqual((await post(bytes(128002))).status, 400)
        self.assertEqual(await (await post(b"")).json(), {"ready": True})
        from unittest.mock import patch
        with patch.object(Offline, "transcribe", return_value="Claude，你怎么看"):
            self.assertEqual(await (await post(bytes(128000))).json(), {"target": "claude"})
        with patch.object(Offline, "transcribe", return_value="请 Claude 退出"):
            self.assertEqual(await (await post(bytes(1024))).json(), {"target": None})

            opt_in = {"X-AgentMeet-Commands": "1"}
            self.assertEqual(await (await post(bytes(1024), opt_in)).json(), {"type":"leave", "target":"claude"})
            self.assertEqual(await (await post(bytes(128000), opt_in)).json(), {"target":None})

    async def test_no_transcript_origin_and_single_listener(self):
        for url,origin in [(self.url,'https://invalid.example'),(self.url+'x',self.origin)]:
            with self.assertRaises(WSServerHandshakeError):
                await self.client.ws_connect(url,origin=origin)
        ws = await self.client.ws_connect(self.url,origin=self.origin)
        self.assertEqual(await ws.receive_json(timeout=3), {"type":"ready"})
        with self.assertRaises(WSServerHandshakeError):
            await self.client.ws_connect(self.url,origin=self.origin)
        for i,event in enumerate([{"type":"unknown"},{"type":"mute","target":1},
                                  {"type":"leave","target":"claude"},{"type":"confirm"}]):
            await ws.send_bytes(bytes([i])*1024)
            self.assertEqual(await ws.receive_json(timeout=3),event)
        await ws.close()
