import { randomUUID } from 'node:crypto';
import type {
  Event,
  EventInput,
  EventSource,
  EventStatus,
  EventTargetRole,
  EventType,
  Priority,
} from '../types/index.ts';
import { insertEvent, nextEventSeq } from '../db/repositories.ts';
import { broadcast } from '../server/sse.ts';
import type { PriorityQueue } from './dispatcher/priority-queue.ts';

export interface DispatcherLike {
  schedule(): void;
}

export interface EnqueueInfo {
  event: Event;
  position: number;
  jumped: boolean;
}

const VALID_SOURCES: EventSource[] = ['user', 'webhook', 'plugin', 'agent', 'system'];
const VALID_TARGET_ROLES: EventTargetRole[] = ['assistant', 'subagent', 'user'];

export function normalizePriority(v: unknown, fallback: Priority = 4): Priority {
  const n = Number(v);
  if (Number.isInteger(n) && n >= 1 && n <= 5) return n as Priority;
  return fallback;
}

/**
 * EventReceiver：接收事件 -> 持久化 -> 入优先队列 -> SSE 广播 -> 触发 Dispatcher。
 */
export class EventReceiver {
  readonly queue: PriorityQueue;
  private dispatcher: DispatcherLike | null = null;

  constructor(queue: PriorityQueue) {
    this.queue = queue;
  }

  setDispatcher(dispatcher: DispatcherLike): void {
    this.dispatcher = dispatcher;
  }

  enqueue(input: EventInput): Event {
    const info = this.enqueueDetailed(input);
    return info.event;
  }

  enqueueDetailed(input: EventInput): EnqueueInfo {
    const now = new Date().toISOString();
    const source: EventSource = VALID_SOURCES.includes(input.source) ? input.source : 'system';
    const targetRole: EventTargetRole = VALID_TARGET_ROLES.includes(input.targetRole)
      ? input.targetRole
      : input.type === 'subtask' || input.type === 'directive'
        ? 'subagent'
        : input.type === 'result' || input.type === 'task'
          ? 'assistant'
          : 'user';
    const targetId = typeof input.targetId === 'string' && input.targetId ? input.targetId : targetRole === 'user' ? 'user' : '';
    const event: Event = {
      id: randomUUID(),
      seq: nextEventSeq(),
      source,
      type: input.type as EventType,
      priority: normalizePriority(input.priority, 3),
      targetRole,
      targetId,
      payload: input.payload && typeof input.payload === 'object' ? input.payload : {},
      status: 'queued' as EventStatus,
      taskId: input.taskId ?? null,
      conversationId: input.conversationId ?? null,
      parentEventId: input.parentEventId ?? null,
      createdAt: now,
      dispatchedAt: null,
      completedAt: null,
    };
    insertEvent(event);
    const { position, jumped } = this.queue.enqueue(event);
    if (jumped) {
      console.log(`[receiver] event ${event.type}#${event.seq} (P${event.priority}) jumped to position ${position}`);
    }
    broadcast({ type: 'event', data: event });
    broadcast({ type: 'queue', data: this.queue.snapshot() });
    this.dispatcher?.schedule();
    return { event, position, jumped };
  }
}
