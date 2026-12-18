import { useRef, useState } from 'react';
import type {
  Agent,
  Assistant,
  Conversation,
  EngineId,
  Message,
  Task,
} from '../../types/index.ts';
import { ENGINE_META } from '../../types/index.ts';
import { EngineBadge, EngineIcon } from './EngineSelector';
import EngineSelector from './EngineSelector';
import MarkdownMessage from './MarkdownMessage';
import type { SseStatus } from './useEventStream';
import {
  BotIcon,
  ChevronRightIcon,
  EditIcon,
  FolderIcon,
  PlusIcon,
  RefreshIcon,
  SendIcon,
  SessionIcon,
} from './icons';
import { useAutoResize, useStickyScroll } from './hooks';
import { StatusPill, TypingDots } from './Pills';
import {
  SUGGESTIONS,
  agentColorClass,
  formatClock,
  summaryStatusInfo,
} from './util';

export interface ChatViewProps {
  assistant: Assistant | null;
  assistantsLoading: boolean;
  assistantsError: string | null;
  chat: {
    loading: boolean;
    error: string | null;
    conversation: Conversation | null;
    messages: Message[];
    tasks: Task[];
  };
  agentsByTask: Record<string, Agent[]>;
  sseStatus: SseStatus;
  onSend: (content: string, engine: EngineId) => Promise<{ ok: boolean; error?: string }>;
  onChangeEngine: (next: EngineId) => Promise<{ ok: boolean; error?: string }>;
  onOpenCollab: (taskId: string) => void;
  onOpenSession: (agentKey: string, title: string) => void;
  onEdit: (assistant: Assistant) => void;
  onNew: () => void;
  onRetry: () => void;
  onRetryAssistants: () => void;
}

function connText(status: SseStatus): string {
  if (status === 'connected') return 'SSE 已连接';
  if (status === 'connecting') return 'SSE 连接中…';
  return 'SSE 重连中…';
}

interface SummaryCardProps {
  message: Message;
  assistant: Assistant;
  task: Task | undefined;
  agentsByTask: Record<string, Agent[]>;
  onOpenCollab: (taskId: string) => void;
  onOpenSession: (agentKey: string, title: string) => void;
}

function SummaryCard({ message, assistant, task, agentsByTask, onOpenCollab, onOpenSession }: SummaryCardProps) {
  const info = summaryStatusInfo(message, task);
  const taskId = message.taskId ?? task?.id ?? null;
  const collab = Boolean(message.hasCollaboration || task?.hasCollaboration);
  const canOpenCollab = collab && Boolean(taskId);
  const metaPhase = typeof message.meta?.phase === 'string' ? message.meta.phase : undefined;
  const planSummary = typeof message.meta?.planSummary === 'string' ? message.meta.planSummary : '';
  const metaNames = Array.isArray(message.meta?.agentNames)
    ? message.meta.agentNames.filter((x): x is string => typeof x === 'string')
    : [];
  const rosterAgents = taskId ? agentsByTask[taskId] ?? [] : [];
  const agentNames = rosterAgents.length > 0 ? rosterAgents.map((a) => a.name) : metaNames;
  const streaming = message.status === 'streaming';
  const waitingAgents = metaPhase === 'waiting_agents' && streaming && !message.content;
  const initial = Array.from(assistant.name.trim())[0]?.toUpperCase() ?? 'A';
  const sessionKey = message.sessionKey ?? `assistant:${assistant.id}`;

  const openCollab = () => {
    if (canOpenCollab && taskId) onOpenCollab(taskId);
  };

  return (
    <div
      className={[
        'wb-summary-card',
        canOpenCollab ? 'wb-has-collab' : '',
        streaming ? 'wb-is-streaming' : '',
        info.tone === 'rose' ? 'wb-status-error' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={openCollab}
      onKeyDown={(e) => {
        if (!canOpenCollab) return;
        if (e.key === 'Enter' || e.key === ' ') {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          openCollab();
        }
      }}
      role={canOpenCollab ? 'button' : undefined}
      tabIndex={canOpenCollab ? 0 : undefined}
      aria-label={canOpenCollab ? `查看任务协作详情` : undefined}
    >
      <div className="wb-msg-head">
        <div className="wb-msg-avatar wb-avatar-assistant" aria-hidden="true">
          {initial}
        </div>
        <div className="wb-msg-speaker">
          <span className="wb-msg-name">{assistant.name}</span>
          <span className="wb-msg-role">主助手</span>
        </div>
        <StatusPill info={info} />
        <span className="wb-msg-time">{formatClock(message.createdAt)}</span>
      </div>

      {message.content ? (
        <div className="wb-summary-text">
          <MarkdownMessage content={message.content} streaming={streaming} />
          {streaming && <span className="wb-cursor wb-cursor-after" aria-hidden="true" />}
        </div>
      ) : streaming ? (
        waitingAgents ? (
          <div className="wb-waiting-block">
            <div className="wb-typing-row">
              <TypingDots />
              <span className="wb-typing-label">已拆分任务，正在等待子智能体并行执行…</span>
            </div>
            {planSummary && <div className="wb-plan-quote">{planSummary}</div>}
          </div>
        ) : (
          <div className="wb-typing-row">
            <TypingDots />
            <span className="wb-typing-label">
              {info.label === '排队中'
                ? '任务已进入优先队列，等待主助手处理…'
                : `主助手正在${info.label}…`}
            </span>
          </div>
        )
      ) : (
        <div className="wb-msg-empty-text">（主助手暂无文本输出）</div>
      )}

      {canOpenCollab && (
        <>
          <div className="wb-collab-bar">
            <div className="wb-collab-agents">
              {rosterAgents.length > 0
                ? rosterAgents.map((agent, i) => (
                    <span
                      key={agent.id}
                      className={`wb-agent-chip ${agentColorClass(i)}`}
                      title={`${agent.role || '子智能体'} · ${agent.status}`}
                    >
                      <i className={`wb-status-dot wb-status-${agent.status.toLowerCase()}`} aria-hidden="true" />
                      <span className="wb-agent-chip-name">@{agent.name}</span>
                      <span className="wb-agent-chip-role">{agent.role || '子智能体'}</span>
                    </span>
                  ))
                : agentNames.map((name, i) => (
                    <span key={`${name}-${i}`} className={`wb-agent-chip ${agentColorClass(i)}`}>
                      <span className="wb-agent-chip-name">@{name}</span>
                    </span>
                  ))}
            </div>
            <span className="wb-collab-cta">
              查看协作详情 <ChevronRightIcon size={14} />
            </span>
          </div>
          {planSummary && message.content && <div className="wb-plan-summary">拆分计划：{planSummary}</div>}
        </>
      )}

      <div className="wb-msg-foot">
        {canOpenCollab && <span className="wb-foot-click-hint">点击卡片进入 B 窗口查看协作过程</span>}
        <button
          type="button"
          className="wb-ghost-btn"
          data-wb-stop="1"
          onClick={(e) => {
            e.stopPropagation();
            onOpenSession(sessionKey, `${assistant.name} · 主助手 Session`);
          }}
          title="查看主助手底层引擎原始 Session"
        >
          <SessionIcon size={13} /> 底层 Session
        </button>
      </div>
    </div>
  );
}

export default function ChatView({
  assistant,
  assistantsLoading,
  assistantsError,
  chat,
  agentsByTask,
  sseStatus,
  onSend,
  onChangeEngine,
  onOpenCollab,
  onOpenSession,
  onEdit,
  onNew,
  onRetry,
  onRetryAssistants,
}: ChatViewProps) {
  const [input, setInput] = useState('');
  const [composerError, setComposerError] = useState<string | null>(null);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [enginePending, setEnginePending] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const composingRef = useRef(false);
  const taRef = useAutoResize(input);

  const { scrollRef, onScroll, showJump, jumpToBottom } = useStickyScroll([chat.messages]);

  if (!assistant) {
    return (
      <div className="wb-main-body">
        {assistantsLoading ? (
          <div className="wb-loading-center">
            <span className="wb-spinner" /> 正在加载助手列表…
          </div>
        ) : assistantsError ? (
          <div className="wb-error-center">
            <div className="wb-error-card">
              <div className="wb-error-title">无法连接后端服务</div>
              <div className="wb-error-msg">{assistantsError}</div>
              <button type="button" className="wb-btn wb-btn-primary wb-btn-sm" onClick={onRetryAssistants}>
                <RefreshIcon size={14} /> 重新加载
              </button>
            </div>
          </div>
        ) : (
          <div className="wb-hero">
            <div className="wb-hero-icon">
              <BotIcon size={30} />
            </div>
            <h3>创建你的第一个多智能体助手</h3>
            <p>
              绑定本地文件夹、选择执行引擎（Claude Code / Pi）并配置 Harness，即可在 A
              窗口提交任务，在 B 窗口观察子智能体并行协作。
            </p>
            <div className="wb-guide-grid">
              <div className="wb-guide-card">
                <span className="wb-guide-num">1</span>
                <div>
                  <div className="wb-guide-title">创建助手</div>
                  <div className="wb-guide-desc">填写名称、绑定本地工作目录并选择引擎与 Harness。</div>
                </div>
              </div>
              <div className="wb-guide-card">
                <span className="wb-guide-num">2</span>
                <div>
                  <div className="wb-guide-title">A 窗口下发任务</div>
                  <div className="wb-guide-desc">异步非阻塞输入，可连续发送多个任务，实时查看流式回答。</div>
                </div>
              </div>
              <div className="wb-guide-card">
                <span className="wb-guide-num">3</span>
                <div>
                  <div className="wb-guide-title">B 窗口协作追踪</div>
                  <div className="wb-guide-desc">拆分子智能体并行执行，@ 直连追问，查看真实 Session。</div>
                </div>
              </div>
            </div>
            <button type="button" className="wb-btn wb-btn-primary wb-btn-lg" onClick={onNew}>
              <PlusIcon size={16} /> 新建助手并绑定文件夹
            </button>
          </div>
        )}
      </div>
    );
  }

  const meta = ENGINE_META[assistant.engine] ?? { name: assistant.engine, vendor: '' };
  const initial = Array.from(assistant.name.trim())[0]?.toUpperCase() ?? 'A';

  const focusInput = () => {
    const el = taRef.current;
    if (!el) return;
    el.focus();
    const len = el.value.length;
    try {
      el.setSelectionRange(len, len);
    } catch {
      /* ignore */
    }
  };

  const handleSend = () => {
    const text = input.trim();
    if (!text) return;
    setInput('');
    setComposerError(null);
    setPendingCount((c) => c + 1);
    void onSend(text, assistant.engine).then((res) => {
      setPendingCount((c) => Math.max(0, c - 1));
      if (!res.ok) {
        setComposerError(res.error ?? '发送失败，请重试');
        setInput((prev) => (prev.trim() ? prev : text));
      }
    });
  };

  const handleEngineChange = async (next: EngineId) => {
    if (enginePending || next === assistant.engine) return;
    setEnginePending(true);
    setEngineError(null);
    const res = await onChangeEngine(next);
    if (!res.ok) setEngineError(res.error ?? '引擎切换失败，已回滚');
    setEnginePending(false);
  };

  const applySuggestion = (text: string) => {
    setInput(text);
    window.setTimeout(focusInput, 0);
  };

  const emptyChat = chat.messages.length === 0;

  return (
    <>
      <header className="wb-view-head wb-chat-head">
        <div className="wb-head-avatar" aria-hidden="true">
          {initial}
        </div>
        <div className="wb-head-main">
          <div className="wb-head-title-row">
            <h2 className="wb-head-title">{assistant.name}</h2>
            <EngineBadge id={assistant.engine} />
            {assistant.description && <span className="wb-head-desc">{assistant.description}</span>}
          </div>
          <div className="wb-head-sub">
            <span className="wb-folder-pill" title={`绑定文件夹：${assistant.folderPath}`}>
              <FolderIcon size={12} />
              <span>{assistant.folderPath}</span>
            </span>
            <span className="wb-head-meta-dot">·</span>
            <span className="wb-head-engine-text">
              {meta.name} · {meta.vendor}
            </span>
          </div>
        </div>
        <div className="wb-head-actions">
          <span className={`wb-conn wb-conn-${sseStatus}`} title="SSE 实时连接状态">
            <i className="wb-conn-dot" aria-hidden="true" />
            {connText(sseStatus)}
          </span>
          <button
            type="button"
            className="wb-btn wb-btn-sm"
            onClick={() => onOpenSession(`assistant:${assistant.id}`, `${assistant.name} · 主助手 Session`)}
            title="查看主助手底层引擎原始 Session"
          >
            <SessionIcon size={14} /> 主助手 Session
          </button>
          <button type="button" className="wb-icon-btn" title="编辑助手" onClick={() => onEdit(assistant)}>
            <EditIcon size={15} />
          </button>
        </div>
      </header>

      <div className="wb-scroll-wrap">
        <div className="wb-scroll" ref={scrollRef} onScroll={onScroll}>
          <div className="wb-center">
            {chat.loading && emptyChat ? (
              <div className="wb-loading-center">
                <span className="wb-spinner" /> 正在加载对话…
              </div>
            ) : chat.error && emptyChat ? (
              <div className="wb-error-card">
                <div>加载对话失败：{chat.error}</div>
                <button type="button" className="wb-btn wb-btn-sm" onClick={onRetry}>
                  <RefreshIcon size={13} /> 重试
                </button>
              </div>
            ) : emptyChat ? (
              <div className="wb-hero">
                <div className="wb-hero-icon">
                  <BotIcon size={28} />
                </div>
                <h3>开始与 {assistant.name} 对话</h3>
                <p>
                  在下方输入任务即可异步提交；需要拆解时，主助手会调度多个子智能体并行执行，并在 A
                  窗口汇总最终结果。
                </p>
                <div className="wb-hero-facts">
                  <span className="wb-hero-fact" title={assistant.folderPath}>
                    <FolderIcon size={13} />
                    <span>{assistant.folderPath}</span>
                  </span>
                  <span className="wb-hero-fact">
                    <EngineIcon id={assistant.engine} size={14} />
                    <span>{meta.name}</span>
                  </span>
                </div>
                <div className="wb-suggest-list">
                  {SUGGESTIONS.map((s) => (
                    <button key={s} type="button" className="wb-suggest-btn" onClick={() => applySuggestion(s)}>
                      {s}
                    </button>
                  ))}
                </div>
                <div className="wb-hero-tip">点击示例可填入输入框，按 Enter 发送</div>
              </div>
            ) : (
              <div className="wb-messages">
                {chat.messages.map((message) => {
                  if (message.role === 'user') {
                    return (
                      <div key={message.id} className="wb-user-row">
                        <div className="wb-user-bubble">
                          <div className="wb-user-bubble-text">{message.content}</div>
                          <div className="wb-user-bubble-meta">{formatClock(message.createdAt)}</div>
                        </div>
                      </div>
                    );
                  }
                  const task = message.taskId ? chat.tasks.find((t) => t.id === message.taskId) : undefined;
                  return (
                    <SummaryCard
                      key={message.id}
                      message={message}
                      assistant={assistant}
                      task={task}
                      agentsByTask={agentsByTask}
                      onOpenCollab={onOpenCollab}
                      onOpenSession={onOpenSession}
                    />
                  );
                })}
              </div>
            )}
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
              placeholder={`给 ${assistant.name} 发送任务…（Enter 发送，Shift+Enter 换行；发送中不锁定，可连续提交）`}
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
              aria-label="任务输入框"
            />
            <div className="wb-composer-side">
              <button
                type="button"
                className="wb-send-btn"
                disabled={!input.trim()}
                onClick={handleSend}
                title="发送任务（Enter）"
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
                value={assistant.engine}
                onChange={(id) => void handleEngineChange(id)}
                disabled={enginePending}
                pending={enginePending}
              />
            </div>
            <div className="wb-composer-hint">
              {engineError ? (
                <span className="wb-error-text">⚠ {engineError}</span>
              ) : pendingCount > 0 ? (
                <span className="wb-pending-text">
                  <span className="wb-spinner wb-spinner-sm" /> 已提交 {pendingCount} 个任务，可继续发送
                </span>
              ) : (
                <span>异步非阻塞 · 可连续提交多个任务</span>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
