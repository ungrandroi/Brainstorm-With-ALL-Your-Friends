import socket
import struct
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from aiohttp import WSServerHandshakeError
from aiohttp.test_utils import TestClient, TestServer

from adapters.gemini_live import ACK, FRAME, HELLO, GeminiLive, LiveDisconnected, LiveError, Playback
from server.app import create_app


class VoiceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.client = TestClient(TestServer(create_app(root)))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.origin = str(self.client.make_url('/')).rstrip('/')
        state = await (await self.client.get('/api/state', headers={'X-AgentMeet':'local'})).json()
        self.url = '/gemini-voice?room=' + state['room']
        self.stopped = threading.Event()

    async def connect(self):
        ws = await self.client.ws_connect(self.url, origin=self.origin)
        await ws.send_str('join')
        return ws

    async def test_room_boundary(self):
        for url, origin in [(self.url,'https://example.org'),(self.url+'1',self.origin)]:
            with self.assertRaises(WSServerHandshakeError):
                await self.client.ws_connect(url, origin=origin)

    async def test_concurrent_invite_and_audio(self):
        def echo(line, emit):
            line.ready = True
            emit("ready", None)
            emit("audio", line.input.get(timeout=3))
            line.stop.wait(3)
            self.stopped.set()
        with patch('server.gemini_voice.GeminiLive.run', echo):
            ws = await self.connect()
            self.assertEqual((await ws.receive_json(timeout=3))['type'], 'ready')
            with self.assertRaises(WSServerHandshakeError) as error:
                await self.connect()
            self.assertEqual(error.exception.status, 409)
            pcm = bytes([3]) * FRAME
            await ws.send_bytes(pcm)
            self.assertEqual(await ws.receive_bytes(timeout=3), pcm)
            await ws.send_bytes(b'bad')
            failure = await ws.receive_json(timeout=3)
            self.assertEqual(failure['type'], 'error')
            self.assertFalse(failure['retryable'])
            self.assertIn('640 字节', failure['message'])
            await ws.close()
            self.assertTrue(self.stopped.is_set())

    async def test_late_pcm_must_not_hide_live_disconnect(self):
        # The CLI has closed its input but is still winding down. The browser
        # is unaware of that transition and sends one last valid 20 ms packet.
        received = threading.Event()
        submit = GeminiLive.submit

        def observed(line, packet):
            try:
                submit(line, packet)
            finally:
                received.set()

        def disconnect(line, emit):
            line.ready = True
            emit("ready", None)
            line.ready = False
            received.wait(3)
            line.stop.wait(.15)  # CLI cleanup after losing the voice session
            raise LiveDisconnected("Gemini Live 通话已结束。")

        with patch.object(GeminiLive, "run", disconnect), patch.object(GeminiLive, "submit", observed):
            ws = await self.connect()
            self.assertEqual((await ws.receive_json(timeout=3))["type"], "ready")
            await ws.send_bytes(bytes(FRAME))
            result = await ws.receive_json(timeout=3)
            self.assertEqual(result["message"], "Gemini Live 通话已结束。")
            self.assertTrue(result["retryable"])
            await ws.close()

    def test_no_stale_pcm_before_ready_or_after_stop(self):
        line = GeminiLive()
        line.submit(bytes(FRAME))
        self.assertTrue(line.input.empty())
        line.ready = True
        with self.assertRaisesRegex(LiveError, "640.*3"):
            line.submit(b"bad")
        line.submit(bytes(FRAME))
        self.assertEqual(line.input.get_nowait(), bytes(FRAME))
        line.stop.set()
        line.submit(bytes(FRAME))
        self.assertTrue(line.input.empty())

    def test_live_return_socket_closed_after_ready(self):
        line = GeminiLive()
        listening = threading.Event()
        listening.set()
        events = []
        mic, reader = socket.socketpair()
        speaker, writer = socket.socketpair()
        with mic, reader, speaker, writer:
            writer.sendall(HELLO)
            writer.shutdown(socket.SHUT_WR)
            with self.assertRaisesRegex(LiveDisconnected, "回传通道"):
                line._bridge(mic, speaker, listening, threading.Event(),
                             lambda kind, data: events.append(kind))
            self.assertEqual(events, ["ready"])
            self.assertEqual(writer.recv(len(ACK)), ACK)
            self.assertEqual(reader.recv(FRAME), bytes(FRAME))

    async def test_cancel_pending(self):
        def dialing(line, emit):
            emit('progress', 'starting')
            if line.stop.wait(3):
                self.stopped.set()
        with patch('server.gemini_voice.GeminiLive.run', dialing):
            ws = await self.connect()
            self.assertEqual((await ws.receive_json(timeout=3))['type'], 'progress')
            await ws.send_str('stop')
            await ws.receive(timeout=3)
            self.assertTrue(self.stopped.is_set())

    async def test_private_error(self):
        with patch('server.gemini_voice.GeminiLive.run', side_effect=OSError("private")):
            ws = await self.connect()
            result = await ws.receive_json(timeout=3)
            self.assertEqual(result['type'], 'error')
            self.assertNotIn('private', str(result))
            await ws.close()

    def test_split_stream(self):
        parser = Playback()
        frame = struct.pack("<cI", b"A", 2) + b"ab"
        self.assertEqual(list(parser.feed(frame[:2])), [])
        self.assertEqual(list(parser.feed(frame[2:-1])), [])
        self.assertEqual(list(parser.feed(frame[-1:] + frame)), [b"ab", b"ab"])
