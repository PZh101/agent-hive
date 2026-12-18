import type { Event } from '../../types/index.ts';
import { getEvent, updateEvent } from '../../db/repositories.ts';
import { broadcast } from '../../server/sse.ts';
import type { PriorityQueue } from './priority-queue.ts';
import type { EventReceiver } from '../receiver.ts';

export interface OrchestratorHandlers {
  runMainTask(event: Event): Promise<void>;
  runSubtask(event: Event): Promise<void>;
  runDirective(event: Event): Promise<void>;
  handleResult(event: Event): Promise<void>;
}

/**
 * 按 agentKey 串行化异步调用（避免同一 Claude session 并发 resume 冲突）。
 */
export class KeyedMutex {
  private chains = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => gate);
    this.chains.set(key, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.chains.get(key) === chained) this.chains.delete(key);
    }
  }
}

export function targetKeyOf(event: Event): string {
  if (event.targetRole === 'assistant') return `assistant:${event.targetId}`;
  if (event.targetRole === 'subagent') return event.targetId;
  return `user:${event.targetId}`;
}

/**
 * Dispatcher：按 type + targetRole 路由；目标忙碌时事件留在队列等待；
 * 每次调度选择队列中最高优先级且目标空闲的事件派发（不同目标可并行）。
 */
export class Dispatcher {
  private queue: PriorityQueue;
  private handlers: Partial<OrchestratorHandlers> = {};
  private busyKeys = new Set<string>();
  private inFlightKeys = new Set<string>();
  readonly mutex = new KeyedMutex();
  private pumpScheduled = false;
  private stopping = false;

  constructor(queue: PriorityQueue, _receiver: EventReceiver) {
    this.queue = queue;
  }

  setHandlers(handlers: Partial<OrchestratorHandlers>): void {
    this.handlers = handlers;
  }

  setBusy(key: string, busy: boolean): void {
    if (busy) {
      this.busyKeys.add(key);
    } else {
      this.busyKeys.delete(key);
      this.schedule();
    }
  }

  isBusy(key: string): boolean {
    return this.busyKeys.has(key) || this.inFlightKeys.has(key);
  }

  schedule(): void {
    if (this.pumpScheduled || this.stopping) return;
    this.pumpScheduled = true;
    queueMicrotask(() => {
      this.pumpScheduled = false;
      this.pump();
    });
  }

  private pump(): void {
    if (this.stopping) return;
    for (;;) {
      const snapshot = this.queue.snapshot();
      const next = snapshot.find((ev) => !this.isBusy(targetKeyOf(ev)));
      if (!next) break;
      this.dispatch(next);
    }
  }

  private dispatch(event: Event): void {
    const key = targetKeyOf(event);
    this.queue.remove(event.id);
    this.inFlightKeys.add(key);
    const now = new Date().toISOString();
    const dispatched = updateEvent(event.id, { status: 'dispatched', dispatchedAt: now }) ?? event;
    broadcast({ type: 'event', data: dispatched });
    broadcast({ type: 'queue', data: this.queue.snapshot() });
    void this.process(dispatched, key);
  }

  private resolveHandler(event: Event): ((event: Event) => Promise<void>) | null {
    if (event.targetRole === 'user') return null;
    if (event.type === 'task' && event.targetRole === 'assistant' && this.handlers.runMainTask) {
      return this.handlers.runMainTask.bind(this.handlers);
    }
    if (event.type === 'subtask' && event.targetRole === 'subagent' && this.handlers.runSubtask) {
      return this.handlers.runSubtask.bind(this.handlers);
    }
    if (event.type === 'directive' && event.targetRole === 'subagent' && this.handlers.runDirective) {
      return this.handlers.runDirective.bind(this.handlers);
    }
    if (event.type === 'result' && event.targetRole === 'assistant' && this.handlers.handleResult) {
      return this.handlers.handleResult.bind(this.handlers);
    }
    return null;
  }

  private async process(dispatched: Event, key: string): Promise<void> {
    const processing = updateEvent(dispatched.id, { status: 'processing' }) ?? dispatched;
    broadcast({ type: 'event', data: processing });
    try {
      const handler = this.resolveHandler(processing);
      if (handler) {
        await handler(processing);
      }
      const fresh = getEvent(processing.id);
      if (fresh && fresh.status !== 'done' && fresh.status !== 'failed') {
        const done = updateEvent(processing.id, { status: 'done', completedAt: new Date().toISOString() });
        if (done) broadcast({ type: 'event', data: done });
      }
    } catch (err) {
      console.error(
        `[dispatcher] 事件 ${processing.type}#${processing.seq} 处理失败：`,
        err instanceof Error ? err.message : err,
      );
      const fresh = getEvent(processing.id);
      if (fresh && fresh.status !== 'done' && fresh.status !== 'failed') {
        const failed = updateEvent(processing.id, {
          status: 'failed',
          completedAt: new Date().toISOString(),
        });
        if (failed) broadcast({ type: 'event', data: failed });
      }
    } finally {
      this.inFlightKeys.delete(key);
      this.schedule();
    }
  }

  stop(): void {
    this.stopping = true;
  }
}
