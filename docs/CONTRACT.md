# EventBus 多智能体工作台 —— 实现契约

本文件是前后端并行开发的唯一契约。所有共享类型以根目录 `types/index.ts` 为准。

## 0. 总体要求

- **保留现有演示页面**：`src/App.tsx` 现有内容原样迁到 `src/DemoApp.tsx`，现有 `src/types.ts`、`src/engine/*`、`src/components/*`、`src/styles.css` **不得修改**（工作区已有用户改动）。演示页面功能与样式保持原样。
- 新增功能位于：
  - 后端：`db/`、`core/`、`engines/`、`plugins/`、`server/`、`scripts/`
  - 前端：`src/workbench/`、`src/workbench.css`（或 workbench 目录内 CSS）、`src/DemoApp.tsx`、`src/App.tsx`
- 运行环境：Node 24.14.1（原生支持 `.ts` 运行与 `node:sqlite`，**不要引入 express/better-sqlite3 等依赖**；后端依赖仅 Node 内置模块）。提示：运行时可加 `--disable-warning=ExperimentalWarning` 抑制 node:sqlite 警告（可选）。
- 后端端口 `8787`（`PORT` 可覆盖），绑定 `127.0.0.1`；SQLite 文件默认 `data/eventbus.db`（`EVENTBUS_DB` 可覆盖；测试请使用独立文件如 `data/w1-test.db` 并在结束后删除）。
- Vite 开发服务器（5173）通过 `vite.config.ts` 的 proxy 将 `/api` 代理到 `http://127.0.0.1:8787`。未构建时可用 dev 双进程；构建后 `node server/index.ts` 直接托管 `dist/`。
- 后端 ESM 相对导入必须带 `.ts` 扩展名（`import x from '../types/index.ts'`）。Node 原生 TS 不支持 enum / namespace / 参数属性等不可擦除语法，请使用 type / interface / const。

## 1. 后端目录与职责

```
db/
  schema.sql            # 全部建表语句
  index.ts              # DatabaseSync 初始化、schema 执行、通用 query/run 帮手
  repositories.ts       # assistants/agents/conversations/messages/tasks/events/sessions/plugins CRUD
core/
  receiver.ts           # EventReceiver：接收事件 -> 持久化 -> 入优先队列 -> 触发 Dispatcher
  dispatcher/
    priority-queue.ts   # PriorityQueue：priority DESC, seq ASC；插入返回位置与是否插队
    dispatcher.ts       # Dispatcher：按 type + targetRole 路由、忙碌排队、分发执行
    orchestrator.ts     # 业务编排：主助手任务/拆分/子智能体并行/结果回流/汇总/直连 @
engines/
  registry.ts           # EngineAdapter 注册表（可扩展）
  claude-code.ts        # Claude Code CLI 适配器（真实调用 + 流式）
  pi.ts                 # Pi CLI 适配器（预留扩展，尽力实现）
plugins/
  types.ts              # SourcePlugin 接口
  registry.ts           # 插件注册、定时器管理、启停
  builtin.ts            # folder-scan / timer / webhook 内置插件
server/
  index.ts              # 启动入口
  api.ts                # HTTP 路由（node:http）
  sse.ts                # SSE 广播中心
  static.ts             # 托管 dist/
scripts/
  dev-all.mjs           # 同时启动后端与 vite（可选，方便使用）
```

建议根目录 `npm` scripts（已配置部分，worker 1 可补充）：
- `"server": "node --disable-warning=ExperimentalWarning server/index.ts"`
- `"dev:server": "node --disable-warning=ExperimentalWarning server/index.ts"`
- `"dev:all": "node scripts/dev-all.mjs"`
- `"typecheck:server": "tsc --noEmit -p tsconfig.server.json"`

> `tsconfig.json` 只 include `src` + `types`（前端 build 不依赖后端代码）；`tsconfig.server.json` include 后端目录 + `types`，`types: ["node"]`。

## 2. SQLite 数据模型（db/schema.sql）

所有时间用 ISO8601 字符串（`new Date().toISOString()`），id 用 `crypto.randomUUID()`。

必需表及关键列：

- `assistants(id PK, name, description, folder_path, engine, system_prompt, skills_json, mcp_config, model, created_at, updated_at)`
- `conversations(id PK, assistant_id, kind CHECK('main','collab'), task_id, title, created_at, updated_at)`
  - 每个助手一个 main conversation（首次发消息/查询时创建）；每个触发协作的 task 一个 collab conversation。
- `tasks(id PK, assistant_id, conversation_id, user_message_id, assistant_message_id, title, status, has_collaboration INTEGER, collab_conversation_id, created_at, updated_at)`
  - status ∈ queued|planning|running|synthesizing|done|error
- `messages(id PK, conversation_id, conversation_kind, assistant_id, task_id, role, speaker_id, speaker_name, target_id, target_name, kind, content, status, has_collaboration INTEGER, event_id, agent_id, session_key, meta_json, created_at, updated_at)`
- `agents(id PK, assistant_id, task_id, name, role, description, task_instruction, engine, status, current_event_id, is_main INTEGER, created_at, updated_at)`
  - 子智能体：is_main=0，task_id 指向所属任务，name 为 a/b/c…（同一任务内唯一）。
- `events(id PK, seq INTEGER, source, type, priority INTEGER, target_role, target_id, payload_json, status, task_id, conversation_id, parent_event_id, created_at, dispatched_at, completed_at)`
  - `seq` 全局自增（可用自增计数/`SELECT MAX(seq)` 或独立序列表），同优先级 FIFO。
- `agent_sessions(id PK, agent_key UNIQUE, agent_name, assistant_id, engine, session_id, cwd, raw_log_path, raw_events_json, created_at, updated_at)`
  - 一个 agentKey 一条记录，同智能体多轮共享 session_id 与原始日志（raw_events_json 追加）。
- `source_plugins(id PK, name, kind, enabled INTEGER, interval_ms INTEGER, config_json, last_run_at, last_status, last_message, created_at, updated_at)`

字段读写映射到 `types/index.ts` 中对应接口（JSON 字段 parse/stringify，布尔用 0/1）。

## 3. 调度核心行为

### 3.1 PriorityQueue / EventReceiver

- `PriorityQueue` 内存队列：按 `priority DESC, seq ASC` 排序；暴露 `enqueue(event): {position, jumped}`、`dequeue()`、`snapshot()`、`remove(id)`。
  - `jumped = ` 插入后位置排在原先已在队列中的某些事件之前（高优先级插队）。记录到日志/调试即可。
- `EventReceiver.enqueue(input)`：
  1. 生成 id/seq/createdAt，持久化 `events`（status=queued）。
  2. 放入 PriorityQueue（仅状态 queued 且尚未派发的事件）。
  3. SSE 广播 `event`（新事件）与 `queue`（最新队列快照，按队列顺序）。
  4. 通知 Dispatcher 调度循环。
- 支持多源：`POST /api/events`（external/webhook/plugin/agent/system 均可）、插件、用户消息、子智能体 result 回流事件。

### 3.2 Dispatcher

- 按 `type` + `targetRole` 路由：
  - `task` + `assistant` → `orchestrator.runMainTask`
  - `subtask` + `subagent` → `orchestrator.runSubtask`
  - `directive` + `subagent` → `orchestrator.runDirective`
  - `result` + `assistant` → `orchestrator.handleResult`（当该任务所有子任务都有结果后触发汇总）
  - `user` 目标：直接投递/记录完成。
  - 其他（`alert` / `request` / 无法识别的流程事件）：标记 dispatched → 完成，记录到事件总线即可（不报错）。
- 状态机：queued → dispatched → processing → done / failed；每次变更持久化 + SSE `event` + 广播 `queue`。
- **忙碌等待**：为每个执行目标维护忙碌标记：
  - 主助手 key：`assistant:<assistantId>`
  - 子智能体 key：`agent.id`
  - 目标忙碌时，事件留在队列等待（不派发）。调度循环每次选择队列中**最高优先级且目标空闲**的事件派发（保证每个目标按优先级依次消费，同时允许不同目标并行）。每次状态变化重新调度循环。
  - 主助手仅在其引擎调用（规划/汇总）期间标记忙碌；等待子智能体期间不标记忙碌，从而允许用户连续发送新任务（异步非阻塞输入，新任务的用户消息与 assistant 占位消息立即可见，事件按优先级排队）。
- 同一 agentKey 的引擎调用用异步互斥锁串行化（避免同一 Claude session 并发 resume 冲突）。

### 3.3 主助手任务流程（orchestrator.runMainTask）

1. `task.status = 'planning'`，SSE `task`；置主助手忙碌。
2. 构造 prompt / system prompt，调用 EngineAdapter（主助手 agentKey = `assistant:<assistantId>`，首次新 UUID session，后续 `--resume`）。
3. **流式路由协议**：system prompt 要求模型：
   - 直接回答：第一行输出 `[[DIRECT]]`，其后是给用户的完整回答；
   - 需要并行子智能体：第一行输出 `[[DELEGATE]]`，其后是一个 JSON：
     `{"summary":"计划简述","agents":[{"name":"a","role":"角色","description":"简述","task":"自包含子任务指令"}]}`
   - 若模型未遵守标记：
     - 文本以 `[[DIRECT]]` 开头：去掉标记，逐 token 流式写入 A 窗口 assistant summary 消息（`content` 增量更新，节流持久化 ~120ms，SSE 实时更新）。
     - 文本以 `[[DELEGATE]]` 开头或包含可解析的 `{"agents":[...]}` JSON：按拆分处理。
     - 其他普通文本：兜底按直接回答处理（流式/最终写入 summary）。
   - 判定前的缓冲：至少等到能区分标记（如已出现 `[[` 前缀或开头明显不是 `[`）；若首字符不是 `[` 立即进入直接回答流式模式。
4. **直接回答分支**：最终用引擎结果完整文本（去标记）覆盖 summary 消息，status=done；task done；事件 done；广播更新。
5. **拆分分支**：
   - 解析 plan；agents 中 name 规范为短名（a、b、c…，若模型给了中文/重复名按序重命名并保证唯一）；最多取 8 个；解析失败则兜底直接回答/错误提示。
   - 创建 collab conversation（title=任务标题，task_id）；更新 task：has_collaboration=1、collab_conversation_id、status=running；SSE `task`。
   - 为每个 plan agent 创建 `agents` 行（engine = assistant.engine，status=IDLE），SSE `agent`。
   - 更新 A 窗口 summary 消息：`hasCollaboration=true`、`sessionKey='assistant:<assistantId>'`、`meta={phase:'waiting_agents', planSummary, agentNames}`，content 可先置空或简短状态；SSE。
   - 在 B 窗口为每个 agent 写一条 `agent_call` 消息：role=assistant，speakerName=assistant.name，targetId=agent.id，targetName=`@${agent.name}`，content=`@${agent.name} ${agent.taskInstruction}`，status=done，agentId，eventId=父 task 事件 id，meta 可带上下文。
   - 为本任务主事件标记 done（规划阶段结束，释放主助手忙碌）；**为每个子智能体 enqueue 一条 `subtask` 事件**：source=assistant，priority 继承 task 事件（默认 4），targetRole=subagent，targetId=agent.id，taskId，parentEventId=task 事件 id，payload `{assistantId, taskId, agentId, agentName, instruction, collabConversationId, callMessageId}`。事件通过 EventReceiver 进入优先队列 → Dispatcher 分发，各子智能体并行执行。
   - 注意：不要在 runMainTask 内 await 子任务完成（否则阻塞）；结果回流通过 `result` 事件驱动。

### 3.4 子智能体执行（runSubtask）

- 置 agent BUSY、currentEventId，SSE `agent`。
- 在 B 窗口创建 agent 回复消息：role=agent，speakerId=agent.id，speakerName=agent.name，targetId='assistant'，targetName='@assistant'，kind=agent_reply，status=streaming，eventId，agentId，sessionKey=agent.id；content 随引擎 text_delta 流式更新（节流持久化 + SSE）。
- 调用 EngineAdapter：agentKey=agent.id，session 复用（同一子智能体多轮共享同一 session），cwd=assistant.folderPath，systemPrompt 含助手 harness.systemPrompt 精神 + 子智能体角色/任务上下文，prompt=子任务指令（提示其在工作目录完成任务并给出清晰结论）。
- 完成后：消息 content=最终文本，status=done（出错则 status=error + 错误文本）；agent 置 IDLE、currentEventId=null，SSE；事件 done。
- 写入/更新 agent_sessions（sessionId、rawEvents、rawLogPath）。
- **双向闭环**：enqueue `result` 事件：source=agent，type=result，priority=3（或继承），targetRole=assistant，targetId=assistantId，taskId，parentEventId=subtask 事件 id，payload `{assistantId, taskId, agentId, agentName, ok, result: text}`。由 EventReceiver → 优先队列 → Dispatcher 分发回主助手。

### 3.5 汇总（handleResult）

- Dispatcher 路由 result 事件到 `orchestrator.handleResult`：记录结果（可存 task/meta 或通过已完成的 subtask/result 事件统计）。
- 当该 task 的所有子智能体均已有 result 事件（按 task 的 agents 中 is_main=0 统计，或对比 subtask 数量）时，置 task.status='synthesizing'、SSE；主助手忙碌；
- 调用主助手引擎（同一 session resume），prompt 包含各子智能体 name/role/结果（失败也注明），要求综合所有结果直接输出面向用户的最终总结（禁止 JSON/标记）。
- 流式写入 A 窗口 summary 消息（覆盖原占位 content），最终 status=done；task.status='done'；SSE task。
- 在 B 窗口追加一条 system 消息（如 "✅ 所有子智能体已完成，主助手汇总完毕"），status=done；释放主助手忙碌；事件 done。
- 若所有子智能体都失败仍应汇总（说明失败情况），不应卡死。

### 3.6 用户 B 窗口 @直连（runDirective）

- POST `/api/tasks/:taskId/messages` 解析 `@name 指令`（支持 `@name` 后中文/英文指令；找不到 agent → 400 `{error}`）。
- 写 B 窗口用户消息：role=user，kind=user_directive，targetId=agent.id，targetName=`@${agent.name}`，speakerName='你'，content=原始完整内容（含 @name），status=done；SSE。
- enqueue `directive` 事件：source=user，priority 默认 4，targetRole=subagent，targetId=agent.id，taskId，payload `{assistantId, taskId, agentId, instruction, collabConversationId, userMessageId}`。Dispatcher 按忙碌规则派发。
- 执行：置 agent BUSY；创建 agent_reply 流式消息；调用该子智能体引擎（**复用同一 session resume**，体现多轮共享 Session）；流式写 B 窗口；完成置 IDLE；事件 done。**不触发**主助手重新汇总（用户直接和子智能体交流），task 状态保持 done。

### 3.7 原始 Session 落盘与查看

- EngineAdapter 返回 sessionId、rawEvents（流式原始 JSON 对象数组）、rawLogPath。
- Claude Code 原生会话 JSONL 位于 `~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl`。查找方式建议遍历 `~/.claude/projects/*/` 匹配 `<sessionId>.jsonl`（不要写死目录名编码规则，Windows 路径编码可能不同）。记录路径到 agent_sessions.raw_log_path。
- `GET /api/sessions/:agentKey/raw`（agentKey 需 `encodeURIComponent`，前端调用时务必编码）返回 `SessionRawView`：
  - 若找到原生 JSONL：`source='native'`，`transcript` 为逐行解析（过滤/保留全部行；尽量抽取 human/user/assistant 消息的文本与 tool_use 名称，附 raw 原文），`rawEvents` 为 DB 捕获的流式事件数组。
  - 否则若 DB 有 rawEvents：`source='db'`，从 rawEvents 提取文本等。
  - 否则 `source='none'`，session 可为 null。
- 主助手 agentKey 为 `assistant:<assistantId>`，同样适用；`GET /api/assistants/:id/main-session/raw` 等价快捷入口。

## 4. 引擎适配器（engines/）

### 4.1 Claude Code（必须真实可用）

本机已验证可用：`claude` CLI 2.1.352，`claude -p ... --output-format stream-json --verbose --include-partial-messages` 可以非交互运行并输出 NDJSON 流；`--permission-mode acceptEdits --allowedTools "Read Glob Grep LS Bash Write Edit"` 可自动执行工具不挂起（实测 Bash 可运行）。

- **可执行文件解析**（Windows 关键）：
  - 优先环境变量 `CLAUDE_BIN`；
  - Windows：`path.join(path.dirname(process.execPath), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')`（当前环境即 `C:\nvm4w\nodejs\node_modules\...\claude.exe`）；若存在直接 `spawn(exe, args)`（`shell:false`）。
  - 否则回退查找 PATH 上的 `claude.exe` / `claude.cmd`；`.cmd` 需要经 `cmd.exe /d /s /c` 或 `shell:true` 启动——**prompt 等长文本不要放命令行参数**，用 stdin 传入（`claude -p` 不传位置 prompt 时从 stdin 读取）或写临时文件；system prompt 可用 `--append-system-prompt`（较大/特殊字符时建议临时文件，若 CLI 支持 `--append-system-prompt-file` 则用之，否则写文件读入后传参并验证）。
  - POSIX：`claude`。
- 参数：
  - 首轮：`-p --output-format stream-json --verbose --include-partial-messages --session-id <uuid>`
  - 后续：`--resume <uuid>`（替换 `--session-id`）
  - `--permission-mode acceptEdits --allowedTools "Read Glob Grep LS Bash Write Edit"`（可微调）
  - `--append-system-prompt <text>` 或 `--system-prompt`；传 `--mcp-config <json>`（harness 中 mcpConfig 非空且合法 JSON 时，若内容复杂可写临时 JSON 文件并传路径）
  - `--add-dir <cwd>` 可加；`cwd` spawn 选项设为绑定文件夹（不存在则回退项目根/报错）。
  - 若 harness.model 指定则 `--model <model>`。
  - 模型默认使用本机 Claude Code 配置（不传 `--model`）。
- 解析 NDJSON 每行：
  - `type==='system' && subtype==='init'` → `session_id` 回调 onSession / session_init。
  - `type==='stream_event'` 且 `event.type==='content_block_delta'`：`delta.type==='text_delta'` → onEvent `text_delta`；`thinking_delta` → `thinking_delta`；忽略其他。
  - `type==='assistant'` 的 message.content 中的 `tool_use` → `tool_use` 事件；`text` 块可用于兜底完整文本（注意与 stream_event 增量不要重复计数，最终文本以 `result.result` 优先，其次 assistant 完整 text，其次增量拼接）。
  - `type==='result'` → 取 `result` 字符串（失败时 `is_error` 与错误信息）；**这是最终文本**；记录 session_id。若 `subtype==='error_max_turns'` 等按错误处理。
  - 所有行都 push 到 rawEvents（上限可截断如 5000 条防爆）。
  - stderr 收集用于错误诊断。子进程非 0 退出且无 result → reject。
  - 超时：默认 300000ms（`EVENTBUS_ENGINE_TIMEOUT_MS`），超时 kill。
  - 注意本机模型会在 stdout 前出现非 JSON 提示 `[claude-code:unrecognized_model] {...}`，解析时忽略非 JSON 行（或尝试 JSON.parse 失败则跳过/作为 raw 文本记录），不能崩。
- stdin：若把 prompt 放位置参数，注意 Windows 下通过 shell 启动时的引号问题；推荐始终把 prompt 通过 stdin 写入并关闭 stdin（`-p` 会读取 stdin）。**worker 1 需实测确认本机行为**（可用 `--output-format json` 小测）。若 stdin 不被接受则回退位置参数。

### 4.2 Pi（预留扩展，尽力实现）

- CLI `pi` 存在（`pi --mode json -p`），但格式未验证。实现适配器：解析可执行（POSIX `pi`；Windows `pi.cmd` 经 `cmd.exe` 或 `node .../pi-coding-agent/dist/bundle/cli.js`），尽力调用 `--mode json -p --session-id <id> --system-prompt <...> ...` 解析其 JSON 输出（如 json 行含 content/text 增量），不支持/失败时 reject 明确错误信息。至少保证：前端可选 Pi（有图标+名称）；若调用失败，A/B 消息显示错误状态而不崩溃。不阻塞主流程。

## 5. 数据源插件（plugins/）

- `SourcePlugin` 接口（与 types 中一致）：`start(emit) / stop() / scan() / kind`；registry 管理插件实例与 `setInterval`（intervalMs >= 1000）。服务器启动时从 DB 加载启用的插件并 start；CRUD 时启停定时器。进程退出清理定时器（避免测试进程挂住）。
- 内置：
  - `folder-scan`：配置 `{folderPath?, targetAssistantId?, priority?}`。定时扫描文件夹（默认扫描所有 assistant 的 folderPath；也可显式 folderPath），对比上次扫描文件 mtime/size/集合快照，发现新增/修改文件 → 构造 Event（source='plugin', type='request', priority 配置或 2, targetRole='assistant', targetId=assistantId 或 'user'→目标角色 user/targetId 'user'；payload `{pluginId, kind:'folder-scan', summary:'检测到 N 个文件变更', changes:[{path, change:'added'|'modified'}]}`）投递 EventReceiver。首次扫描只建立基线不产生事件（或产生一条基线说明，建议首次不产生事件）；lastStatus 更新。
  - `timer`：配置 `{message?, targetAssistantId?, priority?}`，定时产生一条 request 事件（payload.summary=message），目标为 assistant/user。
  - `webhook`：不轮询；`POST /api/webhooks/:pluginId` 收到任意 JSON body → 构造 Event（source='webhook', type 默认 'request'（config.defaultType 可覆盖）, priority 配置或 3, payload `{pluginId, body, summary:'Webhook 收到事件'}`）；lastStatus 更新。若插件不存在或禁用 → 404/400。
- 插件产生的 `request/alert` 事件由 Dispatcher 路由到 user 或 assistant 后标记 done 即可（写入事件总线供 UI 展示）；不自动驱动主助手对话（避免意料外模型调用）。插件创建的事件的 payload 保持原始内容。
- 默认数据：首次启动可 seed 1 个禁用状态 folder-scan 插件（name "工作区文件扫描"）+ 1 个启用 webhook 插件（name "Webhook 接收器"），没有助手时 folder-scan 扫描空列表安全。

## 6. HTTP API（server/api.ts）

JSON 响应；错误 `{ "error": "..." }` + 4xx/5xx。所有 `/api/*` 加 CORS 头（`Access-Control-Allow-Origin: *`，处理 OPTIONS）。请求体上限 ~10MB。

- `GET /api/health` → `{ok:true,time,db}`
- Assistants：
  - `GET /api/assistants` → `Assistant[]`
  - `POST /api/assistants` `AssistantInput` → 201 `Assistant`（校验 name、folderPath 存在且是目录；engine 默认 'claude-code'；harness 默认 `{systemPrompt:'',skills:[],mcpConfig:''}`）
  - `GET /api/assistants/:id` → `Assistant`（404 若不存在）
  - `PATCH /api/assistants/:id` 部分字段（name/description/folderPath/engine/harness）→ `Assistant`（folderPath 校验；engine 改变时后续新调用用新引擎，已有 session 按 engine 查找）
  - `DELETE /api/assistants/:id` → `{ok:true}`（停止相关插件? 级联删除可选）
  - `GET /api/assistants/:id/conversation` → `AssistantConversationView`（`messages` 仅包含 main conversation 中 kind ∈ {task, summary} 且 role ∈ {user, assistant} 的 A 窗口消息，按 createdAt/rowid 升序；`conversation` 不存在时可为 null）
  - `POST /api/assistants/:id/messages` `SendMainMessageInput` → **202** `{task, userMessage, assistantMessage, event}`：同步写入 user task 消息 + assistant summary 占位消息（content=''，status='streaming'，hasCollaboration=false，sessionKey='assistant:<id>'，meta.phase='queued'）+ task + 入队 `task` 事件（source='user', priority 默认 4, targetRole='assistant', targetId=assistantId, payload {content, taskId, userMessageId, assistantMessageId, conversationId}）。**立即返回不等待模型**。若输入 `engine` 提供，可更新 assistant.engine。
  - `GET /api/assistants/:id/main-session/raw` → `SessionRawView`
- Tasks / B 窗口：
  - `GET /api/tasks/:taskId/collab` → `CollabView`（无协作者/不存在返回 404）
  - `POST /api/tasks/:taskId/messages` `SendCollabMessageInput` → 202 `{userMessage, event, agent}`（解析规则见 3.6；无 @ 或 agent 不存在 → 400）
- Sessions：
  - `GET /api/sessions/:agentKey/raw` → `SessionRawView`（agentKey URL 解码；未知返回 `{agentKey, session:null, source:'none', transcript:[], rawEvents:[]}` 200）
- Events：
  - `GET /api/events?limit=200` → `Event[]`（按 seq 降序，最新在前）
  - `GET /api/queue` → `Event[]`（当前内存优先队列快照，队首在前）
  - `POST /api/events` `EventInput` → 202 `Event`（走 EventReceiver；targetRole/targetId 默认处理：assistant 未指定 targetId 时若仅一个助手取之，否则 'user'）
- Plugins：
  - `GET /api/plugins` → `SourcePlugin[]`
  - `POST /api/plugins` `SourcePluginInput` → 201 `SourcePlugin`
  - `PATCH /api/plugins/:id` 部分 → `SourcePlugin`
  - `DELETE /api/plugins/:id` → `{ok:true}`
  - `POST /api/plugins/:id/run` → 202 `{event: Event | null, plugin: SourcePlugin}`（立即执行一次扫描/产生事件；webhook kind 可产生一条测试事件）
  - `POST /api/webhooks/:pluginId` 任意 JSON → 202 `{event: Event, plugin: SourcePlugin}`
- Filesystem：
  - `GET /api/fs/list?path=` → `{path, parent, dirs:[{name,path}]}`（列出子目录；无 path 默认项目根或用户 home；不存在 → 400；用于前端绑定文件夹弹窗）
- SSE：
  - `GET /api/stream` → `text/event-stream`，头部 `Cache-Control: no-cache`, `Connection: keep-alive`, `X-Accel-Buffering: no`。连接后先发 `{type:'hello',...}` 与当前队列快照 `{type:'queue', data:[...]}`；每 15s 发 `: ping\n\n`。广播格式 `data: ${JSON.stringify(evt)}\n\n`（SseEvent）。连接断开清理。流式文本更新：onEvent text_delta 累积到消息 content 后，SSE 立即推送 `message`（可每 30ms 合并节流一次）；同时节流写 DB（~120ms）并在最终 done 时完整落库。
- 静态：非 `/api` 的 GET，若 `dist/index.html` 存在则按文件返回（防路径穿越），未知路径回退 index.html；否则 404 文本提示先 `npm run build` 或使用 vite dev。

## 7. 前端契约（src/workbench/）

- `src/main.tsx` 保持不变（引入 `./styles.css`）；`App.tsx` 顶层按 hash 切换：默认 `#/demo` 显示演示（原页面完整保留），`#/workbench` 显示工作台。提供可见的切换按钮（demo 顶栏加"🤖 多智能体工作台"按钮；工作台顶栏加"⚡ 事件流转演示"按钮），切换更新 `location.hash` 并监听 `hashchange`。
- API client：`src/workbench/api.ts`，统一 fetch 封装（相对 `/api`），类型全部来自 `../../types/index.ts`。SSE 用 `new EventSource('/api/stream')`；收到 `message/agent/task/event/queue/session` 更新本地状态（按 id upsert），断线自动重连（EventSource 自带）并在 open 时重新拉取当前视图。
- 工作台界面（深色，延续现有 `styles.css` 的 CSS 变量，全部新样式加 `.wb-` 前缀，写入新 css 文件由工作台引入；**不要修改 src/styles.css**）：
  1. **助手管理 / 侧栏**：助手列表（created 后默认选中）、新建助手表单/弹窗：
     - 名称、描述、**绑定文件夹**（输入框 + "浏览"按钮调用 `/api/fs/list` 选择目录弹窗）、引擎选择器（图标 + 名称，Claude Code / Pi）、Harness 配置：System Prompt 文本域、Skills（逗号分隔）、MCP Config（JSON 文本域，带校验提示）。创建/编辑走 API，错误显示。
  2. **A 窗口（主对话）**：
     - 顶部显示助手名、绑定文件夹路径、引擎图标+名称、SSE 连接状态、事件总线/插件抽屉开关。
     - 消息区只展示用户提问与主助手 summary 的消息对：用户消息（任务内容）与助手最终总结。流式时实时显示增量文本 + 状态（排队/规划/子智能体执行中/汇总中/完成/错误，可读 meta/task 状态）；流式光标/动画。
     - 若 summary 的 `hasCollaboration` 为 true（或 task.hasCollaboration），整条回答可点击/有"查看协作详情 →"按钮 → 打开 B 窗口（对应 taskId）。
     - 底部输入区：多行输入框 + 发送按钮；**异步非阻塞**：任何时候都可发送、可连续发送多个任务（不锁定输入框；新任务立即显示用户气泡与助手流式占位）。输入框下方为**引擎选择器**：每个选项包含 SVG 图标 + 引擎名称（禁止纯文字），点击切换（PATCH 助手 engine 或随消息提交），选中态明显。
     - A 窗口顶部/助手卡片可提供"查看主助手底层 Session"入口（调用 main-session raw API）加分项。
  3. **B 窗口（协作详情）**：整体布局与 A 一致（顶部标题栏 + 消息流 + 底部输入区），聚焦协作过程：
     - 顶部：返回 A 窗口按钮、任务标题、子智能体 roster（每个 agent 显示 @name、角色、状态 IDLE/BUSY/WAITING 颜色点），点击 roster 项或消息上的"底层 Session"按钮打开原始 Session 查看弹窗。
     - 消息流实时展示：主助手调用（`@a` agent_call，带调用上下文/任务内容）、子智能体回复（agent_reply，流式，区分颜色/头像/名字）、用户直连指令、system 提示。点击某条 agent 消息的 session 入口打开原始 Session。
     - 底部输入区与 A 一致：输入 `@a 追问指令`，发送调用 POST `/api/tasks/:taskId/messages`；可点击 roster 自动填入 `@a `；错误（未 @ 或 agent 不存在）提示；同样非阻塞，可连续发送。下方也显示引擎选择器（图标+名称，与 A 一致样式）。
  4. **底层 Session 弹窗**：展示 agentKey、引擎、sessionId、cwd、rawLogPath、source；列表渲染 transcript（类型/角色/时间/文本/tool），可展开查看原始 JSON；也展示 rawEvents 计数或列表；空态提示"该智能体尚未产生引擎记录"。
  5. **事件总线 / 数据源插件抽屉（加分展示调度架构）**：实时事件列表（按优先级着色 P1–P5、状态、来源、类型、目标、时间、父事件/任务）；优先队列当前顺序；数据源插件列表（kind/名称/开关/立即扫描/删除）+ 新建简单插件（folder-scan 文件夹路径/interval 或 timer/webhook）；可注入事件（选择类型/优先级/目标/摘要 -> POST /api/events）；webhook 端点地址展示。
- 视觉质量：专业、精致、密度适中，信息层级清晰；不能出现明显溢出/文字截断/占位错误；窄屏可用。

## 8. 测试与验收

- 后端（worker 1 自测）：
  - `npx tsc --noEmit -p tsconfig.server.json` 通过；
  - 用 `EVENTBUS_DB=data/w1-test.db PORT=8791` 启动，脚本真实调用 Claude Code：
    1) 创建助手绑定 `demo-workspace`；
    2) 发送简单任务（如"列出工作目录里有哪些文件，一句话总结"）→ 轮询 A 窗口消息，确认流式出现、最终 done、内容合理；
    3) 发送复杂任务（明确要求拆分：例如"请拆成多个子智能体并行分析 demo-workspace 里的 notes.md、data.csv、todo.txt，各自总结后再汇总"）→ 确认 hasCollaboration、B 窗口出现 @a/@b/@c 调用与回复、task done、最终汇总包含各子结果；
    4) B 窗口 @a 直连追问 → 确认 B 新增 user_directive + agent_reply，且子智能体 sessionId 与之前一致（共享 Session）；
    5) `GET /api/sessions/:agentKey/raw` 返回 native transcript（真实 Claude Code JSONL 记录）且 rawLogPath 存在；
    6) 检查 SQLite 各表有数据；插件 CRUD/触发、事件优先级排队正常。
  - 测试完清理 `data/w1-test.db*` 与临时文件，不占用 8791 端口（正常服务端口 8787 留给最终联调）。
- 前端（worker 2 自测）：`npm run build` 通过（`tsc --noEmit` 只含 src/types）；确认演示页面未被破坏（可 `npm run dev` 后访问，或只做静态检查）。可在后端就绪后联调，但不要依赖后端立即可用。
- 联调（coordinator / QA）：启动后端 8787 + vite 5173，通过浏览器真实走最终用户测试：创建助手绑定文件夹 → 简单任务 → 复杂并行任务 → 数据库检查 → 页面渲染与跳转 → 查看 Claude Code 真实记录。
