import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import type {
  Agent,
  Assistant,
  AssistantConversationView,
  CollabView,
  EngineId,
  EngineRunOptions,
  EngineRunResult,
  Event,
  EventInput,
  Message,
  MessageStatus,
  Priority,
  RawTranscriptEntry,
  SendCollabMessageInput,
  SendMainMessageInput,
  Session,
  SessionRawView,
  Task,
} from '../types/index.ts';
import * as repo from '../db/repositories.ts';
import { getEngine, hasEngine } from '../engines/registry.ts';
import {
  buildTranscriptFromNative,
  extractContentText,
  findClaudeSessionLog,
} from '../engines/claude-code.ts';
import { broadcast } from '../server/sse.ts';
import { normalizePriority } from './receiver.ts';
import type { EventReceiver } from './receiver.ts';
import type { Dispatcher } from './dispatcher/dispatcher.ts';

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

/* ============================== 流式消息写入 ============================== */

interface MessagePatch {
  content?: string;
  status?: MessageStatus;
  meta?: Record<string, unknown>;
  hasCollaboration?: boolean;
  sessionKey?: string | null;
}

function applyMessagePatch(msg: Message, patch: MessagePatch): void {
  if (patch.content !== undefined) msg.content = patch.content;
  if (patch.status !== undefined) msg.status = patch.status;
  if (patch.meta !== undefined) msg.meta = patch.meta;
  if (patch.hasCollaboration !== undefined) msg.hasCollaboration = patch.hasCollaboration;
  if (patch.sessionKey !== undefined) msg.sessionKey = patch.sessionKey;
  msg.updatedAt = new Date().toISOString();
}

/**
 * 流式写入助手/子智能体消息：
 * - SSE 增量推送每 30ms 合并一次
 * - DB 节流写入每 120ms 一次
 * - flush/finish 时立即完整落库并广播
 */
class MessageStream {
  private message: Message;
  private sseTimer: ReturnType<typeof setTimeout> | null = null;
  private dbTimer: ReturnType<typeof setTimeout> | null = null;
  private sseDirty = false;
  private dbDirty = false;
  private closed = false;

  constructor(message: Message) {
    this.message = { ...message };
  }

  get current(): Message {
    return { ...this.message };
  }

  update(patch: MessagePatch): void {
    if (this.closed) return;
    applyMessagePatch(this.message, patch);
    this.sseDirty = true;
    this.dbDirty = true;
    if (!this.sseTimer) {
      this.sseTimer = setTimeout(() => {
        this.sseTimer = null;
        if (this.sseDirty && !this.closed) {
          this.sseDirty = false;
          broadcast({ type: 'message', data: { ...this.message } });
        }
      }, 30);
    }
    if (!this.dbTimer) {
      this.dbTimer = setTimeout(() => {
        this.dbTimer = null;
        if (this.dbDirty && !this.closed) {
          this.dbDirty = false;
          const updated = repo.updateMessage(this.message.id, {
            content: this.message.content,
            status: this.message.status,
            meta: this.message.meta,
            hasCollaboration: this.message.hasCollaboration,
            sessionKey: this.message.sessionKey,
          });
          if (updated) this.message = updated;
        }
      }, 120);
    }
  }

  async flush(patch?: MessagePatch): Promise<Message> {
    if (this.sseTimer) {
      clearTimeout(this.sseTimer);
      this.sseTimer = null;
    }
    if (this.dbTimer) {
      clearTimeout(this.dbTimer);
      this.dbTimer = null;
    }
    this.sseDirty = false;
    this.dbDirty = false;
    if (patch) applyMessagePatch(this.message, patch);
    const updated = repo.updateMessage(this.message.id, {
      content: this.message.content,
      status: this.message.status,
      meta: this.message.meta,
      hasCollaboration: this.message.hasCollaboration,
      sessionKey: this.message.sessionKey,
    });
    if (updated) this.message = updated;
    broadcast({ type: 'message', data: { ...this.message } });
    return { ...this.message };
  }

  async finish(patch?: MessagePatch): Promise<Message> {
    const msg = await this.flush(patch);
    this.closed = true;
    return msg;
  }
}

/* ============================== Prompt 构建 ============================== */

function mainSystemPrompt(assistant: Assistant, phase: 'planning' | 'synthesizing'): string {
  const harness = assistant.harness;
  const base = harness.systemPrompt?.trim() || '';
  const skills = harness.skills?.length ? `可用技能：${harness.skills.join(', ')}` : '';
  if (phase === 'synthesizing') {
    return [
      `你是多智能体工作台的主助手「${assistant.name}」。`,
      `工作目录：${assistant.folderPath}`,
      `所有子智能体已完成任务。请根据用户提供的子智能体结果，用中文输出一段面向用户的完整最终总结。`,
      `严格要求：只输出总结正文；不要输出 [[DIRECT]]、[[DELEGATE]] 等任何标记，不要输出 JSON。`,
      base ? `【助手额外配置】\n${base}` : '',
      skills,
    ]
      .filter(Boolean)
      .join('\n\n');
  }
  return [
    `你是 EventBus 多智能体工作台的主助手「${assistant.name}」。`,
    `工作目录：${assistant.folderPath}`,
    `你可以直接使用 Read/Glob/Grep/Bash 等工具读取工作目录中的文件。`,
    ``,
    `【路由协议 — 必须严格遵守】`,
    `1) 默认直接回答（绝大多数任务）：回答的第一行必须以 [[DIRECT]] 开头，紧接着换行输出面向用户的完整中文回答。`,
    `   示例：`,
    `   [[DIRECT]]`,
    `   工作目录里有 notes.md、data.csv、todo.txt 三个文件。`,
    `2) 仅当用户明确要求“拆分任务 / 使用多个子智能体 / 并行分工”时才拆分：第一行必须是 [[DELEGATE]]，其后只输出一个 JSON 对象（不要输出多余文字）：`,
    `   {"summary":"计划简述","agents":[{"name":"a","role":"角色","description":"简述","task":"自包含的子任务指令"}]}`,
    `   agents 最多 8 个，name 使用 a、b、c… 短名，每个 task 必须是子智能体能独立完成的具体指令。`,
    `3) 不确定是否拆分时一律使用 [[DIRECT]]。简单列出/总结文件属于直接回答，不要拆分。`,
    `4) 回答尽量简洁。`,
    base ? `【助手系统提示词】\n${base}` : '',
    skills,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function subagentSystemPrompt(assistant: Assistant, agent: Agent): string {
  const harness = assistant.harness;
  return [
    `你是多智能体工作台中的子智能体 @${agent.name}（角色：${agent.role || '协作分析'}）。`,
    `所属主助手：${assistant.name}；工作目录：${assistant.folderPath}`,
    `你只负责完成主助手分派的子任务：直接使用工具读取必要文件并给出清晰、简洁、自包含的中文结论。`,
    `不要输出任何 [[DIRECT]]/[[DELEGATE]] 标记，不要输出 JSON 协议，不要试图联系其他子智能体。`,
    harness.systemPrompt?.trim() ? `【主助手系统提示词精神】\n${harness.systemPrompt.trim()}` : '',
    harness.skills?.length ? `可用技能：${harness.skills.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/* ============================== 路由协议解析 ============================== */

interface ParsedPlanAgent {
  name: string;
  role: string;
  description: string;
  task: string;
}

interface ParsedPlan {
  summary: string;
  agents: ParsedPlanAgent[];
}

type MainClassification = { kind: 'direct'; content: string } | { kind: 'delegate'; plan: ParsedPlan };

function stripLeadingMarkers(text: string): string {
  return text
    .replace(/^(?:```[a-zA-Z0-9_-]*\s*\n?)?\s*\[\[(?:DIRECT|DELEGATE)\]\]\s*\n?/, '')
    .replace(/^\s+/, '');
}

function stripCodeFences(text: string): string {
  const t = text.trim();
  const m = t.match(/^```[a-zA-Z0-9_-]*\s*\n?([\s\S]*?)\n?```\s*$/);
  if (m) return m[1].trim();
  return t;
}

/** 从文本中提取第一个平衡的 JSON 对象（忽略字符串内的括号） */
function extractFirstJsonObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

function normalizePlan(obj: unknown): ParsedPlan | null {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const o = obj as Record<string, unknown>;
  const rawAgents = o.agents;
  if (!Array.isArray(rawAgents)) return null;
  const used = new Set<string>();
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const agents: ParsedPlanAgent[] = [];
  for (const raw of rawAgents) {
    if (agents.length >= 8) break;
    if (!raw || typeof raw !== 'object') continue;
    const a = raw as Record<string, unknown>;
    const task =
      typeof a.task === 'string' && a.task.trim()
        ? a.task.trim()
        : typeof a.instruction === 'string' && a.instruction.trim()
          ? a.instruction.trim()
          : typeof a.description === 'string'
            ? a.description.trim()
            : '';
    if (!task) continue;
    let name = typeof a.name === 'string' ? a.name.trim().toLowerCase() : '';
    if (!/^[a-z][a-z0-9]?$/.test(name) || used.has(name)) {
      name = '';
      for (const ch of letters) {
        if (!used.has(ch)) {
          name = ch;
          break;
        }
      }
      if (!name) {
        let i = agents.length + 1;
        while (used.has(`a${i}`)) i++;
        name = `a${i}`;
      }
    }
    used.add(name);
    agents.push({
      name,
      role: typeof a.role === 'string' ? a.role.trim() : '',
      description: typeof a.description === 'string' ? a.description.trim() : '',
      task,
    });
  }
  if (agents.length === 0) return null;
  return { summary: typeof o.summary === 'string' ? o.summary.trim() : '', agents };
}

function parsePlanFromText(text: string): ParsedPlan | null {
  const cleaned = stripCodeFences(text);
  try {
    const parsed = JSON.parse(cleaned) as unknown;
    const plan = normalizePlan(parsed);
    if (plan) return plan;
  } catch {
    /* fall through */
  }
  // 尝试从文本中提取 JSON 对象（可能有前后说明文字或代码围栏）
  let searchFrom = 0;
  for (let attempt = 0; attempt < 6; attempt++) {
    const objText = extractFirstJsonObject(cleaned.slice(searchFrom));
    if (!objText) break;
    try {
      const parsed = JSON.parse(objText) as unknown;
      const plan = normalizePlan(parsed);
      if (plan) return plan;
    } catch {
      /* ignore */
    }
    const idx = cleaned.indexOf(objText, searchFrom);
    if (idx < 0) break;
    searchFrom = idx + 1;
  }
  return null;
}

function classifyMainOutput(raw: string): MainClassification {
  const text = (raw ?? '').trim();
  if (!text) return { kind: 'direct', content: '' };
  const directMatch = text.match(/^(?:```[a-zA-Z0-9_-]*\s*\n?)?\s*\[\[DIRECT\]\]\s*\n?/);
  if (directMatch) {
    let content = text.slice(directMatch[0].length);
    content = content.replace(/\n?```\s*$/, '').trim();
    return { kind: 'direct', content };
  }
  const delegateIdx = text.search(/\[\[DELEGATE\]\]/);
  if (delegateIdx >= 0) {
    const rest = text.slice(delegateIdx + '[[DELEGATE]]'.length).trim();
    const plan = parsePlanFromText(rest) ?? parsePlanFromText(text);
    if (plan) return { kind: 'delegate', plan };
  }
  // 未遵守标记但输出了可解析的 {"agents":[...]} JSON
  const jsonPlan = parsePlanFromText(text);
  if (jsonPlan) return { kind: 'delegate', plan: jsonPlan };
  // 兜底：直接回答（去掉可能残留的标记）
  const cleaned = text.replace(/^(?:```[a-zA-Z0-9_-]*\s*\n?)?\s*\[\[(?:DIRECT|DELEGATE)\]\]\s*\n?/, '').trim();
  return { kind: 'direct', content: cleaned };
}

/* ============================== Transcript 辅助 ============================== */

function transcriptFromRawEvents(rawEvents: unknown[]): RawTranscriptEntry[] {
  const out: RawTranscriptEntry[] = [];
  let index = 0;
  for (const raw of rawEvents) {
    if (!raw || typeof raw !== 'object') {
      out.push({ index: index++, type: 'raw', text: String(raw), raw });
      continue;
    }
    const o = raw as Record<string, unknown>;
    const type = typeof o.type === 'string' ? o.type : 'raw';
    if (type === 'stream_event') {
      const ev = (o.event ?? {}) as Record<string, unknown>;
      const delta = (ev.delta ?? {}) as Record<string, unknown>;
      if (delta.type === 'text_delta' && typeof delta.text === 'string') {
        out.push({ index: index++, type: 'text_delta', role: 'assistant', text: delta.text, raw });
      } else if (delta.type === 'thinking_delta') {
        out.push({
          index: index++,
          type: 'thinking_delta',
          role: 'assistant',
          text: typeof delta.thinking === 'string' ? delta.thinking : '',
          raw,
        });
      }
      continue;
    }
    if (type === 'result') {
      const entry: RawTranscriptEntry = {
        index: index++,
        type: 'result',
        role: 'assistant',
        raw,
      };
      if (typeof o.result === 'string') entry.text = o.result;
      out.push(entry);
      continue;
    }
    if (type === 'assistant') {
      const msg = (o.message ?? {}) as Record<string, unknown>;
      const ex = extractContentText(msg.content);
      const entry: RawTranscriptEntry = { index: index++, type: 'assistant', role: 'assistant', raw };
      if (ex.text) entry.text = ex.text;
      if (ex.tools.length) entry.tool = ex.tools.join(', ');
      out.push(entry);
      continue;
    }
    if (type === 'raw_text') {
      out.push({
        index: index++,
        type: 'raw_text',
        text: typeof o.text === 'string' ? o.text : '',
        raw,
      });
      continue;
    }
    const entry: RawTranscriptEntry = { index: index++, type, raw };
    if (typeof o.subtype === 'string') entry.role = o.subtype;
    if (typeof o.text === 'string') entry.text = o.text;
    out.push(entry);
  }
  return out;
}

/* ============================== Orchestrator ============================== */

export class Orchestrator {
  private receiver: EventReceiver;
  private dispatcher: Dispatcher;

  constructor(receiver: EventReceiver, dispatcher: Dispatcher) {
    this.receiver = receiver;
    this.dispatcher = dispatcher;
  }

  /* ------------------------- 会话持久化 ------------------------- */

  private recordSessionMeta(opts: {
    agentKey: string;
    agentName: string;
    assistantId: string;
    engine: EngineId;
    cwd: string;
    sessionId: string;
    rawLogPath?: string | null;
  }): void {
    try {
      const rec = repo.saveAgentSession(
        {
          agentKey: opts.agentKey,
          agentName: opts.agentName,
          assistantId: opts.assistantId,
          engine: opts.engine,
          sessionId: opts.sessionId,
          cwd: opts.cwd,
          rawLogPath: opts.rawLogPath ?? undefined,
        },
        true,
      );
      broadcast({ type: 'session', data: rec.session });
    } catch (e) {
      console.warn('[session] 保存会话元数据失败：', e instanceof Error ? e.message : e);
    }
  }

  private persistEngineOutcome(opts: {
    agentKey: string;
    agentName: string;
    assistantId: string;
    engine: EngineId;
    cwd: string;
    result?: EngineRunResult;
    error?: unknown;
  }): void {
    const err = opts.error as
      | (Error & { rawEvents?: unknown[]; rawLogPath?: string | null; sessionId?: string })
      | undefined;
    const sessionId = opts.result?.sessionId || err?.sessionId || '';
    if (!sessionId) return;
    const rawLogPath =
      opts.result?.rawLogPath ?? err?.rawLogPath ?? (opts.engine === 'claude-code' ? findClaudeSessionLog(sessionId) : null);
    const rawEvents = opts.result?.rawEvents ?? (Array.isArray(err?.rawEvents) ? err.rawEvents : undefined);
    try {
      const rec = repo.saveAgentSession(
        {
          agentKey: opts.agentKey,
          agentName: opts.agentName,
          assistantId: opts.assistantId,
          engine: opts.engine,
          sessionId,
          cwd: opts.cwd,
          rawLogPath,
          rawEvents,
        },
        true,
      );
      broadcast({ type: 'session', data: rec.session });
    } catch (e) {
      console.warn('[session] 保存会话记录失败：', e instanceof Error ? e.message : e);
    }
  }

  private async runEngine(engineId: EngineId, options: EngineRunOptions): Promise<EngineRunResult> {
    const engine = getEngine(engineId);
    return this.dispatcher.mutex.run(options.agentKey, () => engine.run(options));
  }

  /* ------------------------- 主助手任务 ------------------------- */

  async runMainTask(event: Event): Promise<void> {
    const payload = event.payload || {};
    const taskId = String(payload.taskId ?? event.taskId ?? '');
    const task = taskId ? repo.getTask(taskId) : null;
    if (!task) {
      console.warn(`[orchestrator] runMainTask 找不到任务 ${taskId}`);
      return;
    }
    if (task.status === 'done' || task.status === 'error') return;
    const assistant = repo.getAssistant(task.assistantId);
    if (!assistant) {
      repo.updateTask(task.id, { status: 'error' });
      const t = repo.getTask(task.id);
      if (t) broadcast({ type: 'task', data: t });
      throw new Error('助手不存在');
    }
    const summaryMsg = repo.getMessage(task.assistantMessageId);
    if (!summaryMsg) throw new Error('主助手占位消息不存在');
    const userMsg = repo.getMessage(task.userMessageId);
    const userContent = userMsg?.content || String(payload.content ?? '');

    const agentKey = `assistant:${assistant.id}`;
    const mainBusyKey = `assistant:${assistant.id}`;
    const stream = new MessageStream(summaryMsg);
    const initialMeta = { ...summaryMsg.meta };
    const engineId: EngineId = hasEngine(assistant.engine) ? assistant.engine : 'claude-code';
    const cwd = assistant.folderPath;
    const existing = repo.getAgentSessionRecord(agentKey)?.session;

    this.dispatcher.setBusy(mainBusyKey, true);
    try {
      const planningTask = repo.updateTask(task.id, { status: 'planning' });
      if (planningTask) broadcast({ type: 'task', data: planningTask });
      await stream.flush({
        content: '',
        status: 'streaming',
        meta: { ...initialMeta, phase: 'planning' },
      });

      let buffered = '';
      let streamMode: 'pending' | 'direct' | 'delegate' = 'pending';

      const visibleDirect = (acc: string): string => {
        const m = acc.match(/^\s*\[\[DIRECT\]\]/);
        if (m) return acc.slice(m[0].length).replace(/^\r?\n/, '');
        if (acc.trimStart().startsWith('[[')) return '';
        return acc.trimStart();
      };

      const result = await this.runEngine(engineId, {
        agentKey,
        sessionId: existing?.sessionId || null,
        cwd,
        prompt: userContent,
        systemPrompt: mainSystemPrompt(assistant, 'planning'),
        mcpConfig: assistant.harness.mcpConfig,
        skills: assistant.harness.skills,
        model: assistant.harness.model,
        onSession: (sid, rawLogPath) =>
          this.recordSessionMeta({
            agentKey,
            agentName: assistant.name,
            assistantId: assistant.id,
            engine: engineId,
            cwd,
            sessionId: sid,
            rawLogPath,
          }),
        onEvent: (evt) => {
          if (evt.type !== 'text_delta' || !evt.text) return;
          buffered += evt.text;
          if (streamMode === 'pending') {
            const trimmed = buffered.trimStart();
            if (trimmed.startsWith('[[DIRECT]]')) streamMode = 'direct';
            else if (trimmed.startsWith('[[DELEGATE]]')) streamMode = 'delegate';
            else if (trimmed.startsWith('[[')) {
              /* 等待标记确定 */
            } else if (trimmed.startsWith('{') || trimmed.startsWith('```')) {
              /* 可能是无标记的 JSON 计划，等到最终结果再判定 */
            } else if (trimmed.length > 0) {
              streamMode = 'direct';
            }
          }
          if (streamMode === 'direct') {
            stream.update({ content: visibleDirect(buffered) });
          }
        },
      });

      this.persistEngineOutcome({
        agentKey,
        agentName: assistant.name,
        assistantId: assistant.id,
        engine: engineId,
        cwd,
        result,
      });

      const classified = classifyMainOutput(result.text);
      if (classified.kind === 'delegate') {
        await this.delegateToAgents({
          assistant,
          task,
          event,
          plan: classified.plan,
          stream,
          baseMeta: initialMeta,
        });
      } else {
        const content = classified.content.trim();
        await stream.finish({
          content: content || '（模型未返回内容）',
          status: 'done',
          hasCollaboration: false,
          sessionKey: agentKey,
          meta: { ...initialMeta, phase: 'done', routed: 'direct' },
        });
        const doneTask = repo.updateTask(task.id, { status: 'done' });
        if (doneTask) broadcast({ type: 'task', data: doneTask });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.persistEngineOutcome({
        agentKey,
        agentName: assistant.name,
        assistantId: assistant.id,
        engine: engineId,
        cwd,
        error: err,
      });
      await stream.finish({
        content: `执行失败：${msg}`,
        status: 'error',
        meta: { ...initialMeta, phase: 'error', error: msg },
      });
      const failedTask = repo.updateTask(task.id, { status: 'error' });
      if (failedTask) broadcast({ type: 'task', data: failedTask });
      throw err;
    } finally {
      this.dispatcher.setBusy(mainBusyKey, false);
    }
  }

  private async delegateToAgents(opts: {
    assistant: Assistant;
    task: Task;
    event: Event;
    plan: ParsedPlan;
    stream: MessageStream;
    baseMeta: Record<string, unknown>;
  }): Promise<void> {
    const { assistant, task, event, plan, stream, baseMeta } = opts;
    const collab = repo.createCollabConversation(assistant.id, task.id, task.title || '协作任务');
    const runningTask = repo.updateTask(task.id, {
      hasCollaboration: true,
      collabConversationId: collab.id,
      status: 'running',
    });
    if (runningTask) broadcast({ type: 'task', data: runningTask });

    const agents = plan.agents.map((item) => {
      const agent = repo.createAgent({
        assistantId: assistant.id,
        taskId: task.id,
        name: item.name,
        role: item.role,
        description: item.description,
        taskInstruction: item.task,
        engine: assistant.engine,
        status: 'IDLE',
        isMain: false,
      });
      broadcast({ type: 'agent', data: agent });
      return agent;
    });
    const names = agents.map((a) => a.name);
    await stream.flush({
      content: `已拆分 ${agents.length} 个子智能体（${names.map((n) => `@${n}`).join(' ')}）并行执行${plan.summary ? `：${plan.summary}` : '…'}`,
      status: 'streaming',
      hasCollaboration: true,
      sessionKey: `assistant:${assistant.id}`,
      meta: { ...baseMeta, phase: 'waiting_agents', planSummary: plan.summary, agentNames: names },
    });

    const pending: EventInput[] = [];
    for (const agent of agents) {
      const callMsg = repo.createMessage({
        conversationId: collab.id,
        conversationKind: 'collab',
        assistantId: assistant.id,
        taskId: task.id,
        role: 'assistant',
        speakerId: assistant.id,
        speakerName: assistant.name,
        targetId: agent.id,
        targetName: `@${agent.name}`,
        kind: 'agent_call',
        content: `@${agent.name} ${agent.taskInstruction}`,
        status: 'done',
        eventId: event.id,
        agentId: agent.id,
        sessionKey: `assistant:${assistant.id}`,
        meta: {
          planSummary: plan.summary,
          agentName: agent.name,
          role: agent.role,
          instruction: agent.taskInstruction,
        },
      });
      broadcast({ type: 'message', data: callMsg });
      pending.push({
        source: 'agent',
        type: 'subtask',
        priority: event.priority,
        targetRole: 'subagent',
        targetId: agent.id,
        taskId: task.id,
        conversationId: collab.id,
        parentEventId: event.id,
        payload: {
          assistantId: assistant.id,
          taskId: task.id,
          agentId: agent.id,
          agentName: agent.name,
          role: agent.role,
          instruction: agent.taskInstruction,
          collabConversationId: collab.id,
          callMessageId: callMsg.id,
        },
      });
    }
    for (const input of pending) {
      this.receiver.enqueue(input);
    }
  }

  /* ------------------------- 子智能体执行 ------------------------- */

  private createReplyMessage(opts: {
    assistant: Assistant;
    task: Task;
    agent: Agent;
    collabConversationId: string;
    eventId: string;
  }): Message {
    const msg = repo.createMessage({
      conversationId: opts.collabConversationId,
      conversationKind: 'collab',
      assistantId: opts.assistant.id,
      taskId: opts.task.id,
      role: 'agent',
      speakerId: opts.agent.id,
      speakerName: opts.agent.name,
      targetId: 'assistant',
      targetName: `@${opts.assistant.name}`,
      kind: 'agent_reply',
      content: '',
      status: 'streaming',
      eventId: opts.eventId,
      agentId: opts.agent.id,
      sessionKey: opts.agent.id,
      meta: { agentName: opts.agent.name, role: opts.agent.role },
    });
    broadcast({ type: 'message', data: msg });
    return msg;
  }

  private async runAgentTurn(opts: {
    assistant: Assistant;
    task: Task;
    agent: Agent;
    instruction: string;
    event: Event;
    collabConversationId: string;
  }): Promise<{ ok: boolean; text: string }> {
    const { assistant, task, agent, instruction, event, collabConversationId } = opts;
    const replyMsg = this.createReplyMessage({
      assistant,
      task,
      agent,
      collabConversationId,
      eventId: event.id,
    });
    const stream = new MessageStream(replyMsg);
    const agentKey = agent.id;
    const engineId: EngineId = hasEngine(agent.engine) ? agent.engine : 'claude-code';
    const cwd = assistant.folderPath;
    const existing = repo.getAgentSessionRecord(agentKey)?.session;
    const prompt = `${instruction}\n\n（工作目录：${cwd}。请按需读取工作目录中的文件，完成后用简洁中文直接给出结论。）`;
    let acc = '';
    try {
      const result = await this.runEngine(engineId, {
        agentKey,
        sessionId: existing?.sessionId || null,
        cwd,
        prompt,
        systemPrompt: subagentSystemPrompt(assistant, agent),
        mcpConfig: assistant.harness.mcpConfig,
        skills: assistant.harness.skills,
        model: assistant.harness.model,
        onSession: (sid, rawLogPath) =>
          this.recordSessionMeta({
            agentKey,
            agentName: `@${agent.name}`,
            assistantId: assistant.id,
            engine: engineId,
            cwd,
            sessionId: sid,
            rawLogPath,
          }),
        onEvent: (evt) => {
          if (evt.type === 'text_delta' && evt.text) {
            acc += evt.text;
            stream.update({ content: stripLeadingMarkers(acc) });
          }
        },
      });
      this.persistEngineOutcome({
        agentKey,
        agentName: `@${agent.name}`,
        assistantId: assistant.id,
        engine: engineId,
        cwd,
        result,
      });
      const finalText = stripLeadingMarkers(result.text || acc).trim();
      await stream.finish({
        content: finalText || '（子智能体未返回内容）',
        status: 'done',
        meta: { agentName: agent.name, role: agent.role, ok: true },
      });
      return { ok: true, text: finalText || '（子智能体未返回内容）' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.persistEngineOutcome({
        agentKey,
        agentName: `@${agent.name}`,
        assistantId: assistant.id,
        engine: engineId,
        cwd,
        error: err,
      });
      const errText = `执行失败：${msg}`;
      await stream.finish({
        content: errText,
        status: 'error',
        meta: { agentName: agent.name, role: agent.role, ok: false, error: msg },
      });
      return { ok: false, text: errText };
    }
  }

  async runSubtask(event: Event): Promise<void> {
    const payload = event.payload || {};
    const agentId = String(payload.agentId ?? event.targetId ?? '');
    const taskId = String(payload.taskId ?? event.taskId ?? '');
    const task = taskId ? repo.getTask(taskId) : null;
    const assistantId = task?.assistantId || String(payload.assistantId ?? '');
    const agent = agentId ? repo.getAgent(agentId) : null;
    const assistant = assistantId ? repo.getAssistant(assistantId) : null;

    if (!task || !agent || !assistant || !task.collabConversationId) {
      // 上下文缺失：若仍可确定任务与助手，回流一条失败 result，避免汇总永久等待
      if (task && assistant && agent) {
        this.receiver.enqueue({
          source: 'agent',
          type: 'result',
          priority: 3,
          targetRole: 'assistant',
          targetId: assistant.id,
          taskId: task.id,
          conversationId: task.collabConversationId,
          parentEventId: event.id,
          payload: {
            assistantId: assistant.id,
            taskId: task.id,
            agentId: agent.id,
            agentName: agent.name,
            ok: false,
            result: '执行失败：子任务上下文缺失',
          },
        });
      }
      throw new Error('子任务缺少上下文（task/agent/assistant/collab conversation）');
    }

    const collabId = task.collabConversationId;
    const instruction = String(payload.instruction ?? agent.taskInstruction ?? '');
    const busyKey = agent.id;
    const busyAgent = repo.updateAgent(agent.id, { status: 'BUSY', currentEventId: event.id });
    if (busyAgent) broadcast({ type: 'agent', data: busyAgent });
    this.dispatcher.setBusy(busyKey, true);

    let outcome = { ok: false, text: '执行失败：未知错误' };
    try {
      outcome = await this.runAgentTurn({
        assistant,
        task,
        agent,
        instruction,
        event,
        collabConversationId: collabId,
      });
    } finally {
      const idleAgent = repo.updateAgent(agent.id, { status: 'IDLE', currentEventId: null });
      if (idleAgent) broadcast({ type: 'agent', data: idleAgent });
      this.dispatcher.setBusy(busyKey, false);
      // 双向闭环：结果事件回流主助手（通过 EventReceiver → 优先队列 → Dispatcher）
      this.receiver.enqueue({
        source: 'agent',
        type: 'result',
        priority: 3,
        targetRole: 'assistant',
        targetId: assistant.id,
        taskId: task.id,
        conversationId: collabId,
        parentEventId: event.id,
        payload: {
          assistantId: assistant.id,
          taskId: task.id,
          agentId: agent.id,
          agentName: agent.name,
          ok: outcome.ok,
          result: outcome.text,
        },
      });
    }
  }

  /* ------------------------- 汇总 ------------------------- */

  async handleResult(event: Event): Promise<void> {
    const payload = event.payload || {};
    const taskId = String(payload.taskId ?? event.taskId ?? '');
    const task = taskId ? repo.getTask(taskId) : null;
    if (!task || !task.collabConversationId) return;
    if (task.status === 'synthesizing' || task.status === 'done' || task.status === 'error') return;
    const assistant = repo.getAssistant(task.assistantId);
    if (!assistant) return;
    const agents = repo.listAgentsByTask(task.id).filter((a) => !a.isMain);
    if (agents.length === 0) return;

    const resultEvents = repo.listResultEventsByTask(task.id);
    const resultByAgent = new Map<string, { ok: boolean; result: string }>();
    for (const re of resultEvents) {
      const rp = re.payload || {};
      const aid = String(rp.agentId ?? '');
      if (!aid) continue;
      resultByAgent.set(aid, {
        ok: rp.ok !== false,
        result: typeof rp.result === 'string' ? rp.result : String(rp.result ?? ''),
      });
    }
    const allDone = agents.every((a) => resultByAgent.has(a.id));
    if (!allDone) return;

    const mainKey = `assistant:${assistant.id}`;
    const summaryMsg = repo.getMessage(task.assistantMessageId);
    if (!summaryMsg) return;
    const stream = new MessageStream(summaryMsg);
    const baseMeta = { ...summaryMsg.meta };
    const engineId: EngineId = hasEngine(assistant.engine) ? assistant.engine : 'claude-code';
    const cwd = assistant.folderPath;
    const existing = repo.getAgentSessionRecord(mainKey)?.session;
    const agentNames = agents.map((a) => a.name);

    this.dispatcher.setBusy(mainKey, true);
    try {
      const synthTask = repo.updateTask(task.id, { status: 'synthesizing' });
      if (synthTask) broadcast({ type: 'task', data: synthTask });
      await stream.flush({
        content: '',
        status: 'streaming',
        hasCollaboration: true,
        sessionKey: mainKey,
        meta: { ...baseMeta, phase: 'synthesizing', agentNames },
      });

      const userMsg = repo.getMessage(task.userMessageId);
      const sections = agents
        .map((a) => {
          const r = resultByAgent.get(a.id);
          const header = `### 子智能体 @${a.name}${a.role ? `（${a.role}）` : ''} ${r && r.ok ? '成功' : '失败'}`;
          return `${header}\n${r ? r.result || '（无内容）' : '（无结果）'}`;
        })
        .join('\n\n');
      const prompt = [
        `原始任务：${userMsg?.content || task.title}`,
        ``,
        `各子智能体的执行结果如下：`,
        ``,
        sections,
        ``,
        `请综合以上所有子智能体的结果，用中文输出一段面向用户的最终总结（直接给出正文，不要任何标记，不要 JSON）。`,
      ].join('\n');

      let acc = '';
      const result = await this.runEngine(engineId, {
        agentKey: mainKey,
        sessionId: existing?.sessionId || null,
        cwd,
        prompt,
        systemPrompt: mainSystemPrompt(assistant, 'synthesizing'),
        mcpConfig: assistant.harness.mcpConfig,
        skills: assistant.harness.skills,
        model: assistant.harness.model,
        onSession: (sid, rawLogPath) =>
          this.recordSessionMeta({
            agentKey: mainKey,
            agentName: assistant.name,
            assistantId: assistant.id,
            engine: engineId,
            cwd,
            sessionId: sid,
            rawLogPath,
          }),
        onEvent: (evt) => {
          if (evt.type === 'text_delta' && evt.text) {
            acc += evt.text;
            stream.update({ content: stripLeadingMarkers(acc) });
          }
        },
      });
      this.persistEngineOutcome({
        agentKey: mainKey,
        agentName: assistant.name,
        assistantId: assistant.id,
        engine: engineId,
        cwd,
        result,
      });
      const finalContent = stripLeadingMarkers(result.text || acc).trim() || '（汇总无输出）';
      await stream.finish({
        content: finalContent,
        status: 'done',
        hasCollaboration: true,
        sessionKey: mainKey,
        meta: {
          ...baseMeta,
          phase: 'done',
          synthesized: true,
          agentNames,
          agentResults: agents.map((a) => ({ name: a.name, ok: resultByAgent.get(a.id)?.ok ?? false })),
        },
      });
      const doneTask = repo.updateTask(task.id, { status: 'done' });
      if (doneTask) broadcast({ type: 'task', data: doneTask });
      const sysMsg = repo.createMessage({
        conversationId: task.collabConversationId,
        conversationKind: 'collab',
        assistantId: assistant.id,
        taskId: task.id,
        role: 'system',
        speakerId: 'system',
        speakerName: '系统',
        kind: 'system',
        content: '✅ 所有子智能体已完成，主助手汇总完毕',
        status: 'done',
        eventId: event.id,
        sessionKey: mainKey,
        meta: {},
      });
      broadcast({ type: 'message', data: sysMsg });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.persistEngineOutcome({
        agentKey: mainKey,
        agentName: assistant.name,
        assistantId: assistant.id,
        engine: engineId,
        cwd,
        error: err,
      });
      await stream.finish({
        content: `汇总失败：${msg}`,
        status: 'error',
        hasCollaboration: true,
        sessionKey: mainKey,
        meta: { ...baseMeta, phase: 'error', error: msg },
      });
      const failedTask = repo.updateTask(task.id, { status: 'error' });
      if (failedTask) broadcast({ type: 'task', data: failedTask });
      throw err;
    } finally {
      this.dispatcher.setBusy(mainKey, false);
    }
  }

  /* ------------------------- B 窗口直连 ------------------------- */

  async runDirective(event: Event): Promise<void> {
    const payload = event.payload || {};
    const agentId = String(payload.agentId ?? event.targetId ?? '');
    const taskId = String(payload.taskId ?? event.taskId ?? '');
    const agent = agentId ? repo.getAgent(agentId) : null;
    const task = taskId ? repo.getTask(taskId) : null;
    const assistant = task ? repo.getAssistant(task.assistantId) : null;
    if (!agent || !task || !assistant || !task.collabConversationId) {
      throw new Error('直连指令缺少上下文');
    }
    const busyKey = agent.id;
    const busyAgent = repo.updateAgent(agent.id, { status: 'BUSY', currentEventId: event.id });
    if (busyAgent) broadcast({ type: 'agent', data: busyAgent });
    this.dispatcher.setBusy(busyKey, true);
    try {
      await this.runAgentTurn({
        assistant,
        task,
        agent,
        instruction: String(payload.instruction ?? ''),
        event,
        collabConversationId: task.collabConversationId,
      });
    } finally {
      const idleAgent = repo.updateAgent(agent.id, { status: 'IDLE', currentEventId: null });
      if (idleAgent) broadcast({ type: 'agent', data: idleAgent });
      this.dispatcher.setBusy(busyKey, false);
    }
  }

  /* ------------------------- 用户消息入口 ------------------------- */

  sendMainMessage(
    assistantId: string,
    input: SendMainMessageInput,
  ): { task: Task; userMessage: Message; assistantMessage: Message; event: Event } {
    let assistant = repo.getAssistant(assistantId);
    if (!assistant) throw new HttpError(404, '助手不存在');
    const content = typeof input?.content === 'string' ? input.content.trim() : '';
    if (!content) throw new HttpError(400, 'content 不能为空');
    if (input.engine !== undefined) {
      if (!hasEngine(input.engine)) throw new HttpError(400, `不支持的引擎：${String(input.engine)}`);
      if (input.engine !== assistant.engine) {
        const updated = repo.updateAssistant(assistantId, { engine: input.engine });
        if (updated) assistant = updated;
      }
    }
    const conversation = repo.getOrCreateMainConversation(assistantId);
    const taskId = randomUUID();
    const userMessageId = randomUUID();
    const assistantMessageId = randomUUID();
    const title = content.length > 40 ? `${content.slice(0, 40)}…` : content;

    const userMessage = repo.createMessage({
      id: userMessageId,
      conversationId: conversation.id,
      conversationKind: 'main',
      assistantId,
      taskId,
      role: 'user',
      speakerId: 'user',
      speakerName: '你',
      kind: 'task',
      content,
      status: 'done',
      sessionKey: null,
      meta: {},
    });
    const assistantMessage = repo.createMessage({
      id: assistantMessageId,
      conversationId: conversation.id,
      conversationKind: 'main',
      assistantId,
      taskId,
      role: 'assistant',
      speakerId: assistantId,
      speakerName: assistant.name,
      kind: 'summary',
      content: '',
      status: 'streaming',
      hasCollaboration: false,
      sessionKey: `assistant:${assistantId}`,
      meta: { phase: 'queued' },
    });
    const task = repo.createTask({
      id: taskId,
      assistantId,
      conversationId: conversation.id,
      userMessageId,
      assistantMessageId,
      title,
      status: 'queued',
    });
    broadcast({ type: 'message', data: userMessage });
    broadcast({ type: 'message', data: assistantMessage });
    broadcast({ type: 'task', data: task });

    const priority: Priority = normalizePriority(input.priority, 4);
    const event = this.receiver.enqueue({
      source: 'user',
      type: 'task',
      priority,
      targetRole: 'assistant',
      targetId: assistantId,
      taskId,
      conversationId: conversation.id,
      payload: {
        content,
        taskId,
        userMessageId,
        assistantMessageId,
        conversationId: conversation.id,
        assistantId,
      },
    });
    return { task, userMessage, assistantMessage, event };
  }

  handleCollabMessage(
    taskId: string,
    input: SendCollabMessageInput,
  ): { userMessage: Message; event: Event; agent: Agent } {
    const task = repo.getTask(taskId);
    if (!task) throw new HttpError(404, '任务不存在');
    if (!task.hasCollaboration || !task.collabConversationId) {
      throw new HttpError(400, '该任务没有协作子智能体');
    }
    const raw = typeof input?.content === 'string' ? input.content.trim() : '';
    if (!raw) throw new HttpError(400, 'content 不能为空');
    const m = raw.match(/^@([^\s@\u3000]+)(?:[\s\u3000]+([\s\S]*))?$/);
    if (!m) throw new HttpError(400, '消息必须以 @子智能体名 开头，例如 "@a 请补充说明"');
    const name = m[1];
    const instruction = (m[2] || '').trim();
    if (!instruction) throw new HttpError(400, `请在 @${name} 后输入指令内容`);
    const agents = repo.listAgentsByTask(task.id).filter((a) => !a.isMain);
    const agent = agents.find((a) => a.name.toLowerCase() === name.toLowerCase());
    if (!agent) {
      throw new HttpError(
        400,
        `未找到子智能体 @${name}${agents.length ? `（可用：${agents.map((a) => `@${a.name}`).join(' ')}）` : ''}`,
      );
    }
    const assistant = repo.getAssistant(task.assistantId);
    if (!assistant) throw new HttpError(404, '助手不存在');
    const userMessage = repo.createMessage({
      conversationId: task.collabConversationId,
      conversationKind: 'collab',
      assistantId: assistant.id,
      taskId: task.id,
      role: 'user',
      speakerId: 'user',
      speakerName: '你',
      targetId: agent.id,
      targetName: `@${agent.name}`,
      kind: 'user_directive',
      content: raw,
      status: 'done',
      agentId: agent.id,
      meta: { agentId: agent.id, instruction },
    });
    broadcast({ type: 'message', data: userMessage });
    const event = this.receiver.enqueue({
      source: 'user',
      type: 'directive',
      priority: 4,
      targetRole: 'subagent',
      targetId: agent.id,
      taskId: task.id,
      conversationId: task.collabConversationId,
      payload: {
        assistantId: assistant.id,
        taskId: task.id,
        agentId: agent.id,
        instruction,
        collabConversationId: task.collabConversationId,
        userMessageId: userMessage.id,
      },
    });
    return { userMessage, event, agent };
  }

  /* ------------------------- 视图 / Session 原始记录 ------------------------- */

  getConversationView(assistantId: string): AssistantConversationView {
    const assistant = repo.getAssistant(assistantId);
    if (!assistant) throw new HttpError(404, '助手不存在');
    const conversation = repo.getMainConversation(assistantId);
    const messages = conversation ? repo.listMainWindowMessages(conversation.id) : [];
    const tasks = repo.listTasksByAssistant(assistantId);
    return { assistant, conversation, messages, tasks };
  }

  getCollabView(taskId: string): CollabView {
    const task = repo.getTask(taskId);
    if (!task || !task.hasCollaboration || !task.collabConversationId) {
      throw new HttpError(404, '协作视图不存在');
    }
    const conversation = repo.getConversation(task.collabConversationId);
    if (!conversation) throw new HttpError(404, '协作会话不存在');
    const agents = repo.listAgentsByTask(task.id).filter((a) => !a.isMain);
    const messages = repo.listMessagesByConversation(conversation.id);
    return { task, conversation, agents, messages };
  }

  getSessionRawView(agentKey: string): SessionRawView {
    const record = repo.getAgentSessionRecord(agentKey);
    if (!record) {
      return { agentKey, session: null, source: 'none', transcript: [], rawEvents: [] };
    }
    const session: Session = { ...record.session };
    let nativePath: string | null = null;
    if (session.rawLogPath && fs.existsSync(session.rawLogPath)) {
      nativePath = session.rawLogPath;
    } else if (session.sessionId && session.engine === 'claude-code') {
      nativePath = findClaudeSessionLog(session.sessionId);
    }
    if (nativePath) {
      if (session.rawLogPath !== nativePath) {
        try {
          const rec = repo.saveAgentSession({ agentKey, rawLogPath: nativePath });
          session.rawLogPath = rec.session.rawLogPath;
          broadcast({ type: 'session', data: rec.session });
        } catch {
          /* ignore */
        }
      }
      const transcript = buildTranscriptFromNative(nativePath);
      return { agentKey, session, source: 'native', transcript, rawEvents: record.rawEvents };
    }
    if (record.rawEvents.length > 0) {
      return {
        agentKey,
        session,
        source: 'db',
        transcript: transcriptFromRawEvents(record.rawEvents),
        rawEvents: record.rawEvents,
      };
    }
    return { agentKey, session, source: 'none', transcript: [], rawEvents: [] };
  }
}
