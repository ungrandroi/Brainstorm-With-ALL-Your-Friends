# Phase 0 运行基线

2026-12-12，America/Chicago。**复现了本机一位程序化参会者与两个上游语音 worker 的房间、问候和点名回显。** 未接入真实人声或商业模型，未测第 10 节的性能目标。所有文件路径相对 AgentMeet 根或下文明示的工作目录。审计时的临时工作区已清理。下文保留复现步骤、固定版本和测试结果。下列摘录已去除用户路径和临时标识。

## 上游清单

GitHub 元数据显示以下仓库均未归档，`git ls-remote … HEAD` 与实际检出提交一致。日期取提交自身时区，表示审计时的默认分支顶端，不代表发布承诺。五份副本的已跟踪文件均未改动。

| 仓库与固定提交 | 顶端提交日 / 许可 | 依赖、实际检查范围 |
|---|---|---|
| [0xyg3n/Agora](https://github.com/0xyg3n/Agora/tree/d731f3063db98be8fbd747c59739b9bdef977b7c) `d731f3063db98be8fbd747c59739b9bdef977b7c` | 04-06 · [MIT](https://github.com/0xyg3n/Agora/blob/d731f3063db98be8fbd747c59739b9bdef977b7c/LICENSE) | Python requirements 仅设下限，前端 npm 锁，LiveKit YAML。距审计约八个月，依赖漂移已影响启动 |
| [QwenAudio/qwen-audio-agent](https://github.com/QwenAudio/qwen-audio-agent/tree/bd84aa77ff93203becf548d93642868ed10d6246) `bd84aa77ff93203becf548d93642868ed10d6246` | 12-08 · Apache-2.0 | Node 工作区，SDK、驱动、进程和会话相关 8 个测试文件。未运行完整语音产品 |
| [livekit/agents](https://github.com/livekit/agents/tree/aabdd059beb9e3701d75c14737782e5827e192c2) `aabdd059beb9e3701d75c14737782e5827e192c2` | 12-12 · [Apache-2.0](https://github.com/livekit/agents/blob/aabdd059beb9e3701d75c14737782e5827e192c2/LICENSE) | Python ≥3.10 且 <3.16，livekit 1.2.1、API 2.x、local inference、av。`voice/agent_session.py:1848` 中断委托给 activity。另见 [MODEL_LICENSE](https://github.com/livekit/agents/blob/aabdd059beb9e3701d75c14737782e5827e192c2/MODEL_LICENSE)，代码许可不自动覆盖模型 |
| [agentclientprotocol/agent-client-protocol](https://github.com/agentclientprotocol/agent-client-protocol/tree/6cfd016aa671d049c7ae35a0354f09b68168050c) `6cfd016aa671d049c7ae35a0354f09b68168050c` | 12-11 · [Apache-2.0](https://github.com/agentclientprotocol/agent-client-protocol/blob/6cfd016aa671d049c7ae35a0354f09b68168050c/LICENSE) | Rust schema 生成器，Node/Ajv 校验已发布 JSON。检查 schema/v1、v2 和 scripts/schema-tests，未运行 Cargo 全套 |
| [pipecat-ai/pipecat](https://github.com/pipecat-ai/pipecat/tree/86d7841f87c5c36d7a3605af8118a55b9117bea5) `86d7841f87c5c36d7a3605af8118a55b9117bea5` | 12-12 · [BSD-2-Clause](https://github.com/pipecat-ai/pipecat/blob/86d7841f87c5c36d7a3605af8118a55b9117bea5/LICENSE) | Python ≥3.11、aiohttp、numpy、音频重采样等。`src/pipecat/pipeline/pipeline.py:91,186` 连接处理器、按方向传帧。只测 pipeline，不含商用语音后端 |

分发前保留 [MIT](https://choosealicense.com/licenses/mit/) 和 [BSD](https://choosealicense.com/licenses/bsd-2-clause/) 的版权、许可及免责文字。Apache 项目还须核对 NOTICE、修改声明与依赖条件。审查范围为上述快照及关键路径，未清点全部模型、3D 资源与传递依赖再分发权。

## 环境与实测

Windows x64 10.0.26300，PowerShell，Git 2.45.1.windows.1，uv 0.13.15，CPython 3.12.16，Node 22.22.0（Qwen 终测 22.22.2），npm 10.9.4。Docker 客户端 28.3.3，当前环境未连到 daemon，使用 [LiveKit 本地服务](https://docs.livekit.io/transport/self-hosting/local/) Windows 1.14.0。Agora 会议运行的是 PyPI livekit-agents / plugins-silero 1.9.2，livekit 1.2.1，faster-whisper 1.2.1，edge-tts 7.4.2。另对固定 Git 源码运行参考测试，二者不能混计。

| 项目 | 实际结果 |
|---|---|
| Agora `agent/tests` 全集 | 原始解析 92 passed，1 warning，6.22 s。补依赖后 92 passed，1 warning，0.40 s。`test_acp_bus_client.py:66` 使用无当前循环的 get_event_loop |
| 前端 | `test:telemetry` 正常账户下 3/3 通过；`tsc -b && vite build` 通过，584 modules，出现 >500 kB 包警告。`lint` **4 errors**，未修改上游 |
| 原版最小房间 | `token 200`、两次 `dispatch 200`。Laira 和 Loki 各 1 条音轨，接收方检测到 2 路非静音 PCM，2 个聊天发送者。首次未开总线，worker 降级继续运行 |
| 带本地网关的房间 | 启动上游总线，两个 worker 均订阅成功。分别点名后 `requests [('Laira', True), ('Loki', True)] distinct session headers 2`，两个名字的 echo 和 PCM 均 True。True 表示请求要求流式。测试只证实独立的 HTTP 关联标识 |
| 反例 | 注入持续 speaking 的模拟对端，以虚拟 sleep 运行原函数，得到 `peer speaking granted True local call(state='speaking', touch=True) sleep calls 45`。另测 Nova 配置把端口 3134 当成 voice，丢弃 URL 端口且 streaming=False |
| Qwen | 126 项，125 通过，1 Windows 条件跳过（ENOENT），0 失败。测试含内存替身，不能证明 Claude/Codex 外部桥已认证 |
| LiveKit Agents | 固定源码 `test_agent_interruptions.py` 42 通过，1 个 anyio 已导入的 pytest 重写警告。未验证跨客户端清空播放缓冲 |
| Agent Client Protocol | `test:json-schema` 35 通过，输出 112 个完整 JSON-RPC 示例 |
| Pipecat | `test_pipeline.py` 59 passed，4 subtests passed，33.01 s |
| 目标 Agent | Claude SDK 初始化，Codex 临时线程，Muse 空会话，Gemini 初始化成功后建会话被拒，Astra 元数据返回 401。逐项证据见[接入矩阵](AGENT_INTEGRATION_MATRIX.md) |

### 失败记录与处理

- `agent.py:62 → vision.py:17 → ModuleNotFoundError: No module named 'httpx'`。解析得到 httpx2，无 httpx，且 `vision.py:20` 导入 PIL，原始环境也没有 Pillow。一并补装后 `agent.py dev --help` 和实会通过。未更改产品代码。
- 首次 tsx 测试在沙箱触发 `uv_os_get_passwd returned ENOMEM`。同锁文件、同版本正常用户进程重跑通过。ESLint 仍报 `server.ts:228,230,272 no-explicit-any` 和 `AgentModel3D.tsx:366 useMemo is called conditionally`。
- Worker 日志有 `cloud turn detector failed; falling back to local mini model` 和 `401 Unauthorized … adaptive interruption disabled … falling back to VAD-based interruption`。Edge TTS 也访问网络。本机部署不能据此宣称离线或已通过打断验收。
- LiveKit 源码浅克隆触发 Git post-checkout 钩子保护。未关闭保护，核对已检出的源码、HEAD 和 tracked status 后执行独立源码测试。初跑误加载已装包，虽显示 42 passed，后台仍报 `object MagicMock can't be used in 'await' expression`，弃用该轮，显式指定源码及并发插件后复测。
- Qwen 仅装 server 依赖时 shared 找不到 zod，补根级解析后默认配置目录写入报 EPERM，改用临时 profile。Pipecat 的 docopt 0.6.2 缺 wheel，允许源码构建后安装；默认 pytest 的 `-n` 需要 xdist，单文件改用 `-o addopts=`。

## 在本机复测

本工作区已保留便携运行时和安装好的依赖。以下命令从 AgentMeet 根目录执行，无需全局安装 Node 或 Python。房间测试需要正常用户环境和外网 TTS，使用预定义短句。接口探针只做初始化。首次运行请先阅读后面的故障记录和实验范围。

```powershell
Push-Location .audit
$oldPath = $env:Path
try {
    $env:Path="$PWD\node-v22.22.0-win-x64;$oldPath"
    ./env/Scripts/python.exe ../docs/research/phase0/floor.py
    ./env/Scripts/python.exe -u ../docs/research/phase0/room.py --fixture
    ./probe-env/Scripts/python.exe -u ../docs/research/phase0/probes.py
    node ../docs/research/phase0/muse.mjs
} finally {
    $env:Path=$oldPath
    Pop-Location
}
```

## 在新环境复现

以下 PowerShell 按顺序执行。在空白 `.audit` 下使用表中 SHA，已有副本直接检查 `git rev-parse HEAD`。假定 PATH 提供上述版本的 git、uv、Node、npm、codex，另备 `.audit/livekit-server.exe` 及 `.audit/muse.exe`。下载量较大，安装前核对对应平台的上游校验值。以下采用指定提交导出源码的方式，避免依赖全局 checkout 钩子。

```powershell
New-Item -ItemType Directory .audit -Force | Out-Null
Set-Location .audit
$repos = @{
  '0xyg3n/Agora'='d731f3063db98be8fbd747c59739b9bdef977b7c'
  'QwenAudio/qwen-audio-agent'='bd84aa77ff93203becf548d93642868ed10d6246'
  'livekit/agents'='aabdd059beb9e3701d75c14737782e5827e192c2'
  'agentclientprotocol/agent-client-protocol'='6cfd016aa671d049c7ae35a0354f09b68168050c'
  'pipecat-ai/pipecat'='86d7841f87c5c36d7a3605af8118a55b9117bea5'
}
foreach ($r in $repos.Keys) {
  $d = $r.Split('/')[1]
  if (Test-Path $d) { continue }
  git init --bare "$d.git"
  git -C "$d.git" fetch --depth=1 "https://github.com/$r.git" $repos[$r]
  git -C "$d.git" archive --prefix="$d/" -o "../$d.tar" $repos[$r]
  tar -xf "$d.tar"
}
$env:PYTHONUTF8='1'
$env:UV_PYTHON_INSTALL_DIR="$PWD\py"
$env:UV_CACHE_DIR="$PWD\uvcache"
uv venv --python 3.12.16 env
uv pip install --python env/Scripts/python.exe -r ../docs/research/agora-win-py312.lock
Push-Location Agora/agent
../../env/Scripts/python.exe -m pytest -q tests
../../env/Scripts/python.exe agent.py dev --help
Pop-Location
uv pip install --python env/Scripts/python.exe -r ../docs/research/agora-fixed-win-py312.lock
Push-Location Agora/agent
../../env/Scripts/python.exe agent.py dev --help
../../env/Scripts/python.exe -m pytest -q tests
Pop-Location
npm.cmd ci --prefix Agora/frontend --ignore-scripts --no-audit --no-fund
npm.cmd run test:telemetry --prefix Agora/frontend
npm.cmd run build --prefix Agora/frontend
npm.cmd run lint --prefix Agora/frontend
./env/Scripts/python.exe ../docs/research/phase0/floor.py
./env/Scripts/python.exe -u ../docs/research/phase0/room.py
./env/Scripts/python.exe -u ../docs/research/phase0/room.py --fixture
```

原始锁由 `uv pip install --only-binary :all: -r Agora/agent/requirements.txt` 解析后经 `uv pip freeze` 导出。修正锁仅增加 httpx 0.29.0、httpcore 1.0.9、Pillow 13.0.0。两份均为版本快照，不含 wheel 哈希。Windows [LiveKit 1.14.0 ZIP](https://github.com/livekit/livekit/releases/tag/v1.14.0) 的 SHA-256 为 `9cb9013805b0f44dc03407661a966880decc49b360c62d140357ab6b09842d1e`。

[房间探针](phase0/room.py) 要求原始副本没有 .env，使用临时密钥、回环网络、默认 LiveKit 端口、3210、9090、18429。以 SDK 代替浏览器参会。`--fixture` 用 aiohttp 在回环提供固定 SSE 文本，真实经过网关、分句、在线 TTS 和 RTC 接收。PCM 判定为某帧样本峰值 >100，无法证明可懂度、播放完成或互斥。最后关闭本次子进程。[反例探针](phase0/floor.py) 仅适用于已审查提交，抽取原函数，模拟远端属性和时间，未合成实际双人重叠录音。

### 官方接口探针

```powershell
uv venv --python 3.12.16 probe-env
uv pip install --python probe-env/Scripts/python.exe claude-agent-sdk==0.2.193
npm.cmd install --prefix spikes --ignore-scripts --no-audit --no-fund @google/gemini-cli@0.73.0 @muse-code/sdk@1.4.28
./probe-env/Scripts/python.exe -u ../docs/research/phase0/probes.py
node ../docs/research/phase0/muse.mjs
curl.exe -sS -w "%{http_code}" https://api.openai.com/v1/models/gpt-6.3-astra
curl.exe -sS -w "%{http_code}" https://api.openai.com/v1/models/gpt-6.2-astra
```

[Python 探针](phase0/probes.py) 使用 PATH 上的 codex.exe 和 SDK 自带 Claude 进程。[MSP 探针](phase0/muse.mjs) 使用 [Meta 官方](https://dev.meta.ai/docs/muse-code) stable 清单 x86_windows 1.4.28-R10562.1，程序 SHA-256 为 `9f136c24a4613b672e414282f0414cdd9ac373f13fb4cf66f020370fb3611330`。若发行版本不同需重新核对。两次 GET 的错误均为 `Missing bearer authentication in header`，未携带用户凭据。

### 参考项目测试

```powershell
# Qwen 终测使用 Node 22.22.2，隔离配置与项目工作区
npm.cmd install --prefix qwen-audio-agent/server --workspaces=false --ignore-scripts --no-save --package-lock=false @agentclientprotocol/sdk@1.8.0 zod@4.5.4
New-Item -ItemType Directory qwen-audio-agent/node_modules -Force | Out-Null
Copy-Item -Recurse qwen-audio-agent/server/node_modules/zod qwen-audio-agent/node_modules/zod
$env:QWAUDIO_CONFIG_DIR="$PWD\q-profile"
Push-Location qwen-audio-agent/server
$cases = 'acp-process-client','acp-driver-registry','acp-backend-adapter','muse-backend-adapter','acp-backend-port','acp-session-registry','backend-adapter-conformance','backend-adapter-sdk'
$files = $cases | ForEach-Object { "test/$_.test.mjs" }
node --test $files
Pop-Location
# 其他参考测试用 Node 22.22.0 和单独的 Python 环境
npm.cmd install --prefix schema-deps --ignore-scripts ajv@8.20.0 ajv-formats@3.0.1
Copy-Item -Recurse schema-deps/node_modules agent-client-protocol/node_modules
npm.cmd run test:json-schema --prefix agent-client-protocol
uv venv --python 3.12.16 lk-env
uv pip install --python lk-env/Scripts/python.exe -r agents/livekit-agents/pyproject.toml pytest pytest-asyncio pytest-timeout livekit-plugins-silero pytest-mock freezegun pytest-xdist pytest-rerunfailures pytest-socket tomli pytest-asyncio-concurrent==0.5.2
./lk-env/Scripts/python.exe -c "import os,livekit,pytest; livekit.__path__=[os.path.abspath('agents/livekit-agents/livekit'),*livekit.__path__]; import livekit.agents as a; print(a.__file__); raise SystemExit(pytest.main(['-q','agents/tests/test_agent_interruptions.py']))"
uv venv --python 3.12.16 pipe-env
uv pip install --python pipe-env/Scripts/python.exe -r pipecat/pyproject.toml pytest pytest-asyncio
$env:SETUPTOOLS_SCM_PRETEND_VERSION_FOR_PIPECAT_AI='0.0.0+audit.86d7841'
uv pip install --python pipe-env/Scripts/python.exe --no-deps -e ./pipecat
./pipe-env/Scripts/python.exe -m pytest -o addopts= -q pipecat/tests/test_pipeline.py --maxfail=1
```

Pipecat 的本地版本号只标记快照，不代表发行版。参考项目仅固定源码与关键依赖，重装时其余传递依赖可能变化。所有运行计数只针对表中范围。
