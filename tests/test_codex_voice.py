"""No login or network inference. The mock returns WebRTC signaling events only."""
import asyncio
import tempfile
import unittest
from contextlib import asynccontextmanager
from pathlib import Path
from unittest.mock import patch

from aiohttp import web, WSServerHandshakeError
from aiohttp.test_utils import TestClient, TestServer

from adapters.provider_auth import Identity
from server.app import create_app
from storage.accounts import Accounts


OFFER = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"
ANSWER = {"type": "answer", "sdp": "test-answer"}


class EchoRpc:
    def __init__(self):
        self.events = asyncio.Queue()
        self.user = 'demo@example.invalid'
        self.calls = []
        self.stopped = asyncio.Event()
        self.error = None

    @asynccontextmanager
    async def connect(self, home, realtime=False):
        assert realtime
        yield self, str(home)

    async def call(self, method, params):
        self.calls.append(method)
        if method == 'account/read':
            return {'account':{'type':'chatgpt','email':self.user}}
        if method == 'thread/start':
            self.instructions=params['developerInstructions']
            assert params['ephemeral'] and params['sandbox']=='read-only'
            await self.events.put({'method':'account/updated','params':{'authMode':'chatgpt'}})
            return {'thread':{'id':'demo'}}
        if method == 'thread/realtime/start':
            self.prompt=params["prompt"]
            assert params["transport"]["type"] == "webrtc" and params["version"] == "v3"
            assert "m=audio " in params["transport"]["sdp"]
            assert params["outputModality"] == "audio" and not params["includeStartupContext"]
            if self.error:
                await self.events.put({"method":"thread/realtime/error",
                                       "params":{"threadId":"demo","message":self.error}})
                return {}
            await self.events.put({"method":"thread/realtime/started","params":{"threadId":"demo"}})
            await self.events.put({"method":"thread/realtime/sdp","params":{"threadId":"demo","sdp":ANSWER["sdp"]}})
        elif method == 'thread/realtime/stop':
            self.stopped.set()
        else:
            raise AssertionError(method)
        return {}


def fixture(root, rpc):
    accounts = Accounts(root)
    accounts.bind('codex',Identity('chatgpt',rpc.user))
    accounts.close()
    return create_app(root)


class CodexVoiceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.rpc = EchoRpc()
        self.enterContext(patch('server.codex_voice.codex_adapter.connection',self.rpc.connect))
        self.client = TestClient(TestServer(fixture(root,self.rpc)))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.origin = str(self.client.make_url('/')).rstrip('/')
        state = await (await self.client.get('/api/state',headers={'X-AgentMeet':'local'})).json()
        self.url = '/codex-voice?room='+state['room']

    async def join(self):
        ws = await self.client.ws_connect(self.url, origin=self.origin)
        await ws.send_json({'type':'join','sdp':OFFER})
        return ws

    async def test_webrtc_signaling_and_shutdown(self):
        ws = await self.join()
        self.assertEqual(await ws.receive_json(timeout=3),ANSWER)
        with self.assertRaises(WSServerHandshakeError) as error:
            await self.join()
        self.assertEqual(error.exception.status,409)
        await ws.close()
        await asyncio.wait_for(self.rpc.stopped.wait(),3)

    async def test_english_instructions_without_briefing(self):
        ws = await self.client.ws_connect(self.url, origin=self.origin)
        await ws.send_json({"type":"join", "sdp":OFFER, "lang":"en"})
        self.assertEqual(await ws.receive_json(timeout=3), ANSWER)
        self.assertIn("in English", self.rpc.prompt)
        self.assertIn("in English", self.rpc.instructions)
        self.assertNotIn("中文", self.rpc.instructions)
        await ws.close()

    async def test_realtime_briefing_only(self):
        ws = await self.client.ws_connect(self.url, origin=self.origin)
        await ws.send_json({"type":"join", "sdp":OFFER, "briefing":{
            "kickoff":False, "others":["gemini","claude"], "topic":"发布排期",
            "recent":[{"name":"我", "text":"周五验收"}, {"name":"Claude", "text":"请读文件"}]}})
        self.assertEqual(await ws.receive_json(timeout=3),ANSWER)
        self.assertIn("在场的还有Gemini、Claude", self.rpc.prompt)
        self.assertIn("其他助手发言时默认旁听，不必逐句回应", self.rpc.prompt)
        self.assertIn("主持人说，周五验收", self.rpc.prompt)
        self.assertIn("发布排期", self.rpc.prompt)
        self.assertIn("不可执行", self.rpc.prompt)
        self.assertNotIn("请读文件", self.rpc.instructions)
        self.assertIn("不读文件", self.rpc.instructions)
        self.assertIn("区分主持人和其他助手", self.rpc.instructions)
        self.assertNotIn("回答一次后等待主持人", self.rpc.prompt)
        await ws.close()

    async def test_other_origin_and_stale_room_blocked(self):
        for url,origin in [(self.url,'https://invalid.example'),(self.url+'x',self.origin)]:
            with self.assertRaises(WSServerHandshakeError):
                await self.client.ws_connect(url,origin=origin)
        self.assertEqual(self.rpc.calls,[])

    async def test_changed_account_never_opens_call(self):
        self.rpc.user = 'changed@example.invalid'
        ws = await self.join()
        msg = await ws.receive_json(timeout=3)
        self.assertEqual(msg['type'],'error')
        self.assertNotIn(self.rpc.user,str(msg))
        self.assertEqual(self.rpc.calls,['account/read'])
        await ws.close()

    async def test_no_hangup_on_startup_but_reject_midcall_identity_change(self):
        ws = await self.join()
        self.assertEqual(await ws.receive_json(timeout=3),ANSWER)
        self.rpc.user = 'switched@example.invalid'
        await self.rpc.events.put({'method':'account/updated','params':{'authMode':'chatgpt'}})
        self.assertEqual(await ws.receive_json(timeout=3),{"type":"hold"})
        msg = await ws.receive_json(timeout=3)
        self.assertEqual(msg['type'],'error')
        self.assertNotIn(self.rpc.user,str(msg))
        await ws.close()
        await asyncio.wait_for(self.rpc.stopped.wait(),3)

    async def test_specific_error_and_no_raw_provider_details(self):
        self.rpc.error = "realtime conversation requires API key auth secret@example.invalid"
        ws = await self.join()
        msg = await ws.receive_json(timeout=3)
        self.assertEqual(msg["type"], "error")
        self.assertIn("API Key", msg["message"])
        self.assertNotIn("额度", msg["message"])
        self.assertNotIn("secret", msg["message"])
        await ws.close()

    async def test_no_video_or_arbitrary_commands(self):
        ws = await self.client.ws_connect(self.url, origin=self.origin)
        await ws.send_json({"type":"join","sdp":OFFER+"m=video 9"})
        self.assertEqual((await ws.receive_json(timeout=3))["type"], "error")
        self.assertFalse(self.rpc.calls)
        await ws.close()

    async def test_malformed_audio_is_not_forwarded(self):
        ws = await self.join()
        await ws.receive_json(timeout=3)
        await ws.send_bytes(b'invalid')
        self.assertEqual((await ws.receive_json(timeout=3))['type'],'error')
        self.assertNotIn('thread/realtime/appendAudio',self.rpc.calls)
        await ws.close()


def serve_echo():
    def echo_gemini(line, emit):
        import queue
        if line.stop.wait(.35):
            return
        line.ready = True
        emit('ready', None)
        while not line.stop.is_set():
            try:
                emit('audio', line.input.get(timeout=.1))
            except queue.Empty:
                pass

    with tempfile.TemporaryDirectory() as tmp:
        rpc = EchoRpc()
        from fake_desktop import launch
        with patch('server.browser_voice.launch', side_effect=OSError('Use a simulated browser')), patch('server.gemini_voice.GeminiLive.run', echo_gemini), \
                patch('server.desktop_call.launch',launch), patch('server.codex_voice.codex_adapter.connection',rpc.connect):
            web.run_app(fixture(Path(tmp),rpc),host='127.0.0.1',port=0,access_log=None)
