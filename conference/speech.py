"""Local PCM16 -> Silero VAD -> SenseVoice. Synthesize with installed Windows voices."""
import re
import threading

from adapters.base import Unavailable
from scripts.install_voice import ASR, ROOT, VAD


class Speech:
    def __init__(self):
        self.lock = threading.Lock()
        self.recognizer = None

    def open(self):
        import sherpa_onnx as sherpa
        if not all(path.is_file() for path in (
                ROOT / ASR / "model.int8.onnx", ROOT / ASR / "tokens.txt", ROOT / VAD)):
            raise Unavailable("缺少语音模型，请先运行 python -m scripts.install_voice。")
        with self.lock:
            if self.recognizer is None:
                self.recognizer = sherpa.OfflineRecognizer.from_sense_voice(
                    model=str(ROOT / ASR / "model.int8.onnx"),
                    tokens=str(ROOT / ASR / "tokens.txt"), language="auto",
                    use_itn=True, num_threads=3)
        config = sherpa.VadModelConfig()
        config.sample_rate = 16000
        model = config.silero_vad
        model.model = str(ROOT / VAD)
        model.min_speech_duration = 0.16
        model.min_silence_duration = 0.65
        model.max_speech_duration = 25
        return Detector(sherpa.VoiceActivityDetector(config, buffer_size_in_seconds=32))

    def transcribe(self, samples):
        with self.lock:
            stream = self.recognizer.create_stream()
            stream.accept_waveform(16000, samples)
            self.recognizer.decode_stream(stream)
            return stream.result.text.strip()

    async def synthesize(self, provider, text):
        from winrt.windows.media.speechsynthesis import SpeechSynthesizer
        from winrt.windows.storage.streams import DataReader
        lang = "zh" if provider != "briefing-en" and re.search(r"[\u3400-\u9fff]", text) else "en"
        voices = [v for v in SpeechSynthesizer.all_voices if v.language.startswith(lang)]
        if not voices:
            raise Unavailable("请在 Windows 语音设置中安装对应语言的语音包。")
        preferred = "Yaoyao" if provider == "gemini" else "Huihui"
        with SpeechSynthesizer() as synth:
            synth.voice = next((v for v in voices if preferred in v.display_name), voices[0])
            if provider in ("briefing", "briefing-en"):
                synth.options.speaking_rate = 1.4
            with await synth.synthesize_text_to_stream_async(text) as stream:
                with DataReader(stream) as reader:
                    size = await reader.load_async(stream.size)
                    audio = bytearray(size)
                    reader.read_bytes(audio)
                    return bytes(audio)


class Detector:
    def __init__(self, vad):
        self.vad = vad
        self.active = False

    def reset(self):
        self.vad.reset()
        self.active = False

    def feed(self, frame):
        import numpy as np
        self.vad.accept_waveform(np.frombuffer(frame, dtype="<i2").astype("float32") / 32768)
        active = self.vad.is_speech_detected()
        started = active and not self.active
        self.active = active
        samples = None
        if not self.vad.empty():
            samples = self.vad.front.samples
            self.vad.pop()
        return started, samples
