"""A single Google-owned Antigravity voice session and its two loopback sockets."""
import json
import os
from pathlib import Path
from queue import Empty, Full, Queue
import re
import select
import socket
import struct
import subprocess
import threading
import time

from scripts.check_provider_accounts import cli_environment, gemini, gemini_executable

HELLO = b"JETSKI-AUDIO/1 speaker rate=24000\n"
ACK = b"\nJETSKI-AUDIO/1 OK\n"
RATE = 24000
FRAME = 640  # 20 ms of 16 kHz mono PCM16
CONFIG = Path(__file__).resolve().parents[1] / ".agentmeet/google-cli/workspace.txt"
# Only this invocation is restricted. Never change the user's global CLI settings.
SETTINGS = json.dumps({"toolPermission": "strict", "allowNonWorkspaceAccess": False,
                       "permissions": {"deny": [action + "(*)" for action in (
                           "command", "unsandboxed", "mcp", "read_file", "write_file",
                           "read_url", "execute_url", "download_url")]}}, separators=(",", ":"))


class LiveError(Exception):
    """Only static messages from this exception may be shown to the user."""


class LiveDisconnected(LiveError):
    """The established Live transport ended without an AgentMeet hangup."""


def workspace():
    value = os.environ.get("AGENTMEET_GEMINI_WORKSPACE")
    if not value and CONFIG.is_file():
        value = CONFIG.read_text(encoding="utf-8-sig").strip()
    if not value or not Path(value).is_absolute():
        raise LiveError("请在账号设置中查看 Gemini Live 的首次配置方法。")
    return Path(value)


class Playback:
    """Decode the local CLI 1.5.30 playback stream, independent of TCP boundaries."""
    def __init__(self):
        self.pending = bytearray()

    def feed(self, data):
        self.pending.extend(data)
        while len(self.pending) >= 5:
            kind, length = struct.unpack_from("<cI", self.pending)
            if kind != b"A" or length % 2 or length > RATE * 4:
                raise LiveError("Gemini 播放帧格式已变化，已断开语音。")
            if len(self.pending) < length + 5:
                break
            if length:
                yield bytes(self.pending[5:5 + length])
            del self.pending[:5 + length]


def watch_terminal(process, ready, listening, stopped):
    # No prompts, transcripts or account identifiers leave this thread.
    tail = ""
    try:
        while True:
            chunk = process.read(32768)
            if not chunk:
                break
            if "\x1b[6n" in chunk:
                process.write("\x1b[1;1R")
            tail = (tail + re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", chunk))[-8192:]
            if "Plan mode:" in tail and "for shortcuts" in tail:
                ready.set()
            if "listening" in tail and "hang up" in tail:
                listening.set()
            if "Stopped voice chat" in tail or "Couldn't open the speaker" in tail:
                break
    except (EOFError, OSError):
        pass
    finally:
        stopped.set()


class GeminiLive:
    def __init__(self):
        self.stop = threading.Event()
        self.input = Queue(maxsize=6)
        self.ready = False

    def submit(self, packet):
        # The browser may still send audio while the CLI is winding down.
        # Do not queue it or obscure the worker's original disconnect reason.
        if not self.ready or self.stop.is_set():
            return
        if len(packet) != FRAME:
            raise LiveError(f"Gemini 音频格式错误。每帧应为 {FRAME} 字节，收到 {len(packet)} 字节。请刷新会议页面。")
        try:
            self.input.put_nowait(packet)
        except Full:
            # Drop stale audio instead of replaying a backlog after a stall.
            self.flush()
            self.input.put_nowait(packet)

    def flush(self):
        while True:
            try:
                self.input.get_nowait()
            except Empty:
                return

    def run(self, emit, folder=None):
        from winpty import PtyProcess
        folder = folder or workspace()
        if not folder.is_dir() or folder.is_junction() or folder.is_symlink() or any(folder.iterdir()):
            raise LiveError("Gemini 专用空目录不可用，请查看账号设置。")
        exe = gemini_executable()
        if not exe:
            raise LiveError("未找到 Antigravity CLI 1.5.30，请查看账号设置。")
        emit("progress", "正在核对 Google 登录…")
        env = cli_environment()
        env.pop("CODEX_HOME", None)
        version = subprocess.run([exe, "--version"], cwd=folder, env=env, timeout=10,
                                 capture_output=True)
        if version.returncode or version.stdout.strip() != b"1.5.30":
            raise LiveError("Gemini 直连仅验证过 Antigravity CLI 1.5.30，请改用手动接入。")
        if self.stop.is_set():
            return
        check = gemini()
        if check.state != "local":
            raise LiveError("请先登录 Google Antigravity，详见账号设置。" if check.state == "required"
                            else "无法确认 Google 登录，请检查 Antigravity CLI。")
        if self.stop.is_set():
            return
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen(2)
            env.update(ANTIGRAVITY_MIC="127.0.0.1:%d" % listener.getsockname()[1], TERM="xterm-256color")
            proc = PtyProcess.spawn([exe, "--mode", "plan", "--settings", SETTINGS],
                                    cwd=str(folder), env=env, dimensions=(32, 116))
            prompt, listening, stopped = threading.Event(), threading.Event(), threading.Event()
            started = False
            try:
                threading.Thread(target=watch_terminal, args=(proc, prompt, listening, stopped),
                                 daemon=True).start()
                emit("progress", "正在启动 Gemini Live…")
                end = time.monotonic() + 20
                while not prompt.wait(.1):
                    if self.stop.is_set():
                        return
                    if stopped.is_set() or time.monotonic() > end:
                        raise LiveError("Gemini 未就绪，请在官方 CLI 检查首次设置和专用目录授权。")
                # The prompt renders before the CLI registers its voice shortcuts.
                if self.stop.wait(4):
                    return
                proc.write("\x1b[17~")  # F6
                started = True
                with self._accept(listener, stopped) as mic, self._accept(listener, stopped) as speaker:
                    listener.close()
                    self._check_peers(proc.pid, mic, speaker)
                    try:
                        self._bridge(mic, speaker, listening, stopped, emit)
                    except OSError as exc:
                        if self.ready and not self.stop.is_set():
                            raise LiveDisconnected("Gemini Live 的本地音频通道已中断。") from exc
                        raise
            finally:
                self.ready = False
                self.flush()
                try:
                    if started and proc.isalive() and not stopped.is_set():
                        proc.write("\x1b[18~")  # F7
                        stopped.wait(1)
                finally:
                    if proc.isalive():
                        proc.terminate(force=True)

    def _accept(self, listener, stopped):
        deadline = time.monotonic() + 12
        listener.settimeout(.1)
        while not self.stop.is_set() and not stopped.is_set() and time.monotonic() < deadline:
            try:
                return listener.accept()[0]
            except TimeoutError:
                continue
        raise LiveError("Gemini Live 未打开本地音频通道，请稍后重新邀请或手动接入。")

    @staticmethod
    def _check_peers(pid, mic, speaker):
        # Only the CLI we launched may receive a meeting mix on these sockets.
        import psutil
        expected = {(s.getpeername(), s.getsockname()) for s in (mic, speaker)}
        connections = psutil.Process(pid).net_connections(kind="tcp4")
        if not expected.issubset({(tuple(c.laddr), tuple(c.raddr)) for c in connections}):
            raise LiveError("无法核实 Gemini 音频通道的来源，已停止接入。")

    def _bridge(self, mic, speaker, listening, stopped, emit):
        speaker.settimeout(4)
        with speaker.makefile("rb") as handshake:
            if handshake.readline(len(HELLO)) != HELLO:
                raise LiveError("Gemini 播放通道握手失败。")
        speaker.sendall(ACK)
        mic.settimeout(1)
        playback = Playback()
        tick = time.monotonic()
        deadline = tick + 15
        while not self.stop.is_set() and not stopped.is_set():
            now = time.monotonic()
            if not self.ready:
                if listening.is_set():
                    self.ready = True
                    emit("ready", None)
                elif now > deadline:
                    raise LiveError("Gemini Live 未进入收听状态，请检查网络、语音权限或额度。")
            if now >= tick:
                try:
                    frame = self.input.get_nowait()
                except Empty:
                    frame = bytes(FRAME)
                mic.sendall(frame)
                tick = max(tick + .02, now)
            if select.select([speaker], [], [], max(0, tick - time.monotonic()))[0]:
                data = speaker.recv(65536)
                if not data:
                    if self.stop.is_set():
                        return
                    if self.ready:
                        raise LiveDisconnected("Gemini Live 已关闭语音回传通道。")
                    raise LiveError("Gemini Live 接通前已关闭语音回传通道，请重新邀请。")
                for pcm in playback.feed(data):
                    if self.ready:
                        emit("audio", pcm)
        if not self.stop.is_set():
            if self.ready:
                raise LiveDisconnected("Gemini Live 通话已结束。")
            raise LiveError("Gemini Live 未能接通，请检查网络和账号状态。")
