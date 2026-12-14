"""Fetch the pinned offline speech models. Never execute archive contents."""
from hashlib import file_digest
from pathlib import Path
import shutil
import tarfile
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1] / ".models"
ASR = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17"
VAD = "silero_vad.onnx"
BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"


ASR_FILES = {
    "model.int8.onnx": "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
    "tokens.txt": "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
}


def matches(path, expected):
    if not path.is_file():
        return False
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest() == expected


def fetch(name, expected, folder=ROOT):
    path = folder / name
    candidate = path if path.exists() else path.with_suffix(".part")
    if candidate != path:
        print("Downloading", name, flush=True)
        with urllib.request.urlopen(BASE + name, timeout=90) as response, candidate.open("wb") as f:
            shutil.copyfileobj(response, f)
    if not matches(candidate, expected):
        raise ValueError(f"SHA256 mismatch: {candidate}")
    if path != candidate:
        candidate.replace(path)
    return path


def install_asr():
    dest = ROOT / ASR
    if (dest / "LICENSE").is_file() and all(matches(dest / name, digest) for name, digest in ASR_FILES.items()):
        return
    with tempfile.TemporaryDirectory(dir=ROOT) as work:
        staging = Path(work)
        archive = fetch(ASR + ".tar.bz2", "7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e", staging)
        keep = {*ASR_FILES, "LICENSE", "README.md"}
        with tarfile.open(archive) as tar:
            for member in tar:
                if member.isfile() and Path(member.name).parent == Path(ASR) and Path(member.name).name in keep:
                    tar.extract(member, staging, filter="data")
        for name, digest in ASR_FILES.items():
            if not matches(staging / ASR / name, digest):
                raise ValueError(f"Model verification failed: {name}")
        dest.mkdir(exist_ok=True)
        for name in keep:
            (staging / ASR / name).replace(dest / name)


if __name__ == "__main__":
    ROOT.mkdir(exist_ok=True)
    fetch(VAD, "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6")
    install_asr()
    print("Offline voice models ready")
