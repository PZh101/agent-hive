import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { AgentState, EngineState, LastInsert, Priority } from '../types';
import { EVENT_TYPE_META, PRIORITY_META, SENDER_KIND_META } from '../types';
import { EventMini } from './EventMini';
import { FlightLayer, type AnchorMap } from './FlightLayer';

interface CanvasProps {
  state: EngineState;
}

const PRIORITY_ORDER: Priority[] = [5, 4, 3, 2, 1];

function agentName(target: string, agents: AgentState[]): string {
  if (target === 'user') return '用户';
  return agents.find((a) => a.id === target)?.name ?? target;
}

/** FLIP animation: elements that shift position when the queue reorders glide to their new slot. */
function useFlip(key: string, containerRef: RefObject<HTMLElement | null>): void {
  const prev = useRef<Map<string, number>>(new Map());

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const next = new Map<string, number>();
    el.querySelectorAll<HTMLElement>('[data-flip-id]').forEach((node) => {
      const id = node.dataset.flipId;
      if (!id) return;
      const top = node.offsetTop;
      next.set(id, top);

      const old = prev.current.get(id);
      if (old !== undefined && Math.abs(old - top) > 1) {
        node.style.transition = 'none';
        node.style.transform = `translateY(${old - top}px)`;
        void node.offsetHeight;
        node.style.transition = 'transform 480ms cubic-bezier(0.22, 1, 0.36, 1)';
        node.style.transform = 'translateY(0px)';
      }
    });

    prev.current = next;
  }, [key, containerRef]);
}

function StageHeader({
  icon,
  title,
  sub,
  badge,
}: {
  icon: string;
  title: string;
  sub: string;
  badge?: string;
}) {
  return (
    <div className="stage-header">
      <span className="stage-icon">{icon}</span>
      <div className="stage-title-wrap">
        <div className="stage-title">{title}</div>
        <div className="stage-sub">{sub}</div>
      </div>
      {badge && <span className="stage-badge">{badge}</span>}
    </div>
  );
}

function QueueList({
  items,
  lastInsert,
  tick,
  agents,
}: {
  items: EngineState['queue'];
  lastInsert: LastInsert | null;
  tick: number;
  agents: AgentState[];
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const key = items.map((e) => e.id).join('|');
  useFlip(key, listRef);

  if (items.length === 0) {
    return <div className="empty-hint">优先队列为空，等待事件入队…</div>;
  }

  return (
    <div className="queue-list" ref={listRef}>
      {items.map((event, index) => {
        const p = PRIORITY_META[event.priority];
        const justInserted =
          lastInsert !== null && lastInsert.eventId === event.id && lastInsert.tick === tick;
        const jumped = justInserted && lastInsert.jumped;

        return (
          <div
            key={event.id}
            data-flip-id={event.id}
            className={`queue-item ${p.className}${justInserted ? ' just-inserted' : ''}${jumped ? ' jumped' : ''}`}
          >
            <div className="queue-rank">
              <span className="rank-hash">#</span>
              {index + 1}
            </div>
            <div className="queue-item-body">
              <div className="queue-item-top">
                <span className="priority-pill" style={{ background: p.color }}>
                  {p.label}
                </span>
                <span className="event-type">
                  {EVENT_TYPE_META[event.type].icon} {EVENT_TYPE_META[event.type].label}
                </span>
                {jumped && <span className="jump-badge">插队 ↑</span>}
              </div>
              <div className="queue-item-title" title={event.title}>
                {event.title}
              </div>
              <div className="queue-item-meta">
                {SENDER_KIND_META[event.senderKind].icon} {event.sender} → {agentName(event.target, agents)}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function AgentCard({
  agent,
  anchorRef,
}: {
  agent: AgentState;
  anchorRef: (el: HTMLElement | null) => void;
}) {
  const statusText = agent.status === 'idle' ? '空闲' : agent.status === 'busy' ? '忙碌' : '提问中';
  const progress = agent.total > 0 ? Math.round(((agent.total - agent.remaining) / agent.total) * 100) : 0;

  return (
    <div ref={anchorRef} className={`agent-card status-${agent.status}`}>
      <div className="agent-head">
        <span className="agent-emoji">{agent.emoji}</span>
        <div className="agent-name-wrap">
          <div className="agent-name">{agent.name}</div>
          <div className="agent-specialty">{agent.specialty}</div>
        </div>
        <span className={`status-badge ${agent.status}`}>
          <i className="status-dot" />
          {statusText}
        </span>
      </div>

      <div className="agent-current">
        {agent.current ? (
          <>
            <div className="agent-section-label">正在处理</div>
            <EventMini event={agent.current} showMeta={false} className="mini" />
            <div className="progress-row">
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${progress}%` }} />
              </div>
              <span className="progress-text">剩 {agent.remaining} 回合</span>
            </div>
          </>
        ) : (
          <div className="agent-idle-hint">空闲，等待 Dispatcher 分发…</div>
        )}
      </div>

      {agent.current?.question && agent.askedQuestion && (
        <div className={`question-bubble${agent.status === 'asking' ? ' active' : ''}`}>
          <span className="bubble-icon">❓</span>
          <div className="bubble-body">
            <div className="bubble-label">
              {agent.status === 'asking' ? '产生疑问，提问事件已回流接收器' : '已发起提问，等待用户回复'}
            </div>
            <div className="bubble-text">{agent.current.question}</div>
          </div>
        </div>
      )}

      <div className="agent-waiting">
        <div className="waiting-head">
          <span>等待队列</span>
          <span className={`waiting-count${agent.waiting.length > 0 ? ' has' : ''}`}>
            {agent.waiting.length}
          </span>
        </div>
        {agent.waiting.length === 0 ? (
          <div className="waiting-empty">暂无排队事件</div>
        ) : (
          <div className="waiting-list">
            {agent.waiting.map((ev, i) => {
              const p = PRIORITY_META[ev.priority];
              return (
                <div key={ev.id} className={`waiting-item ${p.className}`}>
                  <span className="waiting-rank">#{i + 1}</span>
                  <span className="priority-pill small" style={{ background: p.color }}>
                    {p.label}
                  </span>
                  <span className="waiting-title" title={ev.title}>
                    {ev.title}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function Canvas({ state }: CanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const anchorsRef = useRef<AnchorMap | null>({});
  const bind = (key: string) => (el: HTMLElement | null) => {
    if (anchorsRef.current) anchorsRef.current[key] = el;
  };

  const { agents, inbox, queue, dispatcher, userInbox, flights, lastInsert, tick } = state;

  const routedTargetName = dispatcher
    ? dispatcher.routedKind === 'user'
      ? '用户'
      : agentName(dispatcher.routedTarget, agents)
    : '';

  return (
    <div className="canvas" ref={containerRef}>
      {/* 1. Receiver */}
      <section className="stage stage-receiver" ref={bind('receiver')}>
        <StageHeader
          icon="📥"
          title="事件接收器"
          sub="Event Receiver"
          badge={inbox.length > 0 ? `${inbox.length} 待入队` : '监听中'}
        />
        <div className="sources-row" ref={bind('sources')}>
          <div className="source-chip">
            <span>👤</span> 用户
          </div>
          <div className="source-chip">
            <span>🌐</span> 外部系统
          </div>
          <div className="source-chip">
            <span>🤖</span> Agent
          </div>
        </div>
        <div className="section-label">刚到达</div>
        <div className="inbox-list">
          {inbox.length === 0 ? (
            <div className="empty-hint">等待多源事件接入…</div>
          ) : (
            inbox.map((item) => (
              <EventMini
                key={item.event.id}
                event={item.event}
                targetName={agentName(item.event.target, agents)}
                className="just-arrived"
              />
            ))
          )}
        </div>
        <div className="receiver-note">事件在接收器停留 1 回合后进入优先队列</div>
      </section>

      <div className="connector" aria-hidden="true">
        <span className="connector-line" />
        <span className="connector-arrow">▶</span>
      </div>

      {/* 2. Priority queue */}
      <section className="stage stage-queue" ref={bind('queue')}>
        <StageHeader
          icon="🗂️"
          title="优先队列"
          sub="Priority Queue · 高优先级可插队"
          badge={queue.length > 0 ? `${queue.length} 排队` : '空'}
        />
        <QueueList items={queue} lastInsert={lastInsert} tick={tick} agents={agents} />
        <div className="priority-legend">
          {PRIORITY_ORDER.map((pr) => (
            <span key={pr} className={`legend-item ${PRIORITY_META[pr].className}`}>
              <i style={{ background: PRIORITY_META[pr].color }} />
              {PRIORITY_META[pr].label} {PRIORITY_META[pr].name}
            </span>
          ))}
        </div>
      </section>

      <div className="connector" aria-hidden="true">
        <span className="connector-line" />
        <span className="connector-arrow">▶</span>
      </div>

      {/* 3. Dispatcher */}
      <section className="stage stage-dispatcher" ref={bind('dispatcher')}>
        <StageHeader
          icon="🎯"
          title="Dispatcher"
          sub="按事件类型与目标角色路由"
          badge={dispatcher ? '路由中' : '空闲'}
        />
        {dispatcher ? (
          <div className="dispatcher-card">
            <EventMini event={dispatcher.event} showMeta={false} className="mini" />
            <div className="route-formula">
              <span className="formula-chip">
                {EVENT_TYPE_META[dispatcher.event.type].icon}{' '}
                {EVENT_TYPE_META[dispatcher.event.type].label}
              </span>
              <span className="formula-op">+</span>
              <span className="formula-chip">
                {dispatcher.routedKind === 'user' ? '👤 用户' : `🤖 ${routedTargetName}`}
              </span>
              <span className="formula-op">→</span>
              <span className="formula-chip dest">
                {dispatcher.routedKind === 'user' ? '👤 用户' : `🤖 ${routedTargetName}`}
              </span>
            </div>
            <div className="route-note">{dispatcher.routeNote}</div>
          </div>
        ) : (
          <div className="dispatcher-idle">
            <span className="idle-radar" />
            等待从优先队列取件…
          </div>
        )}
        <div className="rules">
          <div className="rules-title">路由规则</div>
          <div className="rule-row">
            <code>question</code>
            <span>→ 用户（Agent 提问回流）</span>
          </div>
          <div className="rule-row">
            <code>reply</code>
            <span>→ 提问的 Agent</span>
          </div>
          <div className="rule-row">
            <code>alert / request / task</code>
            <span>→ 事件指定的角色</span>
          </div>
        </div>
      </section>

      <div className="connector" aria-hidden="true">
        <span className="connector-line" />
        <span className="connector-arrow">▶</span>
      </div>

      {/* 4. Targets */}
      <section className="stage stage-targets">
        <StageHeader icon="🤖" title="目标节点" sub="Agent / 用户状态机" />
        <div className="agents-column">
          {agents.map((agent) => (
            <AgentCard key={agent.id} agent={agent} anchorRef={bind(`agent:${agent.id}`)} />
          ))}
        </div>

        <div className="user-card" ref={bind('user')}>
          <div className="user-head">
            <span className="user-emoji">👤</span>
            <div className="user-name-wrap">
              <div className="user-name">用户</div>
              <div className="user-specialty">消息接收方</div>
            </div>
            <span className="status-badge idle">
              <i className="status-dot" />
              在线
            </span>
          </div>
          <div className="user-inbox">
            {userInbox.length === 0 ? (
              <div className="waiting-empty">暂未收到消息</div>
            ) : (
              userInbox.map((ev) => (
                <div key={ev.id} className={`user-message ${ev.type === 'question' ? 'is-question' : ''}`}>
                  <EventMini
                    event={ev}
                    showMeta={false}
                    className={ev.type === 'question' ? 'is-question' : 'mini'}
                  />
                  {ev.type === 'question' && (
                    <div className="user-reply-tag">↩ 已自动回复至接收器</div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </section>

      <FlightLayer flights={flights} anchorsRef={anchorsRef} containerRef={containerRef} />
    </div>
  );
}
