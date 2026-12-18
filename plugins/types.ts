import type { Assistant, Event, EventInput, EventTargetRole, PluginKind } from '../types/index.ts';

export interface PluginStatePatch {
  lastRunAt?: string | null;
  lastStatus?: string | null;
  lastMessage?: string | null;
}

export interface PluginContext {
  pluginId: string;
  pluginName: string;
  kind: PluginKind;
  config: Record<string, unknown>;
  intervalMs: number;
  /** 把事件交给 EventReceiver（持久化 + 入优先队列 + SSE 广播），返回持久化后的 Event */
  emit: (input: EventInput) => Event;
  listAssistants: () => Assistant[];
  updateState: (patch: PluginStatePatch) => void;
}

export interface PluginRunOutcome {
  event: Event | null;
  status: string;
  message: string;
}

/**
 * 数据源插件接口。
 * - start()：启动轮询定时器（webhook 类插件为空操作）
 * - stop()：清理定时器
 * - scan()：立即执行一次扫描/产生事件（供定时器与 /run 端点调用）
 * - handleWebhook()：webhook 类插件处理外部请求体
 */
export interface SourcePlugin {
  readonly kind: PluginKind;
  start(): void;
  stop(): void;
  scan(): Promise<PluginRunOutcome>;
  handleWebhook?(body: unknown): PluginRunOutcome;
  /** webhook 类插件无轮询，但手动 run 时可产生测试事件 */
  produceTestEvent?(): PluginRunOutcome;
}

export interface PluginTarget {
  targetRole: EventTargetRole;
  targetId: string;
}

export function resolvePluginTarget(config: Record<string, unknown>, assistants: Assistant[]): PluginTarget {
  const raw = typeof config.targetAssistantId === 'string' ? config.targetAssistantId.trim() : '';
  if (!raw || raw === 'user') return { targetRole: 'user', targetId: 'user' };
  const found = assistants.find((a) => a.id === raw);
  if (found) return { targetRole: 'assistant', targetId: found.id };
  return { targetRole: 'user', targetId: 'user' };
}

export function configPriority(config: Record<string, unknown>, fallback: 1 | 2 | 3 | 4 | 5 = 3): 1 | 2 | 3 | 4 | 5 {
  const n = Number(config.priority);
  if (Number.isInteger(n) && n >= 1 && n <= 5) return n as 1 | 2 | 3 | 4 | 5;
  return fallback;
}
