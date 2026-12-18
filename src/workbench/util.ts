import type {
  Agent,
  AgentStatus,
  Event as BusEvent,
  EngineId,
  Message,
  MessageStatus,
  Priority,
  Task,
  TaskStatus,
} from '../../types/index.ts';

export type Tone = 'idle' | 'sky' | 'amber' | 'violet' | 'green' | 'rose';

export type ToastTone = 'info' | 'success' | 'error';

export function shortId(id: string | null | undefined, len = 8): string {
  if (!id) return '—';
  return id.length <= len ? id : `${id.slice(0, len)}…`;
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function formatClock(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const diff = Math.max(0, Date.now() - t);
  if (diff < 3000) return '刚刚';
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s 前`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m 前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h 前`;
  return formatDateTime(iso);
}

export function priorityClass(p: number): string {
  const n = Math.min(5, Math.max(1, Math.round(Number(p) || 1)));
  return `wb-prio-${n}`;
}

export function summarizePayload(payload: Record<string, unknown> | null | undefined): string {
  if (!payload) return '—';
  const keys = ['summary', 'content', 'message', 'instruction', 'text'];
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === 'string' && value.trim()) {
      const text = value.trim().replace(/\s+/g, ' ');
      return text.length > 160 ? `${text.slice(0, 160)}…` : text;
    }
  }
  try {
    const raw = JSON.stringify(payload);
    if (!raw || raw === '{}') return '—';
    return raw.length > 160 ? `${raw.slice(0, 160)}…` : raw;
  } catch {
    return '—';
  }
}

export function splitSkills(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，]/)) {
    const s = part.trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

export function validateMcpConfig(raw: string): { ok: boolean; message: string; empty: boolean } {
  const text = raw.trim();
  if (!text) return { ok: true, empty: true, message: '留空表示不加载 MCP 配置' };
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, empty: false, message: '需为 JSON 对象，例如 {"mcpServers": {...}}' };
    }
    return { ok: true, empty: false, message: 'JSON 格式正确' };
  } catch (err) {
    return {
      ok: false,
      empty: false,
      message: `JSON 语法错误：${err instanceof Error ? err.message : '无法解析'}`,
    };
  }
}

export function prettyJson(value: unknown): string {
  try {
    const text = JSON.stringify(value, null, 2);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

function compareCreated<T extends { createdAt: string }>(a: T, b: T): number {
  return a.createdAt.localeCompare(b.createdAt);
}

/** 按 id upsert 消息：已存在则取较新的 updatedAt 版本，不存在则追加；保持 createdAt 升序。 */
export function upsertMessages(list: Message[], incoming: Message[]): Message[] {
  if (incoming.length === 0) return list;
  const map = new Map<string, Message>();
  for (const m of list) map.set(m.id, m);
  let changed = false;
  for (const msg of incoming) {
    const prev = map.get(msg.id);
    if (!prev) {
      map.set(msg.id, msg);
      changed = true;
    } else if (msg.updatedAt >= prev.updatedAt) {
      map.set(msg.id, { ...prev, ...msg });
      changed = true;
    }
  }
  if (!changed) return list;
  return Array.from(map.values()).sort(compareCreated);
}

/** 合并服务端快照与本地（可能更新的 SSE/乐观）消息。 */
export function mergeMessages(server: Message[], local: Message[]): Message[] {
  const map = new Map<string, Message>();
  for (const m of server) map.set(m.id, m);
  for (const m of local) {
    const prev = map.get(m.id);
    if (!prev || m.updatedAt >= prev.updatedAt) map.set(m.id, m);
  }
  return Array.from(map.values()).sort(compareCreated);
}

export function upsertTasks(list: Task[], incoming: Task[]): Task[] {
  if (incoming.length === 0) return list;
  const map = new Map<string, Task>();
  for (const t of list) map.set(t.id, t);
  let changed = false;
  for (const task of incoming) {
    const prev = map.get(task.id);
    if (!prev || task.updatedAt >= prev.updatedAt) {
      map.set(task.id, task);
      changed = true;
    }
  }
  if (!changed) return list;
  return Array.from(map.values()).sort(compareCreated);
}

export function upsertAgents(list: Agent[], incoming: Agent[]): Agent[] {
  if (incoming.length === 0) return list;
  const map = new Map<string, Agent>();
  for (const a of list) map.set(a.id, a);
  let changed = false;
  for (const agent of incoming) {
    const prev = map.get(agent.id);
    if (!prev || agent.updatedAt >= prev.updatedAt) {
      map.set(agent.id, agent);
      changed = true;
    }
  }
  if (!changed) return list;
  return Array.from(map.values()).sort((a, b) => {
    const byCreate = a.createdAt.localeCompare(b.createdAt);
    return byCreate !== 0 ? byCreate : a.name.localeCompare(b.name);
  });
}

export function mergeAgents(server: Agent[], local: Agent[]): Agent[] {
  const map = new Map<string, Agent>();
  for (const a of server) map.set(a.id, a);
  for (const a of local) {
    const prev = map.get(a.id);
    if (!prev || a.updatedAt >= prev.updatedAt) map.set(a.id, a);
  }
  return Array.from(map.values()).sort((a, b) => {
    const byCreate = a.createdAt.localeCompare(b.createdAt);
    return byCreate !== 0 ? byCreate : a.name.localeCompare(b.name);
  });
}

/** 事件列表：seq 降序（最新在前），按 id upsert。 */
export function upsertEvents(list: BusEvent[], incoming: BusEvent[]): BusEvent[] {
  if (incoming.length === 0) return list;
  const map = new Map<string, BusEvent>();
  for (const ev of list) map.set(ev.id, ev);
  let changed = false;
  for (const ev of incoming) {
    const prev = map.get(ev.id);
    if (!prev || JSON.stringify(prev) !== JSON.stringify(ev)) {
      map.set(ev.id, ev);
      changed = true;
    }
  }
  if (!changed) return list;
  return Array.from(map.values()).sort((a, b) => b.seq - a.seq);
}

export function upsertAgentsByTask(
  map: Record<string, Agent[]>,
  incoming: Agent[],
): Record<string, Agent[]> {
  let next: Record<string, Agent[]> | null = null;
  for (const agent of incoming) {
    const taskId = agent.taskId;
    if (!taskId) continue;
    const existing = (next ?? map)[taskId] ?? [];
    const merged = upsertAgents(existing, [agent]);
    if (merged === existing) continue;
    if (!next) next = { ...map };
    next[taskId] = merged;
  }
  return next ?? map;
}

export function taskStatusLabel(status: TaskStatus): string {
  switch (status) {
    case 'queued':
      return '排队中';
    case 'planning':
      return '规划中';
    case 'running':
      return '子智能体执行中';
    case 'synthesizing':
      return '汇总中';
    case 'done':
      return '完成';
    case 'error':
      return '错误';
    default:
      return status;
  }
}

export function taskStatusTone(status: TaskStatus): Tone {
  switch (status) {
    case 'queued':
      return 'idle';
    case 'planning':
      return 'sky';
    case 'running':
      return 'amber';
    case 'synthesizing':
      return 'violet';
    case 'done':
      return 'green';
    case 'error':
      return 'rose';
    default:
      return 'idle';
  }
}

export function taskStatusActive(status: TaskStatus): boolean {
  return status === 'queued' || status === 'planning' || status === 'running' || status === 'synthesizing';
}

export interface StatusInfo {
  label: string;
  tone: Tone;
  active: boolean;
}

export function summaryStatusInfo(message: Message, task: Task | undefined): StatusInfo {
  const metaPhase = typeof message.meta?.phase === 'string' ? message.meta.phase : undefined;
  if (message.status === 'error' || task?.status === 'error') {
    return { label: '错误', tone: 'rose', active: false };
  }
  if (task && task.status !== 'done') {
    return {
      label: taskStatusLabel(task.status),
      tone: taskStatusTone(task.status),
      active: taskStatusActive(task.status),
    };
  }
  if (message.status === 'streaming') {
    if (metaPhase === 'synthesizing') return { label: '汇总中', tone: 'violet', active: true };
    if (metaPhase === 'waiting_agents') return { label: '子智能体执行中', tone: 'amber', active: true };
    if (metaPhase === 'planning') return { label: '规划中', tone: 'sky', active: true };
    if (metaPhase === 'queued') return { label: '排队中', tone: 'idle', active: true };
    return { label: '生成中', tone: 'sky', active: true };
  }
  if (message.status === 'done' || task?.status === 'done') {
    return { label: '完成', tone: 'green', active: false };
  }
  return { label: '处理中', tone: 'sky', active: true };
}

export function messageStatusLabel(status: MessageStatus): string {
  switch (status) {
    case 'streaming':
      return '生成中';
    case 'done':
      return '完成';
    case 'error':
      return '错误';
    default:
      return status;
  }
}

export function agentStatusLabel(status: AgentStatus): string {
  switch (status) {
    case 'IDLE':
      return 'IDLE';
    case 'BUSY':
      return 'BUSY';
    case 'WAITING':
      return 'WAITING';
    default:
      return String(status);
  }
}

export function agentStatusTone(status: AgentStatus): Tone {
  switch (status) {
    case 'IDLE':
      return 'green';
    case 'BUSY':
      return 'amber';
    case 'WAITING':
      return 'violet';
    default:
      return 'idle';
  }
}

export function agentColorIndex(agents: Agent[], agentIdOrName: string | null | undefined): number {
  if (!agentIdOrName) return 0;
  const idx = agents.findIndex((a) => a.id === agentIdOrName || a.name === agentIdOrName);
  if (idx >= 0) return idx % 5;
  let hash = 0;
  for (let i = 0; i < agentIdOrName.length; i += 1) {
    hash = (hash * 31 + agentIdOrName.charCodeAt(i)) >>> 0;
  }
  return hash % 5;
}

export function engineLabel(engine: EngineId | undefined): string {
  switch (engine) {
    case 'pi':
      return 'Pi';
    case 'claude-code':
      return 'Claude Code';
    default:
      return '未知引擎';
  }
}

export const SUGGESTIONS = [
  '列出当前工作目录里的文件，并用一句话总结',
  '请拆成多个子智能体并行分析工作目录中的不同文件，各自总结后再汇总',
  '梳理这个项目的主要结构与关键文件，给出简明报告',
];

export const AGENT_COLORS = ['sky', 'violet', 'green', 'amber', 'rose'] as const;

export function agentColorClass(index: number): string {
  return `wb-agent-c-${index % AGENT_COLORS.length}`;
}

export function priorityValues(): Priority[] {
  return [1, 2, 3, 4, 5];
}
