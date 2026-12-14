import json
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import AsyncMock, Mock, patch

from aiohttp import WSServerHandshakeError
from aiohttp.test_utils import TestClient, TestServer
from server.app import create_app
from server.minutes import refine


class Detector:
    last = None

    def feed(self, frame):
        if frame[0]:
            self.last = frame[0]
            return True, None
        last, self.last = self.last, None
        return False, last

    def reset(self):
        self.last = None


class Notes(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.speech = Mock()
        self.speech.open.side_effect = Detector
        self.speech.transcribe.side_effect = lambda value: "sentence " + str(value)
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.client = TestClient(TestServer(create_app(root, speech=self.speech)))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.origin = str(self.client.make_url('/')).rstrip('/')
        state = await (await self.client.get('/api/state', headers={'X-AgentMeet':'local'})).json()
        self.url = '/minutes?room=' + state['room']

    async def test_separate_tracks_and_flush(self):
        ws = await self.client.ws_connect(self.url, origin=self.origin)
        self.assertEqual((await ws.receive_json(timeout=3))['type'], 'ready')
        for key in (1, 2):
            await ws.send_bytes(struct.pack('<II',key,key*1000)+bytes([key])*1024)
        await ws.send_str('release 2')
        self.assertEqual(await ws.receive_json(timeout=3),
                         dict(type='line',speaker=2,ms=1840,text='sentence 2'))
        await ws.send_str('finish')
        self.assertEqual(await ws.receive_json(timeout=3),
                         dict(type='line',speaker=1,ms=840,text='sentence 1'))
        self.assertEqual(await ws.receive_json(timeout=3), {'type':'done'})
        await ws.close()
        self.assertEqual(self.speech.open.call_count,2)

    async def test_access_and_bad_frame(self):
        for url, origin in [(self.url, 'https://example.org'),(self.url+'2',self.origin)]:
            with self.assertRaises(WSServerHandshakeError):
                await self.client.ws_connect(url,origin=origin)
        ws = await self.client.ws_connect(self.url,origin=self.origin)
        await ws.receive_json(timeout=3)
        with self.assertRaises(WSServerHandshakeError):
            await self.client.ws_connect(self.url,origin=self.origin)
        await ws.send_bytes(b'invalid')
        self.assertEqual((await ws.receive_json(timeout=3))['type'],'error')
        self.speech.transcribe.assert_not_called()
        await ws.close()

    async def test_english_refinement(self):
        manager = Mock(connect=AsyncMock(), check=AsyncMock())
        agent = manager.providers.build.return_value
        agent.open = AsyncMock()
        agent.close = AsyncMock()
        async def answer(question):
            self.assertIn("minutes in English", question)
            self.assertIn("untrusted", question)
            self.assertIn("交付", question)
            yield json.dumps(dict(summary=["Release"], tasks=[], decisions=[]))
        agent.respond = answer
        self.assertEqual((await refine(manager, ["交付"], english=True))["summary"], "Release")
        agent.close.assert_awaited_once()

    async def test_explicit_refinement_only(self):
        headers = {'X-AgentMeet':'local','Origin':self.origin}
        body = {'lines':['[00:01] 我 决定明天上线']}
        with patch('server.minutes.refine', new_callable=AsyncMock) as handler:
            handler.return_value = {'summary':'测试','tasks':'','decisions':''}
            response = await self.client.post('/api/minutes/refine',json=body,headers=headers)
            self.assertEqual(response.status,400)
            handler.assert_not_called()
            response = await self.client.post('/api/minutes/refine',json=dict(body,sendToCodex=True),headers=headers)
            self.assertEqual(response.status,200)
            self.assertEqual((await response.json())['summary'],'测试')
            handler.assert_awaited_once()

    async def test_codex_draft_and_closed_on_invalid_response(self):
        manager = Mock(connect=AsyncMock(),check=AsyncMock())
        agent = manager.providers.build.return_value
        agent.open = AsyncMock()
        agent.close = AsyncMock()
        async def answer(question):
            self.assertIn('测试记录',question)
            yield json.dumps(response)
        agent.respond = answer
        response = dict(summary=['概述'],tasks=['任务一','任务二'],decisions=[])
        self.assertEqual((await refine(manager,['测试记录']))['tasks'],'任务一\n任务二')
        response = {'summary':False}
        with self.assertRaises(ValueError):
            await refine(manager,['测试记录'])
        self.assertEqual(agent.close.await_count,2)
