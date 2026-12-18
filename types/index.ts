/**
 * EventBus 多智能体工作台 —— 前后端共享的统一类型定义。
 *
 * 目录约定：
 *  - 本文件：Event / Agent / Session / EngineAdapter 及所有 API DTO、SSE 协议
 *  - db/：SQLite 持久化
 *  - core/：EventReceiver、PriorityQueue、Dispatcher、Orchestrator
 *  - engines/：Claude Code / Pi 引擎适配器与注册表
 *  - plugins/：定时扫描数据源插件
 *  - server/：HTTP API、SSE、静态资源
 *  - src/workbench/：多智能体工作台前端（A/B 双窗口）
 *
 * 注意：demo 页面使用 src/types.ts 中的仿真类型，两者互不干扰。
 */

/* ============================== 基础 ============================== */

/** 优先级：5 最高（紧急），1 最低。队列按 priority 降序、seq 升序消费。 */
export type Priority = 1 | 2 | 3 | 4 | 5;

export type EngineId = 'claude-code' | 'pi';

export const ENGINE_META: Record<EngineId, { name: string; vendor: string }> = {
  'claude-code': { name: 'Claude Code', vendor: 'Anthropic' },
  pi: { name: 'Pi', vendor: 'pi-coding-agent' },
};

/* ============================== Event ============================== */

export type EventSource = 'user' | 'webhook' | 'plugin' | 'agent' | 'system';

export type EventType =
  | 'task' // 用户 -> 主助手：完整任务
  | 'subtask' // 主助手 -> 子智能体：拆分后的并行子任务
  | 'result' // 子智能体 -> 主助手：执行结果回流（双向闭环）
  | 'directive' // 用户 -> 子智能体：B 窗口 @ 直连指令
  | 'question'
  | 'reply'
  | 'alert'
  | 'request';

export type EventTargetRole = 'assistant' | 'subagent' | 'user';

export type EventStatus = 'queued' | 'dispatched' | 'processing' | 'done' | 'failed';

export interface Event {
  id: string;
  /** 全局递增序号，用于同优先级 FIFO 稳定排序 */
  seq: number;
  source: EventSource;
  type: EventType;
  priority: Priority;
  targetRole: EventTargetRole;
  /** assistantId / agentId / 'user' */
  targetId: string;
  payload: Record<string, unknown>;
  status: EventStatus;
  taskId: string | null;
  conversationId: string | null;
  parentEventId: string | null;
  createdAt: string;
  dispatchedAt: string | null;
  completedAt: string | null;
}

export interface EventInput {
  source: EventSource;
  type: EventType;
  priority?: Priority;
  targetRole: EventTargetRole;
  targetId?: string;
  payload?: Record<string, unknown>;
  taskId?: string | null;
  conversationId?: string | null;
  parentEventId?: string | null;
}

/* ============================== Assistant / Harness ============================== */

/** 主智能体扩展能力配置。mcpConfig 为 JSON 文本（{"mcpServers":{...}}），允许为空。 */
export interface HarnessConfig {
  systemPrompt: string;
  skills: string[];
  mcpConfig: string;
  model?: string;
}

export interface Assistant {
  id: string;
  name: string;
  description: string;
  /** 绑定的本地工作空间文件夹绝对路径 */
  folderPath: string;
  engine: EngineId;
  harness: HarnessConfig;
  createdAt: string;
  updatedAt: string;
}

export interface AssistantInput {
  name: string;
  description?: string;
  folderPath: string;
  engine?: EngineId;
  harness?: Partial<HarnessConfig>;
}

/* ============================== Agent ============================== */

export type AgentStatus = 'IDLE' | 'BUSY' | 'WAITING';

export interface Agent {
  id: string;
  assistantId: string;
  taskId: string | null;
  /** 子智能体短名，如 a / b / c；主助手 isMain=true 且 name='assistant' */
  name: string;
  /** 角色标签，如 "代码分析" */
  role: string;
  description: string;
  taskInstruction: string;
  engine: EngineId;
  status: AgentStatus;
  currentEventId: string | null;
  isMain: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 子智能体在主助手的拆分计划中提交的定义 */
export interface AgentPlanItem {
  name: string;
  role?: string;
  description?: string;
  task: string;
}

/* ============================== Conversation / Task / Message ============================== */

export type ConversationKind = 'main' | 'collab';

export interface Conversation {
  id: string;
  assistantId: string;
  kind: ConversationKind;
  taskId: string | null;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export type TaskStatus = 'queued' | 'planning' | 'running' | 'synthesizing' | 'done' | 'error';

export interface Task {
  id: string;
  assistantId: string;
  /** 主对话 conversation id（A 窗口） */
  conversationId: string;
  userMessageId: string;
  assistantMessageId: string;
  title: string;
  status: TaskStatus;
  hasCollaboration: boolean;
  /** B 窗口协作 conversation id，未触发协作为 null */
  collabConversationId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type MessageRole = 'user' | 'assistant' | 'agent' | 'system';

export type MessageKind =
  | 'task' // A：用户任务内容
  | 'summary' // A：主助手最终任务总结
  | 'agent_call' // B：主助手 @子智能体 调用
  | 'agent_reply' // B：子智能体回复/流式输出
  | 'agent_status' // B：状态提示
  | 'user_directive' // B：用户 @子智能体 直连指令
  | 'system' // B：系统/汇总提示
  | 'plan_note';

export type MessageStatus = 'streaming' | 'done' | 'error';

export interface Message {
  id: string;
  conversationId: string;
  conversationKind: ConversationKind;
  assistantId: string;
  taskId: string | null;
  role: MessageRole;
  /** 'user' | assistantId | subagent agentId | 'system' */
  speakerId: string;
  speakerName: string;
  /** 'assistant' | 'user' | subagent agentId | null */
  targetId: string | null;
  targetName: string | null;
  kind: MessageKind;
  content: string;
  status: MessageStatus;
  /** 仅 A 窗口 summary 有意义：该回答是否触发了子智能体协作 */
  hasCollaboration: boolean;
  eventId: string | null;
  agentId: string | null;
  /** 查看底层原始 session 用的 agentKey：子智能体为 agent.id，主助手为 `assistant:<assistantId>` */
  sessionKey: string | null;
  meta: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/* ============================== Session / Raw log ============================== */

/**
 * 智能体与底层执行引擎 Session 的映射。
 * 同一智能体（agentKey）在多轮协作中共享同一个底层 engine sessionId。
 */
export interface Session {
  id: string;
  /** 主助手：`assistant:<assistantId>`；子智能体：agent.id */
  agentKey: string;
  agentName: string;
  assistantId: string;
  engine: EngineId;
  /** 底层引擎 session id（Claude Code: --session-id / --resume 的 UUID） */
  sessionId: string;
  cwd: string;
  /** 引擎原生日志文件路径（Claude Code JSONL 等），可空 */
  rawLogPath: string | null;
  rawEventCount: number;
  createdAt: string;
  updatedAt: string;
}

export type AgentSession = Session;

export interface RawTranscriptEntry {
  index: number;
  type: string;
  role?: string;
  timestamp?: string;
  text?: string;
  tool?: string;
  raw: unknown;
}

export type RawSessionSource = 'native' | 'db' | 'none';

export interface SessionRawView {
  agentKey: string;
  session: Session | null;
  /** native：引擎原生 JSONL 记录；db：服务端捕获的流式原始事件 */
  source: RawSessionSource;
  transcript: RawTranscriptEntry[];
  rawEvents: unknown[];
}

/* ============================== 视图 DTO ============================== */

export interface AssistantConversationView {
  assistant: Assistant;
  conversation: Conversation | null;
  /** A 窗口：仅用户提问与主助手最终汇总（user/task + assistant/summary），时间升序 */
  messages: Message[];
  /** 该助手的全部任务（用于定位 B 窗口、统计） */
  tasks: Task[];
}

export interface CollabView {
  task: Task;
  conversation: Conversation;
  agents: Agent[];
  /** B 窗口：主助手 @调用、子智能体回复、用户直连指令等，时间升序 */
  messages: Message[];
}

/* ============================== Source Plugins ============================== */

export type PluginKind = 'folder-scan' | 'webhook' | 'timer';

export interface SourcePlugin {
  id: string;
  name: string;
  kind: PluginKind;
  enabled: boolean;
  /** 定时扫描间隔（毫秒）；webhook 插件忽略 */
  intervalMs: number;
  /**
   * 插件配置：
   *  - folder-scan: { folderPath?: string, targetAssistantId?: string, priority?: Priority }
   *  - webhook: { targetAssistantId?: string, priority?: Priority, defaultType?: EventType }
   *  - timer: { message?: string, targetAssistantId?: string, priority?: Priority }
   */
  config: Record<string, unknown>;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SourcePluginInput {
  name: string;
  kind: PluginKind;
  enabled?: boolean;
  intervalMs?: number;
  config?: Record<string, unknown>;
}

/* ============================== SSE ============================== */

export type SseEvent =
  | { type: 'hello'; data: { time: string } }
  | { type: 'message'; data: Message }
  | { type: 'agent'; data: Agent }
  | { type: 'task'; data: Task }
  | { type: 'event'; data: Event }
  | { type: 'queue'; data: Event[] }
  | { type: 'session'; data: Session };

/* ============================== API 请求体 ============================== */

export interface SendMainMessageInput {
  content: string;
  priority?: Priority;
  /** 可选：随消息切换/记录引擎 */
  engine?: EngineId;
}

export interface SendCollabMessageInput {
  /** 必须以 "@agentName " 开头，例如 "@a 请补充说明..." */
  content: string;
}

/* ============================== EngineAdapter 接口 ============================== */

export interface EngineRunOptions {
  /** 智能体唯一 key：主助手 `assistant:<assistantId>`，子智能体 agent.id */
  agentKey: string;
  /** 已有 session id（用于 --resume 共享会话）；null 表示新建会话 */
  sessionId: string | null;
  /** 工作目录（绑定的文件夹） */
  cwd: string;
  /** 本轮用户/上级指令 prompt */
  prompt: string;
  /** 追加到引擎系统提示词（Harness systemPrompt + 角色协议） */
  systemPrompt?: string;
  /** MCP 配置 JSON 文本，可选 */
  mcpConfig?: string;
  /** 技能名列表，可选 */
  skills?: string[];
  /** 模型名，可选（不传则用引擎默认配置） */
  model?: string;
  /** 引擎产生/确认 session id 时回调（首轮 onSession 传入新生成的 sessionId） */
  onSession?: (sessionId: string, rawLogPath?: string | null) => void;
  /** 流式事件回调（文本增量、思考增量、工具调用、原始事件等） */
  onEvent?: (evt: EngineStreamEvent) => void;
  /** 中止信号 */
  signal?: AbortSignal;
}

export interface EngineStreamEvent {
  type:
    | 'session_init'
    | 'text_delta'
    | 'thinking_delta'
    | 'tool_use'
    | 'tool_result'
    | 'status'
    | 'raw'
    | 'error';
  text?: string;
  tool?: string;
  raw?: unknown;
}

export interface EngineRunResult {
  sessionId: string;
  /** 完整最终文本输出 */
  text: string;
  /** 捕获的原始流事件（用于持久化原始日志） */
  rawEvents: unknown[];
  /** 最终原始 result 事件（若引擎提供） */
  result?: unknown;
  isError?: boolean;
  error?: string;
  rawLogPath?: string | null;
}

export interface EngineAdapter {
  readonly id: EngineId;
  readonly name: string;
  /**
   * 执行一轮任务并流式回调。sessionId 非空时必须恢复/复用该底层会话。
   * 实现不得在失败时抛出未捕获异常以外的副作用；失败应 reject(Error)。
   */
  run(options: EngineRunOptions): Promise<EngineRunResult>;
}
