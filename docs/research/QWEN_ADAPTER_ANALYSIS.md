# Qwen Audio Agent 适配器审计

[QwenAudio/qwen-audio-agent @ bd84aa77ff93203becf548d93642868ed10d6246](https://github.com/QwenAudio/qwen-audio-agent/tree/bd84aa77ff93203becf548d93642868ed10d6246) 可公开读取，main 快照提交于 2026-12-08。`server/package.json` 版本 2.2.0，根目录规定 Node ^22.22.2、^24.15.0 或 ≥26、npm ≥10。下文相对 `server/src/backend/`，除非另指路径。

**建议采用协议与测试思路，保留独立实现。** 项目确有明确的后台协议边界。它支持把不同后端挂到自身网关。其执行单位是工作任务，默认的上下文、授权范围与运行目录也由网关定义。抽取一个文件无法获得独立 Python AgentAdapter。

## 从入口追到实际进程

| 层次 | 源文件和调用 | 复用判断 |
|---|---|---|
| 任务契约 | [backend-adapter-sdk.mjs](https://github.com/QwenAudio/qwen-audio-agent/blob/bd84aa77ff93203becf548d93642868ed10d6246/server/src/backend/backend-adapter-sdk.mjs) 导出 SDK 3.0.0、`defineBackendAdapter` 和一致性测试。`backend-port.mjs:35–46` 要求 describe、start、health、submit、status、cancel、respondAuthorization、respondInput、subscribe、close | 对照能力声明和错误语义。`submit` 给最终结果，增量事件由 subscribe 接收，调用方要用 owner 和 task 关联。可选 update 的入队应答不能当作模型已读 |
| 调度与恢复 | `adapters/acp/backend-adapter.mjs:501–551` 按配置和预期 session 恢复。`session-registry.mjs` 使用 VersionedJsonStore，`keyed-serial-executor.mjs` 提供按键串行。`turn-updates.mjs` 处理增量事件 | 借用显式恢复失败和按会话排队的边界。AgentMeet 显式恢复失败时必须报错，不可悄悄新建 |
| ACP 进程 | [process-client.mjs:238–270](https://github.com/QwenAudio/qwen-audio-agent/blob/bd84aa77ff93203becf548d93642868ed10d6246/server/src/backend/adapters/acp/process-client.mjs#L238-L270) 拉起子进程，使用 `@agentclientprotocol/sdk 1.8.0`、zod 及 NDJSON 流，注册 update、requestPermission、elicitation。`:508–765` 实现 new、按能力 resume/load、prompt、cancel 和关闭 | 可在 Node 单独包一层，但仍依赖内部 logger、包版本、配置、能力检查和错误类型。`_session/steering` 与 `craft/drainMidTurnQueue` 是扩展，不能当通用能力 |
| Claude / Codex | `adapters/acp/drivers/{registry,claude,codex}.mjs` 注册 profile，由根目录 `scripts/runtime/{claude-code-acp,codex-acp}.mjs` 选择外部进程；[shared/backend/catalog.mjs](https://github.com/QwenAudio/qwen-audio-agent/blob/bd84aa77ff93203becf548d93642868ed10d6246/shared/backend/catalog.mjs#L232-L290) 列出 `@agentclientprotocol/claude-agent-acp`、`@agentclientprotocol/codex-acp` | 启动器引用 latest，未随仓库固定完整运行时。需另装桥、兼容客户端和获得授权。Codex 可选自定义 provider 会改写模型路由，不能据驱动名称推断原生账户。P0 直接用原厂入口 |
| Muse Code | [adapters/muse/backend-adapter.mjs:228–277](https://github.com/QwenAudio/qwen-audio-agent/blob/bd84aa77ff93203becf548d93642868ed10d6246/server/src/backend/adapters/muse/backend-adapter.mjs#L228-L277) 动态加载 SDK，`spawnMspConnection → initialize → MuseClient`。`:460–514, 793–889` 按 owner 建会话，处理审批，取得 turnId 后定向取消 | 依赖 Meta CLI 和 SDK，调用模型前还需认证。MSP 是独立协议。本次另用官方 SDK 完成空会话握手，不依赖 Qwen 服务 |
| 授权 | `adapters/acp/permission-broker.mjs:112–157` 维护待决项，full 或内部工具有自动选择分支。Muse 的 full 模式会传 allowAll | 只参考 ID 绑定、超时和撤销机制。会议消息与工具名不足以证明授权。审批限特定任务、动作、工作区和有效期，默认拒绝 |

`adapters/llm/backend-adapter.mjs`、`adapters/a2a/backend-adapter.mjs` 是另外的后端类型。未据此认定已支持原生 ChatGPT 或 Gemini 消费者会话。完整应用还引入 MCP、Express、ws 等服务端依赖及前端、语音配置。独立协议探针无须启动整套 Qwen 前端或配置 DashScope。实际推理计费和权限取决于后端。

## 三种容易混淆的协议

| 对象 | 线上的消息 | 能否直连 |
|---|---|---|
| [Agent Client Protocol](https://agentclientprotocol.com/protocol/overview) | 协商版本与能力的 JSON-RPC，含 session/new、prompt、update、cancel 和权限请求。见[固定版本 schema](https://github.com/agentclientprotocol/agent-client-protocol/tree/6cfd016aa671d049c7ae35a0354f09b68168050c/schema) | Gemini CLI 验到 v1 初始化。Qwen 的驱动仍需选兼容版本 |
| Agora 自定义 ACP | Hermes Chat Completions HTTP/SSE，加另一条 WebSocket topic 事件通道 | 无标准会话协商，无法把 Gemini stdio URL 填到 Hermes 地址 |
| [Muse Session Protocol](https://meta-models.github.io/muse-code-sdk/) | Muse host、session、turn、command、approval | 需 MSP 客户端。与上两者都要分别映射 |

## 许可证与复用决策

仓库 [LICENSE](https://github.com/QwenAudio/qwen-audio-agent/blob/bd84aa77ff93203becf548d93642868ed10d6246/LICENSE) 为 Apache-2.0，另有 NOTICE 和 THIRD_PARTY_NOTICES.md。分发衍生物时附许可证、保留适用归属与 NOTICE、标记修改，并核查第三方组件及外部 CLI 的独立条件。[许可摘要](https://choosealicense.com/licenses/apache-2.0/) 不能替代逐文件核对。本阶段未向项目引入上游产品代码。

若后续必须复用 Node 驱动，优先保留整套版本匹配的适配器依赖，作为受控子进程暴露有限事件接口，显式测试重启、取消和审批归属。当前直接连接 Claude SDK 与 Codex App Server 所需运行时更少。参见[运行基线](BASELINE_TEST_REPORT.md)和[接入矩阵](AGENT_INTEGRATION_MATRIX.md)。
