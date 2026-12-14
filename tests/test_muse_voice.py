import asyncio
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from aiohttp import WSServerHandshakeError
from aiohttp.test_utils import TestClient, TestServer

from server.app import create_app


class MuseBrowser(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.client = TestClient(TestServer(create_app(self.root)))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.origin = str(self.client.make_url('/')).rstrip('/')
        state = await (await self.client.get('/api/state', headers={'X-AgentMeet':'local'})).json()
        self.url = '/web-voice/muse?room='+state['room']
        self.workers = []
        self.profiles = []

        async def launch(profile):
            self.assertIn(profile, [self.root/f'{key}-chrome' for key in ('muse','claude','codex','gemini')])
            self.profiles.append(profile.name)
            proc = await asyncio.create_subprocess_exec(
                sys.executable, '-B', '-u', '-c',
                'import sys,json;data=json.loads(sys.stdin.readline());'
                'print(json.dumps({"type":"progress","message":data["type"]}));sys.stdin.read()',
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
            self.workers.append(proc)
            return proc

        self.enterContext(patch('server.browser_voice.launch', launch))

    async def test_local_room_and_audio_only(self):
        for url, origin in [(self.url,'https://example.invalid'),(self.url+'x', self.origin)]:
            with self.assertRaises(WSServerHandshakeError):
                await self.client.ws_connect(url, origin=origin)
        for cmd in [{'type':'login','url':'https://example.invalid'}, {'type':'join','sdp':'m=video'},
                    {'type':'other'}]:
            async with self.client.ws_connect(self.url, origin=self.origin) as ws:
                await ws.send_json(cmd)
                await ws.receive(timeout=3)
        self.assertFalse(self.workers)

    async def test_single_profile_and_hangup(self):
        for command in [{'type':'login'}, {'type':'join','sdp':'v=0\r\nm=audio 9 RTP/AVP 0\r\na=candidate:1\r\n'}]:
            async with self.client.ws_connect(self.url, origin=self.origin) as ws:
                await ws.send_json(command)
                self.assertEqual((await ws.receive_json(timeout=5))['message'], command['type'])
                with self.assertRaises(WSServerHandshakeError):
                    await self.client.ws_connect(self.url, origin=self.origin)
            await asyncio.wait_for(self.workers[-1].wait(), 5)

    async def test_separate_web_profiles_and_exclusive_slots(self):
        for key in ('claude', 'codex', 'gemini', 'muse'):
            url = self.url.replace('/web-voice/muse', f'/web-voice/{key}')
            with self.assertRaises(WSServerHandshakeError):
                await self.client.ws_connect(url, origin='https://example.invalid')
            ws = await self.client.ws_connect(url, origin=self.origin)
            self.addAsyncCleanup(ws.close)
            await ws.send_json({'type':'login'})
            await ws.receive_json(timeout=5)
            self.assertEqual(self.profiles[-1], key+'-chrome')
            native = '/claude-desktop' if key == 'claude' else f'/{key}-voice'
            with self.assertRaises(WSServerHandshakeError):
                await self.client.ws_connect(self.url.replace('/web-voice/muse',native), origin=self.origin)
        with self.assertRaises(WSServerHandshakeError):
            await self.client.ws_connect(self.url.replace('/web-voice/muse','/web-voice/unknown'), origin=self.origin)
        self.assertEqual(len(set(self.profiles)),4)
