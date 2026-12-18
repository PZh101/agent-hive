import type { Event } from '../../types/index.ts';

export interface EnqueueResult {
  /** 插入后的位置（1 开始，1 表示队首） */
  position: number;
  /** 是否插队（排在原先已在队列中的某些事件之前） */
  jumped: boolean;
}

function precedes(a: Event, b: Event): boolean {
  if (a.priority !== b.priority) return a.priority > b.priority;
  if (a.seq !== b.seq) return a.seq < b.seq;
  return a.id < b.id;
}

/**
 * 内存优先队列：priority DESC, seq ASC（高优先级插队，同优先级 FIFO）。
 */
export class PriorityQueue {
  private items: Event[] = [];

  get size(): number {
    return this.items.length;
  }

  enqueue(event: Event): EnqueueResult {
    let idx = this.items.length;
    let jumped = false;
    for (let i = 0; i < this.items.length; i++) {
      if (precedes(event, this.items[i])) {
        idx = i;
        jumped = true;
        break;
      }
    }
    if (idx === this.items.length && this.items.some((e) => precedes(event, e))) {
      jumped = true;
    }
    this.items.splice(idx, 0, event);
    return { position: idx + 1, jumped };
  }

  dequeue(): Event | undefined {
    return this.items.shift();
  }

  peek(): Event | undefined {
    return this.items[0];
  }

  snapshot(): Event[] {
    return this.items.slice();
  }

  remove(id: string): Event | undefined {
    const idx = this.items.findIndex((e) => e.id === id);
    if (idx < 0) return undefined;
    return this.items.splice(idx, 1)[0];
  }

  get(id: string): Event | undefined {
    return this.items.find((e) => e.id === id);
  }

  clear(): void {
    this.items = [];
  }
}
