import type {
  Agent,
  Assistant,
  AssistantConversationView,
  AssistantInput,
  CollabView,
  Event,
  EventInput,
  Message,
  SendCollabMessageInput,
  SendMainMessageInput,
  SessionRawView,
  SourcePlugin,
  SourcePluginInput,
  Task,
} from '../../types/index.ts';

const API_BASE = '/api';

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return '未知错误';
}

export interface HealthResponse {
  ok: boolean;
  time: string;
  db: string;
}

export interface FsDirEntry {
  name: string;
  path: string;
}

export interface FsListResult {
  path: string;
  parent: string | null;
  dirs: FsDirEntry[];
}

export interface SendMainMessageResult {
  task: Task;
  userMessage: Message;
  assistantMessage: Message;
  event: Event;
}

export interface SendCollabMessageResult {
  userMessage: Message;
  event: Event;
  agent: Agent;
}

export interface RunPluginResult {
  event: Event | null;
  plugin: SourcePlugin;
}

export interface WebhookResult {
  event: Event;
  plugin: SourcePlugin;
}

function jsonBody(value: unknown): string {
  return JSON.stringify(value);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const hasBody = init?.body !== undefined && init?.body !== null;
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: hasBody ? { 'Content-Type': 'application/json' } : undefined,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : '网络错误';
    throw new ApiError(`无法连接后端服务（${detail}）`, 0);
  }

  const text = await res.text();
  let data: unknown;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = undefined;
    }
  }

  if (!res.ok) {
    let message = `请求失败（HTTP ${res.status}）`;
    if (data && typeof data === 'object' && 'error' in data) {
      const raw = (data as { error?: unknown }).error;
      if (typeof raw === 'string' && raw.trim()) message = raw;
    } else if (text && !text.trim().startsWith('<')) {
      const trimmed = text.trim();
      if (trimmed) message = trimmed.slice(0, 240);
    }
    throw new ApiError(message, res.status);
  }

  return data as T;
}

export const api = {
  health: () => request<HealthResponse>('/health'),

  listAssistants: () => request<Assistant[]>('/assistants'),
  createAssistant: (input: AssistantInput) =>
    request<Assistant>('/assistants', { method: 'POST', body: jsonBody(input) }),
  getAssistant: (id: string) => request<Assistant>(`/assistants/${encodeURIComponent(id)}`),
  updateAssistant: (id: string, patch: Partial<AssistantInput>) =>
    request<Assistant>(`/assistants/${encodeURIComponent(id)}`, { method: 'PATCH', body: jsonBody(patch) }),
  deleteAssistant: (id: string) =>
    request<{ ok: boolean }>(`/assistants/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getConversation: (id: string) =>
    request<AssistantConversationView>(`/assistants/${encodeURIComponent(id)}/conversation`),
  sendMainMessage: (id: string, input: SendMainMessageInput) =>
    request<SendMainMessageResult>(`/assistants/${encodeURIComponent(id)}/messages`, {
      method: 'POST',
      body: jsonBody(input),
    }),
  getMainSessionRaw: (id: string) =>
    request<SessionRawView>(`/assistants/${encodeURIComponent(id)}/main-session/raw`),

  getCollab: (taskId: string) => request<CollabView>(`/tasks/${encodeURIComponent(taskId)}/collab`),
  sendCollabMessage: (taskId: string, input: SendCollabMessageInput) =>
    request<SendCollabMessageResult>(`/tasks/${encodeURIComponent(taskId)}/messages`, {
      method: 'POST',
      body: jsonBody(input),
    }),

  getSessionRaw: (agentKey: string) =>
    request<SessionRawView>(`/sessions/${encodeURIComponent(agentKey)}/raw`),

  listEvents: (limit = 100) => request<Event[]>(`/events?limit=${encodeURIComponent(String(limit))}`),
  getQueue: () => request<Event[]>('/queue'),
  postEvent: (input: EventInput) => request<Event>('/events', { method: 'POST', body: jsonBody(input) }),

  listPlugins: () => request<SourcePlugin[]>('/plugins'),
  createPlugin: (input: SourcePluginInput) =>
    request<SourcePlugin>('/plugins', { method: 'POST', body: jsonBody(input) }),
  updatePlugin: (id: string, patch: Partial<SourcePluginInput>) =>
    request<SourcePlugin>(`/plugins/${encodeURIComponent(id)}`, { method: 'PATCH', body: jsonBody(patch) }),
  deletePlugin: (id: string) =>
    request<{ ok: boolean }>(`/plugins/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  runPlugin: (id: string) =>
    request<RunPluginResult>(`/plugins/${encodeURIComponent(id)}/run`, { method: 'POST' }),
  webhookUrl: (pluginId: string) => `${API_BASE}/webhooks/${encodeURIComponent(pluginId)}`,

  listFs: (path?: string) =>
    request<FsListResult>(
      path && path.trim() ? `/fs/list?path=${encodeURIComponent(path)}` : '/fs/list',
    ),

  streamUrl: `${API_BASE}/stream`,
};
