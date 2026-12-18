# AgentHive —— 事件驱动的多智能体蜂巢工作台

> 蜂巢般的智能体协作系统：事件总线是蜂巢的信息流，主助手如蜂后负责拆解与汇总，子智能体如工蜂并行执行任务。

基于 **React + Vite + TypeScript** 的双页面应用：

- **`#/demo`（默认）**：事件流转动效演示 —— 多源事件接入 → 优先队列插队 → Dispatcher 路由 → Agent / 用户状态机 → 提问回流闭环。
- **`#/workbench`（核心）**：事件驱动调度的多智能体协作工作台 —— 主助手绑定本地文件夹、A 窗口异步非阻塞任务对话、主助手拆分并行子智能体、B 窗口 `@Agent` 协作与直连、Claude Code 真实流式执行与底层 Session 透视、SQLite 持久化、数据源插件与事件总线监控。

## 快速开始

环境：Node 24.14.1（后端使用内置 `node:sqlite` 与原生 TypeScript 运行，**无新增运行时依赖**）。

```bash
npm install
npm run dev:all     # 同时启动后端 (127.0.0.1:8787) 与 Vite (localhost:5173)
# 或分两个终端：
npm run dev:server  # 启动后端 http://127.0.0.1:8787（SQLite: data/eventbus.db）
npm run dev         # 启动前端 http://localhost:5173（/api 代理到 8787）
npm run build       # 前端 tsc --noEmit && vite build
npm run typecheck:server  # 后端 TypeScript 检查
```

打开 `http://localhost:5173/#/workbench`（或从演示页顶栏点击「🤖 多智能体工作台」进入）。
`demo-workspace/` 是用于演示的示例工作目录（`notes.md` / `data.csv` / `todo.txt`）。

构建后也可只运行后端即可访问生产版 UI：先 `npm run build`，再 `npm run server`，访问 `http://127.0.0.1:8787/`。

## 界面截图

以下截图取自真实端到端测试（真实 Claude Code 引擎流式执行 + SQLite 持久化）。

### 多智能体工作台

| 新建助手与 Harness 配置 | A 窗口：任务与最终汇总 |
| --- | --- |
| ![新建助手与 Harness 配置](docs/screenshots/workbench-assistant-config.png) | ![A 窗口任务与最终汇总](docs/screenshots/workbench-window-a.png) |

| B 窗口：`@a/@b/@c` 并行协作详情 | B 窗口：用户 `@子智能体` 直连追问 |
| --- | --- |
| ![B 窗口子智能体协作](docs/screenshots/workbench-window-b.png) | ![B 窗口 @子智能体直连](docs/screenshots/workbench-direct-mention.png) |

| Markdown / Mermaid 图表渲染 |
| --- |
| ![Markdown 与 Mermaid 渲染](docs/screenshots/workbench-markdown-mermaid.png) |

### 事件流转演示页

![事件流转演示](docs/screenshots/demo-event-flow.png)

## 多智能体工作台

### 架构与目录

| 模块 | 位置 | 职责 |
| --- | --- | --- |
| 统一类型 | `types/index.ts` | `Event` / `Agent` / `Session` / `EngineAdapter` 及全部 API DTO、SSE 协议 |
| SQLite 持久化 | `db/`（`schema.sql`、`index.ts`、`repositories.ts`） | `node:sqlite` 存取 assistants、conversations、tasks、messages、agents、events、agent_sessions、source_plugins |
| 优先队列 | `core/dispatcher/priority-queue.ts` | `priority DESC, seq ASC`，高优先级插队，返回插入位置与插队标记 |
| 事件接收器 | `core/receiver.ts` | 多源事件持久化 → 入队 → SSE 广播 → 触发调度 |
| Dispatcher | `core/dispatcher/dispatcher.ts` | 按类型 + 目标角色路由；目标忙碌时事件在队列等待、空闲后按优先级消费；跨目标并行 |
| 业务编排 | `core/orchestrator.ts` | 主助手直接回答/拆分计划、子智能体并行任务、`result` 事件回流、主助手汇总、B 窗口 `@` 直连 |
| 执行引擎 | `engines/` | `claude-code.ts` 真实调用 Claude Code CLI（流式 NDJSON + `--session-id`/`--resume` 会话共享）；`pi.ts` 预留 Pi 适配；`registry.ts` 可扩展注册表 |
| 数据源插件 | `plugins/` | `folder-scan` 定时扫描文件夹变更、`timer` 定时事件、`webhook` Webhook 接收，支持启停与即时触发 |
| 服务端 | `server/` | `node:http` REST API、SSE 实时推送、`dist/` 静态托管 |
| 工作台前端 | `src/workbench/` | A/B 双窗口、助手与 Harness 管理、文件夹浏览、引擎图标选择器、原始 Session 查看器、事件总线/插件抽屉；消息支持 Markdown（GFM + 代码块，`react-markdown` / `remark-gfm`）与 Mermaid 图表（按需动态加载 `mermaid`）；A↔B 视图、弹窗与抽屉带过渡动效 |
| 演示页面 | `src/App.tsx` + `src/DemoApp.tsx` + `src/engine/` + `src/components/` | 保留原有事件流转动效 Demo |

### 核心闭环

1. 用户向主助手发送消息 → 写入 A 窗口用户任务消息 + 主助手占位消息，投递 `task` 事件到 EventReceiver（**立即返回，异步非阻塞**，可连续发送新任务）。
2. Dispatcher 按优先级将 `task` 派发给空闲主助手 → 调用 Claude Code 流式执行：
   - 简单任务：第一行 `[[DIRECT]]` 后直接流式输出到 A 窗口；
   - 复杂任务：`[[DELEGATE]]` + JSON 计划 → 创建协作会话与子智能体 `a/b/c`，B 窗口写入 `@a` 调用消息，并将多个 `subtask` 事件入队。
3. 子智能体事件按优先级并行派发 → 各自拥有独立 Claude Code Session，流式回复写入 B 窗口；完成后反向构造 `result` 事件投递回 EventReceiver。
4. 全部 `result` 事件到齐 → 主助手复用同一 Session 汇总 → 流式写入 A 窗口最终总结；A 窗口回答可点击进入 B 窗口。
5. B 窗口中用户 `@a 指令` → `directive` 事件入队 → 该子智能体复用同一 Session 继续回复，体现多轮共享 Session。
6. 每个智能体的 `AgentSessions` 记录 sessionId、cwd、原始 JSONL 路径与捕获的流式事件；界面「底层 Session」可查看 Claude Code 真实 JSONL 对话记录。

### 数据与接口

- 数据库：`data/eventbus.db`（可用 `EVENTBUS_DB` 覆盖；`PORT` 覆盖端口 8787）。
- 主要 API：`/api/assistants`、`/api/assistants/:id/messages`、`/api/assistants/:id/conversation`、`/api/tasks/:taskId/collab`、`/api/tasks/:taskId/messages`、`/api/sessions/:agentKey/raw`、`/api/events`、`/api/queue`、`/api/plugins`、`/api/webhooks/:pluginId`、`/api/fs/list`、`/api/stream`（SSE）。完整契约见 `docs/CONTRACT.md`。
- 定时扫描插件在首次启动时自动写入默认插件记录；可在工作台「事件总线 / 插件」抽屉中开关、立即运行、创建或删除。

### 工作台验收路径

1. 进入「多智能体工作台」→ 新建助手，填写名称并绑定本地文件夹（如 `D:\code\orca\workspaces\EventBusExample\demo-workspace`），配置 Harness（System Prompt / Skills / MCP）。
2. 在 A 窗口输入简单任务（如「列出工作目录里有哪些文件，用一两句话总结」），观察流式输出与完成状态。
3. 不等待上一步结束，继续发送复杂任务（如「请务必拆分任务：创建 a、b、c 三个子智能体并行工作，分别分析 demo-workspace 下的 notes.md、data.csv、todo.txt……并汇总」）。
4. 点击带「查看协作详情」的汇总回答进入 B 窗口，观察 `@a/@b/@c` 调用与子智能体流式回复；输入 `@a 追问…` 验证直连与 Session 复用。
5. 点击子智能体 roster 或消息上的「底层 Session」查看 Claude Code 原生 JSONL 记录。
6. 检查 `data/eventbus.db` 中各表记录与 `agent_sessions.raw_log_path` 指向的真实 `~/.claude/projects/.../<session>.jsonl` 文件。

---

# 附：事件流转动效演示页

可视化演示 **多源事件接入 → 优先队列插队 → Dispatcher 路由 → Agent / 用户状态机 → Agent 提问回流闭环** 的交互动效 Demo（AgentHive 调度内核的可视化雏形）。

## 快速开始（演示页）

```bash
npm run dev        # 启动开发服务器 http://localhost:5173（默认 #/demo）
npm run build      # tsc --noEmit && vite build
npm run preview    # 预览构建产物
```

## 模块划分

| 模块 | 文件 | 职责 |
| --- | --- | --- |
| 事件模型 | `src/types.ts` | 事件、优先级、发送方/目标角色、Agent 状态、日志与引擎状态类型，P1–P5 元数据 |
| 优先队列与路由 | `src/engine/queue.ts` | `insertIntoQueue`（按优先级稳定插入、高优先级插队前移）、`routeEvent`（按事件类型 + 目标角色路由） |
| 仿真引擎 | `src/engine/simulator.ts` | 回合制 `tickEngine` 纯函数：接收→入队→Dispatcher→目标节点→Agent 处理/提问回流/等待队列；`injectEvents` 多源事件注入 |
| 场景预设 | `src/engine/presets.ts` | 普通入队、高优先级插队、忙碌排队、提问回流、连发/一键插队、自动演示时间线 |
| 动效画布 | `src/components/Canvas.tsx` | 四栏流转画布：接收器 / 优先队列（FLIP 排序重排 + 插队高亮）/ Dispatcher / Agent 与用户；飞行标签由 `FlightLayer.tsx` 沿真实 DOM 锚点绘制 |
| 事件触发器 | `src/components/TriggerConsole.tsx` | 预设场景按钮、一键插队、连发 3 条、自定义事件表单（来源、类型、优先级、目标角色、是否提问） |
| 事件时间轴 | `src/components/Timeline.tsx` | 按回合倒序展示接收 / 入队 / 插队 / 路由 / 分发 / 排队 / 开始 / 完成 / 提问 / 回复日志 |

## 演示逻辑说明

- **多源事件接入**：用户、外部系统、Agent 三类来源；事件携带类型、优先级、发送方、目标角色。
- **优先队列插队**：事件先在接收器停留 1 回合，再按优先级降序稳定插入队列；后来居上者标出「插队 ↑」并触发队列重排动画与日志 `⚡`。
- **Dispatcher 路由**：`question` → 用户；`reply` → 发起提问的 Agent；`alert / request / task` → 事件指定的目标角色（Agent 或用户）。界面展示「类型 + 目标角色 → 目的地」路由公式。
- **忙碌排队**：目标 Agent 忙碌时，事件按优先级进入其等待队列并展示排队位次；Agent 空闲后自动从等待队列取出处理。
- **提问回流闭环**：带 `question` 的任务执行到一半时，Agent 状态切换为「提问中」，生成 P4 提问事件回流接收器 → 优先队列 → Dispatcher → 用户；用户自动生成 P4 回复事件回流接收器并再次分发回原 Agent。
- **动效与可观测性**：回合制自动/暂停/重置、0.5×/1×/2× 速度；飞行标签展示事件在「来源→接收器→优先队列→Dispatcher→Agent/用户」之间的流转；顶部统计回合、队列长度、处理中、已完成、插队、提问次数。

## 验收对照

1. 普通入队：点击「普通请求入队」或「自动演示」。
2. 高优先级插队：队列非空时点击「高优先级插队」/「一键插队」，或使用「自动演示」。
3. Agent 忙碌排队：点击「Agent 忙碌排队」（3 条连发到执行 Agent）。
4. Agent 提问回流并再次分发：点击「Agent 提问回流」，观察提问事件 → 用户 → 回复 → 回到原 Agent 全链路。
5. `npm run build`（`tsc --noEmit` + `vite build`）通过。
