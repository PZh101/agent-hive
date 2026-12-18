export type Priority = 1 | 2 | 3 | 4 | 5;

export type SenderKind = 'user' | 'external' | 'agent';

export type EventType = 'request' | 'alert' | 'task' | 'question' | 'reply';

export interface BusEvent {
  id: string;
  seq: number;
  title: string;
  type: EventType;
  priority: Priority;
  sender: string;
  senderKind: SenderKind;
  /** 'user' or an agent id */
  target: string;
  targetKind: 'user' | 'agent';
  /** How many simulation ticks the target agent needs to finish this event. */
  workTicks: number;
  /** If set, the agent raises this question back to the receiver while working. */
  question?: string;
  /** For question events: the agent that asked, so the user's reply can route back. */
  replyToAgent?: string;
  replyToTitle?: string;
  /** Tick at which the event arrived at the receiver (it stays there for one tick). */
  enteredInboxAt: number;
}

export type EventDraft = Omit<
  BusEvent,
  'id' | 'seq' | 'enteredInboxAt' | 'replyToAgent' | 'replyToTitle'
>;

export type AgentStatus = 'idle' | 'busy' | 'asking';

export interface AgentState {
  id: string;
  name: string;
  emoji: string;
  specialty: string;
  status: AgentStatus;
  current: BusEvent | null;
  remaining: number;
  total: number;
  waiting: BusEvent[];
  askedQuestion: boolean;
}

export type StageKey = 'sources' | 'receiver' | 'queue' | 'dispatcher' | 'user' | `agent:${string}`;

export interface Flight {
  id: string;
  event: BusEvent;
  from: StageKey;
  to: StageKey;
  bornTick: number;
}

export interface LogEntry {
  id: string;
  tick: number;
  time: number;
  kind:
    | 'receive'
    | 'enqueue'
    | 'jump'
    | 'route'
    | 'dispatch'
    | 'busy'
    | 'start'
    | 'done'
    | 'question'
    | 'reply';
  text: string;
  priority?: Priority;
}

export interface InboxItem {
  event: BusEvent;
  atTick: number;
}

export interface DispatcherSlot {
  event: BusEvent;
  routedTarget: string;
  routedKind: 'user' | 'agent';
  routeNote: string;
}

export interface LastInsert {
  eventId: string;
  index: number;
  jumped: boolean;
  tick: number;
}

export interface EngineStats {
  total: number;
  completed: number;
  jumped: number;
  questions: number;
}

export interface EngineState {
  tick: number;
  seq: number;
  logSeq: number;
  inbox: InboxItem[];
  queue: BusEvent[];
  dispatcher: DispatcherSlot | null;
  agents: AgentState[];
  userInbox: BusEvent[];
  log: LogEntry[];
  flights: Flight[];
  lastInsert: LastInsert | null;
  stats: EngineStats;
}

export const PRIORITY_META: Record<
  Priority,
  { label: string; name: string; color: string; className: string }
> = {
  1: { label: 'P1', name: '最低', color: '#64748b', className: 'p1' },
  2: { label: 'P2', name: '普通', color: '#38bdf8', className: 'p2' },
  3: { label: 'P3', name: '较高', color: '#facc15', className: 'p3' },
  4: { label: 'P4', name: '高', color: '#fb923c', className: 'p4' },
  5: { label: 'P5', name: '紧急', color: '#f43f5e', className: 'p5' },
};

export const EVENT_TYPE_META: Record<EventType, { label: string; icon: string }> = {
  request: { label: '请求', icon: '📨' },
  alert: { label: '告警', icon: '🚨' },
  task: { label: '任务', icon: '🧩' },
  question: { label: '提问', icon: '❓' },
  reply: { label: '回复', icon: '💬' },
};

export const SENDER_KIND_META: Record<SenderKind, { label: string; icon: string }> = {
  user: { label: '用户', icon: '👤' },
  external: { label: '外部系统', icon: '🌐' },
  agent: { label: 'Agent', icon: '🤖' },
};
