# Agora 源码架构与运行边界

审计对象为 [0xyg3n/Agora @ d731f3063db98be8fbd747c59739b9bdef977b7c](https://github.com/0xyg3n/Agora/tree/d731f3063db98be8fbd747c59739b9bdef977b7c)，提交日期为 2026-04-06。路径相对该提交。运行命令与依赖补丁见[基线报告](BASELINE_TEST_REPORT.md)。

**核心观察**　一次会议的决策分散在每个 worker 的 `entrypoint` 闭包里。LiveKit 负责房间、媒体和派发。名册、路由、轮次和短期记忆由各个 worker 自行维护。两个席位可以独立收发音频，但无人持有整场会议唯一的发言状态。

## 一次发言经过哪些进程

```text
浏览器 App.tsx ── POST /api/token ──→ frontend/server.ts ── JWT / dispatch ──→ LiveKit
     │                                                                        │
     └─ LiveKitRoom + RoomAudioRenderer ←── WebRTC 音频、属性、lk.chat ──────┤
                                                 ┌────────────────────────────┘
                           每席独立的 agent/agent.py → AgentSession
                              │ 主席位订阅人声 → Silero → WhisperSTT
                              │ 最终转写 → lk.chat 回显 + lk.agent.chat 语音转发
                              │ 点名 / 组呼 / 延迟竞争 → 房间上下文 + 会话 ID
                              ├─ acp_bridge.py → Hermes HTTP / SSE
                              ├─ openclaw_bridge.py → Docker 内 CLI
                              └─ vision.py → 单独的视觉 API 分支
                                   ↓
                          文本分句队列 → session.say → EdgeTTS → LiveKit
                                   ↓
                        文本回显、显式轮次转发、局部缓存、可选 WebSocket 总线
```

图中只有本机房间、双 worker、问候和本地固定 HTTP 响应路径经过会议实测。没有使用麦克风、真实 Hermes、OpenClaw 或视觉推理。两次点名都收到了匹配的聊天文本及非静音音频。测试客户端没有向服务端回传播放进度。

### 房间与 UI

- [frontend/server.ts](https://github.com/0xyg3n/Agora/blob/d731f3063db98be8fbd747c59739b9bdef977b7c/frontend/server.ts#L598-L753) 为 Express 服务。`GET /api/agents` 使用 `AGENT_NAMES`，默认 Laira、Loki。`POST /api/token` 校验格式后签发 2 小时、可加入、发布、订阅及发数据的 JWT。自动派发默认关闭。手动派发用 `AgentDispatchClient`，另有 status、restart、kick 等入口。
- `frontend/src/App.tsx` 以 `agora-comms` 为默认房间，取得 token 后渲染 LiveKitRoom。`components/VoiceRoom.tsx`、`lib/agentTelemetry.ts`、`components/OpenClawEventsPanel.tsx` 组合 RTC 状态、属性及事件展示。`server.ts:753–828` 的 recent 和 WS stream 是进程内观测通道。它们不提供可回放会议账本。
- `server/docker-compose.yml` 使用 host 网络和 `livekit/livekit-server:latest`。`server/livekit.yaml` 绑定回环、HTTP 7880、RTC TCP 7881、UDP 50000–50200、自动建房、最多 20 人、关闭 TURN。实测用相同 YAML 与固定版本 Windows 原生服务端，未验证 Docker 或跨机网络。
- `server.ts:540–555` 在配置管理密钥时校验 `x-api-key`。令牌格式检查、管理路由认证、参会者角色授权和工具审批是四个独立问题。运行时仅监听回环，本次管理密钥临时生成。

### Worker、名册和会话

- [agent/agent_registry.py:44–85](https://github.com/0xyg3n/Agora/blob/d731f3063db98be8fbd747c59739b9bdef977b7c/agent/agent_registry.py#L44-L85) 从环境变量构造静态配置。Laira 为 primary，Loki 为 secondary，分别有容器、URL、voice、问候与延时。前端名单单独维护。`ACP_EXTRA_AGENTS` 用冒号切分，本次带端口 URL 丢失端口且 voice 被错置，见基线。
- [agent/agent.py:137–204](https://github.com/0xyg3n/Agora/blob/d731f3063db98be8fbd747c59739b9bdef977b7c/agent/agent.py#L137-L204) 以 `AGENT_NAME` 注册 `AgentServer.rtc_session`。每个 job 初始化 VAD、STT、NoOpLLM、TTS 和本地状态。`:377` 使用房间名加随机后缀生成会话标识。重建 job 会换 ID，`close_on_disconnect=False` 只能让存活的 job 跨人员离开继续工作。
- `:482–719` 及 [acp_bridge.py:103–113](https://github.com/0xyg3n/Agora/blob/d731f3063db98be8fbd747c59739b9bdef977b7c/agent/acp_bridge.py#L103-L113) 向 `/v1/chat/completions` 发送 `hermes-agent` 消息，携带 `X-Hermes-Session-Id`，可选 Bearer 与 SSE。`acp_protocol.py` 定义自有消息和分块。旧路由 `openclaw_bridge.py:215` 依赖 Docker、容器、OpenClaw 与其配置。视觉意图进入 `vision.py`，需要独立模型认证。
- `claude_llm_plugin.py`、`codex_llm_plugin.py` 和 `oauth_proxy.py` 不在上述主调用链。存在模型请求和本地认证材料处理代码，不等于 Claude Agent SDK 或 Codex App Server 已接通。未运行这些代理，后续不复用其认证逻辑。

### 输入、调度与输出

| 实现位置 | 真实行为 | 对 AgentMeet 的影响 |
|---|---|---|
| `agent.py:1336–1508`、`whisper_stt_plugin.py` | 主席位排除其他 Agent 音轨，副席位取消全部音频订阅。Silero 检测，faster-whisper 默认 small、CPU/int8、非流式，最终转写后再纠名、去重、回显和转发 | 适合集中转写。模型下载、混合语种及端到端时延仍待测 |
| `agent.py:1103–1298`、`runtime_utils.py` | 人类聊天与转写进入同一输入处理；`VOICE_RELAY` 转发语音，`TURN_RELAY` 携带计数和上次回答，组呼默认 4 轮。普通输入延迟竞争，点名直接命中 | 转发未指定下一位唯一持有者。第三位加入后不能依赖双人轮次逻辑保证只触发一次 |
| [agent.py:881–976](https://github.com/0xyg3n/Agora/blob/d731f3063db98be8fbd747c59739b9bdef977b7c/agent/agent.py#L881-L976) | 看远端属性，写入 speaking，等待 150 ms 再检查，冲突时 primary 优先。等待达到默认 20 秒的计数阈值后照常放行 | 没有原子授权、有效期或媒体出口校验。即使仍有其他席位讲话也有放行分支。这是代码路径判断，未声称观测到重叠 |
| `agent.py:516–644, 953–1008`、`edge_tts_plugin.py:16–82` | SSE 文本分句进入异步队列，逐句 `session.say`。TTS 声明非流式文本输入，实际调用 [Edge 在线合成](https://github.com/rany2/edge-tts)，分批解码 MP3 并输出 24 kHz 单声道 PCM | 文本离开本机。回显来自生成结果，未见按听众实际播放位置裁剪的确认机制 |
| `agent.py:1082–1122` | 新回应开始时调用 `session.interrupt()`，停止口令分支清轮次并广播 idle | 缺少统一撤销发言权、停止生产、清排队音频、丢弃晚到帧和独立任务取消的事务 |

### 上下文、事件与权限

`agent.py:199–344` 保存最多 8 条上下文，字符预算 1400，单条上限 180，按发送者和归一化前 100 字符去重。按房间及 Agent 写 JSONL，以本地 monotonic 时间记录。`acp_bus_client.py` 订阅房间、个人 topic，断开仍能运行。`acp_bus.py` 的 auth、subscribe、publish、recent 经 WebSocket 发送，按 topic 默认保留 100 条，只补时间戳。缓存、观测和总线各有用途，均没有会议级唯一序号、每席交付游标及一致恢复点。

`acp_bridge.py` 会发送提示预览等遥测。若采用新系统，应按事件类型限定可公开字段并在持久化前过滤。未发现可把工具请求与任务、目录、授权人、一次性决议和 native request ID 一一绑定的会议模块。详见[差距分析](GAP_ANALYSIS.md)。
