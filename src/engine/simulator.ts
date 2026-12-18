import type {
  AgentState,
  BusEvent,
  EngineState,
  EventDraft,
  InboxItem,
  LogEntry,
  StageKey,
} from '../types';
import { insertIntoQueue, routeEvent } from './queue';

const MAX_LOG = 80;
const MAX_USER_INBOX = 6;

export function createAgents(): AgentState[] {
  return [
    {
      id: 'agent-1',
      name: '分析 Agent',
      emoji: '🔎',
      specialty: '事件分析 · 答疑',
      status: 'idle',
      current: null,
      remaining: 0,
      total: 0,
      waiting: [],
      askedQuestion: false,
    },
    {
      id: 'agent-2',
      name: '执行 Agent',
      emoji: '⚙️',
      specialty: '任务执行 · 告警处理',
      status: 'idle',
      current: null,
      remaining: 0,
      total: 0,
      waiting: [],
      askedQuestion: false,
    },
  ];
}

export function createInitialState(): EngineState {
  return {
    tick: 0,
    seq: 0,
    logSeq: 0,
    inbox: [],
    queue: [],
    dispatcher: null,
    agents: createAgents(),
    userInbox: [],
    log: [],
    flights: [],
    lastInsert: null,
    stats: { total: 0, completed: 0, jumped: 0, questions: 0 },
  };
}

/** Push one or more new events into the receiver (as if from user / external / agent sources). */
export function injectEvents(state: EngineState, drafts: EventDraft[]): EngineState {
  if (drafts.length === 0) return state;

  const s: EngineState = {
    ...state,
    inbox: [...state.inbox],
    log: [...state.log],
    flights: [...state.flights],
    stats: { ...state.stats },
  };

  let logSeq = s.logSeq;

  for (const draft of drafts) {
    s.seq += 1;
    const event: BusEvent = {
      ...draft,
      id: `evt-${s.seq}`,
      seq: s.seq,
      enteredInboxAt: s.tick,
    };
    s.inbox.push({ event, atTick: s.tick });
    s.stats.total += 1;
    s.flights.push({
      id: `fl-${s.tick}-${event.id}-src`,
      event,
      from: 'sources',
      to: 'receiver',
      bornTick: s.tick,
    });

    logSeq += 1;
    s.log.unshift({
      id: `log-${logSeq}`,
      tick: s.tick,
      time: Date.now(),
      kind: 'receive',
      text: `接收器收到来自「${event.sender}」的事件：${event.title}（P${event.priority}）`,
      priority: event.priority,
    });
  }

  if (s.log.length > MAX_LOG) s.log.length = MAX_LOG;
  s.logSeq = logSeq;
  return s;
}

/**
 * Advance the simulation by one tick. Pure: returns a new state object.
 *
 * Order inside a tick:
 *  1. Deliver the event sitting in the dispatcher to its routed target.
 *  2. Advance agents' work (possibly raising a question event back to the receiver),
 *     finish completed events and pull waiting events.
 *  3. Move events that have rested one tick at the receiver into the priority queue
 *     (high-priority events jump ahead).
 *  4. Pull the top of the priority queue into the dispatcher and compute its route.
 */
export function tickEngine(prev: EngineState): EngineState {
  const nextTick = prev.tick + 1;

  const s: EngineState = {
    ...prev,
    tick: nextTick,
    inbox: prev.inbox.map((item) => ({ ...item })),
    queue: [...prev.queue],
    agents: prev.agents.map((a) => ({
      ...a,
      current: a.current ? { ...a.current } : null,
      waiting: [...a.waiting],
    })),
    userInbox: [...prev.userInbox],
    log: [...prev.log],
    // Every flight lives for exactly one tick interval.
    flights: [],
    lastInsert: null,
    stats: { ...prev.stats },
    dispatcher: prev.dispatcher ? { ...prev.dispatcher } : null,
  };

  let logSeq = s.logSeq;

  const pushLog = (
    kind: LogEntry['kind'],
    text: string,
    priority?: BusEvent['priority'],
  ): void => {
    logSeq += 1;
    s.log.unshift({ id: `log-${logSeq}`, tick: nextTick, time: Date.now(), kind, text, priority });
    if (s.log.length > MAX_LOG) s.log.length = MAX_LOG;
  };

  const pushFlight = (event: BusEvent, from: StageKey, to: StageKey): void => {
    s.flights.push({ id: `fl-${nextTick}-${event.id}-${from}-${to}`, event, from, to, bornTick: nextTick });
  };

  const makeQuestion = (agent: AgentState, source: BusEvent): BusEvent => {
    s.seq += 1;
    return {
      id: `evt-${s.seq}`,
      seq: s.seq,
      title: `提问：${source.question ?? ''}`,
      type: 'question',
      priority: 4,
      sender: agent.name,
      senderKind: 'agent',
      target: 'user',
      targetKind: 'user',
      workTicks: 1,
      replyToAgent: agent.id,
      replyToTitle: source.title,
      enteredInboxAt: nextTick,
    };
  };

  const makeReply = (question: BusEvent): BusEvent => {
    s.seq += 1;
    return {
      id: `evt-${s.seq}`,
      seq: s.seq,
      title: `回复：已确认「${question.replyToTitle ?? question.title}」`,
      type: 'reply',
      priority: 4,
      sender: '用户',
      senderKind: 'user',
      target: question.replyToAgent ?? 'user',
      targetKind: 'agent',
      workTicks: 1,
      enteredInboxAt: nextTick,
    };
  };

  // ---- 1. Deliver the dispatcher's event to its routed target -------------
  if (s.dispatcher) {
    const { event, routedTarget, routedKind, routeNote } = s.dispatcher;

    if (routedKind === 'user') {
      s.userInbox.unshift(event);
      if (s.userInbox.length > MAX_USER_INBOX) s.userInbox.length = MAX_USER_INBOX;
      s.stats.completed += 1;
      pushLog('dispatch', `分发至「用户」：${event.title}（${routeNote}）`, event.priority);
      pushFlight(event, 'dispatcher', 'user');

      if (event.type === 'question' && event.replyToAgent) {
        const reply = makeReply(event);
        s.inbox.push({ event: reply, atTick: nextTick });
        s.stats.total += 1;
        pushLog('reply', `用户回复回流至接收器：${reply.title}（P${reply.priority}）`, reply.priority);
        pushFlight(reply, 'user', 'receiver');
      }
    } else {
      const agent = s.agents.find((a) => a.id === routedTarget);
      if (agent) {
        if (agent.status === 'idle' && !agent.current) {
          agent.current = event;
          agent.remaining = event.workTicks;
          agent.total = event.workTicks;
          agent.status = 'busy';
          agent.askedQuestion = false;
          pushLog('start', `${agent.name} 开始处理：${event.title}`, event.priority);
          pushFlight(event, 'dispatcher', `agent:${agent.id}`);
        } else {
          const { queue: waiting, index } = insertIntoQueue(agent.waiting, event);
          agent.waiting = waiting;
          pushLog(
            'busy',
            `${agent.name} 忙碌，事件进入等待队列（第 ${index + 1} 位）：${event.title}`,
            event.priority,
          );
          pushFlight(event, 'dispatcher', `agent:${agent.id}`);
        }
      } else {
        // Defensive fallback: unknown target goes to the user.
        s.userInbox.unshift(event);
        s.stats.completed += 1;
        pushLog('dispatch', `目标不存在，兜底分发至「用户」：${event.title}`, event.priority);
        pushFlight(event, 'dispatcher', 'user');
      }
    }

    s.dispatcher = null;
  }

  // ---- 2. Advance agents: work, ask questions, finish, pull waiting ------
  for (const agent of s.agents) {
    if (agent.current) {
      if (agent.status === 'asking') agent.status = 'busy';
      agent.remaining = Math.max(0, agent.remaining - 1);
      const cur = agent.current;

      if (
        cur.question &&
        !agent.askedQuestion &&
        agent.remaining > 0 &&
        agent.remaining <= Math.ceil(agent.total / 2)
      ) {
        agent.askedQuestion = true;
        agent.status = 'asking';
        const question = makeQuestion(agent, cur);
        s.inbox.push({ event: question, atTick: nextTick });
        s.stats.total += 1;
        s.stats.questions += 1;
        pushLog(
          'question',
          `${agent.name} 产生疑问，发起新事件回流至接收器：${question.title}`,
          question.priority,
        );
        pushFlight(question, `agent:${agent.id}`, 'receiver');
      }

      if (agent.remaining <= 0) {
        pushLog('done', `${agent.name} 完成事件：${cur.title}`, cur.priority);
        s.stats.completed += 1;
        agent.current = null;
        agent.status = 'idle';
        agent.remaining = 0;
        agent.total = 0;
        agent.askedQuestion = false;
      }
    }

    if (!agent.current && agent.status === 'idle' && agent.waiting.length > 0) {
      const [nextEvent, ...rest] = agent.waiting;
      agent.waiting = rest;
      agent.current = nextEvent;
      agent.remaining = nextEvent.workTicks;
      agent.total = nextEvent.workTicks;
      agent.status = 'busy';
      agent.askedQuestion = false;
      pushLog('start', `${agent.name} 从等待队列取出并开始处理：${nextEvent.title}`, nextEvent.priority);
    }
  }

  // ---- 3. Receiver -> priority queue (events rest one tick at receiver) --
  const stillInbox: InboxItem[] = [];
  for (const item of s.inbox) {
    if (nextTick - item.atTick >= 1) {
      const event = item.event;
      const { queue, index, jumped } = insertIntoQueue(s.queue, event);
      s.queue = queue;

      if (jumped) {
        s.stats.jumped += 1;
        pushLog(
          'jump',
          `⚡ 高优先级事件插队至第 ${index + 1} 位：${event.title}（P${event.priority}）`,
          event.priority,
        );
      } else {
        pushLog('enqueue', `入队第 ${index + 1} 位：${event.title}（P${event.priority}）`, event.priority);
      }

      s.lastInsert = { eventId: event.id, index, jumped, tick: nextTick };
      pushFlight(event, 'receiver', 'queue');
    } else {
      stillInbox.push(item);
    }
  }
  s.inbox = stillInbox;

  // ---- 4. Priority queue -> dispatcher -----------------------------------
  if (!s.dispatcher && s.queue.length > 0) {
    const [top, ...rest] = s.queue;
    s.queue = rest;
    const route = routeEvent(top, s.agents);
    s.dispatcher = {
      event: top,
      routedTarget: route.targetId,
      routedKind: route.targetKind,
      routeNote: route.note,
    };
    pushLog('route', `Dispatcher 取件并计算路由：${top.title}（${route.note}）`, top.priority);
    pushFlight(top, 'queue', 'dispatcher');
  }

  s.logSeq = logSeq;
  return s;
}
