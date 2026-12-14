"""One Windows worker per invitation. Closing its stdin requests hangup."""
import json
import os
import sys
import threading
import time

from adapters.claude_audio import AudioBusy, IdleCheck, check_idle, retained_b1


class Blocked(Exception):
    pass


class ExistingCall(Blocked):
    """A possible voice call. Joining it requires a separate user action."""


def existing_capture(controls, routes, active, buttons):
    start, end, generic = buttons
    aux, b1 = routes.targets
    if start or not (len(end) == 1 or (not end and len(generic) == 1)):
        return None
    if any(device not in routes.targets for device in active.values()):
        return None
    captures = [key for key, device in active.items() if device == b1]
    if len(captures) != 1:
        return None
    key = captures[0]
    if aux in active.values():
        return key
    # A listening client may not keep a render stream open. Never infer a
    # call from B1 + a generic task Stop, or infer AUX from a system default.
    if (end or controls.voice_mic is True) and routes.prefers_aux(key) is True:
        return key
    return None


def classify_busy(controls, routes, active, buttons):
    aux, b1 = routes.targets
    if existing_capture(controls, routes, active, buttons):
        if aux in active.values():
            raise ExistingCall("Claude 正在使用 B1 和 AUX。确认是本次会议的通话后即可接入。")
        raise ExistingCall("Claude 已打开 B1，扬声器设为 AUX，暂未检测到播放。确认是本次会议的通话后即可接入。")
    microphones = [d for d in active.values() if d.startswith("{0.0.1.")]
    if not microphones:
        return
    if microphones != [b1]:
        raise Blocked("Claude 正在使用其他麦克风或多路录音。请在客户端结束原通话，再邀请。")
    if any(d not in routes.targets for d in active.values()):
        raise Blocked("Claude 使用 B1，但声音正播放到其他设备。请将 Claude 的扬声器改为 Voicemeeter AUX Input，再邀请。")
    start, end, generic = buttons
    if start or not (len(end) == 1 or (not end and len(generic) == 1 and controls.voice_mic is True)):
        raise Blocked("Claude 使用了 B1，但无法确认语音通话。请打开 Claude 检查语音模式，结束原通话后再邀请。")
    raise Blocked("Claude 已打开 B1，无法确认 AUX 输出。请检查 Windows 音量混合器中 Claude 的扬声器是否为 Voicemeeter AUX Input。")


def emit(kind, message=""):
    sys.stdout.buffer.write((json.dumps({"type": kind, "message": message}) + "\n").encode())
    sys.stdout.buffer.flush()


def find_window(cancel, *, attach=False):
    from adapters.claude_controls import windows, Controls
    import win32api
    found = windows()
    if not found and not attach and not cancel.is_set():
        emit("progress", "正在打开 Claude 桌面版…")
        win32api.ShellExecute(0, "open", r"shell:AppsFolder\Claude_pzs8sxrjxfjjc!Claude", None, None, 1)
        for _ in range(40):
            if cancel.wait(.25):
                return
            found = windows()
            if found:
                break
    if len(found) != 1:
        raise Blocked("请只保留一个 Claude 桌面版主窗口，登录后再试。")
    return Controls(*found[0])


def wait_for_start(controls, routes, cancel):
    """Let the previous voice UI settle without ever clicking a pre-existing Stop."""
    waiting = False
    stable = 0
    deadline = time.monotonic() + 8
    for attempt in range(33):
        if cancel.is_set() or (attempt and cancel.wait(.25)):
            return False
        start, end, generic = controls.scan()
        if len(start) == 1 and not end and not generic:
            stable += 1
            if not waiting or stable >= 2:
                return True
        else:
            stable = 0
            if (end or generic) and not waiting:
                waiting = True
                emit("progress", "Claude 仍显示停止按钮，正在等待声波按钮恢复，最多 8 秒…")
        if time.monotonic() >= deadline:
            break
    if cancel.is_set():
        return False
    if end or generic:
        classify_busy(controls, routes, routes.sessions(), (start, end, generic))
        if end:
            raise Blocked("Claude 仍显示结束通话按钮。请在客户端确认通话已结束，再邀请。")
        raise Blocked("Claude 麦克风已空闲，但仍显示停止按钮。请等当前回复完成或打开空闲对话，再邀请。")
    raise Blocked("找不到稳定可用的声波按钮。请在 Claude 登录并打开可使用语音的对话，或手动接入。")


def wait_released(controls, routes, owned):
    """Observe only. Never invoke a Stop after our microphone disappears."""
    controls.prepare()
    deadline = time.monotonic() + 7
    idle = IdleCheck()
    stable = 0
    for _ in range(35):
        time.sleep(.2)
        start, end, _ = controls.scan()
        active = routes.sessions()
        if any(k != owned and d.startswith("{0.0.1.") for k, d in active.items()):
            return False
        # A generic Stop can belong to an unrelated response. Once the
        # voice-start control and idle audio agree, it cannot hold our route.
        if len(start) != 1 or end:
            idle.reset()
            stable = 0
        elif idle.ready(routes, active):
            stable += 1
            if stable >= 2:
                return True
        else:
            stable = 0
        if time.monotonic() >= deadline:
            break
    return False


def hangup(controls, routes, owned, retained=None):
    # Never click an ambiguous Stop or join a replacement session.
    controls.prepare()
    idle = IdleCheck()
    for attempt in range(12):
        start, end, generic = controls.scan()
        active = routes.sessions()
        capture = [key for key, device in active.items() if device.startswith("{0.0.1.")]
        if owned and not capture:
            return wait_released(controls, routes, owned)
        if owned and capture != [owned]:
            return False
        if start:
            if len(start) == 1 and not end and not generic and idle.ready(routes, active) and attempt >= 5:
                return True
            time.sleep(.2)
            continue
        idle.reset()
        if (not end and len(generic) == 1 and len(capture) == 1
                and (not retained or controls.voice_mic is True)):
            end = generic
        if len(end) == 1:
            end[0].Invoke()
            return wait_released(controls, routes, owned or (capture[0] if capture else None))
        time.sleep(.2)
    return False


def attach_existing(cancel, controls, routes, check_banana):
    """Observe a user-selected call. Never dial, change devices or hang it up."""
    try:
        controls.prepare()
        check_banana()
        owned = existing_capture(controls, routes, routes.sessions(), controls.scan())
        if cancel.wait(.3):
            return
        if not owned or existing_capture(controls, routes, routes.sessions(), controls.scan()) != owned:
            raise Blocked("无法确认原通话。请在 Claude 确认语音已开启、麦克风为 B1、扬声器为 AUX。")
        if cancel.is_set():
            return
        controls.restore()
        emit("ready")
        while not cancel.wait(.8):
            active = routes.sessions()
            if (not controls.alive() or active.get(owned) != routes.targets[1]
                    or (routes.targets[0] not in active.values() and not routes.prefers_aux(owned))
                    or sum(d == routes.targets[1] for d in active.values()) != 1
                    or any(d not in routes.targets for d in active.values())):
                raise Blocked("Claude 原通话已结束或设备已变化，已停止转发。")
    except (Blocked, AudioBusy) as exc:
        emit("error", str(exc))
    except Exception:
        emit("error", "无法核对 Claude 通话和 Voicemeeter 专线，未继续转发。")
    finally:
        routes.close(restore=False)
        controls.restore()


def run(cancel, controls, routes, check_banana):
    invoked = ready = False
    retained = None
    stopped = True
    owned = None
    failure = "无法核对 Claude 的语音按钮或麦克风状态，请检查客户端和音频设备。"
    try:
        controls.prepare()
        if not wait_for_start(controls, routes, cancel):
            return
        emit("progress", "正在检查 Voicemeeter 并为 Claude 分配专用线路…")
        failure = "请运行 Voicemeeter Banana 并加载会议预设，确保 B1、B2 独立。"
        check_banana()
        failure = "Windows 无法核对音频会话，请检查音频设备后重新邀请 Claude。"
        retained = check_idle(routes, cancel, controls, retries=10,
                              on_wait=lambda: emit("progress", "正在等待 Claude 的音频线路空闲…"))
        if cancel.is_set():
            return
        if retained:
            emit("progress", "Claude 已回到对话页，正在复核保留的静音 B1 线路…")
        # The UI may have changed while waiting for a previous capture.
        start, end, generic = controls.scan()
        if len(start) != 1 or end or generic or controls.voice_mic is not False or controls.dictating:
            raise Blocked("Claude 状态已变化，请在空闲的对话中重试。")
        if cancel.is_set():
            return
        failure = "Windows 尚未识别 Claude 音频。请在 Claude 设置中试听一次语音，再重新邀请。"
        routes.discover()
        failure = "无法确认 Claude 的 B1 和 AUX 设置，自动拨号已取消。"
        routes.apply()
        start, end, generic = controls.scan()
        if len(start) != 1 or end or generic or controls.voice_mic is not False or controls.dictating:
            raise Blocked("Claude 状态已变化，请在空闲的对话中重试。")
        failure = "Windows 无法核对音频会话，请检查音频设备后重新邀请 Claude。"
        retained = check_idle(routes, cancel, controls, retained=retained)
        if cancel.is_set():
            return
        # A retained stream can take several samples to verify. Re-read the
        # button to avoid invoking a control from an earlier conversation state.
        start, end, generic = controls.scan()
        if len(start) != 1 or end or generic or controls.voice_mic is not False or controls.dictating:
            raise Blocked("Claude 状态已变化，请在空闲的对话中重试。")
        if cancel.is_set():
            return
        emit("progress", "正在开启 Claude 语音并检查实际麦克风…")
        failure = "无法验证 Claude 语音。请检查客户端的麦克风权限及语音模式。"
        start[0].Invoke()
        invoked = True
        stopped = False
        timeout = time.monotonic() + 12
        while not cancel.wait(.8 if ready else .2):
            active = routes.sessions()
            capture = [key for key, device in active.items() if device.startswith("{0.0.1.")]
            if owned and owned not in capture:
                # A manual hangup may leave a silent render session in the
                # previous conversation. Only observe cleanup from here on.
                invoked = False
                stopped = not capture and wait_released(controls, routes, owned)
                if stopped:
                    if ready:
                        return  # Normal closure. The browser removes this leg only.
                    raise Blocked("Claude 在接通前已结束语音，请重新邀请。")
                raise Blocked("Claude 麦克风会话已改变，已停止转发。")
            # A retained handle can disappear or be replaced while the new
            # call starts. It is not evidence of a successful invitation.
            if len(capture) == 1 and (ready or capture[0] != retained):
                owned = capture[0]
            if len(capture) > 1 or any(device not in routes.targets for device in active.values()):
                raise Blocked("Claude 使用了其他音频设备，已停止接入。请在客户端将麦克风设为默认或 B1。")
            if ready:
                if not controls.alive():
                    raise Blocked("Claude 窗口已关闭。")
                continue
            start, end, generic = controls.scan()
            voice_stop = len(end) == 1 or (not end and len(generic) == 1
                                           and (not retained or controls.voice_mic is True))
            if len(capture) == 1 and not start and voice_stop:
                owned = capture[0]
                ready = True
                controls.restore()
                emit("ready")
            elif time.monotonic() > timeout:
                raise Blocked(failure)
    except ExistingCall as exc:
        emit("existing", str(exc))
    except (Blocked, AudioBusy) as exc:
        emit("error", str(exc))
    except Exception:
        emit("error", failure)
    finally:
        if invoked:
            try:
                stopped = hangup(controls, routes, owned, retained)
            except Exception:
                pass
        standby = False
        if not stopped and owned:
            try:
                standby = retained_b1(routes, routes.sessions(), controls, controls.scan()) == owned
            except Exception:
                pass  # Fall back to the unconfirmed hangup warning.
        restored = routes.close(restore=stopped)
        controls.restore()
        if standby:
            emit("warning", "Claude 已回到对话页，Windows 仍保留静音的 B1。已停止转发并保留虚拟设备，下次邀请时会重新核对。")
        elif not stopped:
            emit("warning", "无法确认 Claude 已挂断。为避免切回真实麦克风，保留了虚拟线路。请在 Claude 中检查并结束语音。")
        elif not restored:
            emit("warning", "请在 Windows 音量混合器检查 Claude 的设备，部分原设置未能恢复。")


def main():
    from adapters.win_audio import Routes, check_banana
    cancel = threading.Event()

    def watch():
        try:
            os.read(sys.stdin.fileno(), 1)
        finally:
            cancel.set()

    threading.Thread(target=watch, daemon=True).start()
    try:
        emit("progress", "正在查找 Claude 桌面版…")
        attach = sys.argv[1:] == ["--attach"]
        controls = find_window(cancel, attach=attach)
        if controls and not cancel.is_set():
            action = attach_existing if attach else run
            action(cancel, controls, Routes(), check_banana)
    except Blocked as exc:
        emit("error", str(exc))
    except Exception:
        emit("error", "无法检查桌面版或音频设备。请确认已安装 Windows 商店版 Claude 和 Voicemeeter，系统默认输出为耳机。")
    emit("closed")


if __name__ == "__main__":
    main()
