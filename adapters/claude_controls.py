"""Claude Desktop controls. Only inspect named buttons in the signed Store app."""
import ctypes as c
import os
import re
import time
from pathlib import Path

import comtypes
import comtypes.client
import psutil
import win32con
import win32gui
import win32process

uia = comtypes.client.GetModule("UIAutomationCore.dll")
STORE = Path(os.environ["ProgramFiles"]) / "WindowsApps"
START = {"use voice mode", "start voice mode", "start voice conversation", "enter voice mode",
         "使用语音模式", "开启语音模式", "开始语音对话", "使用語音模式", "開始語音對話"}
END = {"stop voice", "exit voice", "leave voice mode", "stop voice mode", "end voice mode", "exit voice mode", "end voice conversation",
       "stop voice conversation", "end call", "退出语音模式", "结束语音对话", "停止语音模式",
       "停止语音", "结束语音模式", "结束通话", "結束語音對話", "退出語音模式", "結束通話"}
STOP = {"stop", "停止"}
DICTATING = {"stop dictation", "cancel dictation", "stop recording", "cancel recording",
             "停止听写", "取消听写", "停止录音", "取消录音", "停止聽寫", "停止錄音"}
VOICE_MIC = {"turn off microphone", "turn on microphone", "mute microphone", "unmute microphone",
             "关闭麦克风", "打开麦克风", "开启麦克风", "關閉麥克風", "開啟麥克風"}


def is_claude(pid):
    try:
        path = Path(psutil.Process(pid).exe())
    except psutil.Error:
        return False
    return bool(path.parent.parent.parent == STORE and path.name.lower() == "claude.exe"
            and path.parent.name.lower() == "app"
            and re.fullmatch(r"Claude_[\d.]+_(x64|arm64)__pzs8sxrjxfjjc", path.parent.parent.name, re.I))


def windows():
    found = []

    def inspect(hwnd, _):
        if win32gui.IsWindowVisible(hwnd) and win32gui.GetClassName(hwnd) == "Chrome_WidgetWin_1":
            pid = win32process.GetWindowThreadProcessId(hwnd)[1]
            if is_claude(pid):
                found.append((hwnd, pid))

    win32gui.EnumWindows(inspect, None)
    return found


class Controls:
    def __init__(self, hwnd, pid):
        self.hwnd = hwnd
        self.temporary_restore = False
        self.process = psutil.Process(pid)
        self.ui = comtypes.client.CreateObject(uia.CUIAutomation8, interface=uia.IUIAutomation)
        # Ask Chromium to expose the accessible document before querying UIA.
        obj = c.POINTER(comtypes.IUnknown)()
        iid = comtypes.GUID("{618736E0-3C3D-11CF-810C-00AA00389B71}")
        if not c.windll.oleacc.AccessibleObjectFromWindow(hwnd, -4, c.byref(iid), c.byref(obj)) and obj:
            try:
                obj.QueryInterface(comtypes.IUnknown, iid=comtypes.GUID("{E89F726E-C4F4-4C19-BB19-B647D7FA8478}"))
            except comtypes.COMError:
                pass
        self.root = self.ui.ElementFromHandle(hwnd)
        self.buttons = self.ui.CreatePropertyCondition(uia.UIA_ControlTypePropertyId, uia.UIA_ButtonControlTypeId)

    def alive(self):
        return (self.process.is_running() and win32gui.IsWindow(self.hwnd)
                and win32process.GetWindowThreadProcessId(self.hwnd)[1] == self.process.pid)

    def prepare(self):
        # Minimized Electron windows can expose the pre-call UIA tree even
        # after a successful Invoke. Refresh it without taking keyboard focus.
        if not self.alive():
            raise OSError("Window changed")
        if win32gui.IsIconic(self.hwnd):
            win32gui.ShowWindow(self.hwnd, win32con.SW_SHOWNOACTIVATE)
            self.temporary_restore = True
            time.sleep(.6)
            if not self.alive() or win32gui.IsIconic(self.hwnd):
                raise OSError("Cannot restore Claude")

    def restore(self):
        if not self.temporary_restore:
            return
        self.temporary_restore = False
        try:
            if (self.alive() and not win32gui.IsIconic(self.hwnd)
                    and win32gui.GetForegroundWindow() != self.hwnd):
                win32gui.ShowWindow(self.hwnd, win32con.SW_SHOWMINNOACTIVE)
        except (OSError, win32gui.error):
            pass  # Window placement must never prevent cleanup of the audio session.

    def scan(self):
        self.voice_mic = False
        self.dictating = False
        if not self.alive():
            raise OSError("Window changed")
        if win32gui.IsIconic(self.hwnd):
            return [], [], []  # Do not invoke cached controls if minimized again.
        items = self.root.FindAll(uia.TreeScope_Descendants, self.buttons)
        start, end, generic = [], [], []
        toggles = 0
        for i in range(items.Length):
            button = items.GetElement(i)
            label = (button.CurrentName or "").strip().casefold()
            if label in DICTATING and not button.CurrentIsOffscreen:
                self.dictating = True
            if label in VOICE_MIC and not button.CurrentIsOffscreen:
                toggles += 1
            group = start if label in START else end if label in END else generic if label in STOP else None
            if group is not None and button.CurrentIsEnabled and not button.CurrentIsOffscreen:
                pattern = button.GetCurrentPattern(uia.UIA_InvokePatternId)
                if pattern:
                    group.append(pattern.QueryInterface(uia.IUIAutomationInvokePattern))
        self.voice_mic = (toggles == 1) if toggles < 2 else None
        return start, end, generic
