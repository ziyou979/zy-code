# 架构

**TypeScript + React (Ink)** 终端 UI 应用，**Bun** 打包。

## 入口

- `src/entrypoints/cli.tsx` → `src/main.tsx`（CLI 主入口）
- `src/entrypoints/mcp.ts`（MCP 服务）
- `src/entrypoints/sdk/`（SDK 类型）

## 核心

- `src/main.tsx` — 启动入口（346 行）：仅处理副作用预取（MDM、keychain、profile），委托给 `src/cli/bootstrap/entrypoint.ts`
- `src/cli/` — **CLI 框架**（从 main.tsx 拆分）：`bootstrap/`（迁移、设置、预取）、`commands/`（根命令、auth、mcp、plugins）、`handlers/`（agents、autoMode）、`options/`（模型、权限、会话等）、`transports/`（SSE/WebSocket/Hybrid）、`activate/`（主动激活）
- `src/QueryEngine.ts` — 对话引擎：消息流、工具调用、上下文管理
- `src/query/` — 查询配置、token 预算、停止钩子、状态转换
- `src/bootstrap/state/` — 按领域拆分的运行时状态实现；服务与组件通过 `bootstrap/runtime/runtimeContext.ts` 的可注入接口访问，仅状态类型允许直接导入
- `src/state/` — `AppStateStore.ts` / `store.ts` 组合唯一 store；`slices/` 按 UI、权限、任务、插件、通知组织默认值、selector 和更新器

## 工具与命令

- `src/tools/` — Tool 定义；按 `interactive`、`headless`、`internal` 档案决定是否需要 `UI.tsx` 和 `prompt.ts`
- `src/commands/` — 每个斜杠命令一个子目录（`/compact`、`/goal`、`/plan`、`/review` 等 100+）
- `src/skills/` — 技能系统（`bundled/` 内置 + 插件技能）

## LLM 适配

`src/services/api/` — 多协议统一适配层：
- `llmOrchestrator.ts` — 稳定业务入口；内部由 `llm-orchestrator/` 中的非流式请求、流式准备、流式执行和空闲看门狗共同完成请求/重试/用量编排
- `anthropicProviderAdapter.ts` / `openAIProviderAdapter.ts` — Anthropic Messages 与 OpenAI Chat 适配（实现 `LLMAdapter`）
- `openAIResponsesProviderAdapter.ts` / `openAICodexResponsesProviderAdapter.ts` — OpenAI Responses 与 Codex 订阅协议适配
- `googleProviderAdapter.ts` / `codeAssistProviderAdapter.ts` — Gemini Developer API 与 Gemini OAuth Code Assist 适配
- `vertexGoogleProviderAdapter.ts` — Vertex Gemini 原生协议与 ADC 认证；`googleContinuation.ts`、`googleSseStream.ts` 负责续传状态和 SSE 解析
- `conversions/anthropic.ts` / `conversions/openai.ts` / `conversions/openaiResponses.ts` / `conversions/google.ts` — 各协议与标准消息、流事件之间的转换

P8 大文件治理后的主要内部边界：

- `components/PromptInput/`：状态、建议、提交、快捷键、视图模型与渲染分离，`PromptInput.tsx` 只按固定顺序组合各阶段
- `services/plugins/plugin-loader/`、`services/plugins/marketplace-manager/`：缓存、来源安装、清单构建、市场加载与注册职责分离
- `services/attachments/attachment-pipeline/`：附件类型、收集、模式提醒、上下文增量、记忆、技能和任务提醒分离
- `commands/insights/`：远程采集、会话分析、聚合、洞察生成、报告渲染和导出分离
- `cli/commands/root.ts`：仅串联准备、运行时初始化、资源加载和会话构建四个阶段
- `services/mcp/auth/`、`services/mcp/client/`：OAuth、令牌、传输、连接、发现和重连职责分离
- 业务层通过 `src/types/llm.ts` 标准类型交互，**禁止**直接导入 SDK
- Provider 专属字段走 `CreateParams.providerExtras`

### 扩展顺序与验收条件

1. **自建模型目录。** 当前可通过 `modelCapabilityCatalogUrl` 接入与默认目录结构兼容的 JSON。迁移前应为自动发现记录增加目录来源标识，并验证从目录 A 切换到 B 后立即读取 B。旧记录缺少来源时重新验证，手动覆盖继续优先。可用同一模型在两个目录中声明不同上下文长度来验收。
2. **新增模型平台。** 共用现有协议的平台先使用命名连接，内置平台元数据进入 `providerRegistry.ts`。新增协议时在 LLM adapter 层接入，验证流式工具调用、取消、错误和用量事件。将模型目录作为元数据源，连接凭据在本地解析。
3. **订阅额度。** 建议先接通一个平台的只读套餐查询，返回计量单位、额度窗口、重置时间、采集时间及可用状态。按账户或共享套餐归集额度，连接负责鉴权，同账户下多个模型可以共享窗口。先验收两个账户隔离、同一账户多个 worker 共用余额、接口无数据时显示未知，再考虑调度时的额度预留。
4. **多 Agent 编排。** 沿用 Workflow 的并行、流水线、预算与 journal。先实现一条可恢复的“并行审查 → 汇总 → 人工确认”流程，明确记录每个任务的实际模型连接、失败原因和产物引用。验证一个 worker 失败后可以单独重试，重启后可以找回已完成结果，对需要确认的外部操作保留确认状态。
5. **Computer Use。** 现有 MCP 包已提供空工具列表的 stub，宿主侧已有审批、会话锁和停止机制。首个可验收实现可以是仅在测试中注入的截图后端。验证未授权、设备占用、取消后释放和错误返回，再接入具体系统的输入驱动。

### 原生模型编排与诊断（接口草案）

目标场景是用户绑定规划模型 A 后，A 将一个子任务交给指定连接上的 B，读取 B 的结果并决定下一步。一次委派拥有独立的执行路由与取消信号。工作流脚本可以调用同一委派入口。当前 `/effort orchestrate` 表达会话意图，`WorkflowAgentContext` 已有预算、并发和 journal，`AgentOpts.model` 可以指定模型字符串。会话模型、权限审批和候选链降级分别复用现有实现。

以下为首轮可用测试替身验证的接口设计，名称尚未进入公共 API。

| 接口 | 首个测试替身 | 真实接入点与验收 |
|---|---|---|
| 角色路由 `resolveRoleRoute` | 输入父会话绑定、角色和可选显式连接，返回完整的模型、provider、authProfile、tier、effort 及选择原因。测试配置让 planner 使用 A，worker 使用 B | 在派发 worker 之前解析一次。建议优先级为本次委派显式选择、会话角色配置、继承父路由。显式指定的连接不可用时返回可解释的失败。同名模型的两个连接可以分别承担两个角色 |
| 原生委派 `dispatchDelegate` | 内存 executor 接收任务、父任务 ID、已解析路由、预算和取消信号，按测试脚本返回成功、失败或取消 | 生产实现适配现有 AgentTool 和 workflow semaphore；父模型待子任务完成后取得结构化结果。测试一个 worker 超时、另一个成功、父任务取消、重启时有未完成任务。已有缓存键需纳入有效角色路由，避免在不同连接之间重用结果 |
| 本地诊断 `recordRouteEvent` | 使用内存收集器断言同一任务的事件序列，生产实现复用现有 JSON debug 输出 | 事件覆盖路由选定、请求开始、重试耗尽、候选提议、接受或拒绝、取消、任务结束。通过 sessionId、runId、taskId、parentTaskId、attempt 串联；上游返回 requestId 时附带记录。原因用分类码，排查路由无需记录提示词、工具入参、请求头或令牌 |

**先验证可观测性，再启用自动路由。** 第一轮用同一段 fixture 生成两份轨迹：B 遇到 429 后用户同意切到 C，以及用户拒绝。分别断言实际发出的请求、父会话绑定、worker 结果与日志一致；拒绝和取消均不得向 C 发请求。下一轮再测两个 worker 并发耗尽，其中一个切换连接不得改写另一任务的路由或失败计数。共享套餐是独立的账户级输入，额度未知时记录 unknown。原生桌面操作沿用 Computer Use 宿主入口，首个假 executor 返回固定截图或设备不可用，用同一任务 ID 关联审批与结果。

**当前排查入口。** 使用 `--debug-file <path> --debug-format json` 后，筛选 `cat == "model-route"`，从 `data` 查看请求流的开始、实际解析的模型连接、结果及降级提议和决定。用 sessionId、chainId、agentId、parentToolCallId 和 attempt 追踪并发子任务。attempt 记录 query 层重新发起的请求流，SDK 内部重试需要结合 API 日志检查。检查续跑时查看 workflow journal 的 started/result。Workflow 会等待异步追加完成后返回子任务结果；追加失败写入 `workflow-journal` 警告，任务结果仍可返回。测试可通过注入路由事件收集器、journal 和执行器重放这些路径。

`src/query/index.ts` 的长度审查保留请求循环中的记录点，让它们与实际请求、抛错和候选提交处于同一控制流。诊断数据格式和输出由 `modelRouteDiagnostics.ts` 管理。后续扩展角色路由时，优先将决策逻辑放进独立服务，查询循环只负责调用和应用结果。

AgentTool 保留显式档位解析出的连接，继承模型时复用父任务的路由。查询通过异步请求作用域将该路由传给协议与客户端解析，同名模型可在并发任务中使用不同连接。降级计数按会话或子代理隔离，并使用候选的模型、平台和连接标识。子代理降级只更新当前任务，完成的请求才清除对应计数。

#### 参考实现与落地里程碑

本机 Windows Claude Code npm 包版本为 2.1.306。在启动脚本实际指向的 `bin/claude.exe` 中，字节偏移 125818174 附近的 CLI 帮助将子代理输出与 `parent_tool_use_id` 关联；127209890 附近的恢复提示引用 `resumeFromRunId`；128159612 处有 `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`。这些是接口线索，二进制字符串不足以确定模型覆盖的优先级。ZY Code 的继承规则应由自己的契约测试定义。

Google Antigravity Python SDK 在提交 `97c5c53d0741c601ea8c2401497cad3b5ee8dc98` 中公开了两个可直接参考的边界。其配置模型分别描述子代理工具范围、可委派角色和会话深度上限，并校验关闭委派时的矛盾配置。其 OTel 实现用 trajectory 区分并行子代理，再以步骤索引关联 span。这里参考的是公开 SDK 的实现。[配置与校验](https://github.com/google-antigravity/antigravity-sdk-python/blob/97c5c53d0741c601ea8c2401497cad3b5ee8dc98/google/antigravity/types.py#L252) · [轨迹关联](https://github.com/google-antigravity/antigravity-sdk-python/blob/97c5c53d0741c601ea8c2401497cad3b5ee8dc98/google/antigravity/utils/otel.py#L42)

| 交付顺序 | 接入位置 | 离线验收 |
|---|---|---|
| 1. 观测现有请求 | 在 query 的提议、拒绝、提交和实际请求分支接入本地事件收集器。沿用父工具调用 ID，将逻辑任务 ID 与每次 attempt 分开，加入已有 JSON debug 输出 | 交错回放两个 worker，其中一个遇到 429 后拒绝切换；按父调用可还原两条独立轨迹，拒绝后没有备用连接请求 |
| 2. 显式角色委派 | 在 AgentTool 与 Workflow 派发汇合处解析角色绑定；派发前取父权限与角色权限的交集，检查允许委派的子角色、深度和剩余预算，创建子任务私有的路由快照 | 两个同名模型分属不同连接；只有指定 worker 降级。越权工具、超深委派都在调用 executor 前被拒绝。普通会话仍按已有规则解析 |
| 3. 恢复与诊断 | 将有效路由与策略版本计入 workflow 缓存身份；保留旧 journal 的可读性。分别记录已派发、已得到结果、结果已落盘；只对确认完成的步骤复用结果 | 在每个写入边界中断后恢复，已完成任务不重复计费，状态不明的有副作用步骤等待核对。假截图 executor 的取消或设备忙可关联到具体任务 |

#### Magpie、Kimi Code 与 OpenCode 源码对照

| 源码依据 | 对 ZY Code 的改进 |
|---|---|
| Magpie 的 gateway 把请求模型、替换目标、拒绝替换的原因保留下来。AGY 子代理选择根据客户端、协议和裸 Gemini 模型名判断，主代理显式选择同类模型也会匹配。候选诊断另外记录账号或 Key、额度是否已知、冷却和协议。 [AGY 路由](https://github.com/yetone/magpie/blob/254f46de89fd1630e9e98e7f1568718b61ac4248/internal/gateway/agy_subagent.go#L9) · [候选诊断](https://github.com/yetone/magpie/blob/254f46de89fd1630e9e98e7f1568718b61ac4248/internal/gateway/trace.go#L332) | ZY Code 在派发时显式传递角色和任务身份，可精确区分主代理与子代理。决策日志记录请求路由、实际尝试和跳过原因。先实现结构化诊断，额度排序以后接入 |
| 本机 Kimi Code `444c609e` 的 `packages/agent-core-v2/src/session/subagent/spawn.ts` 对 fork、resume 和模型覆盖分别校验，`mirrorAgentRun.ts` 记录父 Agent、父工具调用和模型来源。 `packages/oauth/src/managed-usage.ts` 校验套餐端点并归一化窗口用量与重置时间 | fork 使用父任务的路由快照，新委派按角色选路由，resume 校验归属并保留已保存路由。套餐适配器单独校验平台与账户，先返回额度快照供显示和诊断使用 |
| 本机 OpenCode `6d1c444b` 的 `packages/core/src/tool/plugin/subagent.ts` 校验 provider/model、variant 和 chat 能力。新建子会话的优先级为显式覆盖、角色默认、父会话，继续执行时验证子会话确实属于当前父会话。 `packages/schema/src/usage-limits.ts` 分别建模滑动窗口和共享费用预算 | 委派前解析出完整连接并校验可用性；按任务保存实际路由，续跑时对显式换线留事件。套餐窗口、请求 token 预算和费用上限使用各自的单位 |

首个 ZY Code 离线场景使用同名模型的三个命名连接。父任务固定 A，两个子任务分别使用 B 和 C。B 收到短时限流，随后拒绝降级；C 完成，父任务通过同一工具调用关系收集两个结果。第二次回放接受 B 的降级，并断言日志、实际请求和子任务状态一致。随后把 B 的短时限流换成套餐额度耗尽，分别验证同账户其他模型共享窗口、另一账户独立，以及未知额度仍允许原路由。第一轮 stub 采用可注入的执行器、事件收集器、额度快照提供者，便于按同一组数据验收。

#### 其他 harness 对照与验收补充

OpenCode `ca4c03d777` 的后台子任务以子会话 ID 为作业身份。显式取消会中断子会话，服务关停保留可续跑状态。ZY Code 的恢复记录也应明确区分用户取消、宿主退出和执行失败，并以父任务和子任务 ID 恢复通知归属。[后台子任务](https://github.com/anomalyco/opencode/blob/ca4c03d777acf2a9a6eef21f96059130f9bdfdcf/packages/core/src/session/subagent-job.ts#L17)

Kimi Code 更新至 `d35adbda1` 后，`spawn.ts` 精简为派发类型。当前模型绑定流程在 `subagentService.ts` 中，先解析调用方与显式模型，再用 catalog 校验，最后将模型来源和思考档位写入派发计划。上表的 fork 校验来自历史快照，ZY Code 可独立保留 fork 与 resume 的语义测试。[当前派发服务](E:/ProjectCollection/TSProjects/kimi-code/packages/agent-core-v2/src/session/subagent/subagentService.ts:113)

本机新增参考仓库为 Magpie `dfaca4f`、Antigravity Python SDK `97c5c53` 和 Antigravity CLI `461050d`。CLI 公开仓库包含文档和示例；SDK 提供可核验的委派与诊断实现。Magpie 新检出的版本已复核 AGY 路由及候选诊断两处代码。

| 本机源码 | 对 ZY Code 的具体改进 |
|---|---|
| Pi 的 `AgentSession.setModel` 先检查连接鉴权，将模型变更追加到会话记录，并通过显式 `persist` 更新全局默认值。[会话模型切换](E:/ProjectCollection/TSProjects/pi/packages/coding-agent/src/core/agent-session.ts) | 复用当前会话模型服务，给父会话和子会话的换线事件记录来源与前后路由。验收派发或恢复子任务时，全局默认值与父会话绑定保持各自的语义 |
| DeepSeek Harness 在子任务结束时计算并持久化 `stopReason`，父任务收到的结算通知可区分结束原因。[执行结果](E:/ProjectCollection/TSProjects/deepseek-harness/packages/subagent/subagent/src/activation.ts) · [结算通知](E:/ProjectCollection/TSProjects/deepseek-harness/packages/subagent/subagent/src/continuation-messages.ts) | 将子任务结果建模为成功、失败、取消或待确认。journal 读取旧版本时允许缺少结束原因，父任务拿到可用于重试的结构化结果 |
| Codex 对已创建子任务与新子任务分别覆盖了 service tier 传播测试，区分角色配置与父会话的运行时变更。[服务档位回归](E:/ProjectCollection/RustProjects/codex/codex-rs/core/tests/suite/subagent_service_tier.rs) | 为模型、连接、推理强度和服务档位分别明确何时绑定。连接在派发或显式换线时确定；能够动态传播的策略字段逐项定义，分别测试运行中、续跑和新派发 |
| Grok Build 的共享子代理 bundle 使用版本字段描述 persona、role、agent 和 skills，并覆盖缺少 skills 的历史数据。[Bundle 定义](E:/ProjectCollection/RustProjects/grok-build/prod/mc/cli-chat-proxy-types/src/subagent_bundle.rs) | 角色定义先复用现有 Agent 配置，记录影响路由和权限的策略版本。恢复与缓存校验使用有效配置身份；旧记录可读，版本差异通过恢复策略处理 |

第一轮用同一个可注入执行器驱动 AgentTool 和 Workflow 的离线委派测试，补一个续跑场景：子任务第一次因 429 结束，另一个任务已经完成；父任务重启后按任务 ID 定位结果，只重试需要继续的任务。日志应同时解释模型来源、尝试连接、结束原因和结果持久化状态。真实额度接入之前先用快照替身验证过期、共享账户和未知值；Computer Use 的假执行器复用同一父子任务契约。

## 关键模块

| 目录 | 职责 |
|------|------|
| `src/shell-eval/` | **Shell 解析与执行**（从 `utils/` 提升）：`bash/`（parser、AST、命令注册）、`powershell/`（parser、危险 cmdlet）、`shared/`（provider、输出限制、只读校验） |
| `src/coordinator/` | 协调器模式（多 worker 编排，`AgentTool` 调度） |
| `src/assistant/` | 助手会话发现与历史 |
| `src/goal/` | 目标驱动工作流 |
| `src/tasks/` | 任务类型（Dream、LocalAgent、LocalShell、Workflow 等） |
| `src/daemon/` | 后台守护进程 |
| `src/server/` | 内置服务器（含 `backends/`） |
| `src/remote/` | SSH/直连会话的消息适配与权限桥（无 zy.ai 后端依赖） |
| `src/ssh/` | SSH 支持 |

## 服务层（`src/services/`）

| 服务 | 职责 |
|------|------|
| `api/` | API 客户端、重试、用量、流适配 |
| `auth/` | 命名连接配置、Google ADC 与 Vertex 设置 |
| `permissions/` | 权限策略、Auto Mode 分类器、资格验证与评测任务 |
| `effort/` | 思考强度解析与协议映射 |
| `http/` | HTTP 代理、额外 CA 证书和网络预检 |
| `mcp/` | MCP 连接管理与 OAuth |
| `lsp/` | LSP 客户端（IDE 诊断） |
| `analytics/` | GrowthBook 功能开关、遥测 |
| `oauth/` | 认证流程 |
| `model/` | 模型选择与字符串 |
| `compact/` | 上下文压缩 |
| `memory/` | 持久化记忆 |
| `extract-memories/` | 自动记忆提取 |
| `skill-runtime/` | Skill 变更检测等运行时能力；定义与内置资源位于 `src/skills/` |
| `sandbox/` | 沙箱执行 |
| `github/` | GitHub 集成 |
| `swarm/` | 多 agent 蜂群 |
| `todo/` | TODO 管理 |
| `plugins/` | 插件系统 |
| `settings/` | 持久化设置、校验、变更检测与状态栏配置 |
| `session-state/` | headless 会话状态通知契约 |
| `session-storage/` | 会话元数据、日志与 transcript 持久化实现 |
| `file-search/` | glob 与文件搜索领域入口 |
| `markdown/` | markdown frontmatter 解析 |
| `tool-runtime/` | Tool 调度、流式执行和生命周期 |
| `task-runtime/` | Task 输出、持久化和运行时操作 |
| `computer-use/` | 计算机使用（截图/输入） |
| `background/` | 后台任务管理（从 `utils/` 迁移） |
| `jobs/` | 后台作业管理（从 `utils/` 迁移） |
| `dxt/` | DXT 扩展支持（从 `utils/` 迁移） |
| `claude-in-chrome/` | Chrome 扩展集成（从 `utils/` 迁移） |
| `deep-link/` | 深度链接处理（从 `utils/` 迁移） |
| `compact/context-collapse/` | 上下文折叠（智能裁剪对话历史） |
| `file-persistence/` | 文件持久化（会话/配置存储） |
| `policy-limits/` | 策略限制（用量/权限管控） |
| `process-user-input/` | 用户输入处理（命令解析/分发） |
| `remote-managed-settings/` | 远程托管设置 |
| `search/` | 搜索服务（代码/文件检索） |
| `secure-storage/` | 安全存储（keychain/密钥管理） |
| `session-transcript/` | 会话转录（导出/回放） |
| `settings-sync/` | 设置同步（跨设备/会话） |
| `skill-search/` | 技能搜索（语义/关键词匹配） |
| `suggestions/` | 建议系统（补全/推荐） |
| `team-memory-sync/` | 团队记忆同步 |
| `telemetry/` | 遥测数据收集 |
| `tips/` | 提示信息（使用技巧/引导） |
| `tokenizer/` | Token 计算（多模型适配） |
| `tool-use-summary/` | 工具使用摘要 |
| `ultraplan/` | 超级计划（复杂任务编排） |
| `agent-summary/` | Agent 摘要生成 |
| `magic-docs/` | 智能文档（自动补全/引用） |
| `prompt-suggestion/` | 提示词建议 |
| `session-memory/` | 会话记忆（短期上下文） |
| `auto-dream/` | 自动 Dream（后台任务触发） |
| `native-installer/` | 原生安装器（平台适配） |

## 工具函数模块化（`src/utils/`）

`src/utils/` 严格保持只包含无 IO、无状态、无业务语义的纯函数（架构检查基线清零）。

- **`services/messages/`**：`constants.ts`（常量/分类器）、`predicates.ts`（谓词/文本提取）、`constructors.ts`（消息构造器）、`lookups.ts`（查找表）、`prune.ts`（修剪/剥离）、`normalize.ts`（规范化/合并/过滤）、`apiNormalize.ts` / `attachmentApi.ts` / `systemReminder.ts`（API 后处理/plan 模板）、`streaming.ts`（流式处理）、`mappers.ts`（映射器）、`systemInit.ts`（系统初始化）
- hooks 业务执行正式位于 `services/hooks/`，React hooks 位于 `src/hooks/`；旧 `utils/hooks/` 与 `services/hooks.ts` 兼容入口已删除
- 权限正式位于 `services/permissions/`；旧 `utils/permissions/` 已删除
- 插件正式位于 `services/plugins/`；旧 `utils/plugins/` 已删除
- 会话存储正式实现位于 `services/session-storage/`；旧 `sessionStorage.ts` 兼容入口已移除

## 正式路径与兼容路径

- 生产代码应导入正式领域路径。
- 兼容入口只能进行无状态 re-export，不得包含缓存、IO 或业务分支。
- 同一领域的定义层与运行时层使用不同名称，例如 `tools/` 与 `services/tool-runtime/`、`tasks/` 与 `services/task-runtime/`。

## 命名

- 普通多词目录使用 `kebab-case`。
- React 组件目录和文件使用 `PascalCase`。
- Tool 目录使用 `PascalCaseTool`。
- 普通模块使用 `camelCase.ts`，Hook 使用 `useXxx.ts(x)`。

## UI 层

- `src/screens/` — 顶层页面（`REPL.tsx`、`Doctor.tsx`）
- `src/components/` — React 组件（Ink 渲染）
- `src/hooks/` — React hooks（状态、快捷键、权限、通知）
- `src/ink/` — Ink 底层（组件、事件、布局、termio）
- `src/context/` — React Context（modal、overlay、notifications、voice）

## 构建

`Bun.build()` 将 `src/entrypoints/cli.tsx` 打包到 `dist/`，注入版本等构建宏、裁去关闭的编译分支，并外部化原生模块和云 SDK。颜色差分直接导入 `src/native-ts/color-diff/`，`modifiers-napi` 由构建解析到对应的纯 TypeScript 实现。

## Monorepo（`packages/`）

- `claude-for-chrome-mcp/`、`computer-use-mcp/`、`computer-use-input/`
