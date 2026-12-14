import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from aiohttp.test_utils import TestClient, TestServer

from adapters.base import Reauthenticate, Unavailable
from adapters.provider_auth import Identity, Providers
from adapters.codex_adapter import CodexAdapter
from adapters.rpc import Rpc
from conference.account_manager import AccountManager
from conference.session_manager import Room
from server.app import create_app
from storage.accounts import Accounts


class FakeProviders(Providers):
    def __init__(self, root):
        super().__init__(root)
        self.subject = 'private@example.org'
        self.attempted = asyncio.Event()

    async def identify(self, provider, login=False):
        if login:
            self.attempted.set()
            await asyncio.Event().wait()
        if not self.subject:
            raise Reauthenticate('Expired')
        return Identity("test", provider+self.subject)


class RoomTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.providers = FakeProviders(self.root)
        self.store = Accounts(self.root)
        self.addCleanup(self.store.close)
        self.manager = AccountManager(self.store, self.providers)
        self.room = Room(self.manager)
        self.addAsyncCleanup(self.room.close)

    async def act(self, op):
        await self.room.start(op)
        await asyncio.sleep(0)

    async def test_binding_reused_but_requires_recheck_after_restart(self):
        await self.act('check')
        ref = self.manager.verified['codex']
        other = AccountManager(self.store, self.providers)
        self.assertEqual(other.saved('codex'), ref)
        with self.assertRaises(Reauthenticate):
            await other.check("codex", ref)
        await other.connect('codex')
        self.assertEqual(other.verified['codex'], ref)
        self.assertNotIn(self.providers.subject.encode(), (self.root/'profiles.sqlite3').read_bytes())
        self.assertNotIn(self.providers.subject, json.dumps(self.room.snapshot()))

    async def test_cancel_pending_login_and_single_flight(self):
        self.room.start("login")
        await self.providers.attempted.wait()
        with self.assertRaises(Unavailable):
            self.room.start('login')
        await self.room.stop()
        self.assertIsNone(self.manager.saved("codex"))
        self.assertFalse(self.room.busy)

    async def test_cancel_before_login_starts(self):
        self.room.start("login")
        await self.room.stop()
        self.assertFalse(self.room.busy)
        self.assertFalse(self.providers.attempted.is_set())
        await self.act("check")
        self.assertTrue(self.manager.saved("codex"))

    async def test_switch_requires_unlink_and_old_reference_is_invalid(self):
        await self.act('check')
        old = self.manager.verified['codex']
        self.providers.subject = 'other@example.org'
        await self.act('check')
        self.assertNotIn('codex', self.manager.verified)
        await self.act('forget')
        await self.act('check')
        with self.assertRaises(Unavailable):
            await self.manager.check('codex', old)

    async def test_failure_does_not_expose_raw_errors(self):
        with patch.object(self.providers, 'identify', side_effect=ValueError('sensitive-debug-details')):
            await self.act('check')
        self.assertNotIn('sensitive-debug-details', str(self.room.snapshot()))
        self.assertTrue(self.room.snapshot()['agents']['codex']['error'])

    async def test_only_voice_participants_and_active_routes(self):
        state = self.room.snapshot({'gemini','claude'}, refining=True)
        self.assertEqual(set(state['agents']), {'codex','claude','gemini','muse'})
        self.assertEqual({p for p,v in state['agents'].items() if v['joined']}, {'claude','gemini'})
        self.assertEqual(state['agents']['codex']['busy'], 'minutes')
        self.assertNotIn('events',state)


class HttpTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.client = TestClient(TestServer(create_app(root)))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.headers = {'X-AgentMeet':'local','Origin':str(self.client.make_url('/')).rstrip('/')}
        self.room = (await self.state())['room']

    async def state(self):
        return await (await self.client.get('/api/state', headers=self.headers)).json()

    async def post(self, op, p='codex', **extra):
        response = await self.client.post('/api/action',headers=self.headers,
            json=dict(room=self.room,op=op,provider=p,**extra))
        return response.status

    async def test_origin_and_host_enforced(self):
        self.assertEqual((await self.client.get('/api/state')).status,403)
        self.assertEqual((await self.client.get('/', headers={'Host':'other.example'})).status,403)
        self.headers['Origin']='https://different.example'
        self.assertEqual(await self.post("end"),403)

    async def test_single_voice_page(self):
        home = await (await self.client.get('/')).text()
        self.assertEqual(home, await (await self.client.get('/calls?client=desktop')).text())
        self.assertIn('id="openAccounts"', home)
        self.assertEqual(home.count('id="startMeeting"'), 1)
        self.assertIn('id="participants"', home)
        self.assertNotIn('id="inviteBoth"', home)
        self.assertNotIn('id="desktopConnect"', home)
        self.assertNotIn('id="composer"', home)
        for path in ('/app.js','/voice.js','/voice.css','/mic.js','/archive/transcription/frontend/index.html'):
            self.assertEqual((await self.client.get(path)).status,404)

    async def test_retired_endpoints_and_stale_request(self):
        for path in ('/', '/calls', '/style.css', '/calls.js', '/calls.css'):
            self.assertEqual((await self.client.get(path)).status,200)
        for path in ('/voice', '/muse-voice'):
            self.assertEqual((await self.client.get(path, headers=self.headers)).status,404)
        for op in ('invite','ask','leave'):
            self.assertEqual(await self.post(op),409)
        self.assertEqual(await self.post('login','mock-a'),409)
        self.assertEqual(await self.post('end'),200)
        self.assertEqual(await self.post('check'),409)
        self.assertNotEqual((await self.state())['room'],self.room)


class ProtocolTests(unittest.IsolatedAsyncioTestCase):
    async def test_only_current_final_answer(self):
        agent = CodexAdapter(Path('.'), 'sample')
        agent.verify = AsyncMock()
        agent.rpc = AsyncMock()
        agent.thread = 't'
        agent.rpc.call.return_value = {'turn':{'id':'a'}}
        def item(turn, phase, text):
            return dict(method='item/completed',params=dict(threadId='t',turnId=turn,
                item=dict(type='agentMessage',phase=phase,text=text)))
        agent.rpc.events.get.side_effect = [
            item('old','final_answer','stale'),item('a','commentary','private'),
            item('a','final_answer','public'),
            dict(method='turn/completed',params=dict(threadId='t',turn={'id':'a','status':'completed'}))]
        self.assertEqual([s async for s in agent.respond('hi')],['public'])

    async def test_rpc_disconnect_and_reverse_denial(self):
        proc = AsyncMock()
        proc.stdout = asyncio.StreamReader()
        rpc = Rpc(proc)
        rpc.send = AsyncMock()
        call = asyncio.create_task(rpc.call('account/read',{}))
        await asyncio.sleep(0)
        proc.stdout.feed_data(b'{"id":42,"method":"item/permissions/requestApproval"}\n')
        proc.stdout.feed_eof()
        with self.assertRaises(Unavailable):
            await call
        self.assertEqual(rpc.send.await_args.args[0]['error']['code'], -32601)
