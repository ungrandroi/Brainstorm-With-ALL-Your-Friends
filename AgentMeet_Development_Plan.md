# AgentMeet — Multi-Agent Voice Conference System

> Development Specification v0.3 · 2026-12-13
>
> 本文用于指导 Codex 或 Claude Code 进行源码审查、架构设计与渐进式开发。当前为设计提案，并非已验证的实现报告。

## 1. Project Objective

开发一个支持异构 AI Agent 的实时语音会议系统，使人类能够邀请不同厂商的 Agent 进入同一会议室，进行持续讨论、独立推理、工具调用及任务协作。

目标参会者：

- Human User
- GPT Astra
- Claude Code
- Meta Muse 语音通话 / Muse Code 编程会话（分别验证）
- Gemini / Gemini CLI
- Codex

核心目标不是构建一个简单的 Multi-LLM Chatbot，而是实现一个 **Multi-Agent Conference Harness**，尽可能保留各 Agent 原生的 Harness、Session、Memory、Skills、Tools 和认证方式。

### 1.1 Core Requirements

- 用户通过个人账号连接各 Agent 对应的服务商。邀请前逐个确认认证状态，已连接且有效的账号可复用。
- 每个 Agent 拥有独立身份和持续会话。
- 所有参会者共享会议公开上下文，但不自动共享私有会话历史或内部推理。
- Agent 可以自主申请发言、回应、提问或保持沉默。
- 多个 Agent 可以并行思考或执行任务，但语音发言权互斥。
- 人类可以随时打断、点名、暂停讨论、分配任务及审批工具操作。
- Agent 能在会议进行期间执行任务，并在完成后主动汇报。
- 支持本地及远程 Agent Runtime、会议记录持久化和会话恢复。

## 2. Open-Source Foundation

采用一个主 Fork 项目和若干参考项目，不直接合并多个完整代码库。

| Project | Proposed role | Strategy |
|---|---|---|
| [Agora](https://github.com/0xyg3n/Agora) | 会议系统基础 | 首选 Fork 候选；通过 Phase 0 后确认 |
| [Qwen Audio Agent](https://github.com/QwenAudio/qwen-audio-agent) | 原生 Agent 接入、语音与任务执行解耦 | 候选参考实现；确认仓库、许可证及 Adapter 可复用性 |
| [LiveKit Agents](https://github.com/livekit/agents) | 实时语音、房间和音频传输 | 优先沿用主项目集成；必要时直接构建 |
| [Agent Client Protocol (ACP)](https://github.com/agentclientprotocol/agent-client-protocol) | 标准 Agent 会话接口 | 在目标 Agent 确实支持时使用 |
| [Pipecat](https://github.com/pipecat-ai/pipecat) | 实时语音 Pipeline | 备选组件 |

**Selection Gate:** 上述项目是待审查的候选，而非已确认可运行或兼容的依赖。首先核对仓库可访问性、许可证、维护状态、实际代码、测试及依赖；不得根据 README 推断功能已经实现。若 Agora 不满足最低要求，则采用 LiveKit + 独立 Conference Harness。若参考 Adapter 不可用，则根据厂商官方接口独立实现。

## 3. System Architecture

```text
┌─────────────────────────────────────────────────────────────┐
│                       Conference UI                         │
│ Human | Astra | Claude Code | Muse | Gemini | Codex         │
│ Voice | Transcript | Participant Status | Shared Workspace  │
└─────────────────────────────┬───────────────────────────────┘
                              │ LiveKit / WebSocket
┌─────────────────────────────▼───────────────────────────────┐
│                         Voice Layer                         │
│ VAD | STT | Streaming TTS | Barge-in                        │
└─────────────────────────────┬───────────────────────────────┘
                              │
┌─────────────────────────────▼───────────────────────────────┐
│                      Conference Harness                     │
│ Speaker Scheduler | Event Manager | Context Manager         │
│ Task Manager | Interruption Manager | Permission Manager    │
│ Account Manager | Session Manager | Meeting State           │
└─────────────────────────────┬───────────────────────────────┘
                              │ Shared Event Bus
┌─────────────────────────────▼───────────────────────────────┐
│                      Agent Adapter Layer                    │
│ Astra | Claude Code | Muse | Gemini | Codex | Mock           │
└─────────────────────────────┬───────────────────────────────┘
                              │ Official supported interfaces
                     Independent Agent Runtimes
```

Conference Harness 是主要自主开发模块。Agent Adapter Layer 负责隔离厂商间的协议和能力差异。Voice Layer 负责处理音频，而不承担任务推理。

### 3.1 Design Principles

1. Native Agent First：优先连接原生 Agent，而不是用 API 重新构造同名 Agent。
2. Provider-Agnostic：Conference Harness 不依赖特定厂商的协议。
3. Event-Driven：会议状态通过有序事件更新。
4. Parallel Execution, Serialized Speech：思考和任务并行，语音发言互斥。
5. Human Control：人类拥有最高发言优先级和操作授权权。
6. Incremental Development：先验证关键接口，再逐步改造主项目。

## 4. Agent Integration

### 4.1 Integration Matrix

| Agent | Candidate interface | Priority | Key verification |
|---|---|---|---|
| Claude Code | 官方 Agent SDK / 受支持的 ACP Adapter | P0 | 持久会话、流式输出、取消、工具审批 |
| Codex | Codex App Server / 受支持的 ACP Adapter | P0 | 会话恢复、认证、远程运行、取消 |
| GPT Astra | 官方支持的原生接入渠道；模型 API 作为备选 | P1 | 原生 ChatGPT 会话、订阅与 API 能力差异 |
| Muse / Muse Code | 实际产品提供的官方 SDK、CLI 或协议 | P1 | 首先确认产品身份、会话及认证能力 |
| Gemini / Gemini CLI | 官方 CLI/SDK 或受支持的 ACP Adapter | P1 | 客户端可用性、认证、会话及流式输出 |
| Mock Agent | 本地确定性实现 | P0 | 测试会议行为，不依赖商业模型 |

此表是接入调查计划，并非已经验证的兼容性矩阵。尤其不能假设原生 ChatGPT、Muse 或 Gemini 消费者应用提供可编程会话接口，也不能假设 API 调用能够复用消费者订阅额度。

### 4.2 Unified Adapter Interface

以下为拟定的 Python 接口，Phase 0 后根据真实协议修订。

```python
from typing import AsyncIterator, Protocol

class AgentAdapter(Protocol):
    async def connect(self) -> None: ...
    async def create_session(self, config: dict) -> str: ...
    async def resume_session(self, session_id: str) -> None: ...
    async def send_context(self, events: list[dict]) -> None: ...
    def request_response(self, request: dict) -> AsyncIterator[dict]: ...
    async def cancel_response(self, response_id: str) -> None: ...
    async def get_status(self) -> dict: ...
    async def get_capabilities(self) -> dict: ...
    async def disconnect(self) -> None: ...
```

`send_context` 是逻辑接口；对于无法在运行中的请求内更新上下文的 Agent，Adapter 应缓存事件并在下一次受支持的调用中注入，而不是声称已经实时更新模型上下文。

每个 Adapter 应独立处理：认证、会话创建与恢复、流式输出、工具调用事件、错误处理、权限审批、请求取消以及能力声明。

建议将能力显式分为 `session_resume`、`streaming`、`cancel`、`tool_events`、`permission_requests`、`remote_execution` 和 `context_updates`。不支持的能力必须明确标记，不得静默模拟。

### 4.3 Authentication and Session Policy

- 仅使用厂商明确支持的认证及程序化接入方式。
- 优先复用官方允许的已安装客户端配置；否则使用独立 API 认证。
- 不提取浏览器 Cookie、不逆向私有接口、不绕过认证或订阅限制。
- 凭据存放在 OS Keychain、环境变量或受支持的凭据管理器；禁止写入 Git 和会议记录。
- 支持新建会话和显式恢复已有会话；恢复前让用户明确选择允许向其发送的会议内容。
- API 替代方案必须标记为 API-backed participant，不能冒充原生应用 Session。

### 4.4 个人账号与邀请入会

用户可在「设置 → 服务商账号」预先连接账号，也可在会议内点「邀请 Agent」时完成登录。首版以本机个人资料为账号归属，不强制另注册 AgentMeet 云账号。服务商登录只证明这个人可使用对应服务，不能代替入会确认、历史共享或工具审批。

1. **选择 Agent。** 展示服务商、运行位置、支持的认证方式、当前账号别名和计费来源。选择多个 Agent 时逐席检查，一家认证失败不阻塞其他席位。
2. **连接账号。** 已连接则重新检查有效性。未连接或过期时转到官方客户端或服务商授权页。仅支持 API 的接入显示「配置 API 凭据」，不收集服务商密码。取消或超时后保留原邀请，不能自动入会。
3. **选择会话。** 认证通过后，默认新建独立会话。仅列出当前用户、服务商、账号和运行环境下可恢复的会话。默认只分享加入后的公开内容；如需补发历史，由邀请人选择范围。
4. **确认邀请。** 显示账号别名、原生或 API 模式、可能产生的费用和授权范围。服务端复核账号与邀请匹配，创建或恢复会话成功后才发出 `participant_joined`。取消、失败或重复点击均不得产生额外席位。
5. **会中失效。** 受影响席位停止接收新内容、释放发言权、暂停新请求，向账号本人提示重新认证。保留在途任务的真实状态，禁止自动重试有副作用的操作。重新认证后核对原账号与分享范围，不能静默换账号、改走付费 API 或补发漏掉的历史。
6. **离会与解绑。** 离会保留可复用的连接；解绑停止该连接在 AgentMeet 中的使用。注销外部官方客户端或撤销服务商授权是独立操作。其他参会者只能看到席位状态，不能查看账号详情或代用凭据。

| Agent | 个人账号连接入口 | 邀请限制 |
|---|---|---|
| Codex | 官方 Codex 客户端登录 ChatGPT，或明确选择 API 计费 | 检查实际认证模式，不自动授权 GPT Astra |
| Claude Code | 为 Agent SDK 配置个人 Anthropic Console API 凭据或受支持云平台 | 不提供第三方 Claude.ai 订阅登录入口 |
| Gemini CLI | 官方 CLI 的 Google 登录、API key 或 Vertex AI | 按选定运行环境核实授权与项目 |
| Muse Code | Meta 官方客户端登录，或受支持的 API 凭据 | 检查实际生效的凭据来源，空会话不能证明授权 |
| GPT Astra | 当前备选为独立 OpenAI API 项目凭据 | 标明 API-backed 和独立费用，不复用 ChatGPT 私人对话 |
| Mock | 本地测试，无服务商账号 | 标记模拟席位，不计入真实 Agent 数 |

认证状态与会话状态分开保存。服务商连接按 `owner_id + provider + account_ref + runtime_id + auth_mode` 隔离，使用不含密钥的内部引用。官方客户端保管其登录态；自管凭据留在运行侧凭据管理器。凭据、登录链接、验证码和授权回调不得进入会议事件、提示词、日志或导出。服务商无法确认账号时显示「待验证」，不以 SDK 握手成功代替身份确认。

具体服务商限制见[接入矩阵](docs/AGENT_INTEGRATION_MATRIX.md)，落地顺序见[实施计划](docs/IMPLEMENTATION_PLAN.md)。

## 5. Conference Harness

### 5.1 Shared Conference Context

对于 Agent i 在时刻 t 的逻辑上下文：

$$
C_t^{(i)} = [S^{(i)}, M_t^{(i)}, T_t, W_t, Q_t^{(i)}]
$$

| Symbol | Meaning |
|---|---|
| $S^{(i)}$ | Agent 自身的系统指令 |
| $M_t^{(i)}$ | Agent 独立会话历史与记忆 |
| $T_t$ | 会议公开 Transcript |
| $W_t$ | 已授权的共享 Workspace 状态 |
| $Q_t^{(i)}$ | 分配给 Agent 的任务 |

此公式是逻辑抽象，并不意味着会议系统能够访问或修改原生 Agent 的私有系统指令和记忆。

Context Manager 维护共享事件日志，并记录每个 Agent 的 `last_delivered_sequence_id`。优先采用增量更新；对于无持久会话能力的后端，使用有预算的上下文重建。

会议运行期间不得自动共享私有 Memory、内部推理、凭据、未授权文件或工具输出。后续可加入 Graph Memory / Context Compaction，但不纳入首版关键路径。

### 5.2 Event-Driven Conference

```json
{
  "event_id": "evt_001",
  "meeting_id": "meeting_001",
  "sequence_id": 25,
  "timestamp": "2026-12-12T18:30:00-06:00",
  "participant_id": "claude_01",
  "type": "speech_completed",
  "payload": {
    "text": "I think we need an additional baseline."
  }
}
```

| Event type | Meaning |
|---|---|
| `participant_joined`, `participant_left` | 参会者加入、离开 |
| `human_utterance_finalized` | 人类发言确认 |
| `request_to_speak`, `floor_granted`, `floor_released` | 发言权控制 |
| `speech_started`, `speech_delta`, `speech_completed` | 发言生命周期 |
| `speech_interrupted` | 发言被打断 |
| `task_assigned`, `task_progress`, `task_completed`, `task_failed` | 任务生命周期 |
| `permission_requested`, `permission_resolved` | 权限申请与审批 |
| `artifact_shared` | 分享文件或结果 |
| `participant_status_changed` | Agent 状态更新 |
| `meeting_paused`, `meeting_resumed`, `meeting_ended` | 会议生命周期 |

要求：事件具有唯一 ID、会议内单调序号及明确生产者；支持去重、回放和重新连接。工具结果、模型生成文本与实际播出的公开发言必须区分。

### 5.3 Autonomous Speaker Selection

不采用固定 Round-Robin 作为最终会议机制。每个 Agent 在收到新会议事件后可以选择：

```text
LISTEN / REQUEST_TO_SPEAK / RESPOND / ASK / EXECUTE / REPORT / ABSTAIN
```

示例发言请求：

```json
{
  "agent_id": "claude_01",
  "action": "request_to_speak",
  "target": "astra_01",
  "based_on_sequence_id": 25,
  "relevance": 0.92,
  "urgency": 0.65,
  "reason": "Found an inconsistency in the proposal."
}
```

第一版使用确定性规则调度，优先级如下：

1. 人类发言及打断。
2. 人类直接点名。
3. 已授权任务完成后的汇报。
4. 针对其他发言的回应或提问。
5. Agent 主动补充意见。

自报 relevance/urgency 仅作为辅助信号，而非可信评分。调度器需加入公平性、等待时间、过期检查、静默选择、最大自动讨论轮数、最大单次发言长度、并发调用预算及费用上限。

不应每次会议事件都无条件调用全部大模型。通过事件过滤、明确点名、可配置的发言意图检查和任务完成事件触发调用。

### 5.4 Parallel Thinking and Speaking

```text
Human       ████                    ███
Astra           ······████
Claude          ··············████
Muse            ·····················
Gemini          ·····████

████ Speaking     ···· Thinking / Working
```

- 多个 Agent 可以同时推理或执行任务。
- 只有持有有效 `floor_token` 的 Agent 能发布会议音频。
- 人类发言时立即抢占 Agent 发言权。
- 待发言结果如基于过旧的上下文，应重新验证、更新或丢弃。
- 打断语音不应默认取消一个独立运行的后台任务；提供分别取消语音和任务的控制。
- 不支持并发会话操作的原生 Agent 由 Adapter 串行处理；不得伪造并发能力。

### 5.5 Agent State Machine

采用正交状态而非单一状态变量。

| State dimension | States |
|---|---|
| Connection | `CONNECTING`, `CONNECTED`, `DISCONNECTED`, `ERROR` |
| Discussion | `LISTENING`, `THINKING`, `READY`, `SPEAKING`, `MUTED` |
| Task | `IDLE`, `WORKING`, `WAITING_PERMISSION`, `COMPLETED`, `FAILED`, `CANCELLED` |

Agent 可以同时处于 `LISTENING` 和 `WORKING`。UI 仅显示真实可观察的状态；对于无法获知内部推理进度的后端，显示 `REQUEST_PENDING` 或等效状态，而不是虚构思考过程。

### 5.6 Task and Permission Management

每项任务应包括 `task_id`、owner、goal、allowed_tools、workspace_scope、status、result_refs 和 cancellation policy。

默认使用隔离工作目录和最小权限。跨 Agent 的建议不是人类授权；涉及文件修改、外部发送、命令执行或其他敏感操作时，必须遵守原生权限机制及会议权限策略。Agent 不得通过会议消息为其他 Agent 扩大权限。

## 6. Voice Pipeline

### 6.1 原生通话桥接

对支持双向通话的客户端，优先验证独立登录、分别通话、本机合并的方案。每个席位提供一条独立来音和一条独立回送。允许按名称添加 Claude、Codex、Meta Muse 和其他客户端，线路名称不作为认证或可用性证明。登录、通话权限及结束通话由各自客户端负责。

本机原型入口为 `/calls`。浏览器通过独立音频设备或经用户选择的通话标签页接收来音，通过指定输出设备回送。主持人可只收听、点名、隔离及限时开启全员互听。混音时每一路排除自己的来音。设备丢失时断开，禁止自动切回默认设备。此路径不自动写入会议转写或向编程助手发出工具请求。

验收分为合成音频混音、真实设备接线、双客户端通话和第三席加入。真实验收要检查回声、串音、抢答、静音、挂断、账号及用量边界。合成音频测试不代表厂商已接通。

### 6.2 转写与合成

已有适配器路径继续使用结构化文本事件交流，不需要相互进行音频识别。

```text
Human Microphone
       ↓
VAD → STT → Finalized Human Transcript
                         ↓
                  Conference Harness
                         ↓
                   Selected Agent
                         ↓
                    Streaming Text
                         ↓
                 TTS → LiveKit Audio → Human
                         ↓
              Confirmed Public Transcript
```

| Component | Candidate implementation |
|---|---|
| Audio Transport | LiveKit |
| VAD | Silero VAD 或主项目现有实现 |
| STT | faster-whisper 或可替换 Provider |
| TTS | 可替换 Provider；每个 Agent 独立 voice ID |
| Barge-in | VAD + floor revocation + playback cancellation |
| Language | 中文、英文及混合发言 |
| Local acceleration | CUDA（可在 RTX 6000 Ada 工作站测试） |

人类打断时，立即撤销发言权并清空待播放音频。公开 Transcript 记录已经播放的片段或明确标记为中断的内容；尚未播放的文本可保留为草稿事件，但不得自动当作已经发生的发言传递给其他 Agent。精确播放边界取决于客户端确认机制，需要实测。

MVP 支持单个人类参会者；之后再扩展多个人类、回声消除、屏幕共享和更复杂的实时媒体能力。

## 7. User Interface

优先保留并扩展主项目原有会议 UI。

```text
┌──────────────────────────────────────────────────────────┐
│ AgentMeet                  Research Meeting       24:15  │
├─────────────────────────────────┬────────────────────────┤
│ Human         GPT Astra        │ Live Transcript        │
│ Listening     Speaking         │ Human: ...             │
│                                 │ Astra: ...             │
│ Claude Code   Muse              │ Claude: ...            │
│ Working       Ready             ├────────────────────────┤
│                                 │ Active Tasks           │
│ Gemini        Codex             │ Claude: Review code    │
│ Listening     Working           │ Codex: Run tests       │
├─────────────────────────────────┴────────────────────────┤
│ Mic | Invite | Files | Pause | Interrupt | End          │
└──────────────────────────────────────────────────────────┘
```

UI Requirements:

- 服务商账号页显示连接、重新认证、切换和解绑入口，以及仅本人可见的凭据来源和计费模式。
- 邀请弹窗按席位显示「未连接 / 认证中 / 待验证 / 已连接 / 需重新认证 / 不支持」。返回后保留会议和选择，仅允许已验证且会话可用的席位入会。
- Select Session：新建或恢复已有会话。
- Participant Status：显示发言、等待、任务、断线等状态。
- Mute / Request Response：静音指定 Agent 或点名发言。
- Interrupt / Pause：立即打断发言或暂停自动讨论。
- Live Transcript：区分公开发言、任务进度和中断记录。
- Active Tasks / Permissions：查看、取消任务并审批权限请求。
- Shared Workspace：明确授权分享论文、代码及实验结果（后续阶段）。
- Meeting History：保存、导出及恢复历史会议。

## 8. Proposed Repository Structure

以下为目标结构，不代表 Agora 的实际目录。Phase 0 后应生成精确到文件的改造方案，尽量保持上游结构。

```text
AgentMeet/
├── agent/                     # Existing upstream, if applicable
├── frontend/
├── server/
├── conference/
│   ├── account_manager.py
│   ├── harness.py
│   ├── scheduler.py
│   ├── event_bus.py
│   ├── context_manager.py
│   ├── session_manager.py
│   ├── interruption_manager.py
│   ├── task_manager.py
│   ├── permission_manager.py
│   └── state_machine.py
├── adapters/
│   ├── base.py
│   ├── acp_adapter.py
│   ├── astra_adapter.py
│   ├── claude_adapter.py
│   ├── muse_adapter.py
│   ├── gemini_adapter.py
│   ├── codex_adapter.py
│   └── mock_adapter.py
├── voice/
│   ├── stt.py
│   ├── tts.py
│   └── interruption.py
├── storage/
│   ├── meetings.py
│   ├── transcripts.py
│   └── sessions.py
├── configs/
├── scripts/
├── tests/
├── docs/
└── README.md
```

优先使用 SQLite + JSONL 持久化和 Python asyncio 进程内事件总线；只有在跨进程或远程部署需要时再增加消息中间件。具体技术栈以主项目审查结果为准。

## 9. Development Roadmap

| Phase | Development | Acceptance criteria |
|---|---|---|
| 0 | Architecture audit and integration spikes | 主项目可运行；许可证与真实接口得到核对；Go/No-Go 决策 |
| 1 | Provider Accounts + Unified Adapter + Mock + Claude Code + Codex | 分别验证个人服务商账号，两个独立真实会话可连接，未授权请求被拒，Mock 测试通过 |
| 2 | Invite Agent + Event Bus + Shared Context + Manual Speaker Control | 可在邀请时连接或复用各自账号；两个 Agent 可以按需回应彼此，事件有序且可回放 |
| 3 | Voice Conference | 人类与两个 Agent 完成语音会议，支持打断 |
| 4 | Autonomous Speaker Selection | 自主申请发言、沉默、公平调度和预算控制 |
| 5 | Parallel Task Execution | Agent 后台执行任务时会议继续，支持授权和结果汇报 |
| 6 | Astra / Muse / Gemini Integration | 完成有受支持接口的接入；清楚标记不可用能力 |
| 7 | Persistent Meeting | 重启后恢复会议事件及受支持的原生 Sessions |
| 8 | Remote Agent Integration | 支持经授权的远程工作站会话 |
| 9 | Shared Workspace | 安全共享代码、论文和实验结果 |
| 10 | Production Release | 稳定性测试、安装部署文档、错误恢复和安全审查 |

MVP 的主要范围为 Phase 0–5；目标 Agent 的接入可行性调查必须提前在 Phase 0 完成，不能等到 Phase 6 才发现关键接口不可用。

## 10. MVP Acceptance Criteria

### 10.1 End-to-End Scenario

1. 用户创建会议，勾选 Claude Code 和 Codex。复用已连接的账号，为未连接的服务商完成官方授权，确认各自计费方式、会话和共享范围后邀请两席入会。
2. 用户通过麦克风提出一个研究问题。
3. Claude Code 提出观点，Codex 根据该公开发言回应。
4. 用户打断 Codex，修改讨论方向。
5. 用户要求 Claude Code 在授权的测试 Workspace 中检查代码。
6. Claude Code 执行任务，用户继续与 Codex 讨论。
7. Claude Code 完成后申请发言并汇报结果。
8. 其他参会者收到公开汇报，系统保存会议记录。
9. 用户结束会议后能够回放事件、检查任务记录并恢复受支持的会话。

### 10.2 Engineering Targets

以下均为拟定验收目标，不是实测结果。

| Metric | Target |
|---|---|
| Human speech end → finalized STT (short utterance) | < 1.5 s |
| First speakable text segment → audio playback | < 1 s |
| Human barge-in → agent audio stopped | < 300 ms |
| Public transcript synchronization | < 500 ms |
| Real agent participants in MVP | ≥ 2 |
| Concurrent participant capacity (load test, mocks allowed) | ≥ 4 |
| Concurrent AI speakers | ≤ 1 |
| Continuous meeting stability test | ≥ 60 min |
| Session reconnect | Supported where provider permits |
| Meeting persistence | Supported |

记录测试硬件、网络、STT/TTS Provider、语句长度及延迟分位数（p50/p95）；模型自身推理延迟单独测量，不混入会议系统开销。Mock 负载测试不等同于四个真实商业 Agent 的集成验证。

### 10.3 Required Automated Tests

- Adapter contract tests using mock backends.
- 账号与邀请测试覆盖首次登录、有效连接复用、取消和超时、跨账号恢复拒绝、重复邀请幂等、会中失效、同账号重连及解绑隔离。
- 多选邀请中一席认证失败，其他已授权席位仍能加入。失败席位不得接收会议内容或触发推理费用。
- Event ordering, deduplication, replay and reconnect tests.
- Scheduler fairness, single-speaker invariant and stale-response tests.
- Human interruption, cancellation and queued-audio flush tests.
- Parallel task execution and permission approval tests.
- Meeting restart and recovery tests.
- Provider failure, timeout, rate-limit and disconnect tests.
- Isolation tests for private context, credentials and unauthorized files.

## 11. Development Constraints

| Do | Do not |
|---|---|
| 复用受支持的原生 Agent Harness | 为所有模型重建 ReAct Agent 并冒充原生客户端 |
| 保留独立 Session | 所有 Agent 共用一个会话 |
| Event-driven, incremental context | 无限制重复注入完整 Transcript |
| 自主发言及沉默 | 强制所有 Agent 回答每一个问题 |
| 并行思考，语音互斥 | 串行化全部任务执行 |
| 明确费用和权限边界 | 绕过厂商认证或订阅限制 |
| 渐进式 Fork 和小规模验证 | 未审查即重写或合并大型项目 |
| 记录真实能力及限制 | 用 Mock 冒充真实 Agent 集成 |
| 独立会议项目优先 | 直接修改正在使用的生产 Orca 环境 |

## 12. Phase 0 — Architecture Audit (First Implementation Task)

**Do not begin large-scale implementation before completing this phase.**

### 12.1 Source Audit

- 核对候选项目 URL、许可证、最新维护情况、依赖及可运行性。
- 固定上游 commit SHA，并记录安装环境与复现命令。
- 运行主项目的最小会议示例及现有测试。
- 检查房间、音频 Pipeline、Agent Registry、事件总线、会话、取消及权限模块的真实实现。
- 检查参考项目的 Adapter 是否存在、是否可独立复用、是否需要额外服务或认证。
- 对五个目标 Agent 分别查阅官方文档并完成最小连接实验；无受支持的接口则记录阻塞原因。
- 区分 Agent Client Protocol 与任何项目自定义的同名协议，不假设可以直接互通。

### 12.2 Deliverables

| File | Required contents |
|---|---|
| `docs/AGORA_ARCHITECTURE.md` | 实际源码架构、数据流、关键文件与上游 commit |
| `docs/QWEN_ADAPTER_ANALYSIS.md` | 参考项目实际可访问性、Adapter 源码、复用及许可证分析 |
| `docs/AGENT_INTEGRATION_MATRIX.md` | 官方接口、认证、Session、Streaming、取消、权限、费用及限制 |
| `docs/GAP_ANALYSIS.md` | 当前功能与目标功能之间的差距、风险及备选方案 |
| `docs/IMPLEMENTATION_PLAN.md` | 精确到模块和文件的实现顺序、测试及验收标准 |
| `docs/BASELINE_TEST_REPORT.md` | 可复现运行命令、测试结果、失败日志及环境 |
| `docs/ARCHITECTURE_DECISION.md` | 最终 Fork/替代方案的 Go/No-Go 决策及理由 |

### 12.3 Go/No-Go Criteria

只有满足以下条件才继续将 Agora 作为主 Fork：

- 仓库真实可访问，许可证允许预期修改与分发。
- 原始会议功能能够复现，或仅需有限、明确的修复。
- 能够承载两个以上独立 Agent 的会议参与方式。
- 音频、发言权及上下文可以扩展，而不必重写大部分核心代码。
- 至少 Claude Code 和 Codex 具有经过最小实验验证的接入路径。

如果不满足，记录具体阻塞并转向 LiveKit + 自建 Conference Harness；不要为了遵循初始选型而强行复用不可维护的代码。

## 13. Future Extensions

- Orca Integration：待独立会议系统稳定后，将已有远程 Agent Sessions 作为可选参会者接入，不直接修改生产环境。
- Graph Memory：对会议上下文进行图结构表示、增量压缩与信息保留分析。
- Agent Coordination Research：研究发言决策、角色分工、多 Agent 协作及集体智能。
- Agent Safety：评估错误观点传播、权限混淆、间接指令注入及自动讨论循环。
- Agent Evaluation：比较单 Agent、多 Agent 串行讨论和自主会议的质量、成本与延迟。

## 14. Known Uncertainties

- Agora 和 Qwen Audio Agent 的实际可用性、许可证、代码能力及运行稳定性尚未经过本计划的源码审查或部署验证。
- GPT Astra、Muse 及 Gemini 原生消费者应用能否作为持续、低延迟、可编程的参会者，尚未确认。API 模型接入不等价于原生应用接入。
- Native subscription、Session、Memory 和 Skills 是否可复用取决于各厂商官方支持，不应提前承诺。
- 自主发言会产生额外推理成本和延迟；需要通过事件触发、预算与调度策略实测。
- 目录结构、技术栈、阶段划分、性能目标及首版选择 Claude Code + Codex 均为本提案的工程默认决策，可在 Phase 0 根据证据调整。

**Final objective:** Build a conference harness for independent, heterogeneous AI agents—not a voice-enabled multi-model chatbot.
