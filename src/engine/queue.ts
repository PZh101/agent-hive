import type { AgentState, BusEvent } from '../types';

export interface InsertResult {
  queue: BusEvent[];
  /** Final position (0-based) of the inserted event. */
  index: number;
  /** True when the event moved ahead of at least one already-queued event. */
  jumped: boolean;
}

/**
 * Priority queue insertion (stable, descending priority).
 *
 * The first queued item with a strictly lower priority is displaced, so an
 * incoming high-priority event overtakes lower-priority ones — that is the
 * "插队" behaviour. Equal priorities keep FIFO arrival order.
 */
export function insertIntoQueue(queue: BusEvent[], event: BusEvent): InsertResult {
  let index = queue.findIndex((queued) => event.priority > queued.priority);
  if (index === -1) index = queue.length;

  const next = queue.slice();
  next.splice(index, 0, event);

  return { queue: next, index, jumped: index < queue.length };
}

export interface RouteResult {
  targetId: string;
  targetKind: 'user' | 'agent';
  /** Human-readable routing explanation shown in the dispatcher panel. */
  note: string;
}

/**
 * Dispatcher routing: pick the destination from the event type and the
 * target role the event carries.
 *
 * - `question`: always routed to the user (an agent asking for input).
 * - `reply`: routed back to the agent that raised the question.
 * - other types: routed to the specified target agent, or to the user when
 *   the event explicitly targets the user / the agent does not exist.
 */
export function routeEvent(event: BusEvent, agents: AgentState[]): RouteResult {
  if (event.type === 'question') {
    return { targetId: 'user', targetKind: 'user', note: 'type=question → 目标角色「用户」' };
  }

  const agent = agents.find((a) => a.id === event.target);

  if (event.targetKind === 'user' || !agent) {
    const note =
      event.targetKind === 'user'
        ? `type=${event.type} → 目标角色「用户」`
        : `type=${event.type} → 目标「${event.target}」不存在，兜底至用户`;
    return { targetId: 'user', targetKind: 'user', note };
  }

  return {
    targetId: agent.id,
    targetKind: 'agent',
    note: `type=${event.type} → 目标角色「${agent.name}」`,
  };
}
