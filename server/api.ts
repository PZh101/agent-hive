import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  EngineId,
  EventInput,
  EventSource,
  EventTargetRole,
  EventType,
  HarnessConfig,
  Priority,
  SendCollabMessageInput,
  SendMainMessageInput,
  SourcePluginInput,
} from '../types/index.ts';
import {
  createAssistant,
  deleteAssistant,
  getAgent,
  getAssistant,
  getPlugin,
  listAssistants,
  listEvents,
  updateAssistant,
} from '../db/repositories.ts';
import { PROJECT_ROOT } from '../db/index.ts';
import { hasEngine } from '../engines/registry.ts';
import { HttpError } from '../core/orchestrator.ts';
import type { Orchestrator } from '../core/orchestrator.ts';
import type { EventReceiver } from '../core/receiver.ts';
import { PluginError } from '../plugins/registry.ts';
import type { PluginRegistry } from '../plugins/registry.ts';
import { addSseClient } from './sse.ts';
import { serveStatic } from './static.ts';

export interface ApiDeps {
  receiver: EventReceiver;
  orchestrator: Orchestrator;
  plugins: PluginRegistry;
  dbPath: string;
}

const MAX_BODY_BYTES = 10 * 1024 * 1024;
const VALID_TYPES: EventType[] = ['task', 'subtask', 'result', 'directive', 'question', 'reply', 'alert', 'request'];
const VALID_SOURCES: EventSource[] = ['user', 'webhook', 'plugin', 'agent', 'system'];
const VALID_TARGET_ROLES: EventTargetRole[] = ['assistant', 'subagent', 'user'];

function setCors(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body)),
  });
  res.end(body);
}

function sendError(res: ServerResponse, status: number, message: string): void {
  if (res.headersSent) {
    try {
      res.end();
    } catch {
      /* ignore */
    }
    return;
  }
  const body = JSON.stringify({ error: message });
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body)),
  });
  res.end(body);
}

async function readJsonBody(req: IncomingMessage, allowEmpty = false): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buf.length;
    if (size > MAX_BODY_BYTES) {
      throw new HttpError(413, '请求体过大（上限 10MB）');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) {
    if (allowEmpty) return {};
    throw new HttpError(400, '请求体不能为空');
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON');
  }
}

function asObject(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, '请求体必须是 JSON 对象');
  }
  return body as Record<string, unknown>;
}

function expandHome(p: string): string {
  if (p === '~') return process.env.USERPROFILE || process.env.HOME || p;
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    const home = process.env.USERPROFILE || process.env.HOME || '';
    return path.join(home, p.slice(2));
  }
  return p;
}

function normalizeFolderPath(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) throw new HttpError(400, 'folderPath 不能为空');
  const expanded = path.resolve(expandHome(raw.trim()));
  if (!fs.existsSync(expanded) || !fs.statSync(expanded).isDirectory()) {
    throw new HttpError(400, `folderPath 不存在或不是目录：${expanded}`);
  }
  return expanded;
}

function mergeHarness(base: HarnessConfig, patch: unknown): HarnessConfig {
  const out: HarnessConfig = {
    systemPrompt: base.systemPrompt,
    skills: [...base.skills],
    mcpConfig: base.mcpConfig,
  };
  if (base.model) out.model = base.model;
  if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
    const p = patch as Record<string, unknown>;
    if (typeof p.systemPrompt === 'string') out.systemPrompt = p.systemPrompt;
    if (Array.isArray(p.skills)) {
      out.skills = p.skills.map((x) => String(x).trim()).filter(Boolean);
    }
    if (typeof p.mcpConfig === 'string') out.mcpConfig = p.mcpConfig;
    if (typeof p.model === 'string') {
      if (p.model.trim()) out.model = p.model.trim();
      else delete out.model;
    }
  }
  return out;
}

function validateEngine(v: unknown): EngineId {
  if (typeof v !== 'string' || !hasEngine(v)) {
    throw new HttpError(400, `不支持的引擎：${String(v)}（可用：claude-code、pi）`);
  }
  return v;
}

function parsePriorityValue(v: unknown, fallback: Priority): Priority {
  if (v === undefined || v === null) return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 5) throw new HttpError(400, 'priority 必须是 1–5 的整数');
  return n as Priority;
}

function parseStringOrNull(v: unknown): string | null {
  if (typeof v === 'string' && v.trim()) return v;
  return null;
}

async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  seg: string[],
  deps: ApiDeps,
): Promise<void> {
  const method = (req.method || 'GET').toUpperCase();
  const resource = seg[1];
  const rest = seg.slice(2);

  /* ---------- health ---------- */
  if (resource === 'health' && rest.length === 0) {
    if (method !== 'GET') throw new HttpError(405, 'Method Not Allowed');
    sendJson(res, 200, { ok: true, time: new Date().toISOString(), db: deps.dbPath });
    return;
  }

  /* ---------- stream (SSE) ---------- */
  if (resource === 'stream' && rest.length === 0) {
    if (method !== 'GET') throw new HttpError(405, 'Method Not Allowed');
    addSseClient(res, deps.receiver.queue.snapshot());
    return;
  }

  /* ---------- assistants ---------- */
  if (resource === 'assistants') {
    if (rest.length === 0) {
      if (method === 'GET') {
        sendJson(res, 200, listAssistants());
        return;
      }
      if (method === 'POST') {
        const body = asObject(await readJsonBody(req));
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name) throw new HttpError(400, 'name 不能为空');
        const folderPath = normalizeFolderPath(body.folderPath);
        const engine = body.engine === undefined ? 'claude-code' : validateEngine(body.engine);
        const harness = mergeHarness({ systemPrompt: '', skills: [], mcpConfig: '' }, body.harness);
        const created = createAssistant({
          name,
          description: typeof body.description === 'string' ? body.description : '',
          folderPath,
          engine,
          harness,
        });
        sendJson(res, 201, created);
        return;
      }
      throw new HttpError(405, 'Method Not Allowed');
    }
    const id = rest[0];
    if (rest.length === 1) {
      if (method === 'GET') {
        const assistant = getAssistant(id);
        if (!assistant) throw new HttpError(404, '助手不存在');
        sendJson(res, 200, assistant);
        return;
      }
      if (method === 'PATCH') {
        const current = getAssistant(id);
        if (!current) throw new HttpError(404, '助手不存在');
        const body = asObject(await readJsonBody(req));
        const patch: Partial<{
          name: string;
          description: string;
          folderPath: string;
          engine: EngineId;
          harness: HarnessConfig;
        }> = {};
        if (body.name !== undefined) {
          const name = typeof body.name === 'string' ? body.name.trim() : '';
          if (!name) throw new HttpError(400, 'name 不能为空');
          patch.name = name;
        }
        if (body.description !== undefined) {
          patch.description = typeof body.description === 'string' ? body.description : '';
        }
        if (body.folderPath !== undefined) patch.folderPath = normalizeFolderPath(body.folderPath);
        if (body.engine !== undefined) patch.engine = validateEngine(body.engine);
        if (body.harness !== undefined) patch.harness = mergeHarness(current.harness, body.harness);
        const updated = updateAssistant(id, patch);
        if (!updated) throw new HttpError(404, '助手不存在');
        sendJson(res, 200, updated);
        return;
      }
      if (method === 'DELETE') {
        const ok = deleteAssistant(id);
        if (!ok) throw new HttpError(404, '助手不存在');
        sendJson(res, 200, { ok: true });
        return;
      }
      throw new HttpError(405, 'Method Not Allowed');
    }
    if (rest.length === 2 && rest[1] === 'conversation') {
      if (method !== 'GET') throw new HttpError(405, 'Method Not Allowed');
      sendJson(res, 200, deps.orchestrator.getConversationView(id));
      return;
    }
    if (rest.length === 2 && rest[1] === 'messages') {
      if (method !== 'POST') throw new HttpError(405, 'Method Not Allowed');
      const body = asObject(await readJsonBody(req));
      if (typeof body.content !== 'string') throw new HttpError(400, 'content 必须是字符串');
      const input: SendMainMessageInput = {
        content: body.content,
        priority: parsePriorityValue(body.priority, 4),
      };
      if (body.engine !== undefined) input.engine = validateEngine(body.engine);
      const result = deps.orchestrator.sendMainMessage(id, input);
      sendJson(res, 202, result);
      return;
    }
    if (rest.length === 3 && rest[1] === 'main-session' && rest[2] === 'raw') {
      if (method !== 'GET') throw new HttpError(405, 'Method Not Allowed');
      const assistant = getAssistant(id);
      if (!assistant) throw new HttpError(404, '助手不存在');
      sendJson(res, 200, deps.orchestrator.getSessionRawView(`assistant:${id}`));
      return;
    }
    throw new HttpError(404, 'Not Found');
  }

  /* ---------- tasks ---------- */
  if (resource === 'tasks' && rest.length === 2) {
    const taskId = rest[0];
    if (rest[1] === 'collab') {
      if (method !== 'GET') throw new HttpError(405, 'Method Not Allowed');
      sendJson(res, 200, deps.orchestrator.getCollabView(taskId));
      return;
    }
    if (rest[1] === 'messages') {
      if (method !== 'POST') throw new HttpError(405, 'Method Not Allowed');
      const body = asObject(await readJsonBody(req));
      if (typeof body.content !== 'string') throw new HttpError(400, 'content 必须是字符串');
      const input: SendCollabMessageInput = { content: body.content };
      const result = deps.orchestrator.handleCollabMessage(taskId, input);
      sendJson(res, 202, result);
      return;
    }
  }

  /* ---------- sessions ---------- */
  if (resource === 'sessions' && rest.length === 2 && rest[1] === 'raw') {
    if (method !== 'GET') throw new HttpError(405, 'Method Not Allowed');
    // rest[0] 已 URL 解码（agentKey 可含 ':'）
    sendJson(res, 200, deps.orchestrator.getSessionRawView(rest[0]));
    return;
  }

  /* ---------- events / queue ---------- */
  if (resource === 'events' && rest.length === 0) {
    if (method === 'GET') {
      const limitRaw = url.searchParams.get('limit');
      const limit = limitRaw ? Math.max(1, Math.min(2000, Number(limitRaw) || 200)) : 200;
      sendJson(res, 200, listEvents(limit));
      return;
    }
    if (method === 'POST') {
      const body = asObject(await readJsonBody(req));
      const type = body.type;
      if (typeof type !== 'string' || !VALID_TYPES.includes(type as EventType)) {
        throw new HttpError(400, `type 必须是以下之一：${VALID_TYPES.join(', ')}`);
      }
      let source: EventSource = 'system';
      if (typeof body.source === 'string' && VALID_SOURCES.includes(body.source as EventSource)) {
        source = body.source as EventSource;
      }
      let targetRole: EventTargetRole =
        typeof body.targetRole === 'string' && VALID_TARGET_ROLES.includes(body.targetRole as EventTargetRole)
          ? (body.targetRole as EventTargetRole)
          : 'assistant';
      let targetId = typeof body.targetId === 'string' ? body.targetId.trim() : '';
      if (targetRole === 'assistant') {
        if (!targetId) {
          const assistants = listAssistants();
          if (assistants.length === 1) {
            targetId = assistants[0].id;
          } else {
            targetRole = 'user';
            targetId = 'user';
          }
        } else if (!getAssistant(targetId)) {
          throw new HttpError(400, `targetId 对应的助手不存在：${targetId}`);
        }
      } else if (targetRole === 'subagent') {
        if (!targetId) throw new HttpError(400, 'targetRole=subagent 时必须提供 targetId（agentId）');
        if (!getAgent(targetId)) throw new HttpError(400, `targetId 对应的子智能体不存在：${targetId}`);
      } else if (!targetId) {
        targetId = 'user';
      }
      const payload =
        body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
          ? (body.payload as Record<string, unknown>)
          : {};
      const input: EventInput = {
        source,
        type: type as EventType,
        priority: parsePriorityValue(body.priority, 3),
        targetRole,
        targetId,
        payload,
        taskId: parseStringOrNull(body.taskId),
        conversationId: parseStringOrNull(body.conversationId),
        parentEventId: parseStringOrNull(body.parentEventId),
      };
      const event = deps.receiver.enqueue(input);
      sendJson(res, 202, event);
      return;
    }
    throw new HttpError(405, 'Method Not Allowed');
  }
  if (resource === 'queue' && rest.length === 0) {
    if (method !== 'GET') throw new HttpError(405, 'Method Not Allowed');
    sendJson(res, 200, deps.receiver.queue.snapshot());
    return;
  }

  /* ---------- plugins ---------- */
  if (resource === 'plugins') {
    if (rest.length === 0) {
      if (method === 'GET') {
        sendJson(res, 200, deps.plugins.list());
        return;
      }
      if (method === 'POST') {
        const body = asObject(await readJsonBody(req));
        const input: SourcePluginInput = {
          name: String(body.name ?? ''),
          kind: body.kind as SourcePluginInput['kind'],
          enabled: body.enabled === undefined ? undefined : Boolean(body.enabled),
          intervalMs: body.intervalMs === undefined ? undefined : Number(body.intervalMs),
          config:
            body.config && typeof body.config === 'object' && !Array.isArray(body.config)
              ? (body.config as Record<string, unknown>)
              : {},
        };
        const created = deps.plugins.create(input);
        sendJson(res, 201, created);
        return;
      }
      throw new HttpError(405, 'Method Not Allowed');
    }
    const id = rest[0];
    if (rest.length === 1) {
      if (method === 'GET') {
        const plugin = getPlugin(id);
        if (!plugin) throw new HttpError(404, '插件不存在');
        sendJson(res, 200, plugin);
        return;
      }
      if (method === 'PATCH') {
        const body = asObject(await readJsonBody(req));
        const patch: Partial<SourcePluginInput> = {};
        if (body.name !== undefined) patch.name = String(body.name);
        if (body.kind !== undefined) patch.kind = body.kind as SourcePluginInput['kind'];
        if (body.enabled !== undefined) patch.enabled = Boolean(body.enabled);
        if (body.intervalMs !== undefined) patch.intervalMs = Number(body.intervalMs);
        if (body.config !== undefined) {
          if (!body.config || typeof body.config !== 'object' || Array.isArray(body.config)) {
            throw new HttpError(400, 'config 必须是对象');
          }
          patch.config = body.config as Record<string, unknown>;
        }
        const updated = deps.plugins.update(id, patch);
        sendJson(res, 200, updated);
        return;
      }
      if (method === 'DELETE') {
        const ok = deps.plugins.remove(id);
        if (!ok) throw new HttpError(404, '插件不存在');
        sendJson(res, 200, { ok: true });
        return;
      }
      throw new HttpError(405, 'Method Not Allowed');
    }
    if (rest.length === 2 && rest[1] === 'run') {
      if (method !== 'POST') throw new HttpError(405, 'Method Not Allowed');
      const result = await deps.plugins.runNow(id);
      sendJson(res, 202, result);
      return;
    }
    throw new HttpError(404, 'Not Found');
  }

  /* ---------- webhooks ---------- */
  if (resource === 'webhooks' && rest.length === 1) {
    if (method !== 'POST') throw new HttpError(405, 'Method Not Allowed');
    const body = await readJsonBody(req, true);
    const result = deps.plugins.handleWebhook(rest[0], body);
    sendJson(res, 202, result);
    return;
  }

  /* ---------- filesystem ---------- */
  if (resource === 'fs' && rest.length === 1 && rest[0] === 'list') {
    if (method !== 'GET') throw new HttpError(405, 'Method Not Allowed');
    const rawPath = url.searchParams.get('path') || '';
    const target = rawPath ? path.resolve(expandHome(rawPath)) : PROJECT_ROOT;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(target);
    } catch {
      throw new HttpError(400, `目录不存在：${target}`);
    }
    if (!stat.isDirectory()) throw new HttpError(400, `路径不是目录：${target}`);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(target, { withFileTypes: true });
    } catch (err) {
      throw new HttpError(400, `无法读取目录：${err instanceof Error ? err.message : String(err)}`);
    }
    const dirs = entries
      .filter((e) => e.isDirectory())
      .map((e) => ({ name: e.name, path: path.join(target, e.name) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const parentPath = path.dirname(target);
    sendJson(res, 200, {
      path: target,
      parent: parentPath === target ? null : parentPath,
      dirs,
    });
    return;
  }

  throw new HttpError(404, 'Not Found');
}

export function createRequestHandler(deps: ApiDeps): (req: IncomingMessage, res: ServerResponse) => void {
  return (req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const method = (req.method || 'GET').toUpperCase();
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      if (!pathname.startsWith('/api')) {
        serveStatic(req, res, pathname);
        return;
      }
      setCors(res);
      if (method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      let seg: string[];
      try {
        seg = pathname
          .split('/')
          .filter(Boolean)
          .map((s) => {
            try {
              return decodeURIComponent(s);
            } catch {
              throw new HttpError(400, 'URL 编码非法');
            }
          });
      } catch (err) {
        sendError(res, 400, err instanceof Error ? err.message : 'URL 编码非法');
        return;
      }
      try {
        await handleApi(req, res, url, seg, deps);
      } catch (err) {
        if (err instanceof HttpError) {
          sendError(res, err.status, err.message);
        } else if (err instanceof PluginError) {
          sendError(res, err.status, err.message);
        } else {
          console.error(`[api] ${method} ${pathname} 失败：`, err);
          sendError(res, 500, err instanceof Error ? err.message : String(err));
        }
      }
    })();
  };
}
