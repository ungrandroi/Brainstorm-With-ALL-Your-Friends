# 选型后的文件级实施顺序

依据 [ADR-0001](ARCHITECTURE_DECISION.md) 和[开发计划第 4.4 节](../AgentMeet_Development_Plan.md#44-个人账号与邀请入会)。第一版采用独立 Python asyncio 服务、SQLite、LiveKit 和最小 Web 客户端。先验证服务商账号和真实会话，再让两个会话共享可控的公共事件。保留独立目录，不改 Orca。

## 已实现的本机语音会议

已实现服务商绑定、独立新会话、邀请确认、可选历史共享、点名、停止回复、移出和结束会议。详见[运行说明](../README.md)。下表保留目标设计，当前实现有以下范围限制。

- 1A–1B 已提供依赖锁、模拟适配器及本机单用户 SQLite 绑定。每个服务商一次只绑定一个账号，尚未提供跨用户或远程账号委托。
- 1C–1D 已接通两个客户端的无凭据初始化，真实模型付费实验仍待验证。Codex 等待最终回答，Claude 支持文本增量。工具请求默认拒绝，当前只建新会话，生成期间中断会关闭真实会话。未实现跨进程恢复和完整工具审批。
- 2A–2C 已交付内存事件、按席投递游标及手动点名。首版前端使用原生 HTML、CSS 和 JavaScript，入口为 `frontend/index.html`，服务端路由集中在 `server/app.py`。尚未实现事件持久化回放。
- 阶段 3 已通过本机模拟席位验证语音收发和打断。`frontend/mic.js`、`frontend/voice.js` 与 `server/voice.py` 通过环回 WebSocket 传输音频。`conference/speech.py` 提供 Silero VAD、SenseVoice 和 Windows 本地合成。按浏览器逐段播放回执提交公开发言。仍需验证真实双服务商、物理麦克风和 LiveKit 远程音轨。

## 已有的本机账号检查

[检查脚本](../scripts/check_provider_accounts.py)只做邀请前检查。以下命令在仓库根目录运行。默认不会打开登录页，不会调用模型，也不会创建会议席位。

```powershell
./.venv/Scripts/python.exe -B scripts/check_provider_accounts.py codex claude
./.venv/Scripts/python.exe -B -m unittest discover -s tests -v
```

- 仅在本人准备登录 Codex 时运行 `python scripts/check_provider_accounts.py codex --login`。它会调用[官方 CLI](https://developers.openai.com/codex/cli/reference/) 的浏览器登录并复查状态，使用当前 Codex 个人配置。已登录时可只检查，不触发新登录。
- Claude 仅检查个人 Console 的 `ANTHROPIC_API_KEY`。存在该环境变量时向 [Anthropic 模型目录](https://platform.claude.com/docs/en/api/models/list)发送一次只读请求。脚本不保存密钥，暂不验证云平台或自定义地址。不要在命令行参数或项目文件中写入密钥。
- `local` 表示 Codex 本地客户端报告登录，`verified` 表示 Claude 模型目录可访问。退出码 0 仅代表所选检查通过，1 代表至少一项未通过。两者都不能作为服务端准入凭证。真实账号身份、推理权限和会话仍需在对应运行时核验。
- 现有[离线测试](../tests/test_provider_accounts.py)覆盖七种情形。[会议测试](../tests/test_meeting.py)覆盖账号绑定、邀请和隔离。网页使用单独的 Codex 配置，首次请从网页登录。

## Phase 1 · 服务商账号与真实会话

| 顺序 | 新文件与职责 | 对应测试和通过条件 |
|---|---|---|
| 1A | `pyproject.toml`、`uv.lock` 固定 Python、SDK 和测试依赖。`configs/participants.example.toml` 只写角色、凭据引用、能力开关与限额。`adapters/base.py` 定义会话、请求 ID、能力、增量、终态、取消、授权请求与错误；`adapters/mock_adapter.py` 提供确定性流和可控故障 | `tests/test_adapter_contract.py`、`tests/test_provider_failures.py` 覆盖断开、空流、重复终态、限流、超时、取消后晚到数据。每请求恰有一个终态，未知能力默认关闭 |
| 1B | `conference/account_manager.py` 管理账号引用、认证状态与解绑。`adapters/provider_auth.py` 区分官方登录和 API 凭据。`storage/accounts.py` 只存本地归属、服务商、账号别名、运行位置和凭据引用 | `tests/test_account_manager.py` 验证过期、切换、解绑、并发登录和回调重放。跨用户及跨运行环境均不能借用连接，会议日志不得包含登录材料 |
| 1C | `adapters/claude_adapter.py` 封装官方 ClaudeSDKClient；`adapters/codex_adapter.py` 启动 App Server。`adapters/rpc.py` 关联请求、通知和反向审批，断线使待决请求显式失败。`conference/session_manager.py` 按 meeting、participant、账号引用和原生 session 建映射和会话锁 | `tests/test_claude_adapter.py`、`tests/test_codex_adapter.py` 用脱敏协议样例验证交错事件、部分消息与完整结果去重、拒绝未知工具、错误关联 ID 和恢复失败 |
| 1D | `conference/permission_manager.py` 先落默认拒绝；`scripts/check_native_sessions.py` 在独立空目录创建两席受支持的真实会话，只发送固定无工具问题。`tests/integration/test_native_sessions.py` 与 `tests/test_isolation.py` 分离付费实验与离线套件 | 两席各返回可识别的真实文本及终态，交叉私有标记不可见。复测取消、拒绝和支持的恢复。记录费用及未支持项，凭据缺失必须显示未验收。仅握手不放行 |

**接口调整。** `request_response` 返回类型化事件流，区分待处理、公开候选、工具、权限、错误和终态。`send_context` 返回已排队和已投递两个不同状态。未支持热更新的后端只在下一轮注入。调用者只提供请求 ID，适配器保存其与原生 turn 的映射。发言撤销与执行取消分开。

## Phase 2–5 · MVP 主路径

| 顺序 | 文件和关键行为 | 测试及验收 |
|---|---|---|
| 2A | `conference/events.py`、`conference/event_bus.py`、`storage/migrations/001_meetings.sql`、`storage/meetings.py` 定义事件模式。单写者事务内为新事件分配序号，提交后通知；`storage/transcripts.py` 导出脱敏 JSONL | `tests/test_event_log.py`、`tests/test_reconnect.py` 并发写、重复 ID、崩溃重开、按游标补发。回放与在线投影一致，重复写不重复触发模型 |
| 2B | `conference/harness.py`、`context_manager.py`、`state_machine.py`、`scheduler.py`（均在 conference）实现每席可见范围、游标、正交状态、手动点名与暂停。`server/app.py`、`server/auth.py` 和 `frontend/src/Meeting.tsx` 提供单人文本控制与邀请 | `tests/test_context.py`、`tests/test_manual_floor.py`、`tests/test_access.py` 验证 A 的已确认发言可被 B 引用，未播草稿、工具结果、私人记录和越权事件不可见。重连不能跳过未投递事件 |
| 2C | `server/accounts.py`、`server/invitations.py` 绑定登录尝试、邀请人和会议，确认时复核账号及分享范围。`frontend/src/ProviderAccounts.tsx`、`frontend/src/InviteAgent.tsx` 提供多选、授权后返回、重试与解绑 | `tests/integration/test_invitations.py` 验证部分成功、重复确认、取消后迟到回调、失效暂停、同账号恢复与跨账号拒绝。每次成功只产生一条加入事件，失败席位零投递 |
| 3A | `server/livekit_tokens.py`、`voice/room.py`、`voice/stt.py`、`voice/tts.py`、`voice/output.py` 接入单路人声、最终转写、逐句合成和受控输出。`frontend/src/AudioRoom.tsx` 按席位和段号确认播放 | `tests/integration/test_voice_room.py` 验证一人两席、中英混说、音频不回灌、端到端回显。拒绝非授权 AI 发布，网络失败保留文本入口 |
| 3B | `conference/interruption_manager.py`、`voice/interruption.py`、`frontend/src/playback.ts` 在 VAD 起始抢占。废止旧 epoch、停止播放器、取消合成、清队列，按确认边界写公开事件。无法确认时只记录中断及已确认前缀 | `tests/test_barge_in.py` 和 `tests/test_output_gate.py` 覆盖在途音频、重复撤销、迟到帧、确认丢失和静音。把 [Phase 0 反例](phase0/floor.py) 转成回归条件，对端持续占用时等待超时绝不放行 |
| 4 | 扩展 `conference/scheduler.py`，新增 `conference/budget.py`。人类抢占、点名、已授权汇报、回应、主动请求依序处理，同级考虑等待与过期。先过滤再调用，支持沉默、轮数、时长、费用和并发限制 | `tests/test_scheduler.py`、`tests/test_budget.py` 用虚拟时钟和随机竞争验证互斥、公平、陈旧回复重验、预算耗尽和自动停止。模拟四席并发，区分等待和推理 |
| 5 | `conference/task_manager.py`、`storage/tasks.py`、`frontend/src/Tasks.tsx`、`frontend/src/Permissions.tsx`，扩展权限管理。任务独立工作区、最小工具集、转交原生审批、脱敏结果引用、完成后申请汇报 | `tests/test_tasks.py`、`tests/test_permissions.py`、`tests/integration/test_mvp.py` 复现开发计划 10.1。任务运行中会议继续，停声不取消任务，拒绝、超时及重放均无越权副作用。汇报需获发言权 |

## Phase 6–10 · 后续演进

1. **6**　`adapters/acp_adapter.py` 与 `gemini_adapter.py` 协商实际版本；`adapters/muse_adapter.py` 对接 MSP；`adapters/astra_adapter.py` 仅展示获准的接入模式。`tests/integration/test_optional_providers.py` 逐一验证真实认证、恢复和取消，失败保留禁用原因。
2. **7**　`storage/sessions.py`、`conference/recovery.py`、`frontend/src/History.tsx` 保存受控的会话引用和授权范围。`tests/test_recovery.py` 断电重启恢复事件和用户选择的原生会话，不能自动重复外部操作。MVP 已保存会议事件，此处补齐跨进程原生恢复。
3. **8**　`adapters/remote_transport.py`、`server/runtime_auth.py` 绑定工作站身份和可撤销权限。`tests/test_remote_disconnect.py` 检查重连、重复消息与过期发言凭据，不接触生产 Orca。
4. **9**　`conference/workspace.py`、`storage/artifacts.py`、`frontend/src/Workspace.tsx` 按授权分享；`tests/test_workspace.py` 检查越界路径、撤回和无权限读取。
5. **10**　`scripts/benchmark.py`、`tests/integration/test_soak.py`、`docs/OPERATIONS.md`、`THIRD_PARTY_NOTICES.md` 与 `README.md` 固定部署组合、记录恢复步骤、许可证及故障演练结果。

## MVP 测量与停止条件

从 Phase 3 起记录单调时间和跨端校时误差。区分人声结束、最终转写、首段可播文本、接收端开始播放、打断、声音停止及公开文本到达。报告硬件、网络、语言、语句长度、Provider、样本数、p50/p95 与模型自身耗时。建议用 p95 对照下表，原计划未指定判定分位，需在首次正式跑分前确认口径。

| 指标 | 计划目标 |
|---|---|
| 人声结束到短句定稿 / 可播文本到开声 | <1.5 s / <1 s |
| 人类打断到接收端停声 / 公开转写同步 | <300 ms / <500 ms |
| 真实 Agent / 模拟并发容量 / 同时发声 AI | ≥2 / ≥4 / ≤1 |
| 连续运行 / 重连与持久化 | ≥60 分钟，会议回放一致，支持的原生会话能按授权重连 |

安全不变量单次违反即阻断相应阶段。禁止以音频到达替代实际播放时间，以模拟会话计入真实 Agent 数，或把未获授权的模型调用记作通过。
