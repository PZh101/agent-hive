import { useRef, useState } from 'react';
import type {
  Agent,
  Assistant,
  CollabView as CollabViewData,
  EngineId,
  Message,
} from '../../types/index.ts';
import EngineSelector from './EngineSelector';
import MarkdownMessage from './MarkdownMessage';
import { StatusPill, TypingDots } from './Pills';
import type { SseStatus } from './useEventStream';
import {
  ArrowLeftIcon,
  FolderIcon,
  RefreshIcon,
  SendIcon,
  SessionIcon,
} from './icons';
import { useAutoResize, useStickyScroll } from './hooks';
import {
  agentColorClass,
  agentColorIndex,
  agentStatusLabel,
  agentStatusTone,
  formatClock,
  messageStatusLabel,
  shortId,
  taskStatusActive,
  taskStatusLabel,
  taskStatusTone,
  type StatusInfo,
} from './util';

export interface CollabViewProps {
  taskId: string;
  assistant: Assistant | null;
  collab: {
    loading: boolean;
    error: string | null;
    view: CollabViewData | null;
  };
  sseStatus: SseStatus;
  onBack: () => void;
  onSend: (content: string) => Promise<{ ok: boolean; error?: string }>;
  onChangeEngine: (next: EngineId) => Promise<{ ok: boolean; error?: string }>;
  onOpenSession: (agentKey: string, title: string) => void;
  onRetry: () => void;
}

function connText(status: SseStatus): string {
  if (status === 'connected') return 'SSE 已连接';
  if (status === 'connecting') return 'SSE 连接中…';
  return 'SSE 重连中…';
}

interface CollabMessageProps {
  message: Message;
  agents: Agent[];
  assistant: Assistant | null;
  onOpenSession: (agentKey: string, title: string) => void;
}

function messageStatusTone(message: Message): StatusInfo {
  if (message.status === 'error') return { label: messageStatusLabel('error'), tone: 'rose', active: false };
  if (message.status === 'streaming') {
    return { label: messageStatusLabel('streaming'), tone: 'sky', active: true };
  }
  return { label: messageStatusLabel('done'), tone: 'green', active: false };
}

function CollabMessage({ message, agents, assistant, onOpenSession }: CollabMessageProps) {
  const agent =
    agents.find((a) => a.id === message.agentId) ??
    agents.find((a) => a.id === message.sessionKey) ??
    agents.find((a) => a.id === message.speakerId) ??
    agents.find((a) => message.targetName !== null && message.targetName.trim() === `@${a.name}`) ??
    agents.find((a) => a.name === message.speakerName);

  const colorIdx = agentColorIndex(agents, agent?.id ?? message.agentId ?? agent?.name ?? message.speakerName);
  const colorCls = agentColorClass(colorIdx);
  const agentName = agent?.name ?? message.speakerName ?? 'agent';
  const role = agent?.role ?? '';
  const streaming = message.status === 'streaming';

  // 系统提示 / 状态行
  if (message.kind === 'system' || message.kind === 'agent_status' || message.kind === 'plan_note') {
    const text = message.content || (message.kind === 'agent_status' ? '状态更新中…' : '系统提示');
    return (
      <div className="wb-sys-line">
        <div className={`wb-sys-pill${streaming ? ' streaming' : ''}`}>
          <span className="wb-sys-icon" aria-hidden="true">
            ✦
          </span>
          <span className="wb-sys-text">{text}</span>
          <span className="wb-sys-time">{formatClock(message.createdAt)}</span>
        </div>
      </div>
    );
  }

  // 用户直连指令
  if (message.kind === 'user_directive' || message.role === 'user') {
    const target = message.targetName ?? (agent ? `@${agent.name}` : '');
    return (
      <div className="wb-directive-row">
        <div className={`wb-directive-bubble ${colorCls}`}>
          <div className="wb-directive-head">
            <span className="wb-directive-from">你</span>
            {target && (
              <>
                <span className="wb-call-arrow">→</span>
                <span className="wb-mention">{target}</span>
              </>
            )}
            <span className="wb-msg-time">{formatClock(message.createdAt)}</span>
          </div>
          <div className="wb-directive-text">{message.content}</div>
          <div className="wb-directive-foot">用户直连指令 · 子智能体将复用同一 Session 回复</div>
        </div>
      </div>
    );
  }

  // 主助手 @ 调用
  if (message.kind === 'agent_call') {
    const raw = message.content.trim();
    const match = /^(@\S+)\s*([\s\S]*)$/.exec(raw);
    const mention = match && match[1] ? match[1] : message.targetName ?? `@${agentName}`;
    const instruction = match && match[2] !== undefined ? match[2] : message.content;
    const assistantInitial = Array.from((assistant?.name ?? message.speakerName ?? '主').trim())[0]?.toUpperCase() ?? '主';
    return (
      <div className={`wb-call-card ${colorCls}`}>
        <div className="wb-call-head">
          <span className="wb-mini-avatar wb-mini-avatar-assistant" aria-hidden="true">
            {assistantInitial}
          </span>
          <span className="wb-call-from">{message.speakerName || assistant?.name || '主助手'}</span>
          <span className="wb-call-arrow">→</span>
          <span className="wb-mention wb-mention-strong">{mention}</span>
          {role && <span className="wb-role-chip">{role}</span>}
          <span className="wb-call-status">派发子任务</span>
          <span className="wb-msg-time">{formatClock(message.createdAt)}</span>
        </div>
        {agent?.description && <div className="wb-call-agent-desc">{agent.description}</div>}
        <div className="wb-call-instruction">
          <MarkdownMessage content={instruction || '（无任务指令）'} />
        </div>
      </div>
    );
  }

  // 子智能体回复（流式）
  if (message.kind === 'agent_reply' || message.role === 'agent') {
    const initial = Array.from(agentName.trim())[0]?.toUpperCase() ?? 'A';
    const sessionKey = message.sessionKey ?? message.agentId ?? agent?.id ?? null;
    const statusInfo = messageStatusTone(message);
    return (
      <div className={`wb-agent-card ${colorCls}${streaming ? ' streaming' : ''}`}>
        <div className="wb-msg-head">
          <div className="wb-agent-avatar" aria-hidden="true">
            {initial}
          </div>
          <div className="wb-msg-speaker">
            <span className="wb-agent-card-name">@{agentName}</span>
            {role && <span className="wb-role-chip">{role}</span>}
          </div>
          <StatusPill info={statusInfo} />
          <span className="wb-agent-to">→ {message.targetName ?? '主助手'}</span>
          <span className="wb-msg-time">{formatClock(message.createdAt)}</span>
        </div>

        {message.content ? (
          <div className="wb-msg-text">
            <MarkdownMessage content={message.content} streaming={streaming} />
            {streaming && <span className="wb-cursor wb-cursor-after" aria-hidden="true" />}
          </div>
        ) : streaming ? (
          <div className="wb-typing-row">
            <TypingDots />
            <span className="wb-typing-label">{agentName} 正在调用引擎生成回复…</span>
          </div>
        ) : (
          <div className="wb-msg-empty-text">（该子智能体暂无文本回复）</div>
        )}

        <div className="wb-msg-foot">
          {sessionKey && (
            <span className="wb-session-key" title={`agentKey: ${sessionKey}`}>
              sessionKey <code>{shortId(sessionKey, 14)}</code>
            </span>
          )}
          {sessionKey && (
            <button
              type="button"
              className="wb-ghost-btn"
              onClick={() =>
                onOpenSession(
                  sessionKey,
                  `@${agentName}${role ? ` · ${role}` : ''} 底层 Session`,
                )
              }
              title="查看该子智能体底层引擎原始 Session 与 JSONL 记录"
            >
              <SessionIcon size={13} /> 查看底层 Session
            </button>
          )}
        </div>
      </div>
    );
  }

  // 兜底：主助手其他消息
  if (message.role === 'assistant') {
    return (
      <div className="wb-summary-card">
        <div className="wb-msg-head">
          <div className="wb-msg-avatar wb-avatar-assistant" aria-hidden="true">
            {Array.from((message.speakerName || assistant?.name || 'A').trim())[0]?.toUpperCase() ?? 'A'}
          </div>
          <div className="wb-msg-speaker">
            <span className="wb-msg-name">{message.speakerName || assistant?.name || '主助手'}</span>
          </div>
          <StatusPill info={messageStatusTone(message)} />
          <span className="wb-msg-time">{formatClock(message.createdAt)}</span>
        </div>
        <div className="wb-summary-text">
          <MarkdownMessage content={message.content || '（无内容）'} streaming={streaming} />
          {streaming && <span className="wb-cursor wb-cursor-after" aria-hidden="true" />}
        </div>
      </div>
    );
  }

  return null;
}

export default function CollabView({
  taskId,
  assistant,
  collab,
  sseStatus,
  onBack,
  onSend,
  onChangeEngine,
  onOpenSession,
  onRetry,
}: CollabViewProps) {
  const [input, setInput] = useState('');
  const [composerError, setComposerError] = useState<string | null>(null);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [enginePending, setEnginePending] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const composingRef = useRef(false);
  const taRef = useAutoResize(input);

  const view = collab.view && collab.view.task.id === taskId ? collab.view : null;
  const task = view?.task ?? null;
  const agents = view?.agents ?? [];
  const messages = view?.messages ?? [];

  const { scrollRef, onScroll, showJump, jumpToBottom } = useStickyScroll([messages]);

  const engine: EngineId = assistant?.engine ?? agents[0]?.engine ?? 'claude-code';
  const loading = collab.loading && !view;
  const fatalError = collab.error && !view ? collab.error : null;

  const taskInfo: StatusInfo | null = task
    ? {
        label: taskStatusLabel(task.status),
        tone: taskStatusTone(task.status),
        active: taskStatusActive(task.status),
      }
    : null;

  const mentionAgent = (name: string) => {
    const token = `@${name}`;
    const trimmed = input.trim();
    let next: string;
    if (!trimmed) {
      next = `${token} `;
    } else if (trimmed.startsWith('@')) {
      const rest = trimmed.replace(/^@\S+\s*/, '');
      next = rest ? `${token} ${rest}` : `${token} `;
    } else {
      next = `${token} ${trimmed}`;
    }
    setInput(next);
    window.setTimeout(() => {
      const el = taRef.current;
      if (!el) return;
      el.focus();
      try {
        el.setSelectionRange(next.length, next.length);
      } catch {
        /* ignore */
      }
    }, 0);
  };

  const handleSend = () => {
    const text = input.trim();
    if (!text) return;
    setInput('');
    setComposerError(null);
    setPendingCount((c) => c + 1);
    void onSend(text).then((res) => {
      setPendingCount((c) => Math.max(0, c - 1));
      if (!res.ok) {
        setComposerError(res.error ?? '发送失败，请重试');
        setInput((prev) => (prev.trim() ? prev : text));
      }
    });
  };

  const handleEngineChange = async (next: EngineId) => {
    if (!assistant || enginePending || next === assistant.engine) return;
    setEnginePending(true);
    setEngineError(null);
    const res = await onChangeEngine(next);
    if (!res.ok) setEngineError(res.error ?? '引擎切换失败，已回滚');
    setEnginePending(false);
  };

  const firstAgentName = agents[0]?.name ?? 'a';
  const placeholder = `@${firstAgentName} 输入直连子智能体的指令，例如：@${firstAgentName} 请补充说明你的分析结论…`;

  return (
    <>
      <header className="wb-view-head wb-collab-head">
        <div className="wb-collab-top">
          <button type="button" className="wb-btn wb-btn-sm wb-back-btn" onClick={onBack} title="返回 A 窗口">
            <ArrowLeftIcon size={15} /> 返回 A
          </button>
          <div className="wb-head-main">
            <div className="wb-head-title-row">
              <h2 className="wb-head-title wb-collab-title" title={task?.title ?? '协作详情'}>
                {task?.title ?? '协作详情'}
              </h2>
              {taskInfo && <StatusPill info={taskInfo} />}
              {task && (
                <span className="wb-mono-chip" title={`taskId: ${task.id}`}>
                  task {shortId(task.id)}
                </span>
              )}
            </div>
            <div className="wb-head-sub">
              <FolderIcon size={12} />
              <span>B 窗口 · 子智能体协作过程</span>
              {agents.length > 0 && <span>· {agents.length} 个子智能体</span>}
            </div>
          </div>
          <div className="wb-head-actions">
            <span className={`wb-conn wb-conn-${sseStatus}`} title="SSE 实时连接状态">
              <i className="wb-conn-dot" aria-hidden="true" />
              {connText(sseStatus)}
            </span>
          </div>
        </div>

        {agents.length > 0 && (
          <div className="wb-roster" role="list" aria-label="子智能体列表">
            {agents.map((agent, i) => (
              <div key={agent.id} className={`wb-roster-chip ${agentColorClass(i)}`} role="listitem">
                <button
                  type="button"
                  className="wb-roster-main"
                  onClick={() => mentionAgent(agent.name)}
                  title={`点击在输入框填入 @${agent.name} 指令 · 角色：${agent.role || '子智能体'}`}
                >
                  <i
                    className={`wb-status-dot wb-status-${agent.status.toLowerCase()}`}
                    title={`状态：${agentStatusLabel(agent.status)}`}
                    aria-hidden="true"
                  />
                  <span className="wb-roster-name">@{agent.name}</span>
                  <span className="wb-roster-role">{agent.role || '子智能体'}</span>
                  <span className={`wb-roster-state tone-${agentStatusTone(agent.status)}`}>
                    {agentStatusLabel(agent.status)}
                  </span>
                </button>
                <button
                  type="button"
                  className="wb-roster-session"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenSession(
                      agent.id,
                      `@${agent.name}${agent.role ? ` · ${agent.role}` : ''} 底层 Session`,
                    );
                  }}
                  title={`查看 @${agent.name} 底层 Session`}
                  aria-label={`查看 @${agent.name} 底层 Session`}
                >
                  <SessionIcon size={13} />
                </button>
              </div>
            ))}
          </div>
        )}
      </header>

      <div className="wb-scroll-wrap">
        <div className="wb-scroll" ref={scrollRef} onScroll={onScroll}>
          <div className="wb-center">
            {collab.error && view && (
              <div className="wb-inline-error" role="alert">
                <span>刷新协作详情失败：{collab.error}</span>
                <button type="button" className="wb-btn wb-btn-sm" onClick={onRetry}>
                  重试
                </button>
              </div>
            )}
            {loading ? (
              <div className="wb-loading-center">
                <span className="wb-spinner" /> 正在加载协作详情…
              </div>
            ) : fatalError ? (
              <div className="wb-error-card">
                <div className="wb-error-title">无法加载协作详情</div>
                <div className="wb-error-msg">{fatalError}</div>
                <div className="wb-error-actions">
                  <button type="button" className="wb-btn wb-btn-sm" onClick={onRetry}>
                    <RefreshIcon size={13} /> 重试
                  </button>
                  <button type="button" className="wb-btn wb-btn-sm" onClick={onBack}>
                    <ArrowLeftIcon size={13} /> 返回 A
                  </button>
                </div>
              </div>
            ) : view ? (
              messages.length === 0 ? (
                <div className="wb-hero wb-hero-compact">
                  <div className="wb-hero-icon">
                    <TypingDots />
                  </div>
                  <h3>协作即将开始…</h3>
                  <p>主助手正在拆分任务并分配子智能体，调用（agent_call）与回复（agent_reply）会实时流式出现在这里。</p>
                  {agents.length > 0 && (
                    <div className="wb-suggest-list">
                      {agents.map((agent) => (
                        <button
                          key={agent.id}
                          type="button"
                          className="wb-suggest-btn"
                          onClick={() =>
                            onOpenSession(
                              agent.id,
                              `@${agent.name}${agent.role ? ` · ${agent.role}` : ''} 底层 Session`,
                            )
                          }
                        >
                          <SessionIcon size={13} /> 查看 @{agent.name} Session
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="wb-messages wb-collab-messages">
                  {messages.map((message) => (
                    <CollabMessage
                      key={message.id}
                      message={message}
                      agents={agents}
                      assistant={assistant}
                      onOpenSession={onOpenSession}
                    />
                  ))}
                </div>
              )
            ) : null}
          </div>
        </div>
        {showJump && (
          <button type="button" className="wb-jump-btn" onClick={jumpToBottom}>
            ↓ 回到底部
          </button>
        )}
      </div>

      <div className="wb-composer-area">
        <div className="wb-center">
          {composerError && (
            <div className="wb-inline-error" role="alert">
              <span>⚠ {composerError}</span>
              <button type="button" className="wb-inline-close" onClick={() => setComposerError(null)}>
                ×
              </button>
            </div>
          )}
          <div className="wb-composer">
            <textarea
              ref={taRef}
              className="wb-composer-input"
              value={input}
              rows={2}
              placeholder={placeholder}
              onChange={(e) => setInput(e.target.value)}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={() => {
                composingRef.current = false;
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  if (composingRef.current || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  handleSend();
                }
              }}
              aria-label="子智能体直连指令输入框"
            />
            <div className="wb-composer-side">
              <button
                type="button"
                className="wb-send-btn"
                disabled={!input.trim()}
                onClick={handleSend}
                title="发送直连指令（Enter）"
              >
                <SendIcon size={15} />
                <span>发送</span>
              </button>
            </div>
          </div>
          <div className="wb-composer-bar">
            <div className="wb-engine-row">
              <span className="wb-engine-label">执行引擎</span>
              <EngineSelector
                value={engine}
                onChange={(id) => void handleEngineChange(id)}
                disabled={enginePending || !assistant}
                pending={enginePending}
              />
            </div>
            <div className="wb-composer-hint">
              {engineError ? (
                <span className="wb-error-text">⚠ {engineError}</span>
              ) : pendingCount > 0 ? (
                <span className="wb-pending-text">
                  <span className="wb-spinner wb-spinner-sm" /> 已提交 {pendingCount} 条指令，可继续发送
                </span>
              ) : (
                <span>
                  以 <code>@智能体名</code> 开头 · 点击顶部子智能体自动填入 @
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
