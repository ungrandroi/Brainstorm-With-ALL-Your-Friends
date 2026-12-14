import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from aiohttp import WSServerHandshakeError
from aiohttp.test_utils import TestClient, TestServer

from adapters.claude_audio import PlaybackBusy
from adapters.claude_desktop import attach_existing, run
from server.app import create_app
from fake_desktop import launch


class AutomationTests(unittest.TestCase):
    def setUp(self):
        self.cancel = threading.Event()
        self.events = []
        self.errors = []
        self.start, self.stop = Mock(), Mock()
        self.controls = Mock()
        self.controls.voice_mic = False
        self.controls.dictating = False
        self.routes = Mock()
        self.routes.prefers_aux.return_value = False
        self.routes.silent_b1 = set()
        self.routes.targets = ("AUX", "{0.0.1.B1")
        self.routes.sessions.side_effect = lambda: (
            {"mine": self.routes.targets[1]} if self.active else {})
        self.active = False
        self.start.Invoke.side_effect = lambda: setattr(self, "active", True)
        self.stop.Invoke.side_effect = lambda: setattr(self, "active", False)
        self.controls.scan.side_effect = lambda: (
            ([], [], [self.stop]) if self.active else ([self.start], [], []))

        def emit(event, message=""):
            self.events.append(event)
            if event == "error":
                self.errors.append(message)
            if event == "ready":
                self.cancel.set()
        self.enterContext(patch("adapters.claude_desktop.emit", emit))
        self.enterContext(patch("adapters.claude_desktop.time.sleep"))
        self.enterContext(patch.object(self.cancel, "wait", lambda _: self.cancel.is_set()))

    def execute(self):
        run(self.cancel, self.controls, self.routes, lambda: None)

    def test_only_confirm_after_capture_and_stop_own_call(self):
        self.execute()
        self.assertIn("ready", self.events)
        self.stop.Invoke.assert_called_once()
        self.routes.close.assert_called_once_with(restore=True)

    def test_minimized_window_is_refreshed_for_start_and_hangup(self):
        minimized = True
        scan = self.controls.scan.side_effect

        def prepare():
            nonlocal minimized
            minimized = False

        def restore():
            nonlocal minimized
            minimized = True

        self.controls.prepare.side_effect = prepare
        self.controls.restore.side_effect = restore
        self.controls.scan.side_effect = lambda: ([], [], []) if minimized else scan()
        self.execute()
        self.assertEqual(self.events.count("ready"), 1)
        self.stop.Invoke.assert_called_once()
        self.assertNotIn("warning", self.events)
        self.assertTrue(minimized)
        self.routes.close.assert_called_once_with(restore=True)

    def test_unavailable_window_never_uses_stale_controls(self):
        self.controls.prepare.side_effect = OSError("window changed")
        self.execute()
        self.controls.scan.assert_not_called()
        self.start.Invoke.assert_not_called()
        self.stop.Invoke.assert_not_called()
        self.routes.apply.assert_not_called()
        self.controls.restore.assert_called_once()

    def test_two_calls_with_same_silent_aux_stream(self):
        def sessions():
            self.routes.silent_aux = {"render"}
            active = {"render": "AUX"}
            if self.active:
                active["mine"] = self.routes.targets[1]
            return active

        self.routes.sessions.side_effect = sessions
        for _ in range(2):
            self.cancel.clear()
            self.execute()
        self.assertEqual(self.events.count("ready"), 2)
        self.assertNotIn("warning", self.events)
        self.assertFalse(self.errors)
        self.assertEqual(self.stop.Invoke.call_count, 2)
        self.routes.close.assert_called_with(restore=True)

    def standby(self):
        self.routes.prefers_aux.return_value = True
        self.routes.silent_b1 = {"retained"}
        self.routes.silent_aux = {"render"}
        original = {"retained": self.routes.targets[1], "render": "AUX"}
        self.routes.sessions.side_effect = lambda: original if not self.stop.Invoke.called else {}
        scan = self.controls.scan.side_effect

        def buttons():
            self.controls.voice_mic = self.active
            return scan()

        self.controls.scan.side_effect = buttons
        return original

    def test_composer_retains_silent_b1_and_aux_then_reuses_b1(self):
        self.standby()
        self.execute()
        self.assertEqual(self.events.count("ready"), 1)
        self.assertGreaterEqual(self.routes.prefers_aux.call_count, 8)
        self.assertFalse(self.errors)
        self.start.Invoke.assert_called_once()
        self.stop.Invoke.assert_called_once()
        self.routes.close.assert_called_once_with(restore=True)

    def test_standby_can_be_replaced_before_voice_starts(self):
        standby = self.standby()
        def sessions():
            if self.active:
                return {"new": self.routes.targets[1]}
            return {} if self.stop.Invoke.called else standby
        self.routes.sessions.side_effect = sessions
        self.execute()
        self.assertIn("ready", self.events)
        self.stop.Invoke.assert_called_once()

    def test_standby_does_not_exempt_capture_after_preferences_change(self):
        standby = self.standby()
        self.routes.sessions.side_effect = lambda: (
            {"other": self.routes.targets[1]} if self.routes.apply.called else standby)
        self.execute()
        self.routes.apply.assert_called_once()
        self.start.Invoke.assert_not_called()
        self.assertIn("B1", self.errors[0])

    def test_standby_requires_empty_meters_and_exclusive_devices(self):
        standby = self.standby()
        for active in (standby, {**standby, "another": self.routes.targets[1]},
                       {**standby, "real": "{0.0.1.Realtek"}, {**standby, "sound": "Realtek"}):
            self.routes.silent_b1 = set() if active is standby else {"retained"}
            self.routes.sessions.side_effect = lambda: active
            self.execute()
        self.routes.silent_b1 = {"retained"}
        self.routes.silent_aux = set()
        self.routes.sessions.side_effect = lambda: standby
        self.execute()
        self.assertEqual(len(self.errors), 5)
        self.routes.apply.assert_not_called()
        self.start.Invoke.assert_not_called()
        self.stop.Invoke.assert_not_called()

    def test_dictation_on_composer_blocks_reuse_of_quiet_b1(self):
        self.standby()
        self.controls.dictating = True
        self.execute()
        self.assertNotIn("ready", self.events)
        self.routes.apply.assert_not_called()
        self.start.Invoke.assert_not_called()
        self.stop.Invoke.assert_not_called()

    def test_standby_requires_continuous_silence_and_verified_aux(self):
        standby = self.standby()
        def sessions():
            self.routes.silent_b1 = {"retained"} if self.routes.sessions.call_count % 3 else set()
            return standby
        self.routes.sessions.side_effect = sessions
        self.execute()
        self.routes.sessions.side_effect = lambda: standby
        self.routes.silent_b1 = {"retained"}
        self.routes.prefers_aux.return_value = False
        self.execute()
        self.assertEqual(len(self.errors), 2)
        self.routes.apply.assert_not_called()
        self.start.Invoke.assert_not_called()

    def test_standby_never_confirms_task_stop_as_voice(self):
        self.standby()
        self.controls.scan.side_effect = lambda: (
            ([], [], [self.stop]) if self.active else ([self.start], [], []))
        with patch("adapters.claude_desktop.time.monotonic", side_effect=[0, 1, 2, 16]):
            self.execute()
        self.start.Invoke.assert_called_once()
        self.assertNotIn("ready", self.events)
        self.stop.Invoke.assert_not_called()
        self.routes.close.assert_called_once_with(restore=False)

    def test_retained_b1_after_hangup_keeps_virtual_devices(self):
        standby = self.standby()
        self.routes.sessions.side_effect = lambda: standby
        self.execute()
        self.assertIn("ready", self.events)
        self.assertIn("warning", self.events)
        self.stop.Invoke.assert_called_once()
        self.routes.close.assert_called_once_with(restore=False)

    def test_silent_aux_does_not_override_microphone_or_other_devices(self):
        self.routes.silent_aux = {"render"}
        self.routes.sessions.side_effect = lambda: {"render": "AUX", "other": "{0.0.1.B1"}
        self.execute()
        self.assertIn("麦克风", self.errors[0])
        self.routes.sessions.side_effect = lambda: {"render": "Realtek"}
        self.execute()
        self.start.Invoke.assert_not_called()
        self.routes.apply.assert_not_called()

    def test_interrupted_silence_does_not_allow_join(self):
        def sessions():
            self.routes.silent_aux = set() if self.routes.sessions.call_count % 3 == 0 else {"render"}
            return {"render": "AUX"}

        self.routes.sessions.side_effect = sessions
        self.execute()
        self.start.Invoke.assert_not_called()
        self.routes.apply.assert_not_called()

    def test_changing_silent_session_is_not_stable(self):
        def sessions():
            key = str(self.routes.sessions.call_count)
            self.routes.silent_aux = {key}
            return {key: "AUX"}

        self.routes.sessions.side_effect = sessions
        self.execute()
        self.start.Invoke.assert_not_called()
        self.routes.apply.assert_not_called()

    def test_hangup_requires_microphone_release_even_with_silent_aux(self):
        self.routes.silent_aux = {"render"}
        self.routes.sessions.side_effect = lambda: (
            {"render": "AUX", "mine": self.routes.targets[1]} if self.start.Invoke.called else {})
        self.execute()
        self.assertIn("warning", self.events)
        self.routes.close.assert_called_once_with(restore=False)

    def test_preexisting_session_is_untouched(self):
        self.active = True
        self.execute()
        self.routes.apply.assert_not_called()
        self.start.Invoke.assert_not_called()
        self.stop.Invoke.assert_not_called()
        self.routes.sessions.assert_called_once()
        self.assertIn("B1", self.errors[0])

    def test_b1_with_idle_aux_and_verified_voice_offers_reattach(self):
        self.active = True
        self.controls.voice_mic = True
        self.routes.prefers_aux.return_value = True
        self.execute()
        self.assertIn("existing", self.events)
        self.assertNotIn("ready", self.events)
        self.routes.prefers_aux.assert_called_once_with("mine")
        attach_existing(self.cancel, self.controls, self.routes, lambda: None)
        self.assertEqual(self.events.count("ready"), 1)
        self.assertFalse(self.errors)
        self.routes.apply.assert_not_called()
        self.start.Invoke.assert_not_called()
        self.stop.Invoke.assert_not_called()

    def test_unverified_output_or_unrelated_task_stop_cannot_attach(self):
        self.active = True
        for voice, aux, expected in ((False, True, "无法确认语音通话"), (True, False, "无法确认 AUX")):
            self.controls.voice_mic = voice
            self.routes.prefers_aux.return_value = aux
            self.execute()
            self.assertIn(expected, self.errors[-1])
            attach_existing(self.cancel, self.controls, self.routes, lambda: None)
            self.assertNotIn("existing", self.events)
            self.assertNotIn("ready", self.events)
        self.stop.Invoke.assert_not_called()

    def test_other_playback_overrides_approved_aux_preference(self):
        self.active = True
        self.controls.voice_mic = True
        self.routes.prefers_aux.return_value = True
        self.routes.sessions.side_effect = lambda: {"mic": self.routes.targets[1], "output": "Realtek"}
        self.execute()
        self.assertIn("其他设备", self.errors[-1])
        self.assertNotIn("existing", self.events)
        self.routes.prefers_aux.assert_not_called()
        self.stop.Invoke.assert_not_called()

    def test_idle_aux_can_begin_playback_during_attach(self):
        self.active = True
        self.controls.voice_mic = True
        self.routes.prefers_aux.return_value = True
        mic = {"mine": self.routes.targets[1]}
        self.routes.sessions.side_effect = [mic, {**mic, "speaker": "AUX"}]
        attach_existing(self.cancel, self.controls, self.routes, lambda: None)
        self.assertIn("ready", self.events)
        self.stop.Invoke.assert_not_called()

    def test_changed_aux_preference_stops_attached_capture(self):
        self.active = True
        self.controls.voice_mic = True
        self.routes.prefers_aux.side_effect = [True, True, False]
        with patch("adapters.claude_desktop.emit", lambda event, *_: self.events.append(event)):
            attach_existing(self.cancel, self.controls, self.routes, lambda: None)
        self.assertEqual(self.events, ["ready", "error"])
        self.stop.Invoke.assert_not_called()

    def test_exclusive_existing_call_requires_explicit_attach(self):
        self.active = True
        self.routes.sessions.side_effect = lambda: {"mic": self.routes.targets[1], "speaker": "AUX"}
        self.execute()
        self.assertIn("existing", self.events)
        self.assertNotIn("ready", self.events)
        check = Mock()
        attach_existing(self.cancel, self.controls, self.routes, check)
        check.assert_called_once()
        self.assertIn("ready", self.events)
        self.routes.apply.assert_not_called()
        self.start.Invoke.assert_not_called()
        self.stop.Invoke.assert_not_called()
        self.routes.close.assert_called_with(restore=False)

    def test_attach_rejects_missing_paths_and_changed_capture(self):
        self.active = True
        original = {"mic": self.routes.targets[1], "speaker": "AUX"}
        for changed in ({"mic": self.routes.targets[1]}, {"speaker": "AUX"},
                        {"other": self.routes.targets[1], "speaker": "AUX"},
                        {**original, "extra": "headphones"}):
            self.routes.sessions.side_effect = [original, changed]
            attach_existing(self.cancel, self.controls, self.routes, lambda: None)
            self.assertEqual(self.events[-1], "error")
            self.assertNotIn("ready", self.events)
        self.routes.apply.assert_not_called()
        self.stop.Invoke.assert_not_called()

    def test_attached_call_stops_forwarding_on_replacement(self):
        self.active = True
        original = {"mic": self.routes.targets[1], "speaker": "AUX"}
        self.routes.sessions.side_effect = [original, original, {"new": self.routes.targets[1]}]
        with patch("adapters.claude_desktop.emit", lambda event, *_: self.events.append(event)):
            attach_existing(self.cancel, self.controls, self.routes, lambda: None)
        self.assertEqual(self.events, ["ready", "error"])
        self.stop.Invoke.assert_not_called()
        self.routes.close.assert_called_with(restore=False)

    def test_recent_stop_then_idle_retries_same_invitation(self):
        old_stop = Mock()
        scan = self.controls.scan.side_effect

        def delayed_ui():
            # A single idle frame between two busy frames is not enough.
            if self.controls.scan.call_count in (1, 2, 4):
                return [], [], [old_stop]
            return scan()

        self.controls.scan.side_effect = delayed_ui
        self.execute()
        old_stop.Invoke.assert_not_called()
        self.start.Invoke.assert_called_once()
        self.stop.Invoke.assert_called_once()
        self.assertEqual(self.events.count("ready"), 1)
        self.assertFalse(self.errors)

    def test_manual_hangup_can_leave_the_same_conversation_and_silent_aux(self):
        def leave_on_ready(event, message=""):
            self.events.append(event)
            if event == "ready":
                self.active = False

        def sessions():
            self.routes.silent_aux = {"render"}
            state = {"render": "AUX"}
            if self.active:
                state["mine"] = self.routes.targets[1]
            return state

        self.routes.sessions.side_effect = sessions
        with patch("adapters.claude_desktop.emit", leave_on_ready):
            self.execute()
        self.assertEqual(self.events.count("ready"), 1)
        self.assertNotIn("error", self.events)
        self.assertNotIn("warning", self.events)
        self.stop.Invoke.assert_not_called()
        self.routes.close.assert_called_once_with(restore=True)
        self.execute()
        self.assertEqual(self.events.count("ready"), 2)
        self.stop.Invoke.assert_called_once()

    def test_release_does_not_click_lingering_task_stop(self):
        task = Mock()
        scan = self.controls.scan.side_effect
        self.controls.scan.side_effect = lambda: (
            ([self.start], [], [task]) if self.stop.Invoke.called else scan())
        self.execute()
        self.stop.Invoke.assert_called_once()
        task.Invoke.assert_not_called()
        self.routes.close.assert_called_once_with(restore=True)

    def test_replacement_capture_after_manual_hangup_is_left_alone(self):
        def replace_on_ready(event, message=""):
            if event == "ready":
                self.routes.sessions.side_effect = lambda: {"another": self.routes.targets[1]}
        with patch("adapters.claude_desktop.emit", replace_on_ready):
            self.execute()
        self.stop.Invoke.assert_not_called()
        self.routes.close.assert_called_once_with(restore=False)

    def test_task_without_microphone_is_never_stopped(self):
        self.controls.scan.side_effect = lambda: ([], [], [self.stop])
        self.execute()
        self.assertIn("麦克风已空闲", self.errors[0])
        self.routes.apply.assert_not_called()
        self.stop.Invoke.assert_not_called()
        self.start.Invoke.assert_not_called()

    def test_cancel_while_waiting_for_start_button(self):
        def busy():
            self.cancel.set()
            return [], [self.stop], []
        self.controls.scan.side_effect = busy
        self.execute()
        self.routes.sessions.assert_not_called()
        self.routes.apply.assert_not_called()
        self.stop.Invoke.assert_not_called()
        self.assertFalse(self.errors)

    def test_mic_release_lags_behind_voice_button(self):
        sessions = self.routes.sessions.side_effect
        self.routes.sessions.side_effect = lambda: (
            {"previous": "{0.0.1.B1"} if self.routes.sessions.call_count < 4 else sessions())
        self.execute()
        self.assertFalse(self.errors)
        self.assertIn("ready", self.events)
        self.start.Invoke.assert_called_once()
        self.stop.Invoke.assert_called_once()

    def test_last_capture_retry_allows_silent_aux_to_settle(self):
        def sessions():
            self.routes.silent_aux = {"render"}
            active = {"render": "AUX"}
            if self.routes.sessions.call_count <= 10 or self.active:
                active["capture"] = self.routes.targets[1]
            return active

        self.routes.sessions.side_effect = sessions
        self.execute()
        self.assertFalse(self.errors)
        self.assertIn("ready", self.events)
        self.stop.Invoke.assert_called_once()

    def test_busy_again_before_routing_leaves_device_preferences_alone(self):
        self.controls.scan.side_effect = [([self.start], [], []), ([], [], [self.stop])]
        self.execute()
        self.routes.apply.assert_not_called()
        self.start.Invoke.assert_not_called()
        self.stop.Invoke.assert_not_called()

    def test_mic_appears_after_route_change_aborts(self):
        self.routes.sessions.side_effect = [{}, {"other": "{0.0.1.B1"}]
        self.execute()
        self.assertIn("麦克风", self.errors[0])
        self.start.Invoke.assert_not_called()
        self.stop.Invoke.assert_not_called()

    def test_finish_reply_after_hangup_without_clicking_stop_again(self):
        remaining = 22
        scan = self.controls.scan.side_effect

        def finishing():
            nonlocal remaining
            if self.stop.Invoke.called and remaining:
                remaining -= 1
                return [], [], [self.stop]
            return scan()

        self.controls.scan.side_effect = finishing
        self.execute()
        self.stop.Invoke.assert_called_once()
        self.assertNotIn("warning", self.events)
        self.routes.close.assert_called_once_with(restore=True)

    def test_transient_playback_clears_before_dialing(self):
        self.routes.sessions.side_effect = [
            PlaybackBusy("AUX"), {"preview": "AUX"}, {}, {},
            {"mine": "{0.0.1.B1"}, {"mine": "{0.0.1.B1"}, {}, {},
        ]
        self.execute()
        self.assertIn("ready", self.events)
        self.assertFalse(self.errors)
        self.stop.Invoke.assert_called_once()

    def test_persistent_aux_playback_reports_source(self):
        self.routes.sessions.side_effect = PlaybackBusy("player.exe 正在向 AUX 播放音频")
        self.execute()
        self.assertIn("player.exe", self.errors[0])
        self.routes.apply.assert_not_called()
        self.start.Invoke.assert_not_called()

    def test_claude_preview_after_route_change_aborts(self):
        self.routes.sessions.side_effect = [{}, {"preview": "AUX"}]
        self.execute()
        self.assertIn("Claude 正在播放", self.errors[0])
        self.start.Invoke.assert_not_called()
        self.routes.close.assert_called_once_with(restore=True)

    def test_cancel_during_audio_wait(self):
        self.routes.sessions.side_effect = PlaybackBusy("AUX")
        with patch.object(self.cancel, "wait", side_effect=lambda _: self.cancel.set()):
            self.execute()
        self.assertFalse(self.errors)
        self.routes.apply.assert_not_called()
        self.routes.sessions.assert_called_once()

    def test_audio_enumeration_failure_does_not_claim_conflict(self):
        self.routes.sessions.side_effect = OSError("driver details")
        self.execute()
        self.assertIn("Windows 无法核对", self.errors[0])
        self.assertNotIn("driver details", self.errors[0])
        self.routes.apply.assert_not_called()

    def test_no_invocation_on_policy_failure(self):
        self.routes.apply.side_effect = OSError()
        self.execute()
        self.start.Invoke.assert_not_called()
        self.routes.close.assert_called_once_with(restore=True)

    def test_cancel_during_prep(self):
        self.routes.apply.side_effect = self.cancel.set
        self.execute()
        self.start.Invoke.assert_not_called()
        self.routes.close.assert_called_once_with(restore=True)

    def test_wrong_microphone_aborts(self):
        self.routes.sessions.side_effect = lambda: ({"mine": "{0.0.1.Realtek"} if self.active else {})
        self.execute()
        self.assertNotIn("ready", self.events)
        self.stop.Invoke.assert_called_once()
        self.routes.close.assert_called_once_with(restore=True)

    def test_ambiguous_stop_keeps_virtual_inputs(self):
        self.controls.scan.side_effect = lambda: (
            ([], [], [self.stop, self.stop]) if self.active else ([self.start], [], []))
        self.routes.sessions.side_effect = lambda: ({"mine": "{0.0.1.Realtek"} if self.active else {})
        self.execute()
        self.assertIn("warning", self.events)
        self.stop.Invoke.assert_not_called()
        self.routes.close.assert_called_once_with(restore=False)


class DesktopSocketTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.client = TestClient(TestServer(create_app(root)))
        self.enterContext(patch("server.desktop_call.launch", launch))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.origin = str(self.client.make_url("/")).rstrip("/")
        state = await (await self.client.get("/api/state", headers={"X-AgentMeet": "local"})).json()
        self.url = "/claude-desktop?room=" + state["room"]

    async def test_origin_room_and_single_owner(self):
        for url, origin in [(self.url, "https://invalid.example"), (self.url+"x", self.origin)]:
            with self.assertRaises(WSServerHandshakeError):
                await self.client.ws_connect(url, origin=origin)
        ws = await self.client.ws_connect(self.url, origin=self.origin)
        await ws.send_json({"type": "join"})
        self.assertEqual((await ws.receive_json(timeout=5))["type"], "progress")
        with self.assertRaises(WSServerHandshakeError):
            await self.client.ws_connect(self.url, origin=self.origin)
        self.assertEqual((await ws.receive_json(timeout=5))["type"], "ready")
        await ws.send_str("stop")
        self.assertEqual((await ws.receive_json(timeout=5))["type"], "closed")
        await ws.close()

    async def test_reinvite_before_old_browser_acknowledges_close(self):
        async def invite():
            ws = await self.client.ws_connect(self.url, origin=self.origin)
            await ws.send_json({"type": "join"})
            self.assertEqual((await ws.receive_json(timeout=5))["type"], "progress")
            self.assertEqual((await ws.receive_json(timeout=5))["type"], "ready")
            return ws

        first = await invite()
        await first.send_str("stop")
        self.assertEqual((await first.receive_json(timeout=5))["type"], "closed")
        second = await invite()
        await first.close()
        with self.assertRaises(WSServerHandshakeError):
            await self.client.ws_connect(self.url, origin=self.origin)
        await second.send_str("stop")
        third = await invite()
        await second.close()
        await third.send_str("stop")
        self.assertEqual((await third.receive_json(timeout=5))["type"], "closed")
        await third.close()
