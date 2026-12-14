# 五个目标 Agent 的接入证据

核对日期为 2026-12-12。版本和复测方法见[基线报告](BASELINE_TEST_REPORT.md)。以下区分官方接口声明、进程响应和模型响应。实验以空白用户配置运行，未复制任何现有登录态，未提交推理请求。不能据此判断用户日常客户端是否已登录。

## 客户端通话 · 2026-12-13

本机 `/calls` 支持四位助手和主持人。已用合成音频验证五方混音，并模拟多条独立线路下的邀请、隔离和退出。未完成真实五方通话。

| 客户端 | 可核实的能力 | 待验证 |
|---|---|---|
| [Meta Muse](https://ai.meta.com/muse) | 有语音模式，[可用性取决于地区](https://www.meta.com/en-gb/help/superintelligence/1331373868832401/)。与下方 Muse Code 的编程会话分开 | 当前账号、设备和客户端能否单独收发音频 |
| [Gemini Live](https://antigravity.google/docs/cli/commands/voice/) | Windows 上使用 Antigravity CLI 1.5.30 的 Google 登录和本机双向音频。已验证按钮邀请、合成中文语音收发和断开，保留手动接入 | 依赖当前版本的 CLI 终端状态及音频帧格式。多服务商真实互听仍需实测 |
| [Claude](https://support.claude.com/en/articles/11101966-use-voice-mode) | 官方客户端提供语音模式 | 独立麦克风选择、双向回声和持续通话 |
| [Codex](https://github.com/openai/codex/blob/main/codex-rs/app-server-protocol/src/protocol/v2/realtime.rs) | 已接入本机 CLI 0.177.4 的实验性实时音频协议。以绑定账号验证了 WebRTC v3 建连及收发静音包，浏览器回环测试覆盖互听与退出 | 真实语音应答和多服务商互听仍需实测 |

## 连接实验

| 产品与选定路径 | 实测最后成功点 | 未验证或受阻项 |
|---|---|---|
| Claude Code · P0 | Python `claude-agent-sdk 0.2.193` 使用自带 CLI。`ClaudeSDKClient.connect` 初始化成功，`get_server_info()` 返回 5 个模型选项。禁工具、无配置来源 | 选项数不代表账户模型权限。未发 `query`，未得到模型回包或可跨进程恢复的 session ID |
| Codex · P0 | `codex-cli 0.177.3` 的 App Server 经 stdio 完成 `initialize → initialized → account/read → thread/start`。账户为空，返回有效临时 thread ID，模型字段为 `gpt-6.3-astra` | 临时线程为只读沙箱，未启动 turn，未验证模型可用性、恢复或审批 |
| GPT Astra · P1 | 对 `gpt-6.3-astra` 和 `gpt-6.2-astra` 执行无凭据模型元数据 GET，均返回 HTTP 401。Codex 也报告了前者的名称 | 只证实到达鉴权边界。未找到把现有 ChatGPT 私人对话、记忆和订阅作为可编程参会者载入的公开接口。API 备选必须标注 `API-backed`，不能把 Codex 线程重复计作第二位参会者 |
| Muse / Muse Code · P1 | 按 Qwen 目录及官方 SDK，将候选限定为 Meta Muse Code。Windows `1.4.28-R10562.1` 与 `@muse-code/sdk 1.4.28` 通过 `muse serve` 完成 MSP 初始化，返回 `durable`，`startSession` 成功 | 只建空会话，未运行 turn 或断线重连。若目标是其他同名产品，本结论不适用 |
| Gemini CLI · P1 | `@google/gemini-cli 0.73.0 --acp` 返回协议 1、`loadSession=true`，列出 oauth-personal、gemini-api-key、vertex-ai、gateway | `session/new` 返回 `-32000 Gemini API key is missing or not configured.`。没有新建或加载真实会话，不能推断 Gemini 消费者应用支持接入 |

**P0 结论。** 两个本地程序化入口得到实证。两位已认证的真实 Agent 同会对答仍是 Phase 1 的验收项。按此证据，不能报告“五个 Agent 均已接通”。

## 协议映射和费用边界

下表给出后续实现依据。除上表结果外，均为接口能力或设计选择，运行时应协商或探测。版本、组织策略和地区可能影响可用性。

| 接口 | 认证与计费 | 会话与增量输出 | 取消、工具和审批 |
|---|---|---|---|
| [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) | 产品集成按[认证条款](https://code.claude.com/docs/en/legal-and-compliance)使用 Console API key 或受支持云平台，按模型与云服务计费。不得收集订阅 OAuth 令牌 | 每席独立 client，保存返回的 [session ID 并显式 resume](https://code.claude.com/docs/en/agent-sdk/sessions)。开启 [partial messages](https://code.claude.com/docs/en/agent-sdk/streaming-output)，只提取允许公开的文本，不重复消费最终消息 | [Python 接口](https://code.claude.com/docs/en/agent-sdk/python)提供 `interrupt()`。结合工具事件、[权限模式与 can_use_tool](https://code.claude.com/docs/en/agent-sdk/permissions)，防止预先允许的操作跳过会议审批 |
| [Codex App Server](https://learn.chatgpt.com/docs/app-server) | [官方登录](https://developers.openai.com/codex/auth/)支持客户端管理的 ChatGPT 登录或 API key。前者受计划与工作区规则约束，后者按 API 用量计费 | 通常用持久 `thread/start`、`thread/resume`，`turn/start` 后监听 `item/agentMessage/delta` 与 `turn/completed`。本次专用 ephemeral 模式不用于恢复 | `turn/interrupt` 带 threadId 与 turnId，等待终态。命令、文件与权限请求按请求 ID 响应，默认拒绝超范围操作。stdio 仅本机验证，远程另验 |
| [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) / [6.2](https://developers.openai.com/api/docs/models/gpt-6.2-astra) | API 项目密钥与模型授权。6.3 标准文本输入/输出页面报价分别为每百万 token 8/40 美元，缓存、长上下文、工具与服务等级另核 | [Responses 会话状态](https://developers.openai.com/api/docs/guides/conversation-state)用 conversation 或 previous_response_id 关联，[SSE](https://developers.openai.com/api/docs/guides/streaming-responses)收文本增量。与 ChatGPT 会话分开存储 | [后台模式](https://developers.openai.com/api/docs/guides/background)支持取消后台响应，普通断流不保证服务端停止或免计费。函数执行和授权由应用控制，默认不开托管工具 |
| [Meta Muse Code](https://dev.meta.ai/docs/muse-code) | [浏览器登录或 META_API_KEY](https://dev.meta.ai/docs/muse-code/auth)，脚本优先 API key。按量和订阅有各自条件 | [MSP SDK](https://meta-models.github.io/muse-code-sdk/)的 session、turn、增量事件和恢复。根据握手中的 durability 决定是否允许恢复 | 按 turn ID 取消并等待结束，逐项返回 approval。Windows 部分交互功能有限，官方列明语音输入与 session messaging 不可用。AgentMeet 可独立承担语音 |
| [Google Gemini CLI ACP](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/acp-mode.md) | [登录、Gemini API key 或 Vertex AI](https://geminicli.com/docs/get-started/authentication/)，按账号、项目与所选平台的限额及价格管理，不承诺免费 | `initialize` 协商后按需认证，`session/new`、可选 `session/load`，`session/prompt` 和 `session/update` 处理消息、工具进度 | [ACP](https://agentclientprotocol.com/protocol/overview) 的 `session/cancel`、`session/request_permission`，需验证实际拒绝与取消后的终态。拒绝未知客户端文件或终端请求 |

## 个人账号的连接与邀请

按[开发计划第 4.4 节](../AgentMeet_Development_Plan.md#44-个人账号与邀请入会)，登录结果只返回给发起邀请的个人资料。每个 Agent 单独展示当前连接来源。首版的[本机检查命令](IMPLEMENTATION_PLAN.md#已有的本机账号检查)只覆盖 Codex 和 Claude 的部分认证方式。

- **Codex** 可从 [App Server](https://learn.chatgpt.com/docs/app-server) 调用 `account/read`。无可用账号时，本人主动发起 `account/login/start`，按 loginId 匹配 `account/login/completed`，再读账号并核对认证方式。取消时发 `account/login/cancel`，忽略迟到回调。收到 `account/updated` 重新检查已有绑定。解除 AgentMeet 绑定时不调用共享客户端的 `account/logout`。
- **Claude Code** 的第三方应用入口遵守 [Anthropic 认证限制](https://code.claude.com/docs/en/legal-and-compliance)。本机 Claude.ai 已登录不能作为 AgentMeet 的 SDK 接入凭据。第三方应用不能提供 Claude.ai 订阅账号登录或转用个人订阅令牌。
- **Gemini CLI、Muse Code 和 GPT Astra** 按上表分别实施。特别注意 [Muse Code 的凭据优先级](https://dev.meta.ai/docs/muse-code/auth)，环境 API key 优先于已保存的 key 和浏览器会话。若实际计费方式与用户选择不符，暂停邀请并提示切换。

## 交给 Phase 1 的最小复验

1. 在各自受支持的认证配置和独立空目录中，分别建立 Claude、Codex 持久会话。只发含不同随机标记的固定短问题，禁止访问工具和其他席位文件。记录首片段时间、终态、用量和脱敏的关联标识。
2. 重开客户端，用户选择恢复范围后核对各自标记。要求不能看到另一席的私有标记。取消长回复，验证终态且晚到片段不会播出。对一次隔离目录写请求执行拒绝，检查磁盘未变。
3. 仅在真实回合验证后开启对应能力。对五个后端，默认关闭运行中上下文注入和远程执行。`send_context` 先排队，下次允许的请求才送达。后台任务与发言使用不同取消域。无法区分时声明限制并串行化。
