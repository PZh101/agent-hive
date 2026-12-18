import { randomUUID } from 'node:crypto';
import { queryAll, queryOne, run } from './index.ts';
import type {
  Agent,
  AgentStatus,
  Assistant,
  Conversation,
  Event,
  EventSource,
  EventStatus,
  EventTargetRole,
  EventType,
  HarnessConfig,
  Message,
  MessageKind,
  MessageRole,
  MessageStatus,
  PluginKind,
  Priority,
  Session,
  SourcePlugin,
  Task,
  TaskStatus,
  EngineId,
  ConversationKind,
} from '../types/index.ts';

type Row = Record<string, unknown>;

function str(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return fallback;
  return String(v);
}

function strOrNull(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  return String(v);
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || raw.trim() === '') return fallback;
  try {
    const v = JSON.parse(raw) as T;
    return v === null || v === undefined ? fallback : v;
  } catch {
    return fallback;
  }
}

/* ============================== Assistants ============================== */

function assistantFromRow(row: Row): Assistant {
  const harness: HarnessConfig = {
    systemPrompt: str(row.system_prompt),
    skills: parseJson<string[]>(row.skills_json, []),
    mcpConfig: str(row.mcp_config),
  };
  const model = str(row.model);
  if (model) harness.model = model;
  return {
    id: str(row.id),
    name: str(row.name),
    description: str(row.description),
    folderPath: str(row.folder_path),
    engine: (str(row.engine, 'claude-code') as EngineId),
    harness,
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

export function listAssistants(): Assistant[] {
  return queryAll<Row>('SELECT * FROM assistants ORDER BY created_at ASC, rowid ASC').map(assistantFromRow);
}

export function getAssistant(id: string): Assistant | null {
  const row = queryOne<Row>('SELECT * FROM assistants WHERE id = ?', [id]);
  return row ? assistantFromRow(row) : null;
}

export interface AssistantWrite {
  name: string;
  description: string;
  folderPath: string;
  engine: EngineId;
  harness: HarnessConfig;
}

export function createAssistant(data: AssistantWrite): Assistant {
  const id = randomUUID();
  const now = new Date().toISOString();
  run(
    `INSERT INTO assistants (id, name, description, folder_path, engine, system_prompt, skills_json, mcp_config, model, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      data.name,
      data.description,
      data.folderPath,
      data.engine,
      data.harness.systemPrompt || '',
      JSON.stringify(data.harness.skills || []),
      data.harness.mcpConfig || '',
      data.harness.model || '',
      now,
      now,
    ],
  );
  return getAssistant(id) as Assistant;
}

export function updateAssistant(
  id: string,
  patch: Partial<AssistantWrite>,
): Assistant | null {
  const current = getAssistant(id);
  if (!current) return null;
  const next: AssistantWrite = {
    name: patch.name ?? current.name,
    description: patch.description ?? current.description,
    folderPath: patch.folderPath ?? current.folderPath,
    engine: patch.engine ?? current.engine,
    harness: patch.harness ?? current.harness,
  };
  const now = new Date().toISOString();
  run(
    `UPDATE assistants SET name = ?, description = ?, folder_path = ?, engine = ?, system_prompt = ?, skills_json = ?, mcp_config = ?, model = ?, updated_at = ? WHERE id = ?`,
    [
      next.name,
      next.description,
      next.folderPath,
      next.engine,
      next.harness.systemPrompt || '',
      JSON.stringify(next.harness.skills || []),
      next.harness.mcpConfig || '',
      next.harness.model || '',
      now,
      id,
    ],
  );
  return getAssistant(id);
}

export function deleteAssistant(id: string): boolean {
  const existing = getAssistant(id);
  if (!existing) return false;
  run('DELETE FROM agents WHERE assistant_id = ?', [id]);
  run('DELETE FROM messages WHERE assistant_id = ?', [id]);
  run('DELETE FROM tasks WHERE assistant_id = ?', [id]);
  run('DELETE FROM conversations WHERE assistant_id = ?', [id]);
  run('DELETE FROM agent_sessions WHERE assistant_id = ?', [id]);
  run('DELETE FROM assistants WHERE id = ?', [id]);
  return true;
}

/* ============================== Conversations ============================== */

function conversationFromRow(row: Row): Conversation {
  return {
    id: str(row.id),
    assistantId: str(row.assistant_id),
    kind: str(row.kind, 'main') as ConversationKind,
    taskId: strOrNull(row.task_id),
    title: str(row.title),
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

export function getConversation(id: string): Conversation | null {
  const row = queryOne<Row>('SELECT * FROM conversations WHERE id = ?', [id]);
  return row ? conversationFromRow(row) : null;
}

export function getMainConversation(assistantId: string): Conversation | null {
  const row = queryOne<Row>(
    "SELECT * FROM conversations WHERE assistant_id = ? AND kind = 'main' ORDER BY created_at ASC LIMIT 1",
    [assistantId],
  );
  return row ? conversationFromRow(row) : null;
}

export function getOrCreateMainConversation(assistantId: string): Conversation {
  const existing = getMainConversation(assistantId);
  if (existing) return existing;
  const id = randomUUID();
  const now = new Date().toISOString();
  run(
    `INSERT INTO conversations (id, assistant_id, kind, task_id, title, created_at, updated_at) VALUES (?, ?, 'main', NULL, ?, ?, ?)`,
    [id, assistantId, '主对话', now, now],
  );
  return getConversation(id) as Conversation;
}

export function createCollabConversation(assistantId: string, taskId: string, title: string): Conversation {
  const id = randomUUID();
  const now = new Date().toISOString();
  run(
    `INSERT INTO conversations (id, assistant_id, kind, task_id, title, created_at, updated_at) VALUES (?, ?, 'collab', ?, ?, ?, ?)`,
    [id, assistantId, taskId, title, now, now],
  );
  return getConversation(id) as Conversation;
}

export function listConversationsByAssistant(assistantId: string): Conversation[] {
  return queryAll<Row>('SELECT * FROM conversations WHERE assistant_id = ? ORDER BY created_at ASC, rowid ASC', [
    assistantId,
  ]).map(conversationFromRow);
}

/* ============================== Tasks ============================== */

function taskFromRow(row: Row): Task {
  return {
    id: str(row.id),
    assistantId: str(row.assistant_id),
    conversationId: str(row.conversation_id),
    userMessageId: str(row.user_message_id),
    assistantMessageId: str(row.assistant_message_id),
    title: str(row.title),
    status: str(row.status, 'queued') as TaskStatus,
    hasCollaboration: num(row.has_collaboration) !== 0,
    collabConversationId: strOrNull(row.collab_conversation_id),
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

export interface TaskWrite {
  id?: string;
  assistantId: string;
  conversationId: string;
  userMessageId: string;
  assistantMessageId: string;
  title: string;
  status?: TaskStatus;
  hasCollaboration?: boolean;
  collabConversationId?: string | null;
}

export function createTask(data: TaskWrite): Task {
  const id = data.id || randomUUID();
  const now = new Date().toISOString();
  run(
    `INSERT INTO tasks (id, assistant_id, conversation_id, user_message_id, assistant_message_id, title, status, has_collaboration, collab_conversation_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      data.assistantId,
      data.conversationId,
      data.userMessageId,
      data.assistantMessageId,
      data.title,
      data.status || 'queued',
      data.hasCollaboration ? 1 : 0,
      data.collabConversationId ?? null,
      now,
      now,
    ],
  );
  return getTask(id) as Task;
}

export function getTask(id: string): Task | null {
  const row = queryOne<Row>('SELECT * FROM tasks WHERE id = ?', [id]);
  return row ? taskFromRow(row) : null;
}

export function listTasksByAssistant(assistantId: string): Task[] {
  return queryAll<Row>('SELECT * FROM tasks WHERE assistant_id = ? ORDER BY created_at ASC, rowid ASC', [
    assistantId,
  ]).map(taskFromRow);
}

export function updateTask(
  id: string,
  patch: Partial<{
    title: string;
    status: TaskStatus;
    hasCollaboration: boolean;
    collabConversationId: string | null;
  }>,
): Task | null {
  const current = getTask(id);
  if (!current) return null;
  const now = new Date().toISOString();
  run(
    `UPDATE tasks SET title = ?, status = ?, has_collaboration = ?, collab_conversation_id = ?, updated_at = ? WHERE id = ?`,
    [
      patch.title ?? current.title,
      patch.status ?? current.status,
      (patch.hasCollaboration ?? current.hasCollaboration) ? 1 : 0,
      patch.collabConversationId !== undefined ? patch.collabConversationId : current.collabConversationId,
      now,
      id,
    ],
  );
  return getTask(id);
}

/* ============================== Messages ============================== */

function messageFromRow(row: Row): Message {
  return {
    id: str(row.id),
    conversationId: str(row.conversation_id),
    conversationKind: str(row.conversation_kind, 'main') as ConversationKind,
    assistantId: str(row.assistant_id),
    taskId: strOrNull(row.task_id),
    role: str(row.role, 'user') as MessageRole,
    speakerId: str(row.speaker_id),
    speakerName: str(row.speaker_name),
    targetId: strOrNull(row.target_id),
    targetName: strOrNull(row.target_name),
    kind: str(row.kind, 'task') as MessageKind,
    content: str(row.content),
    status: str(row.status, 'done') as MessageStatus,
    hasCollaboration: num(row.has_collaboration) !== 0,
    eventId: strOrNull(row.event_id),
    agentId: strOrNull(row.agent_id),
    sessionKey: strOrNull(row.session_key),
    meta: parseJson<Record<string, unknown>>(row.meta_json, {}),
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

export interface MessageWrite {
  id?: string;
  conversationId: string;
  conversationKind: ConversationKind;
  assistantId: string;
  taskId?: string | null;
  role: MessageRole;
  speakerId: string;
  speakerName?: string;
  targetId?: string | null;
  targetName?: string | null;
  kind: MessageKind;
  content?: string;
  status?: MessageStatus;
  hasCollaboration?: boolean;
  eventId?: string | null;
  agentId?: string | null;
  sessionKey?: string | null;
  meta?: Record<string, unknown>;
}

export function createMessage(data: MessageWrite): Message {
  const id = data.id || randomUUID();
  const now = new Date().toISOString();
  run(
    `INSERT INTO messages (id, conversation_id, conversation_kind, assistant_id, task_id, role, speaker_id, speaker_name, target_id, target_name, kind, content, status, has_collaboration, event_id, agent_id, session_key, meta_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      data.conversationId,
      data.conversationKind,
      data.assistantId,
      data.taskId ?? null,
      data.role,
      data.speakerId,
      data.speakerName ?? '',
      data.targetId ?? null,
      data.targetName ?? null,
      data.kind,
      data.content ?? '',
      data.status ?? 'done',
      data.hasCollaboration ? 1 : 0,
      data.eventId ?? null,
      data.agentId ?? null,
      data.sessionKey ?? null,
      JSON.stringify(data.meta ?? {}),
      now,
      now,
    ],
  );
  return getMessage(id) as Message;
}

export function getMessage(id: string): Message | null {
  const row = queryOne<Row>('SELECT * FROM messages WHERE id = ?', [id]);
  return row ? messageFromRow(row) : null;
}

export function listMessagesByConversation(conversationId: string): Message[] {
  return queryAll<Row>(
    'SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC',
    [conversationId],
  ).map(messageFromRow);
}

export function listMainWindowMessages(conversationId: string): Message[] {
  return queryAll<Row>(
    `SELECT * FROM messages WHERE conversation_id = ? AND kind IN ('task', 'summary') AND role IN ('user', 'assistant')
     ORDER BY created_at ASC, rowid ASC`,
    [conversationId],
  ).map(messageFromRow);
}

export function updateMessage(
  id: string,
  patch: Partial<{
    content: string;
    status: MessageStatus;
    meta: Record<string, unknown>;
    hasCollaboration: boolean;
    sessionKey: string | null;
    targetId: string | null;
    targetName: string | null;
  }>,
): Message | null {
  const current = getMessage(id);
  if (!current) return null;
  const now = new Date().toISOString();
  run(
    `UPDATE messages SET content = ?, status = ?, meta_json = ?, has_collaboration = ?, session_key = ?, target_id = ?, target_name = ?, updated_at = ? WHERE id = ?`,
    [
      patch.content ?? current.content,
      patch.status ?? current.status,
      JSON.stringify(patch.meta ?? current.meta),
      (patch.hasCollaboration ?? current.hasCollaboration) ? 1 : 0,
      patch.sessionKey !== undefined ? patch.sessionKey : current.sessionKey,
      patch.targetId !== undefined ? patch.targetId : current.targetId,
      patch.targetName !== undefined ? patch.targetName : current.targetName,
      now,
      id,
    ],
  );
  return getMessage(id);
}

/* ============================== Agents ============================== */

function agentFromRow(row: Row): Agent {
  return {
    id: str(row.id),
    assistantId: str(row.assistant_id),
    taskId: strOrNull(row.task_id),
    name: str(row.name),
    role: str(row.role),
    description: str(row.description),
    taskInstruction: str(row.task_instruction),
    engine: str(row.engine, 'claude-code') as EngineId,
    status: str(row.status, 'IDLE') as AgentStatus,
    currentEventId: strOrNull(row.current_event_id),
    isMain: num(row.is_main) !== 0,
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

export interface AgentWrite {
  id?: string;
  assistantId: string;
  taskId: string | null;
  name: string;
  role?: string;
  description?: string;
  taskInstruction?: string;
  engine: EngineId;
  status?: AgentStatus;
  isMain?: boolean;
}

export function createAgent(data: AgentWrite): Agent {
  const id = data.id || randomUUID();
  const now = new Date().toISOString();
  run(
    `INSERT INTO agents (id, assistant_id, task_id, name, role, description, task_instruction, engine, status, current_event_id, is_main, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    [
      id,
      data.assistantId,
      data.taskId,
      data.name,
      data.role ?? '',
      data.description ?? '',
      data.taskInstruction ?? '',
      data.engine,
      data.status ?? 'IDLE',
      data.isMain ? 1 : 0,
      now,
      now,
    ],
  );
  return getAgent(id) as Agent;
}

export function getAgent(id: string): Agent | null {
  const row = queryOne<Row>('SELECT * FROM agents WHERE id = ?', [id]);
  return row ? agentFromRow(row) : null;
}

export function listAgentsByTask(taskId: string): Agent[] {
  return queryAll<Row>(
    'SELECT * FROM agents WHERE task_id = ? ORDER BY is_main ASC, created_at ASC, rowid ASC',
    [taskId],
  ).map(agentFromRow);
}

export function updateAgent(
  id: string,
  patch: Partial<{ status: AgentStatus; currentEventId: string | null; role: string; description: string; taskInstruction: string }>,
): Agent | null {
  const current = getAgent(id);
  if (!current) return null;
  const now = new Date().toISOString();
  run(
    `UPDATE agents SET status = ?, current_event_id = ?, role = ?, description = ?, task_instruction = ?, updated_at = ? WHERE id = ?`,
    [
      patch.status ?? current.status,
      patch.currentEventId !== undefined ? patch.currentEventId : current.currentEventId,
      patch.role ?? current.role,
      patch.description ?? current.description,
      patch.taskInstruction ?? current.taskInstruction,
      now,
      id,
    ],
  );
  return getAgent(id);
}

/* ============================== Events ============================== */

function eventFromRow(row: Row): Event {
  return {
    id: str(row.id),
    seq: num(row.seq),
    source: str(row.source, 'system') as EventSource,
    type: str(row.type, 'request') as EventType,
    priority: num(row.priority, 3) as Priority,
    targetRole: str(row.target_role, 'user') as EventTargetRole,
    targetId: str(row.target_id, 'user'),
    payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
    status: str(row.status, 'queued') as EventStatus,
    taskId: strOrNull(row.task_id),
    conversationId: strOrNull(row.conversation_id),
    parentEventId: strOrNull(row.parent_event_id),
    createdAt: str(row.created_at),
    dispatchedAt: strOrNull(row.dispatched_at),
    completedAt: strOrNull(row.completed_at),
  };
}

export function nextEventSeq(): number {
  const row = queryOne<Row>('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM events');
  return num(row?.max_seq, 0) + 1;
}

export function insertEvent(ev: Event): Event {
  run(
    `INSERT INTO events (id, seq, source, type, priority, target_role, target_id, payload_json, status, task_id, conversation_id, parent_event_id, created_at, dispatched_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      ev.id,
      ev.seq,
      ev.source,
      ev.type,
      ev.priority,
      ev.targetRole,
      ev.targetId,
      JSON.stringify(ev.payload ?? {}),
      ev.status,
      ev.taskId,
      ev.conversationId,
      ev.parentEventId,
      ev.createdAt,
      ev.dispatchedAt,
      ev.completedAt,
    ],
  );
  return getEvent(ev.id) as Event;
}

export function getEvent(id: string): Event | null {
  const row = queryOne<Row>('SELECT * FROM events WHERE id = ?', [id]);
  return row ? eventFromRow(row) : null;
}

export function listEvents(limit = 200): Event[] {
  const n = Math.max(1, Math.min(2000, Math.floor(limit)));
  return queryAll<Row>('SELECT * FROM events ORDER BY seq DESC LIMIT ?', [n]).map(eventFromRow);
}

export function updateEvent(
  id: string,
  patch: Partial<{
    status: EventStatus;
    dispatchedAt: string | null;
    completedAt: string | null;
    payload: Record<string, unknown>;
  }>,
): Event | null {
  const current = getEvent(id);
  if (!current) return null;
  run(
    `UPDATE events SET status = ?, dispatched_at = ?, completed_at = ?, payload_json = ? WHERE id = ?`,
    [
      patch.status ?? current.status,
      patch.dispatchedAt !== undefined ? patch.dispatchedAt : current.dispatchedAt,
      patch.completedAt !== undefined ? patch.completedAt : current.completedAt,
      JSON.stringify(patch.payload ?? current.payload),
      id,
    ],
  );
  return getEvent(id);
}

export function listResultEventsByTask(taskId: string): Event[] {
  return queryAll<Row>(
    `SELECT * FROM events WHERE task_id = ? AND type = 'result' AND status IN ('dispatched', 'processing', 'done')
     ORDER BY seq ASC`,
    [taskId],
  ).map(eventFromRow);
}

/* ============================== Agent Sessions ============================== */

function sessionFromRow(row: Row): Session {
  const rawEvents = parseJson<unknown[]>(row.raw_events_json, []);
  return {
    id: str(row.id),
    agentKey: str(row.agent_key),
    agentName: str(row.agent_name),
    assistantId: str(row.assistant_id),
    engine: str(row.engine, 'claude-code') as EngineId,
    sessionId: str(row.session_id),
    cwd: str(row.cwd),
    rawLogPath: strOrNull(row.raw_log_path),
    rawEventCount: rawEvents.length,
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

export interface AgentSessionRecord {
  session: Session;
  rawEvents: unknown[];
}

export function getAgentSessionRecord(agentKey: string): AgentSessionRecord | null {
  const row = queryOne<Row>('SELECT * FROM agent_sessions WHERE agent_key = ?', [agentKey]);
  if (!row) return null;
  return {
    session: sessionFromRow(row),
    rawEvents: parseJson<unknown[]>(row.raw_events_json, []),
  };
}

export function getAgentSessionByKey(agentKey: string): Session | null {
  return getAgentSessionRecord(agentKey)?.session ?? null;
}

export interface SessionWrite {
  agentKey: string;
  agentName?: string;
  assistantId?: string;
  engine?: EngineId;
  sessionId?: string;
  cwd?: string;
  rawLogPath?: string | null;
  rawEvents?: unknown[];
}

const MAX_STORED_RAW_EVENTS = 12000;

export function saveAgentSession(data: SessionWrite, appendEvents = false): AgentSessionRecord {
  const existing = queryOne<Row>('SELECT * FROM agent_sessions WHERE agent_key = ?', [data.agentKey]);
  const now = new Date().toISOString();
  if (!existing) {
    const id = randomUUID();
    const events = data.rawEvents ?? [];
    run(
      `INSERT INTO agent_sessions (id, agent_key, agent_name, assistant_id, engine, session_id, cwd, raw_log_path, raw_events_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        data.agentKey,
        data.agentName ?? '',
        data.assistantId ?? '',
        data.engine ?? 'claude-code',
        data.sessionId ?? '',
        data.cwd ?? '',
        data.rawLogPath ?? null,
        JSON.stringify(events),
        now,
        now,
      ],
    );
    return getAgentSessionRecord(data.agentKey) as AgentSessionRecord;
  }

  const existingEvents = parseJson<unknown[]>(existing.raw_events_json, []);
  let nextEvents: unknown[];
  if (data.rawEvents === undefined) {
    nextEvents = existingEvents;
  } else if (appendEvents) {
    nextEvents = [...existingEvents, ...data.rawEvents];
  } else {
    nextEvents = data.rawEvents;
  }
  if (nextEvents.length > MAX_STORED_RAW_EVENTS) {
    nextEvents = nextEvents.slice(nextEvents.length - MAX_STORED_RAW_EVENTS);
  }
  run(
    `UPDATE agent_sessions SET agent_name = ?, assistant_id = ?, engine = ?, session_id = ?, cwd = ?, raw_log_path = ?, raw_events_json = ?, updated_at = ? WHERE agent_key = ?`,
    [
      data.agentName ?? str(existing.agent_name),
      data.assistantId ?? str(existing.assistant_id),
      data.engine ?? str(existing.engine, 'claude-code'),
      data.sessionId || str(existing.session_id),
      data.cwd ?? str(existing.cwd),
      data.rawLogPath !== undefined ? data.rawLogPath : strOrNull(existing.raw_log_path),
      JSON.stringify(nextEvents),
      now,
      data.agentKey,
    ],
  );
  return getAgentSessionRecord(data.agentKey) as AgentSessionRecord;
}

export function listAgentSessions(): Session[] {
  return queryAll<Row>('SELECT * FROM agent_sessions ORDER BY created_at ASC').map(sessionFromRow);
}

/* ============================== Source Plugins ============================== */

function pluginFromRow(row: Row): SourcePlugin {
  return {
    id: str(row.id),
    name: str(row.name),
    kind: str(row.kind, 'webhook') as PluginKind,
    enabled: num(row.enabled) !== 0,
    intervalMs: num(row.interval_ms, 60000),
    config: parseJson<Record<string, unknown>>(row.config_json, {}),
    lastRunAt: strOrNull(row.last_run_at),
    lastStatus: strOrNull(row.last_status),
    lastMessage: strOrNull(row.last_message),
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

export function listPlugins(): SourcePlugin[] {
  return queryAll<Row>('SELECT * FROM source_plugins ORDER BY created_at ASC, rowid ASC').map(pluginFromRow);
}

export function getPlugin(id: string): SourcePlugin | null {
  const row = queryOne<Row>('SELECT * FROM source_plugins WHERE id = ?', [id]);
  return row ? pluginFromRow(row) : null;
}

export function countPlugins(): number {
  const row = queryOne<Row>('SELECT COUNT(*) AS c FROM source_plugins');
  return num(row?.c, 0);
}

export interface PluginWrite {
  id?: string;
  name: string;
  kind: PluginKind;
  enabled: boolean;
  intervalMs: number;
  config: Record<string, unknown>;
  lastRunAt?: string | null;
  lastStatus?: string | null;
  lastMessage?: string | null;
}

export function createPlugin(data: PluginWrite): SourcePlugin {
  const id = data.id || randomUUID();
  const now = new Date().toISOString();
  run(
    `INSERT INTO source_plugins (id, name, kind, enabled, interval_ms, config_json, last_run_at, last_status, last_message, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      data.name,
      data.kind,
      data.enabled ? 1 : 0,
      data.intervalMs,
      JSON.stringify(data.config ?? {}),
      data.lastRunAt ?? null,
      data.lastStatus ?? null,
      data.lastMessage ?? null,
      now,
      now,
    ],
  );
  return getPlugin(id) as SourcePlugin;
}

export function updatePlugin(
  id: string,
  patch: Partial<{
    name: string;
    kind: PluginKind;
    enabled: boolean;
    intervalMs: number;
    config: Record<string, unknown>;
    lastRunAt: string | null;
    lastStatus: string | null;
    lastMessage: string | null;
  }>,
): SourcePlugin | null {
  const current = getPlugin(id);
  if (!current) return null;
  const now = new Date().toISOString();
  run(
    `UPDATE source_plugins SET name = ?, kind = ?, enabled = ?, interval_ms = ?, config_json = ?, last_run_at = ?, last_status = ?, last_message = ?, updated_at = ? WHERE id = ?`,
    [
      patch.name ?? current.name,
      patch.kind ?? current.kind,
      (patch.enabled ?? current.enabled) ? 1 : 0,
      patch.intervalMs ?? current.intervalMs,
      JSON.stringify(patch.config ?? current.config),
      patch.lastRunAt !== undefined ? patch.lastRunAt : current.lastRunAt,
      patch.lastStatus !== undefined ? patch.lastStatus : current.lastStatus,
      patch.lastMessage !== undefined ? patch.lastMessage : current.lastMessage,
      now,
      id,
    ],
  );
  return getPlugin(id);
}

export function deletePlugin(id: string): boolean {
  const existing = getPlugin(id);
  if (!existing) return false;
  run('DELETE FROM source_plugins WHERE id = ?', [id]);
  return true;
}
