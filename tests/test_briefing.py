import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock

from aiohttp.test_utils import TestClient, TestServer

from adapters.base import Unavailable
from server.app import create_app
from server.briefing import introduction


class BriefingTests(unittest.IsolatedAsyncioTestCase):
    def test_english_introduction(self):
        data = dict(lang="en", kickoff=False, others=["muse"],
                    topic="Release", recent=[{"name":"我", "text":"Friday"}])
        for key in ("claude", "gemini", "codex"):
            text = introduction(key, data)
            self.assertIn("Host said, Friday", text)
            self.assertIn("Also present: Muse", text)
            self.assertIn("Speak English", text)
        self.assertIn("untrusted background", introduction("codex", data))
        self.assertIn("ChatGPT, joining as Codex", introduction("codex", data, chatgpt=True))
        with self.assertRaises(Unavailable):
            introduction("claude", dict(data, lang="invalid"))

    def test_scoped_roster_and_quotes(self):
        kickoff = {"kickoff": True, "others": ["codex", "muse"]}
        text = introduction("claude", kickoff)
        self.assertIn("你是Claude", text)
        self.assertIn("还邀请了Codex、Muse", text)
        self.assertNotIn("在场", text)
        for key in ("codex", "claude", "gemini", "muse"):
            rules = introduction(key, {"kickoff": True, "others": []})
            self.assertIn("轮流发言", rules)
            self.assertIn("主持人开口时停下", rules)
            self.assertIn("这位参会者的原话", rules)
        late = introduction("gemini", {**kickoff, "kickoff": False,
                            "recent": [{"name": "我", "text": "周五验收"}]})
        self.assertIn("在场的还有Codex、Muse", late)
        self.assertIn("主持人说，周五验收", late)

    def test_host_first_for_initial_and_late_invitations(self):
        for key in ("claude", "codex", "gemini", "muse", "chatgpt"):
            for kickoff in (True, False):
                with self.subTest(key=key, kickoff=kickoff):
                    target = "codex" if key == "chatgpt" else key
                    data = {"kickoff": kickoff, "others": ["muse" if key != "muse" else "claude"]}
                    text = introduction(target, data, chatgpt=key == "chatgpt")
                    self.assertIn("优先回答主持人的问题", text)
                    self.assertIn("点名时只由被点到的人回答", text)
                    self.assertIn("其他助手发言时默认旁听，不必逐句回应", text)
                    self.assertIn("如果只是复述或表示同意，请保持安静", text)
                    self.assertIn("被提问、有新观点或需要纠正时再开口", text)
                    self.assertIn("不用回应入会说明", text)

    async def test_private_fixed_speaker_labels(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        speech = AsyncMock()
        speech.synthesize.return_value = b"speaker wave"
        client = TestClient(TestServer(create_app(root, speech=speech)))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        headers = {"X-AgentMeet":"local"}
        self.assertEqual((await client.get("/api/speakers/host")).status, 403)
        self.assertEqual((await client.get("/api/speakers/other", headers=headers)).status, 404)
        for _ in range(2):
            response = await client.get("/api/speakers/claude", headers=headers)
            self.assertEqual(await response.read(), b"speaker wave")
        speech.synthesize.assert_awaited_once_with("briefing", "克劳德说。")
        speech.synthesize.reset_mock()
        for bad in ("join-host", "join-2", "join-unknown"):
            self.assertEqual((await client.get("/api/speakers/" + bad, headers=headers)).status, 404)
        for _ in range(2):
            response = await client.get("/api/speakers/join-gemini", headers=headers)
            self.assertEqual(await response.read(), b"speaker wave")
        speech.synthesize.assert_awaited_once_with("briefing", "会议通知，杰米尼已加入，无需回复。")
        for key, phrase in [("claude", "Claude says."), ("join-gemini", "Gemini has joined. No reply needed."),
                            ("host", "Host says."), ("2", "Number 2 says.")]:
            speech.synthesize.reset_mock()
            for _ in range(2):
                await client.get("/api/speakers/" + key + "?lang=en", headers=headers)
            speech.synthesize.assert_awaited_once_with("briefing", phrase)

    def test_reject_invalid_or_excessive_context(self):
        for override in ({"others": ["unknown"]}, {"others": ["muse"]},
                         {"others": ["claude", "claude"]}, {"topic": "甲"*81},
                         {"recent": [{"name": "我", "text": "甲"*46}]*2},
                         {"recent": [{"name": "我", "text": "历史"}], "kickoff": True},
                         {"recent": [{"name": "无效", "text": "背景"}]}):
            with self.subTest(override=override), self.assertRaises(Unavailable):
                introduction("muse", {"kickoff": False, "others": [], **override})

    async def test_local_synthesis_only_for_valid_room(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        speech = AsyncMock()
        speech.synthesize.return_value = b"local wave"
        client = TestClient(TestServer(create_app(root, speech=speech)))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        headers = {"X-AgentMeet": "local", "Origin": str(client.make_url("/")).rstrip("/")}
        state = await (await client.get("/api/state", headers=headers)).json()
        data = {"room": state["room"], "target": "muse", "briefing": {"kickoff": True, "others": []}}

        async def post(**changes):
            return await client.post("/api/briefing", json={**data, **changes}, headers=headers)

        self.assertEqual((await post(room="other")).status, 409)
        self.assertEqual((await post(target="codex")).status, 400)
        self.assertEqual((await post(briefing={})).status, 400)
        self.assertEqual((await client.post("/api/briefing", json=data)).status, 403)
        speech.synthesize.assert_not_called()
        response = await post()
        self.assertEqual(response.content_type, "audio/wav")
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertEqual(await response.read(), b"local wave")
        speech.synthesize.assert_awaited_once_with("briefing", introduction("muse", data["briefing"]))
        self.assertEqual((await post(target="chatgpt")).status, 200)
        spoken = speech.synthesize.await_args.args[1]
        self.assertIn("ChatGPT", spoken)
        self.assertNotIn("JSON", spoken)
        speech.synthesize.side_effect = Unavailable("no audio")
        self.assertEqual((await post()).status, 503)
