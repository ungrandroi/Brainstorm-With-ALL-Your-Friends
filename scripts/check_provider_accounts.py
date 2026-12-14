"""Local invitation preflight only. Never create sessions or request inference."""
import argparse
from dataclasses import dataclass
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


@dataclass(frozen=True)
class Check:
    state: str
    detail: str


def cli_environment():
    # Only forward the local profile, OS and CLI runtime settings.
    allowed = {
        "HOME", "USERPROFILE", "PATH", "PATHEXT", "SYSTEMROOT", "WINDIR",
        "LOCALAPPDATA", "APPDATA", "PROGRAMFILES", "TEMP", "TMP", "TMPDIR",
        "CODEX_HOME", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR", "LANG", "TERM",
        "DISPLAY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS",
    }
    return {k: v for k, v in os.environ.items() if k.upper() in allowed}


def gemini_executable():
    local = Path(__file__).resolve().parents[1] / ".agentmeet/google-cli/agy.exe"
    return str(local) if local.is_file() else shutil.which("agy")


def gemini(login=False):
    """Let the official Antigravity CLI manage Google credentials and consent."""
    exe = gemini_executable()
    if not exe:
        return Check("unavailable", "请先安装 Google Antigravity CLI 1.5.0 或更高版本。")
    env = cli_environment()
    env.pop("CODEX_HOME", None)
    try:
        with tempfile.TemporaryDirectory() as cwd:
            if login and subprocess.run([exe, "login"], env=env, cwd=cwd,
                                        timeout=300, capture_output=True).returncode:
                return Check("incomplete", "Google 登录未完成。")
            result = subprocess.run([exe, "login", "--status"], env=env, cwd=cwd,
                                    timeout=20, capture_output=True)
    except (OSError, subprocess.TimeoutExpired):
        return Check("unknown", "无法确认 Google 登录，请检查 Antigravity CLI。")
    if result.returncode == 0:
        return Check("local", "Antigravity 已登录。此检查不验证 Gemini Live 通话权限。")
    if b"not signed in" in (result.stdout + result.stderr).lower():
        return Check("required", "请运行 python -m scripts.check_provider_accounts gemini --login 完成 Google 授权。")
    return Check("unknown", "无法确认 Google 登录状态。")


def codex(login=False):
    exe = shutil.which("codex")
    if not exe:
        return Check("unavailable", "请先安装官方 Codex CLI。")
    env = cli_environment()
    try:
        if login:
            # The official CLI owns the browser interaction and credential storage.
            if subprocess.run([exe, "login"], env=env, timeout=300).returncode:
                return Check("incomplete", "登录未完成。")
        proc = subprocess.run(
            [exe, "login", "status"], env=env, capture_output=True, timeout=15
        )
    except (OSError, subprocess.TimeoutExpired):
        return Check("unknown", "无法读取 Codex 状态，请检查客户端。")
    output = (proc.stdout + proc.stderr).lower()
    if proc.returncode:
        if b"not logged in" in output:
            return Check("required", "请使用官方 Codex 登录。")
        return Check("unknown", "无法确认登录状态，请检查官方客户端。")
    if b"logged in using chatgpt" in output or b"logged in with chatgpt" in output:
        return Check("local", "本机 Codex 已登录 ChatGPT，尚未验证模型访问。")
    if b"api key" in output:
        return Check("local", "本机 Codex 使用 API 凭据，请确认独立计费。")
    return Check("unknown", "客户端已登录，但认证方式待确认。")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("agents", nargs="+", choices=["codex", "gemini"])
    parser.add_argument("--login", action="store_true",
                        help="由 Codex 或 Antigravity 官方 CLI 打开个人登录流程")
    args = parser.parse_args(argv)
    if args.login and args.agents not in (["codex"], ["gemini"]):
        parser.error("--login 只能单独用于 codex 或 gemini")
    failed = False
    for agent in dict.fromkeys(args.agents):
        result = {"codex": codex, "gemini": gemini}[agent](args.login)
        print(f"{agent} [{result.state}] {result.detail}")
        failed |= result.state != "local"
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
