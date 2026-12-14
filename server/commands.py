"""Local host commands and temporary confirmation. Return intents, never transcripts."""
import asyncio
import re
import unicodedata

from aiohttp import web, WSMsgType

from adapters.base import Unavailable


ALIASES = {
    "claude": ("claude", "cloud", "克劳德", "克勞德", "克洛德", "克劳得"),
    "codex": ("codex", "codeex", "kodex", "科德克斯", "柯德克斯", "考德克斯"),
    "gemini": ("gemini", "杰米尼", "杰米妮", "杰米尼尔", "杰米奈", "双子座"),
    "muse": ("muse", "缪斯", "繆斯", "穆斯", "谬斯"),
}
TARGETS = {alias: name for name, aliases in ALIASES.items() for alias in aliases}
for number, chinese in enumerate("一二三四五六七八九", 1):
    word = "one two three four five six seven eight nine".split()[number - 1]
    for prefix in ("number", "seat"):
        TARGETS[prefix + word] = TARGETS[prefix + str(number)] = number
    for digit in (str(number), chinese):
        TARGETS[digit+"号"] = number
        TARGETS[digit+"號"] = number


# The local recognizer can spell mixed English/Chinese addresses phonetically.
# These variants only prioritize a reply, never mute, dismiss or confirm a seat.
FLOOR_NAMES = {**TARGETS, "cude": "claude", "clawd": "claude", "gmini": "gemini",
               "cololdx": "codex", "codexx": "codex"}


def floor_target(text):
    """Only a direct address may prioritize a turn. Never run a command here."""
    value = re.sub(r"[\s，。！？、,.!？?：:]+", "", unicodedata.normalize("NFKC", text).casefold())
    for alias, target in FLOOR_NAMES.items():
        if re.fullmatch(r"(?:请|请问|点名|下一位请|(?:please)?focuson|please)?" + re.escape(alias)
                        + r"(?:你怎么看|你觉得呢|你来说|你来回答|说说你的看法|请回答|请发言|先说|你先说|轮到你了|whatdoyouthink|yourturn|yougofirst|gofirst|pleasespeak)?", value):
            return target
    return None


def parse_command(text):
    value = re.sub(r"[\s，。！？、,.!？?]+", "", unicodedata.normalize("NFKC", text).casefold())
    if value in {"cancel", "cancelremoval", "取消", "算了", "取消退出"}:
        return {"type": "cancel"}
    if value in {"confirmremoval", "confirmexit", "确认退出", "確認退出"}:
        return {"type": "confirm"}
    if value in {"pausediscussion", "pausethediscussion", "pleasepausediscussion", "暂停讨论", "暂停一下讨论", "大家先暂停一下", "大家暂停一下", "大家先暂停讨论", "大家暂停讨论"}:
        return {"type": "pause"}
    target = floor_target(text)
    if target is not None:
        return {"type": "focus", "target": target}
    for word, target in TARGETS.items():
        if value in ("remove"+word, "pleaseremove"+word, word+"leavethemeeting",
                     word+"pleaseleavethemeeting", word+"pleaseleaveameeting", word+"youcanleavethemeeting",
                     word+"请退出会议", word+"退出会议", word+"退出", word+"请退出",
                     word+"可以退出了", word+"你可以退出了", word+"你可以退会了",
                     word+"你可以退出会议了", word+"可以退出会议了",
                     "请"+word+"退出", "请"+word+"退出会议", "移出"+word):
            return {"type": "leave", "target": target}
        for op, label in (("mute", "静音"), ("unmute", "解除静音")):
            if value in (op+word, "please"+op+word, word+"please"+op, label+word, word+label, "请"+label+word, word+"先"+label,
                         word+"请"+label, word+"你先"+label):
                return {"type": op, "target": target}
    return {"type": "unknown"}


def open_mic_intent(text):
    """An ordinary address gives priority. Only explicit commands change routing."""
    intent = parse_command(text)
    if intent["type"] == "focus" and "点名" not in text and not re.match(r"\s*(?:please\s*)?focus\s*on", text, re.I):
        intent["type"] = "address"
    if intent["type"] in {"confirm", "cancel"}:
        return {"type": "unknown"}
    return intent


async def listen(request, speech):
    ws = web.WebSocketResponse(max_msg_size=2048)
    await ws.prepare(request)
    try:
        detector = await asyncio.to_thread(speech.open)
        await ws.send_json({"type": "ready"})
        async with asyncio.timeout(22):
            # 32 ms PCM16 frames, bounded even if a client sends faster than realtime.
            for _ in range(700):
                message = await ws.receive()
                if message.type != WSMsgType.BINARY or len(message.data) != 1024:
                    break
                _, samples = detector.feed(message.data)
                if samples is None:
                    continue
                result = await asyncio.to_thread(speech.transcribe, samples)
                await ws.send_json(parse_command(result))
                detector.reset()
    except TimeoutError:
        pass
    except Unavailable as exc:
        await ws.send_json({"type": "error", "message": str(exc)})
    except ConnectionError:
        pass
    except Exception:
        if not ws.closed:
            await ws.send_json({"type": "error", "message": "本机语音识别不可用，请使用席位按钮。"})
    finally:
        await ws.close()
    return ws
