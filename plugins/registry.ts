import type {
  Assistant,
  Event,
  EventInput,
  PluginKind,
  SourcePluginInput,
  SourcePlugin as SourcePluginDto,
} from '../types/index.ts';
import {
  countPlugins,
  createPlugin,
  deletePlugin,
  getPlugin,
  listPlugins,
  updatePlugin,
} from '../db/repositories.ts';
import { createBuiltinPlugin } from './builtin.ts';
import type { PluginContext, SourcePlugin } from './types.ts';

export class PluginError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'PluginError';
    this.status = status;
  }
}

const VALID_KINDS: PluginKind[] = ['folder-scan', 'webhook', 'timer'];

export interface PluginRegistryDeps {
  emitEvent: (input: EventInput) => Event;
  listAssistants: () => Assistant[];
}

export class PluginRegistry {
  private deps: PluginRegistryDeps;
  private instances = new Map<string, SourcePlugin>();

  constructor(deps: PluginRegistryDeps) {
    this.deps = deps;
  }

  /** 首次启动 seed 默认插件，并加载启用插件的定时器 */
  init(): void {
    this.seedDefaults();
    for (const record of listPlugins()) {
      this.buildInstance(record);
    }
    for (const record of listPlugins()) {
      if (record.enabled) this.startInstance(record.id);
    }
  }

  private seedDefaults(): void {
    if (countPlugins() > 0) return;
    createPlugin({
      name: '工作区文件扫描',
      kind: 'folder-scan',
      enabled: false,
      intervalMs: 30000,
      config: { priority: 2 },
    });
    createPlugin({
      name: 'Webhook 接收器',
      kind: 'webhook',
      enabled: true,
      intervalMs: 60000,
      config: { priority: 3, defaultType: 'request' },
    });
  }

  private buildContext(record: SourcePluginDto): PluginContext {
    return {
      pluginId: record.id,
      pluginName: record.name,
      kind: record.kind,
      config: record.config || {},
      intervalMs: record.intervalMs,
      emit: (input) => this.deps.emitEvent(input),
      listAssistants: () => this.deps.listAssistants(),
      updateState: (patch) => {
        updatePlugin(record.id, patch);
      },
    };
  }

  private buildInstance(record: SourcePluginDto): SourcePlugin {
    const old = this.instances.get(record.id);
    if (old) old.stop();
    const instance = createBuiltinPlugin(record.kind, this.buildContext(record));
    this.instances.set(record.id, instance);
    return instance;
  }

  private ensureInstance(record: SourcePluginDto): SourcePlugin {
    let inst = this.instances.get(record.id);
    if (!inst) inst = this.buildInstance(record);
    return inst;
  }

  private startInstance(id: string): void {
    const inst = this.instances.get(id);
    if (inst) inst.start();
  }

  stopPlugin(id: string): void {
    const inst = this.instances.get(id);
    if (inst) inst.stop();
  }

  stopAll(): void {
    for (const inst of this.instances.values()) inst.stop();
  }

  list(): SourcePluginDto[] {
    return listPlugins();
  }

  get(id: string): SourcePluginDto | null {
    return getPlugin(id);
  }

  create(input: SourcePluginInput): SourcePluginDto {
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    if (!name) throw new PluginError('插件名称不能为空', 400);
    const kind = input.kind;
    if (!VALID_KINDS.includes(kind)) throw new PluginError(`不支持的插件类型：${String(kind)}`, 400);
    let intervalMs = 60000;
    if (input.intervalMs !== undefined && input.intervalMs !== null) {
      const n = Number(input.intervalMs);
      if (!Number.isFinite(n) || n < 1000) throw new PluginError('intervalMs 必须是不小于 1000 的毫秒数', 400);
      intervalMs = Math.floor(n);
    }
    let config: Record<string, unknown> = {};
    if (input.config !== undefined && input.config !== null) {
      if (typeof input.config !== 'object' || Array.isArray(input.config)) {
        throw new PluginError('config 必须是对象', 400);
      }
      config = input.config;
    }
    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : true;
    const record = createPlugin({ name, kind, enabled, intervalMs, config });
    const inst = this.buildInstance(record);
    if (record.enabled) inst.start();
    return record;
  }

  update(id: string, patch: Partial<SourcePluginInput>): SourcePluginDto {
    const current = getPlugin(id);
    if (!current) throw new PluginError('插件不存在', 404);
    const next = {
      name: patch.name !== undefined ? String(patch.name).trim() : current.name,
      kind: patch.kind !== undefined ? patch.kind : current.kind,
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
      intervalMs: current.intervalMs,
      config: patch.config !== undefined ? patch.config : current.config,
    };
    if (!next.name) throw new PluginError('插件名称不能为空', 400);
    if (!VALID_KINDS.includes(next.kind)) throw new PluginError(`不支持的插件类型：${String(next.kind)}`, 400);
    if (patch.intervalMs !== undefined && patch.intervalMs !== null) {
      const n = Number(patch.intervalMs);
      if (!Number.isFinite(n) || n < 1000) throw new PluginError('intervalMs 必须是不小于 1000 的毫秒数', 400);
      next.intervalMs = Math.floor(n);
    }
    if (patch.config !== undefined && patch.config !== null) {
      if (typeof patch.config !== 'object' || Array.isArray(patch.config)) {
        throw new PluginError('config 必须是对象', 400);
      }
      next.config = patch.config;
    }
    const updated = updatePlugin(id, next);
    if (!updated) throw new PluginError('插件不存在', 404);
    const inst = this.buildInstance(updated);
    if (updated.enabled) inst.start();
    return updated;
  }

  remove(id: string): boolean {
    const inst = this.instances.get(id);
    if (inst) {
      inst.stop();
      this.instances.delete(id);
    }
    return deletePlugin(id);
  }

  /** 立即执行一次扫描/产生事件，返回事件与更新后的插件 */
  async runNow(id: string): Promise<{ event: Event | null; plugin: SourcePluginDto }> {
    const record = getPlugin(id);
    if (!record) throw new PluginError('插件不存在', 404);
    const inst = this.ensureInstance(record);
    const outcome = await inst.scan();
    const updated = getPlugin(id) as SourcePluginDto;
    return { event: outcome.event, plugin: updated };
  }

  /** webhook 端点：产生一条事件并返回 */
  handleWebhook(pluginId: string, body: unknown): { event: Event; plugin: SourcePluginDto } {
    const record = getPlugin(pluginId);
    if (!record) throw new PluginError('插件不存在', 404);
    if (record.kind !== 'webhook') throw new PluginError('该插件不是 webhook 类型', 400);
    if (!record.enabled) throw new PluginError('插件已禁用', 400);
    const inst = this.ensureInstance(record);
    if (!inst.handleWebhook) throw new PluginError('该插件不支持 webhook', 400);
    const outcome = inst.handleWebhook(body);
    if (!outcome.event) throw new PluginError('webhook 插件未产生事件', 500);
    const updated = getPlugin(pluginId) as SourcePluginDto;
    return { event: outcome.event, plugin: updated };
  }
}
