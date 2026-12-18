# EventBus 事件流转演示（React + Vite + TypeScript）

可视化演示 **多源事件接入 → 优先队列插队 → Dispatcher 路由 → Agent / 用户状态机 → Agent 提问回流闭环** 的交互动效 Demo。

## 快速开始

```bash
npm install        # 复用 main 目录依赖缓存；环境为 nvm 当前 Node 24.14.1
npm run dev        # 启动开发服务器 http://localhost:5173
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
