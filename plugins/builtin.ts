import fs from 'node:fs';
import path from 'node:path';
import type { EventInput, EventType, PluginKind } from '../types/index.ts';
import { configPriority, resolvePluginTarget } from './types.ts';
import type { PluginContext, PluginRunOutcome, SourcePlugin } from './types.ts';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.next', '.cache', '__pycache__']);
const MAX_FILES = 3000;
const MAX_DEPTH = 6;
const VALID_EVENT_TYPES: EventType[] = ['task', 'subtask', 'result', 'directive', 'question', 'reply', 'alert', 'request'];

function expandHome(p: string): string {
  if (p === '~') return process.env.USERPROFILE || process.env.HOME || p;
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    const home = process.env.USERPROFILE || process.env.HOME || '';
    return path.join(home, p.slice(2));
  }
  return p;
}

interface FileStamp {
  mtimeMs: number;
  size: number;
}

type Snapshot = Map<string, FileStamp>;

function scanFolder(root: string): Snapshot {
  const out: Snapshot = new Map();
  let count = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > MAX_DEPTH || count >= MAX_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (count >= MAX_FILES) break;
      if (entry.name.startsWith('.') && entry.isDirectory()) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(abs, depth + 1);
      } else if (entry.isFile()) {
        try {
          const st = fs.statSync(abs);
          out.set(path.relative(root, abs).split(path.sep).join('/'), { mtimeMs: st.mtimeMs, size: st.size });
          count++;
        } catch {
          /* ignore */
        }
      }
    }
  };
  walk(root, 0);
  return out;
}

function diffSnapshots(prev: Snapshot | undefined, next: Snapshot): { path: string; change: 'added' | 'modified' }[] {
  if (!prev) return [];
  const changes: { path: string; change: 'added' | 'modified' }[] = [];
  for (const [p, stamp] of next) {
    const old = prev.get(p);
    if (!old) changes.push({ path: p, change: 'added' });
    else if (old.mtimeMs !== stamp.mtimeMs || old.size !== stamp.size) changes.push({ path: p, change: 'modified' });
  }
  return changes;
}

export class FolderScanPlugin implements SourcePlugin {
  readonly kind: PluginKind = 'folder-scan';
  private ctx: PluginContext;
  private timer: ReturnType<typeof setInterval> | null = null;
  private snapshots = new Map<string, Snapshot>();

  constructor(ctx: PluginContext) {
    this.ctx = ctx;
  }

  start(): void {
    this.stop();
    const interval = Math.max(1000, this.ctx.intervalMs || 30000);
    this.timer = setInterval(() => {
      void this.scanSafely();
    }, interval);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async scanSafely(): Promise<void> {
    try {
      await this.scan();
    } catch (err) {
      this.ctx.updateState({
        lastRunAt: new Date().toISOString(),
        lastStatus: 'error',
        lastMessage: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async scan(): Promise<PluginRunOutcome> {
    const config = this.ctx.config;
    const assistants = this.ctx.listAssistants();
    const targets: { folder: string; label: string; config: Record<string, unknown> }[] = [];
    const explicit =
      typeof config.folderPath === 'string' && config.folderPath.trim() ? config.folderPath.trim() : '';
    if (explicit) {
      targets.push({ folder: path.resolve(expandHome(explicit)), label: explicit, config });
    } else {
      for (const a of assistants) {
        if (a.folderPath && fs.existsSync(a.folderPath)) {
          targets.push({ folder: path.resolve(a.folderPath), label: a.name, config: { ...config, targetAssistantId: a.id } });
        }
      }
    }
    if (targets.length === 0) {
      const outcome = { event: null, status: 'ok', message: '没有可扫描的目录（未配置 folderPath 且没有助手）' };
      this.ctx.updateState({ lastRunAt: new Date().toISOString(), lastStatus: outcome.status, lastMessage: outcome.message });
      return outcome;
    }

    let totalChanges = 0;
    let anyBaseline = false;
    let lastEvent: ReturnType<PluginContext['emit']> | null = null;
    let processed = 0;

    for (const t of targets) {
      if (!fs.existsSync(t.folder) || !fs.statSync(t.folder).isDirectory()) {
        continue;
      }
      processed++;
      const next = scanFolder(t.folder);
      const prev = this.snapshots.get(t.folder);
      if (!prev) {
        this.snapshots.set(t.folder, next);
        anyBaseline = true;
        continue;
      }
      const changes = diffSnapshots(prev, next);
      this.snapshots.set(t.folder, next);
      if (changes.length === 0) continue;
      totalChanges += changes.length;
      const target = resolvePluginTarget(t.config, assistants);
      const input: EventInput = {
        source: 'plugin',
        type: 'request',
        priority: configPriority(config, 2),
        targetRole: target.targetRole,
        targetId: target.targetId,
        payload: {
          pluginId: this.ctx.pluginId,
          kind: 'folder-scan',
          folder: t.folder,
          summary: `检测到 ${changes.length} 个文件变更`,
          changes,
        },
      };
      lastEvent = this.ctx.emit(input);
    }

    let outcome: PluginRunOutcome;
    if (processed === 0) {
      outcome = { event: null, status: 'error', message: '扫描目录不存在' };
    } else if (lastEvent) {
      outcome = { event: lastEvent, status: 'ok', message: `检测到 ${totalChanges} 个文件变更` };
    } else if (anyBaseline) {
      outcome = { event: null, status: 'ok', message: `首次扫描已建立基线（${processed} 个目录），未产生事件` };
    } else {
      outcome = { event: null, status: 'ok', message: '未检测到文件变更' };
    }
    this.ctx.updateState({ lastRunAt: new Date().toISOString(), lastStatus: outcome.status, lastMessage: outcome.message });
    return outcome;
  }
}

export class TimerPlugin implements SourcePlugin {
  readonly kind: PluginKind = 'timer';
  private ctx: PluginContext;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(ctx: PluginContext) {
    this.ctx = ctx;
  }

  start(): void {
    this.stop();
    const interval = Math.max(1000, this.ctx.intervalMs || 60000);
    this.timer = setInterval(() => {
      void this.fireSafely();
    }, interval);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async fireSafely(): Promise<void> {
    try {
      await this.scan();
    } catch (err) {
      this.ctx.updateState({
        lastRunAt: new Date().toISOString(),
        lastStatus: 'error',
        lastMessage: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async scan(): Promise<PluginRunOutcome> {
    const config = this.ctx.config;
    const assistants = this.ctx.listAssistants();
    const target = resolvePluginTarget(config, assistants);
    const message = typeof config.message === 'string' ? config.message : '';
    const summary = message && message.trim() ? message.trim() : '定时器触发';
    const input: EventInput = {
      source: 'plugin',
      type: 'request',
      priority: configPriority(config, 3),
      targetRole: target.targetRole,
      targetId: target.targetId,
      payload: { pluginId: this.ctx.pluginId, kind: 'timer', summary, message: summary },
    };
    const event = this.ctx.emit(input);
    const outcome: PluginRunOutcome = { event, status: 'ok', message: summary };
    this.ctx.updateState({ lastRunAt: new Date().toISOString(), lastStatus: outcome.status, lastMessage: outcome.message });
    return outcome;
  }
}

export class WebhookPlugin implements SourcePlugin {
  readonly kind: PluginKind = 'webhook';
  private ctx: PluginContext;

  constructor(ctx: PluginContext) {
    this.ctx = ctx;
  }

  start(): void {
    /* webhook 插件不轮询 */
  }

  stop(): void {
    /* nothing to clean */
  }

  private buildInput(body: unknown, summary: string): EventInput {
    const config = this.ctx.config;
    const assistants = this.ctx.listAssistants();
    const target = resolvePluginTarget(config, assistants);
    const rawType = typeof config.defaultType === 'string' ? config.defaultType : 'request';
    const type = (VALID_EVENT_TYPES as string[]).includes(rawType) ? (rawType as EventType) : 'request';
    return {
      source: 'webhook',
      type,
      priority: configPriority(config, 3),
      targetRole: target.targetRole,
      targetId: target.targetId,
      payload: { pluginId: this.ctx.pluginId, body, summary },
    };
  }

  async scan(): Promise<PluginRunOutcome> {
    // 手动 run：产生一条测试事件
    const event = this.ctx.emit(this.buildInput({ test: true }, 'Webhook 测试事件'));
    const outcome: PluginRunOutcome = { event, status: 'ok', message: '已产生 Webhook 测试事件' };
    this.ctx.updateState({ lastRunAt: new Date().toISOString(), lastStatus: outcome.status, lastMessage: outcome.message });
    return outcome;
  }

  handleWebhook(body: unknown): PluginRunOutcome {
    const event = this.ctx.emit(this.buildInput(body, 'Webhook 收到事件'));
    const outcome: PluginRunOutcome = { event, status: 'ok', message: 'Webhook 收到事件' };
    this.ctx.updateState({ lastRunAt: new Date().toISOString(), lastStatus: outcome.status, lastMessage: outcome.message });
    return outcome;
  }
}

export function createBuiltinPlugin(kind: PluginKind, ctx: PluginContext): SourcePlugin {
  switch (kind) {
    case 'folder-scan':
      return new FolderScanPlugin(ctx);
    case 'timer':
      return new TimerPlugin(ctx);
    case 'webhook':
      return new WebhookPlugin(ctx);
    default:
      throw new Error(`不支持的插件类型：${String(kind)}`);
  }
}
