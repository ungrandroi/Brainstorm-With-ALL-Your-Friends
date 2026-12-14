"""Windows smoke test for Antigravity CLI 1.5.30. Sends only a fixed synthetic phrase."""
import argparse
import asyncio
import io
from pathlib import Path
import threading
import time
import wave

from adapters.gemini_live import FRAME, RATE, GeminiLive, LiveError, Playback
from conference.speech import Speech

PROMPT = "你好，这是一条语音测试。请只回答，听得见。"


def decode_reply(data):
    playback = Playback()
    try:
        pcm = b"".join(playback.feed(data))
    except LiveError as exc:
        raise ValueError(str(exc)) from exc
    if playback.pending or len(pcm) < RATE // 5 or not any(pcm):
        raise ValueError("未收到完整的语音回答")
    return pcm


def synthetic_input():
    import numpy as np
    raw = asyncio.run(Speech().synthesize("gemini", PROMPT))
    with wave.open(io.BytesIO(raw)) as f:
        if (f.getnchannels(), f.getsampwidth()) != (1, 2):
            raise ValueError("语音合成需要单声道 PCM16")
        samples = np.frombuffer(f.readframes(f.getnframes()), dtype="<i2")
        return np.interp(np.arange(0, len(samples), f.getframerate() / 16000),
                         np.arange(len(samples)), samples).astype("<i2").tobytes()


def save_reply(pcm, path):
    with wave.open(str(path), "wb") as out:
        out.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        out.writeframes(pcm)


def run(folder):
    line = GeminiLive()
    source = synthetic_input()
    reply = bytearray()
    last_audio = 0.0

    def send():
        if line.stop.wait(.6):
            return
        for pos in range(0, len(source), FRAME):
            if line.stop.is_set():
                return
            line.submit(source[pos:pos + FRAME].ljust(FRAME, b"\0"))
            if line.stop.wait(.02):
                return
        deadline = time.monotonic() + 14
        while not line.stop.wait(.1):
            if time.monotonic() > deadline or (last_audio and time.monotonic() - last_audio > 2):
                line.stop.set()

    def emit(kind, data):
        nonlocal last_audio
        if kind == "ready":
            print("Live 正在收听，开始发送合成测试句。", flush=True)
            threading.Thread(target=send, daemon=True).start()
        elif kind == "progress":
            print(data, flush=True)
        elif kind == "audio":
            last_audio = time.monotonic()
            reply.extend(data)

    try:
        line.run(emit, folder)
    finally:
        line.stop.set()
    if len(reply) < RATE // 5 or not any(reply):
        raise ValueError("未收到有效的语音回答")
    return reply


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, required=True)
    parser.add_argument("--call", action="store_true", required=True,
                        help="向 Google 发送合成测试句，可能使用账号额度。")
    args = parser.parse_args()
    try:
        audio = run(args.workspace.absolute())
        dest = Path(__file__).resolve().parents[1] / ".agentmeet"
        dest.mkdir(exist_ok=True)
        output = dest / ("Gemini-Live-%d.wav" % time.time_ns())
        save_reply(audio, output)
        print(f"收到 {len(audio)/(RATE*2):.2f} 秒音频，请试听核对内容。{output}")
    except (ValueError, OSError, LiveError) as exc:
        raise SystemExit(f"Gemini Live 测试失败。{exc}") from None
