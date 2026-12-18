import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Agent,
  Assistant,
  CollabView as CollabViewData,
  Conversation,
  EngineId,
  Event as BusEvent,
  Message,
  SseEvent,
  SourcePlugin,
  Task,
} from '../../types/index.ts';
import { api, errorMessage } from './api';
import { useEventStream } from './useEventStream';
import Sidebar from './Sidebar';
import ChatView from './ChatView';
import CollabView from './CollabView';
import AssistantFormModal from './AssistantFormModal';
import SessionModal from './SessionModal';
import BusDrawer from './BusDrawer';
import { BusIcon, CheckIcon, CloseIcon, MenuIcon } from './icons';
import {
  mergeAgents,
  mergeMessages,
  upsertAgents,
  upsertAgentsByTask,
  upsertEvents,
  upsertMessages,
  upsertTasks,
  type ToastTone,
} from './util';
import '../workbench.css';

export interface WorkbenchProps {
  onOpenDemo: () => void;
}

type ViewMode = { kind: 'chat' } | { kind: 'collab'; taskId: string };

type ModalState =
  | null
  | { kind: 'create' }
  | { kind: 'edit'; assistant: Assistant }
  | { kind: 'session'; agentKey: string; title?: string };

interface ChatState {
  assistantId: string | null;
  loading: boolean;
  error: string | null;
  conversation: Conversation | null;
  messages: Message[];
  tasks: Task[];
}

interface CollabState {
  taskId: string | null;
  loading: boolean;
  error: string | null;
  view: CollabViewData | null;
}

interface Toast {
  id: number;
  text: string;
  tone: ToastTone;
}

interface BusLoading {
  queue: boolean;
  events: boolean;
  plugins: boolean;
}

interface BusErrors {
  queue: string | null;
  events: string | null;
  plugins: string | null;
}

const EMPTY_CHAT: ChatState = {
  assistantId: null,
  loading: false,
  error: null,
  conversation: null,
  messages: [],
  tasks: [],
};

const EMPTY_COLLAB: CollabState = { taskId: null, loading: false, error: null, view: null };

function connLabel(connected: boolean, connecting: boolean): string {
  if (connected) return 'SSE 已连接';
  if (connecting) return 'SSE 连接中…';
  return 'SSE 重连中…';
}

export default function Workbench({ onOpenDemo }: WorkbenchProps) {
  /* ------------------------------ 基础状态 ------------------------------ */
  const [assistants, setAssistants] = useState<Assistant[]>([]);
  const [assistantsLoading, setAssistantsLoading] = useState(true);
  const [assistantsError, setAssistantsError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);

  const [chat, setChat] = useState<ChatState>(EMPTY_CHAT);
  const [reloadTick, setReloadTick] = useState(0);

  const [mode, setMode] = useState<ViewMode>({ kind: 'chat' });
  const [navDirection, setNavDirection] = useState<'swap' | 'forward' | 'back'>('swap');
  const [collab, setCollab] = useState<CollabState>(EMPTY_COLLAB);
  const activeTaskIdRef = useRef<string | null>(null);

  const [agentsByTask, setAgentsByTask] = useState<Record<string, Agent[]>>({});

  /* ------------------------------ 事件总线 / 插件 ------------------------------ */
  const [queue, setQueue] = useState<BusEvent[]>([]);
  const [events, setEvents] = useState<BusEvent[]>([]);
  const [plugins, setPlugins] = useState<SourcePlugin[]>([]);
  const [busLoading, setBusLoading] = useState<BusLoading>({ queue: false, events: false, plugins: false });
  const [busErrors, setBusErrors] = useState<BusErrors>({ queue: null, events: null, plugins: null });
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerClosing, setDrawerClosing] = useState(false);
  const drawerTimerRef = useRef<number | null>(null);

  /* ------------------------------ UI 状态 ------------------------------ */
  const [sidebarOpen, setSidebarOpen] = useState(() => (typeof window === 'undefined' ? true : window.innerWidth > 960));
  const [modal, setModal] = useState<ModalState>(null);
  const [modalClosing, setModalClosing] = useState(false);
  const modalTimerRef = useRef<number | null>(null);
  const modalRef = useRef<ModalState>(null);
  modalRef.current = modal;
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastIdRef = useRef(0);

  const notify = useCallback((text: string, tone: ToastTone = 'info') => {
    const id = (toastIdRef.current += 1);
    setToasts((prev) => [...prev.slice(-3), { id, text, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  const openModal = useCallback((next: ModalState) => {
    if (modalTimerRef.current !== null) {
      window.clearTimeout(modalTimerRef.current);
      modalTimerRef.current = null;
    }
    setModalClosing(false);
    setModal(next);
  }, []);

  const closeModal = useCallback(() => {
    if (!modalRef.current || modalTimerRef.current !== null) return;
    setModalClosing(true);
    modalTimerRef.current = window.setTimeout(() => {
      modalTimerRef.current = null;
      setModalClosing(false);
      setModal(null);
    }, 180);
  }, []);

  const openDrawer = useCallback(() => {
    if (drawerTimerRef.current !== null) {
      window.clearTimeout(drawerTimerRef.current);
      drawerTimerRef.current = null;
    }
    setDrawerClosing(false);
    setDrawerOpen(true);
  }, []);

  const closeDrawer = useCallback(() => {
    if (drawerTimerRef.current !== null) return;
    setDrawerClosing(true);
    drawerTimerRef.current = window.setTimeout(() => {
      drawerTimerRef.current = null;
      setDrawerClosing(false);
      setDrawerOpen(false);
    }, 200);
  }, []);

  /* ------------------------------ 加载函数 ------------------------------ */
  const loadAssistants = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setAssistantsLoading(true);
    setAssistantsError(null);
    try {
      const list = await api.listAssistants();
      setAssistants(list);
      const cur = selectedIdRef.current;
      if (!cur || !list.some((a) => a.id === cur)) {
        const first = list[0]?.id ?? null;
        selectedIdRef.current = first;
        setSelectedId(first);
      }
    } catch (err) {
      setAssistantsError(errorMessage(err));
    } finally {
      setAssistantsLoading(false);
    }
  }, []);

  const refreshQueue = useCallback(async () => {
    setBusLoading((prev) => ({ ...prev, queue: true }));
    try {
      const data = await api.getQueue();
      setQueue(data);
      setBusErrors((prev) => ({ ...prev, queue: null }));
    } catch (err) {
      setBusErrors((prev) => ({ ...prev, queue: errorMessage(err) }));
    } finally {
      setBusLoading((prev) => ({ ...prev, queue: false }));
    }
  }, []);

  const refreshEvents = useCallback(async () => {
    setBusLoading((prev) => ({ ...prev, events: true }));
    try {
      const data = await api.listEvents(100);
      setEvents([...data].sort((a, b) => b.seq - a.seq));
      setBusErrors((prev) => ({ ...prev, events: null }));
    } catch (err) {
      setBusErrors((prev) => ({ ...prev, events: errorMessage(err) }));
    } finally {
      setBusLoading((prev) => ({ ...prev, events: false }));
    }
  }, []);

  const refreshPlugins = useCallback(async () => {
    setBusLoading((prev) => ({ ...prev, plugins: true }));
    try {
      const data = await api.listPlugins();
      setPlugins(data);
      setBusErrors((prev) => ({ ...prev, plugins: null }));
    } catch (err) {
      setBusErrors((prev) => ({ ...prev, plugins: errorMessage(err) }));
    } finally {
      setBusLoading((prev) => ({ ...prev, plugins: false }));
    }
  }, []);

  const refreshAllBus = useCallback(() => {
    void refreshQueue();
    void refreshEvents();
    void refreshPlugins();
  }, [refreshQueue, refreshEvents, refreshPlugins]);

  const loadCollab = useCallback(async (taskId: string) => {
    activeTaskIdRef.current = taskId;
    setCollab((prev) => ({
      taskId,
      loading: true,
      error: prev.taskId === taskId ? prev.error : null,
      view: prev.taskId === taskId ? prev.view : null,
    }));
    try {
      const view = await api.getCollab(taskId);
      setCollab((prev) => {
        if (prev.taskId !== taskId) return prev;
        const prevView = prev.view;
        const merged: CollabViewData = prevView
          ? {
              task: view.task.updatedAt >= prevView.task.updatedAt ? view.task : prevView.task,
              conversation: view.conversation,
              agents: mergeAgents(view.agents, prevView.agents),
              messages: mergeMessages(view.messages, prevView.messages),
            }
          : view;
        return { taskId, loading: false, error: null, view: merged };
      });
      setAgentsByTask((prev) => upsertAgentsByTask(prev, view.agents));
    } catch (err) {
      setCollab((prev) =>
        prev.taskId === taskId ? { ...prev, loading: false, error: errorMessage(err) } : prev,
      );
    }
  }, []);

  const backToChat = useCallback(() => {
    activeTaskIdRef.current = null;
    setNavDirection('back');
    setMode({ kind: 'chat' });
    setCollab(EMPTY_COLLAB);
    setReloadTick((t) => t + 1);
  }, []);

  const openCollab = useCallback(
    (taskId: string) => {
      setNavDirection('forward');
      setMode({ kind: 'collab', taskId });
      setCollab(EMPTY_COLLAB);
      void loadCollab(taskId);
    },
    [loadCollab],
  );

  const selectAssistant = useCallback((id: string) => {
    selectedIdRef.current = id;
    setSelectedId(id);
    setNavDirection('swap');
    setMode({ kind: 'chat' });
    activeTaskIdRef.current = null;
    setCollab(EMPTY_COLLAB);
    if (typeof window !== 'undefined' && window.innerWidth <= 960) setSidebarOpen(false);
  }, []);

  /* ------------------------------ 操作 ------------------------------ */
  const changeEngine = useCallback(
    async (
      assistantId: string,
      next: EngineId,
      prevEngine: EngineId,
    ): Promise<{ ok: boolean; error?: string }> => {
      setAssistants((prev) => prev.map((a) => (a.id === assistantId ? { ...a, engine: next } : a)));
      try {
        const updated = await api.updateAssistant(assistantId, { engine: next });
        setAssistants((prev) => prev.map((a) => (a.id === assistantId ? updated : a)));
        return { ok: true };
      } catch (err) {
        setAssistants((prev) =>
          prev.map((a) => (a.id === assistantId && a.engine === next ? { ...a, engine: prevEngine } : a)),
        );
        return { ok: false, error: `切换引擎失败，已回滚：${errorMessage(err)}` };
      }
    },
    [],
  );

  const sendMain = useCallback(
    async (assistantId: string, content: string, engine: EngineId): Promise<{ ok: boolean; error?: string }> => {
      try {
        const res = await api.sendMainMessage(assistantId, { content, engine });
        setChat((prev) => {
          if (prev.assistantId !== assistantId) return prev;
          return {
            ...prev,
            messages: upsertMessages(prev.messages, [res.userMessage, res.assistantMessage]),
            tasks: upsertTasks(prev.tasks, [res.task]),
          };
        });
        setAssistants((prev) =>
          prev.some((a) => a.id === assistantId && a.engine !== engine)
            ? prev.map((a) => (a.id === assistantId ? { ...a, engine } : a))
            : prev,
        );
        return { ok: true };
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },
    [],
  );

  const sendCollab = useCallback(async (taskId: string, content: string): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await api.sendCollabMessage(taskId, { content });
      setCollab((prev) => {
        if (!prev.view || prev.view.task.id !== taskId) return prev;
        return {
          ...prev,
          view: {
            ...prev.view,
            messages: upsertMessages(prev.view.messages, [res.userMessage]),
            agents: upsertAgents(prev.view.agents, [res.agent]),
          },
        };
      });
      setAgentsByTask((prev) => upsertAgentsByTask(prev, [res.agent]));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  }, []);

  const handleEventAdded = useCallback((ev: BusEvent) => {
    setEvents((prev) => upsertEvents(prev, [ev]));
  }, []);

  const handlePluginUpdated = useCallback((p: SourcePlugin) => {
    setPlugins((prev) => {
      const exists = prev.some((x) => x.id === p.id);
      return exists ? prev.map((x) => (x.id === p.id ? p : x)) : [...prev, p];
    });
  }, []);

  const handlePluginRemoved = useCallback((id: string) => {
    setPlugins((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const handleSaved = useCallback(
    (updated: Assistant, created: boolean) => {
      setAssistants((prev) => {
        const exists = prev.some((a) => a.id === updated.id);
        return exists ? prev.map((a) => (a.id === updated.id ? updated : a)) : [...prev, updated];
      });
      if (created || selectedIdRef.current === null) {
        selectedIdRef.current = updated.id;
        setSelectedId(updated.id);
        setNavDirection('swap');
        setMode({ kind: 'chat' });
        activeTaskIdRef.current = null;
        setCollab(EMPTY_COLLAB);
      }
      closeModal();
      notify(created ? `助手「${updated.name}」已创建并选中` : `助手「${updated.name}」配置已保存`, 'success');
    },
    [notify, closeModal],
  );

  const handleDeleted = useCallback(
    (id: string) => {
      closeModal();
      const remaining = assistants.filter((a) => a.id !== id);
      setAssistants(remaining);
      if (selectedIdRef.current === id) {
        const next = remaining[0]?.id ?? null;
        selectedIdRef.current = next;
        setSelectedId(next);
        setNavDirection('swap');
        setMode({ kind: 'chat' });
        activeTaskIdRef.current = null;
        setCollab(EMPTY_COLLAB);
      }
      notify('助手已删除', 'info');
    },
    [assistants, notify, closeModal],
  );

  /* ------------------------------ SSE ------------------------------ */
  const handleSse = useCallback((evt: SseEvent) => {
    switch (evt.type) {
      case 'message': {
        const m = evt.data;
        if (m.conversationKind === 'main' && m.assistantId === selectedIdRef.current) {
          const isMainListMessage =
            (m.role === 'user' || m.role === 'assistant') && (m.kind === 'task' || m.kind === 'summary');
          if (isMainListMessage) {
            setChat((prev) =>
              prev.assistantId === m.assistantId
                ? { ...prev, messages: upsertMessages(prev.messages, [m]) }
                : prev,
            );
          }
        }
        if (m.conversationKind === 'collab' && m.taskId !== null && m.taskId === activeTaskIdRef.current) {
          setCollab((prev) => {
            if (!prev.view) return prev;
            if (m.taskId !== prev.view.task.id && m.conversationId !== prev.view.conversation.id) return prev;
            return { ...prev, view: { ...prev.view, messages: upsertMessages(prev.view.messages, [m]) } };
          });
        }
        break;
      }
      case 'agent': {
        const agent = evt.data;
        setAgentsByTask((prev) => upsertAgentsByTask(prev, [agent]));
        if (agent.taskId && agent.taskId === activeTaskIdRef.current) {
          setCollab((prev) => {
            if (!prev.view) return prev;
            return { ...prev, view: { ...prev.view, agents: upsertAgents(prev.view.agents, [agent]) } };
          });
        }
        break;
      }
      case 'task': {
        const task = evt.data;
        if (task.assistantId === selectedIdRef.current) {
          setChat((prev) =>
            prev.assistantId === task.assistantId ? { ...prev, tasks: upsertTasks(prev.tasks, [task]) } : prev,
          );
        }
        setCollab((prev) => {
          if (!prev.view || prev.view.task.id !== task.id) return prev;
          const merged = task.updatedAt >= prev.view.task.updatedAt ? task : prev.view.task;
          return { ...prev, view: { ...prev.view, task: merged } };
        });
        break;
      }
      case 'event': {
        setEvents((prev) => upsertEvents(prev, [evt.data]));
        break;
      }
      case 'queue': {
        setQueue(evt.data);
        break;
      }
      case 'session': {
        // 会话更新在打开 Session 弹窗时按需刷新
        break;
      }
      case 'hello': {
        break;
      }
    }
  }, []);

  const refreshCurrentView = useCallback(() => {
    setReloadTick((t) => t + 1);
    const taskId = activeTaskIdRef.current;
    if (taskId) void loadCollab(taskId);
    void loadAssistants({ silent: true });
    refreshAllBus();
  }, [loadAssistants, loadCollab, refreshAllBus]);

  const sseStatus = useEventStream(handleSse, refreshCurrentView);

  useEffect(() => {
    return () => {
      if (modalTimerRef.current !== null) window.clearTimeout(modalTimerRef.current);
      if (drawerTimerRef.current !== null) window.clearTimeout(drawerTimerRef.current);
    };
  }, []);

  /* ------------------------------ Effects ------------------------------ */
  useEffect(() => {
    void loadAssistants();
  }, [loadAssistants]);

  useEffect(() => {
    void refreshAllBus();
  }, [refreshAllBus]);

  useEffect(() => {
    if (drawerOpen) refreshAllBus();
  }, [drawerOpen, refreshAllBus]);

  useEffect(() => {
    if (!selectedId) {
      setChat(EMPTY_CHAT);
      return;
    }
    const aid = selectedId;
    let cancelled = false;
    setChat((prev) => {
      const same = prev.assistantId === aid;
      return {
        assistantId: aid,
        loading: true,
        error: null,
        conversation: same ? prev.conversation : null,
        messages: same ? prev.messages : [],
        tasks: same ? prev.tasks : [],
      };
    });
    const run = async () => {
      try {
        const view = await api.getConversation(aid);
        if (cancelled) return;
        setChat((prev) => {
          if (prev.assistantId !== aid) return prev;
          return {
            assistantId: aid,
            loading: false,
            error: null,
            conversation: view.conversation,
            messages: mergeMessages(view.messages, prev.messages),
            tasks: upsertTasks(view.tasks, prev.tasks),
          };
        });
      } catch (err) {
        if (cancelled) return;
        setChat((prev) =>
          prev.assistantId === aid ? { ...prev, loading: false, error: errorMessage(err) } : prev,
        );
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [selectedId, reloadTick]);

  /* ------------------------------ 派生数据 ------------------------------ */
  const selectedAssistant = useMemo(
    () => assistants.find((a) => a.id === selectedId) ?? null,
    [assistants, selectedId],
  );

  const activeCollabAssistant = useMemo(() => {
    if (collab.view) {
      return assistants.find((a) => a.id === collab.view?.task.assistantId) ?? null;
    }
    return selectedAssistant;
  }, [assistants, collab.view, selectedAssistant]);

  const agentsFlat = useMemo(() => Object.values(agentsByTask).flat(), [agentsByTask]);

  const chatForView: ChatState = useMemo(() => {
    if (selectedAssistant && chat.assistantId === selectedAssistant.id) return chat;
    return {
      ...EMPTY_CHAT,
      assistantId: selectedAssistant?.id ?? null,
      loading: Boolean(selectedAssistant),
    };
  }, [chat, selectedAssistant]);

  const sseConnText = connLabel(
    sseStatus === 'connected',
    sseStatus === 'connecting',
  );

  return (
    <div className="wb-app">
      <header className="wb-topbar">
        <button
          type="button"
          className="wb-icon-btn wb-side-toggle"
          onClick={() => setSidebarOpen((v) => !v)}
          title={sidebarOpen ? '收起助手栏' : '展开助手栏'}
          aria-label="切换助手栏"
          aria-expanded={sidebarOpen}
        >
          {sidebarOpen ? <CloseIcon size={16} /> : <MenuIcon size={17} />}
        </button>
        <div className="wb-brand">
          <div className="wb-brand-logo" aria-hidden="true">
            ⚡
          </div>
          <div className="wb-brand-text">
            <h1 className="wb-brand-title">EventBus 多智能体工作台</h1>
            <p className="wb-brand-sub">多源事件接入 → 优先队列 → 主助手编排 → 子智能体并行协作</p>
          </div>
        </div>

        <div className="wb-top-stats">
          <span className={`wb-conn wb-conn-${sseStatus}`} title="SSE 实时连接状态">
            <i className="wb-conn-dot" aria-hidden="true" />
            {sseConnText}
          </span>
          <span className="wb-top-chip" title="优先队列中等待派发的事件数">
            队列 <b>{queue.length}</b>
          </span>
          <span className="wb-top-chip" title="最近事件记录数">
            事件 <b>{events.length}</b>
          </span>
          <span className="wb-top-chip" title="已创建的助手数量">
            助手 <b>{assistants.length}</b>
          </span>
        </div>

        <div className="wb-top-actions">
          <button
            type="button"
            className="wb-btn wb-btn-accent"
            onClick={openDrawer}
            title="打开事件总线与数据源插件抽屉"
          >
            <BusIcon size={15} />
            <span>事件总线 / 插件</span>
            {queue.length > 0 && <span className="wb-top-badge">{queue.length}</span>}
          </button>
          <button type="button" className="wb-btn" onClick={onOpenDemo} title="切换到事件流转演示页面">
            ⚡ 事件流转演示
          </button>
        </div>
      </header>

      <div className="wb-shell">
        <Sidebar
          assistants={assistants}
          selectedId={selectedId}
          loading={assistantsLoading}
          error={assistantsError}
          open={sidebarOpen}
          onSelect={selectAssistant}
          onNew={() => openModal({ kind: 'create' })}
          onEdit={(assistant) => openModal({ kind: 'edit', assistant })}
          onRetry={() => void loadAssistants()}
        />

        <main className="wb-main">
          {mode.kind === 'collab' ? (
            <div key={`collab-${mode.taskId}`} className="wb-view-stage wb-view-enter-forward">
            <CollabView
              key={mode.taskId}
              taskId={mode.taskId}
              assistant={activeCollabAssistant}
              collab={collab}
              sseStatus={sseStatus}
              onBack={backToChat}
              onSend={(content) => sendCollab(mode.taskId, content)}
              onChangeEngine={(next) =>
                activeCollabAssistant
                  ? changeEngine(activeCollabAssistant.id, next, activeCollabAssistant.engine)
                  : Promise.resolve({ ok: false, error: '助手不存在' })
              }
              onOpenSession={(agentKey, title) => openModal({ kind: 'session', agentKey, title })}
              onRetry={() => void loadCollab(mode.taskId)}
            />
            </div>
          ) : (
            <div
              key={`chat-${selectedAssistant?.id ?? 'none'}`}
              className={`wb-view-stage ${navDirection === 'back' ? 'wb-view-enter-back' : 'wb-view-enter-swap'}`}
            >
            <ChatView
              key={selectedAssistant?.id ?? 'none'}
              assistant={selectedAssistant}
              assistantsLoading={assistantsLoading}
              assistantsError={assistantsError}
              chat={chatForView}
              agentsByTask={agentsByTask}
              sseStatus={sseStatus}
              onSend={(content, engine) =>
                selectedAssistant
                  ? sendMain(selectedAssistant.id, content, engine)
                  : Promise.resolve({ ok: false, error: '助手不存在' })
              }
              onChangeEngine={(next) =>
                selectedAssistant
                  ? changeEngine(selectedAssistant.id, next, selectedAssistant.engine)
                  : Promise.resolve({ ok: false, error: '助手不存在' })
              }
              onOpenCollab={openCollab}
              onOpenSession={(agentKey, title) => openModal({ kind: 'session', agentKey, title })}
              onEdit={(assistant) => openModal({ kind: 'edit', assistant })}
              onNew={() => openModal({ kind: 'create' })}
              onRetry={() => setReloadTick((t) => t + 1)}
              onRetryAssistants={() => void loadAssistants()}
            />
            </div>
          )}
        </main>
      </div>

      {drawerOpen && (
        <BusDrawer
          sseStatus={sseStatus}
          queue={queue}
          events={events}
          plugins={plugins}
          assistants={assistants}
          agents={agentsFlat}
          loading={busLoading}
          errors={busErrors}
          closing={drawerClosing}
          onClose={closeDrawer}
          onRefreshAll={refreshAllBus}
          onRefreshQueue={() => void refreshQueue()}
          onRefreshEvents={() => void refreshEvents()}
          onRefreshPlugins={() => void refreshPlugins()}
          onEventAdded={handleEventAdded}
          onPluginUpdated={handlePluginUpdated}
          onPluginCreated={handlePluginUpdated}
          onPluginRemoved={handlePluginRemoved}
          onNotify={notify}
        />
      )}

      {modal?.kind === 'create' && (
        <AssistantFormModal closing={modalClosing} onClose={closeModal} onSaved={handleSaved} />
      )}
      {modal?.kind === 'edit' && (
        <AssistantFormModal
          assistant={modal.assistant}
          closing={modalClosing}
          onClose={closeModal}
          onSaved={handleSaved}
          onDeleted={handleDeleted}
        />
      )}
      {modal?.kind === 'session' && (
        <SessionModal agentKey={modal.agentKey} title={modal.title} closing={modalClosing} onClose={closeModal} />
      )}

      <div className="wb-toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`wb-toast wb-toast-${t.tone}`}>
            <span className="wb-toast-icon" aria-hidden="true">
              {t.tone === 'success' ? <CheckIcon size={14} /> : t.tone === 'error' ? '⚠' : 'ℹ'}
            </span>
            <span className="wb-toast-text">{t.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
