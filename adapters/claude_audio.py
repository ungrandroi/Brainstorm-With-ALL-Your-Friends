"""Audio isolation checks shared by the desktop worker and Windows routes."""


class AudioBusy(Exception):
    """Safe to display. Never take over an existing call."""


class PlaybackBusy(AudioBusy):
    """A short sound may finish before the invitation starts."""


class IdleCheck:
    """Claude can keep a silent AUX render stream open between voice calls."""

    def __init__(self):
        self.reset()

    def reset(self):
        self.key = None
        self.samples = 0

    def ready(self, routes, active):
        if len(active) == 1:
            key, device = next(iter(active.items()))
            if device == routes.targets[0] and routes.silent_aux == {key}:
                self.samples = self.samples + 1 if key == self.key else 1
                self.key = key
                return self.samples >= 4
        self.reset()
        return not active


def retained_b1(routes, active, controls, buttons):
    """Identify an idle virtual capture only on the ordinary composer screen."""
    start, end, generic = buttons
    if len(start) != 1 or end or generic or controls.voice_mic is not False or controls.dictating:
        return None
    aux, b1 = routes.targets
    keys = [key for key, device in active.items() if device == b1]
    if len(keys) != 1 or routes.silent_b1 != {keys[0]}:
        return None
    other = {k: d for k, d in active.items() if k != keys[0]}
    if other and (len(other) != 1 or aux not in other.values() or routes.silent_aux != set(other)):
        return None
    return keys[0] if routes.prefers_aux(keys[0]) is True else None


def check_idle(routes, cancel, controls, *, retries=0, on_wait=None, retained=None):
    """Return the confirmed standby B1 ID, or None for no capture or cancellation."""
    check = IdleCheck()
    previous = None
    quiet = 0
    for attempt in range(retries + 4):
        if cancel.is_set():
            return None
        try:
            active = routes.sessions()
            if any(device.startswith("{0.0.1.") for device in active.values()):
                check.reset()
                # After preferences change, never accept a newly opened capture.
                key = retained_b1(routes, active, controls, controls.scan()) if retries or retained else None
                if not key or (not retries and key != retained):
                    if routes.targets[1] in active.values():
                        raise AudioBusy("Claude 的 B1 麦克风仍在使用，无法确认线路空闲。请检查语音模式或听写是否已结束。")
                    raise AudioBusy("Claude 仍在使用其他麦克风。请先在 Claude 停止听写或通话，再邀请。")
                snapshot = frozenset(active.items())
                quiet = quiet + 1 if snapshot == previous else 1
                previous = snapshot
                if quiet >= 4:
                    return key
            else:
                previous = None
                quiet = 0
                if check.ready(routes, active):
                    return None
                if not check.samples:
                    raise PlaybackBusy("Claude 正在播放音频。请停止试听或播放后重新邀请。")
        except AudioBusy:
            check.reset()
            previous = None
            quiet = 0
            if attempt >= retries:
                raise
            if on_wait:
                on_wait()
                on_wait = None
        if cancel.wait(.2):
            return None
    raise PlaybackBusy("Claude 的音频线路仍在变化，请等待播放或听写结束后重新邀请。")
