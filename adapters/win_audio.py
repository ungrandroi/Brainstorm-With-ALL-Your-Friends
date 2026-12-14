"""Windows 11 per-app audio preferences. Only used in the desktop worker."""
import ctypes as c
import sys
from contextlib import contextmanager

from comtypes import COMError, GUID

from adapters.claude_audio import PlaybackBusy

# ABI of Windows.Media.Internal.AudioPolicyConfig on 21H2+, as used by
# EarTrumpet's IAudioPolicyConfigFactoryVariantFor21H2. No global setters.
api = c.OleDLL("combase")
ptr = c.c_void_p
raw_buffer = c.WinDLL("combase").WindowsGetStringRawBuffer
raw_buffer.restype = c.c_wchar_p


@contextmanager
def hstring(value):
    handle = ptr()
    if value:
        api.WindowsCreateString(value, len(value), c.byref(handle))
    try:
        yield handle
    finally:
        api.WindowsDeleteString(handle)


def endpoint(flow, device):
    category = ("e6327cad-dcec-4949-ae8a-991e976a79d2", "2eef81be-33fa-4800-9670-1cd474972c3f")[flow]
    return "\\\\?\\SWD#MMDEVAPI#" + device + "#{" + category + "}"


class Preferences:
    def __init__(self, pid):
        if sys.getwindowsversion().build < 22000:
            raise OSError("Windows 11 required")
        self.pid = pid
        self.instance = ptr()
        with hstring("Windows.Media.Internal.AudioPolicyConfig") as name:
            iid = GUID("{AB3D4648-E242-459F-B02F-541C70306324}")
            api.RoGetActivationFactory(name, c.byref(iid), c.byref(self.instance))
        self.table = c.cast(self.instance, c.POINTER(c.POINTER(ptr))).contents

    def get(self, flow, role):
        result = ptr()
        read = c.WINFUNCTYPE(c.c_long, ptr, c.c_uint, c.c_int, c.c_int, c.POINTER(ptr))(self.table[26])
        hr = read(self.instance, self.pid, flow, role, c.byref(result))
        if hr == -2147023728:  # HRESULT_FROM_WIN32(ERROR_NOT_FOUND)
            return ""
        if hr < 0:
            raise OSError(hr)
        try:
            return raw_buffer(result, None) or ""
        finally:
            api.WindowsDeleteString(result)

    def set(self, flow, role, value):
        write = c.WINFUNCTYPE(c.c_long, ptr, c.c_uint, c.c_int, c.c_int, ptr)(self.table[25])
        with hstring(value) as handle:
            hr = write(self.instance, self.pid, flow, role, handle)
        if hr < 0 or self.get(flow, role).lower() != value.lower():
            raise OSError(hr)

    def close(self):
        c.WINFUNCTYPE(c.c_ulong, ptr)(self.table[2])(self.instance)

def check_banana():
    """Read the live Banana matrix, without importing or changing a preset."""
    from pathlib import Path
    import os
    import time

    dll = Path(os.environ["ProgramFiles(x86)"]) / "VB/Voicemeeter/VoicemeeterRemote64.dll"
    remote = c.WinDLL(str(dll))
    if remote.VBVMR_Login() != 0:
        remote.VBVMR_Logout()
        raise OSError("Banana offline")

    def enabled(key):
        value = c.c_float()
        if remote.VBVMR_GetParameterFloat(key.encode(), c.byref(value)):
            raise OSError("Banana read failed")
        return bool(value.value)
    try:
        time.sleep(.15)
        kind = c.c_long()
        if remote.VBVMR_GetVoicemeeterType(c.byref(kind)) or kind.value != 2:
            raise OSError("Not Banana")
        if remote.VBVMR_IsParametersDirty() < 0:
            raise OSError("Banana unavailable")
        for i in range(5):
            for bus in ("B1", "B2"):
                if enabled(f"Strip[{i}].{bus}") != ((i, bus) in {(3, "B1"), (4, "B2")}):
                    raise OSError("Unexpected input")
        for i in (3, 4):
            if any(enabled(f"Strip[{i}].{key}") for key in ("A1", "A2", "A3", "Mute")) or enabled(f"Bus[{i}].Mute"):
                raise OSError("Unexpected output")
    finally:
        remote.VBVMR_Logout()


def playback_source(pid):
    import psutil
    from pathlib import PureWindowsPath

    if not pid:
        return "系统音频"
    try:
        return PureWindowsPath(psutil.Process(pid).name()).name[:64] or "其他应用"
    except (psutil.Error, OSError):
        return "其他应用"


class Routes:
    def __init__(self):
        from pycaw.pycaw import AudioUtilities
        self.devices = AudioUtilities.GetAllDevices(device_state=1)
        self.aux = self.find("Voicemeeter AUX Input", 0)
        self.send = self.find("Voicemeeter Input", 0)
        self.b1 = self.find("Voicemeeter Out B1", 1)
        self.targets = (self.aux, self.b1)
        self.previous = {}
        self.clients = []
        enumerator = AudioUtilities.GetDeviceEnumerator()
        for role in range(3):
            if enumerator.GetDefaultAudioEndpoint(0, role).GetId() in (self.send, self.aux):
                raise OSError("Virtual line is system default")

    def find(self, name, flow):
        device, = [dev for dev in self.devices if dev.id.startswith("{0.0.%d." % flow)
                   and (dev.FriendlyName or "").startswith(name + " (VB-Audio")]
        return device.id

    def sessions(self):
        """Only return Claude session IDs and check for other sources on AUX."""
        from pycaw.api.endpointvolume import IAudioMeterInformation
        from pycaw.pycaw import IAudioSessionControl2
        from adapters.claude_controls import is_claude
        active = {}
        self.silent_aux = set()
        self.silent_b1 = set()
        self.b1_clients = {}
        for device in self.devices:
            sessions = device.AudioSessionManager.GetSessionEnumerator()
            for i in range(sessions.GetCount()):
                control = sessions.GetSession(i).QueryInterface(IAudioSessionControl2)
                if control.GetState() != 1:
                    continue
                pid = control.GetProcessId()
                if pid and is_claude(pid):
                    key = control.GetSessionInstanceIdentifier()
                    active[key] = device.id
                    if device.id == self.b1:
                        self.b1_clients[key] = pid
                    if device.id in self.targets:
                        silent = self.silent_b1 if device.id == self.b1 else self.silent_aux
                        try:
                            if control.QueryInterface(IAudioMeterInformation).GetPeakValue() == 0:
                                silent.add(key)
                        except (COMError, OSError):
                            pass  # An unreadable meter must never count as silence.
                elif device.id == self.aux:
                    raise PlaybackBusy(
                        f"{playback_source(pid)} 正在向 Voicemeeter AUX Input 播放音频。"
                        "请暂停该播放，或在 Windows 音量混合器中将该应用的输出改为耳机，再邀请 Claude。"
                    )
        return active

    def prefers_aux(self, capture):
        """Read the current B1 owner's render preferences, without setting them."""
        from adapters.claude_controls import is_claude

        pid = self.b1_clients.get(capture)
        if not pid or not is_claude(pid):
            return False
        try:
            prefs = Preferences(pid)
            try:
                expected = endpoint(0, self.aux).casefold()
                return all(prefs.get(0, role).casefold() == expected for role in range(3))
            finally:
                prefs.close()
        except (COMError, OSError):
            return False

    def discover(self):
        # Electron's window PID need not have an audio identity. Use only
        # verified Claude processes that Windows can resolve as audio apps.
        import psutil
        from adapters.claude_controls import is_claude
        for proc in psutil.process_iter(["name"]):
            if (proc.info["name"] or "").lower() != "claude.exe" or not is_claude(proc.pid):
                continue
            prefs = Preferences(proc.pid)
            try:
                prefs.get(0, 0)
            except OSError:
                prefs.close()
                continue
            self.clients.append((proc, prefs))
        if not self.clients:
            raise OSError("No Claude audio identity")

    def apply(self):
        # Multiple PIDs may share one preference store. Snapshot all first.
        for proc, prefs in self.clients:
            if not proc.is_running():
                raise OSError("Process exited")
            for flow in (1, 0):
                for role in range(3):
                    self.previous[prefs, flow, role] = prefs.get(flow, role)
        for proc, prefs in self.clients:
            for flow in (1, 0):
                value = endpoint(flow, self.targets[flow])
                for role in range(3):
                    if not proc.is_running():
                        raise OSError("Process exited")
                    if prefs.get(flow, role).lower() != value.lower():
                        prefs.set(flow, role, value)

    def close(self, restore=True):
        ok = True
        for proc, prefs in self.clients:
            for flow in range(2):
                for role in range(3):
                    previous = self.previous.get((prefs, flow, role))
                    if not restore or previous is None:
                        continue
                    try:
                        if not proc.is_running():
                            ok = False
                            continue
                        current = prefs.get(flow, role)
                        if current != previous and current.lower() == endpoint(flow, self.targets[flow]).lower():
                            prefs.set(flow, role, previous)
                    except OSError:
                        ok = False
            prefs.close()
        self.clients.clear()
        return ok
