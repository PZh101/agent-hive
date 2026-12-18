import { useEffect, useMemo, useState } from 'react';
import type {
  Agent,
  Assistant,
  Event as BusEvent,
  EventInput,
  EventStatus,
  EventTargetRole,
  EventType,
  PluginKind,
  Priority,
  SourcePlugin,
  SourcePluginInput,
} from '../../types/index.ts';
import { api, errorMessage } from './api';
import { CloseIcon, CopyIcon, PlayIcon, PlusIcon, RefreshIcon, TrashIcon } from './icons';
import type { SseStatus } from './useEventStream';
import {
  formatTime,
  priorityClass,
  priorityValues,
  shortId,
  summarizePayload,
  timeAgo,
  type ToastTone,
} from './util';

interface BusDrawerProps {
  sseStatus: SseStatus;
  queue: BusEvent[];
  events: BusEvent[];
  plugins: SourcePlugin[];
  assistants: Assistant[];
  agents: Agent[];
  loading: { queue: boolean; events: boolean; plugins: boolean };
  errors: { queue: string | null; events: string | null; plugins: string | null };
  closing?: boolean;
  onClose: () => void;
  onRefreshAll: () => void;
  onRefreshQueue: () => void;
  onRefreshEvents: () => void;
  onRefreshPlugins: () => void;
  onEventAdded: (ev: BusEvent) => void;
  onPluginUpdated: (p: SourcePlugin) => void;
  onPluginCreated: (p: SourcePlugin) => void;
  onPluginRemoved: (id: string) => void;
  onNotify: (text: string, tone?: ToastTone) => void;
}

type Tab = 'queue' | 'events' | 'plugins';

const EVENT_TYPES: EventType[] = [
  'task',
  'subtask',
  'result',
  'directive',
  'request',
  'alert',
  'question',
  'reply',
];
const TARGET_ROLES: EventTargetRole[] = ['user', 'assistant', 'subagent'];
const PRIORITIES: Priority[] = priorityValues();
const PLUGIN_KINDS: PluginKind[] = ['folder-scan', 'timer', 'webhook'];
const WEBHOOK_TYPES: EventType[] = ['request', 'alert', 'question', 'reply'];

const SOURCE_LABEL: Record<string, string> = {
  user: '用户',
  webhook: 'Webhook',
  plugin: '插件',
  agent: '子智能体',
  system: '系统',
};

const ROLE_LABEL: Record<EventTargetRole, string> = {
  user: '用户',
  assistant: '主助手',
  subagent: '子智能体',
};

const STATUS_LABEL: Record<EventStatus, string> = {
  queued: '排队中',
  dispatched: '已派发',
  processing: '处理中',
  done: '完成',
  failed: '失败',
};

const KIND_LABEL: Record<PluginKind, string> = {
  'folder-scan': '文件夹扫描',
  timer: '定时器',
  webhook: 'Webhook',
};

const KIND_ICON: Record<PluginKind, string> = {
  'folder-scan': '📁',
  timer: '⏱',
  webhook: '🔗',
};

function resolveTarget(ev: BusEvent, assistants: Assistant[], agents: Agent[]): string {
  if (ev.targetRole === 'user') return '用户';
  if (ev.targetRole === 'assistant') {
    const assistant = assistants.find((a) => a.id === ev.targetId);
    return assistant ? assistant.name : shortId(ev.targetId, 6);
  }
  if (ev.targetRole === 'subagent') {
    const agent = agents.find((a) => a.id === ev.targetId);
    return agent ? `@${agent.name}` : shortId(ev.targetId, 6);
  }
  return shortId(ev.targetId, 6);
}

function pluginConfigSummary(p: SourcePlugin, assistants: Assistant[]): string {
  const cfg = p.config ?? {};
  const parts: string[] = [];
  if (p.kind === 'folder-scan') {
    const fp = typeof cfg.folderPath === 'string' && cfg.folderPath.trim() ? cfg.folderPath.trim() : '所有助手绑定目录';
    parts.push(`文件夹：${fp}`);
  }
  if (p.kind === 'timer') {
    const msg = typeof cfg.message === 'string' && cfg.message.trim() ? cfg.message.trim() : '（默认消息）';
    parts.push(`消息：${msg}`);
  }
  if (p.kind !== 'webhook') {
    parts.push(`间隔：${Math.max(1, Math.round((p.intervalMs ?? 0) / 1000))}s`);
  }
  if (typeof cfg.priority === 'number') parts.push(`优先级 P${cfg.priority}`);
  const targetId = typeof cfg.targetAssistantId === 'string' ? cfg.targetAssistantId : '';
  if (targetId) {
    const assistant = assistants.find((a) => a.id === targetId);
    parts.push(`目标：${assistant ? assistant.name : shortId(targetId, 6)}`);
  } else if (p.kind !== 'webhook') {
    parts.push('目标：默认');
  }
  if (p.kind === 'webhook' && typeof cfg.defaultType === 'string' && cfg.defaultType) {
    parts.push(`默认类型：${cfg.defaultType}`);
  }
  return parts.join(' · ');
}

function pluginRunLabel(kind: PluginKind): string {
  if (kind === 'folder-scan') return '立即扫描';
  if (kind === 'timer') return '立即触发';
  return '模拟推送';
}

export default function BusDrawer({
  sseStatus,
  queue,
  events,
  plugins,
  assistants,
  agents,
  loading,
  errors,
  closing = false,
  onClose,
  onRefreshAll,
  onRefreshQueue,
  onRefreshEvents,
  onRefreshPlugins,
  onEventAdded,
  onPluginUpdated,
  onPluginCreated,
  onPluginRemoved,
  onNotify,
}: BusDrawerProps) {
  const [tab, setTab] = useState<Tab>('queue');

  // 注入事件表单
  const [injectType, setInjectType] = useState<EventType>('request');
  const [injectPriority, setInjectPriority] = useState<Priority>(3);
  const [injectTargetRole, setInjectTargetRole] = useState<EventTargetRole>('user');
  const [injectTargetId, setInjectTargetId] = useState('');
  const [injectSummary, setInjectSummary] = useState('');
  const [injecting, setInjecting] = useState(false);
  const [injectError, setInjectError] = useState<string | null>(null);
  const [injectSuccess, setInjectSuccess] = useState<string | null>(null);

  // 新建插件表单
  const [showNewPlugin, setShowNewPlugin] = useState(false);
  const [pluginName, setPluginName] = useState('');
  const [pluginKind, setPluginKind] = useState<PluginKind>('folder-scan');
  const [pluginEnabled, setPluginEnabled] = useState(true);
  const [pluginIntervalSec, setPluginIntervalSec] = useState('30');
  const [pluginFolder, setPluginFolder] = useState('');
  const [pluginMessage, setPluginMessage] = useState('定时提醒：检查任务队列');
  const [pluginPriority, setPluginPriority] = useState<Priority>(2);
  const [pluginTarget, setPluginTarget] = useState('');
  const [pluginDefaultType, setPluginDefaultType] = useState<EventType>('request');
  const [pluginCreating, setPluginCreating] = useState(false);
  const [pluginFormError, setPluginFormError] = useState<string | null>(null);

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => { try { window.removeEventListener('keydown', onKey); } catch { /* 某些扩展会劫持 removeEventListener */ } };
  }, [onClose]);

  const agentList = useMemo(() => agents, [agents]);

  const handleInject = async () => {
    setInjectError(null);
    setInjectSuccess(null);
    const payload: Record<string, unknown> = {
      summary: injectSummary.trim() || `手动注入事件（${injectType}）`,
      injected: true,
    };
    const input: EventInput = {
      source: 'system',
      type: injectType,
      priority: injectPriority,
      targetRole: injectTargetRole,
      payload,
    };
    if (injectTargetRole === 'user') {
      input.targetId = 'user';
    } else if (injectTargetId.trim()) {
      input.targetId = injectTargetId.trim();
    }

    setInjecting(true);
    try {
      const ev = await api.postEvent(input);
      onEventAdded(ev);
      setInjectSummary('');
      setInjectSuccess(`事件已注入：seq #${ev.seq} · ${ev.type} · P${ev.priority}`);
      onNotify(`事件已注入事件总线（#${ev.seq}）`, 'success');
      onRefreshQueue();
    } catch (err) {
      setInjectError(errorMessage(err));
    } finally {
      setInjecting(false);
    }
  };

  const handleCreatePlugin = async () => {
    setPluginFormError(null);
    const name = pluginName.trim();
    if (!name) {
      setPluginFormError('请输入插件名称');
      return;
    }
    const intervalSecNum = Number(pluginIntervalSec);
    if (pluginKind !== 'webhook' && (!Number.isFinite(intervalSecNum) || intervalSecNum < 1)) {
      setPluginFormError('间隔时间必须 ≥ 1 秒（后端最小 1000ms）');
      return;
    }
    const config: Record<string, unknown> = { priority: pluginPriority };
    if (pluginTarget) config.targetAssistantId = pluginTarget;
    if (pluginKind === 'folder-scan' && pluginFolder.trim()) config.folderPath = pluginFolder.trim();
    if (pluginKind === 'timer') config.message = pluginMessage.trim() || '定时提醒';
    if (pluginKind === 'webhook' && pluginDefaultType) config.defaultType = pluginDefaultType;

    const input: SourcePluginInput = { name, kind: pluginKind, enabled: pluginEnabled, config };
    if (pluginKind !== 'webhook') {
      input.intervalMs = Math.max(1000, Math.round(intervalSecNum * 1000));
    }

    setPluginCreating(true);
    try {
      const created = await api.createPlugin(input);
      onPluginCreated(created);
      setPluginName('');
      setPluginFolder('');
      setShowNewPlugin(false);
      onNotify(`插件「${created.name}」已创建`, 'success');
    } catch (err) {
      setPluginFormError(errorMessage(err));
    } finally {
      setPluginCreating(false);
    }
  };

  const togglePlugin = async (p: SourcePlugin) => {
    setBusyKey(`${p.id}:toggle`);
    try {
      const updated = await api.updatePlugin(p.id, { enabled: !p.enabled });
      onPluginUpdated(updated);
      onNotify(updated.enabled ? `已启用「${p.name}」` : `已停用「${p.name}」`, 'info');
    } catch (err) {
      onNotify(`切换插件失败：${errorMessage(err)}`, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const runPlugin = async (p: SourcePlugin) => {
    setBusyKey(`${p.id}:run`);
    try {
      const res = await api.runPlugin(p.id);
      onPluginUpdated(res.plugin);
      if (res.event) {
        onEventAdded(res.event);
        onNotify(`插件执行完成，产生事件 #${res.event.seq}`, 'success');
        onRefreshQueue();
      } else if (p.kind === 'folder-scan') {
        onNotify('扫描完成：未发现新增或修改的文件（首次扫描仅建立基线）', 'info');
      } else {
        onNotify('插件已执行，本次未产生事件', 'info');
      }
    } catch (err) {
      onNotify(`执行插件失败：${errorMessage(err)}`, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const deletePlugin = async (p: SourcePlugin) => {
    const ok = window.confirm(`确定删除数据源插件「${p.name}」吗？`);
    if (!ok) return;
    setBusyKey(`${p.id}:delete`);
    try {
      await api.deletePlugin(p.id);
      onPluginRemoved(p.id);
      onNotify(`插件「${p.name}」已删除`, 'info');
    } catch (err) {
      onNotify(`删除插件失败：${errorMessage(err)}`, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const copyWebhook = async (p: SourcePlugin) => {
    const url = `${window.location.origin}${api.webhookUrl(p.id)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(p.id);
      window.setTimeout(() => setCopiedId((cur) => (cur === p.id ? null : cur)), 1600);
      onNotify('Webhook 地址已复制', 'success');
    } catch {
      onNotify('复制失败，请手动选择复制', 'error');
    }
  };

  return (
    <div
      className={`wb-drawer-backdrop${closing ? ' wb-closing' : ''}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !closing) onClose();
      }}
    >
      <aside className="wb-drawer" role="dialog" aria-modal="true" aria-label="事件总线与数据源插件">
        <div className="wb-drawer-head">
          <div className="wb-drawer-head-main">
            <h3>
              <span className="wb-drawer-icon" aria-hidden="true">
                🗂
              </span>
              事件总线 · 数据源插件
            </h3>
            <div className="wb-drawer-sub">
              优先队列实时调度监控
              <span className={`wb-conn wb-conn-${sseStatus} wb-conn-inline`}>
                <i className="wb-conn-dot" aria-hidden="true" />
                {sseStatus === 'connected' ? '实时' : sseStatus === 'connecting' ? '连接中' : '重连中'}
              </span>
            </div>
          </div>
          <div className="wb-drawer-head-actions">
            <button type="button" className="wb-icon-btn" onClick={onRefreshAll} title="刷新全部数据">
              <RefreshIcon size={16} />
            </button>
            <button type="button" className="wb-icon-btn" onClick={onClose} title="关闭">
              <CloseIcon size={16} />
            </button>
          </div>
        </div>

        <div className="wb-tabs" role="tablist" aria-label="事件总线视图">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'queue'}
            className={`wb-tab${tab === 'queue' ? ' active' : ''}`}
            onClick={() => setTab('queue')}
          >
            优先队列 <span className="wb-tab-count">{queue.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'events'}
            className={`wb-tab${tab === 'events' ? ' active' : ''}`}
            onClick={() => setTab('events')}
          >
            最近事件 <span className="wb-tab-count">{events.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'plugins'}
            className={`wb-tab${tab === 'plugins' ? ' active' : ''}`}
            onClick={() => setTab('plugins')}
          >
            数据源插件 <span className="wb-tab-count">{plugins.length}</span>
          </button>
        </div>

        <div className="wb-drawer-body">
          {tab === 'queue' && (
            <>
              <div className="wb-drawer-note">
                队列按 <code>priority DESC, seq ASC</code> 排序：高优先级可插队，目标忙碌时事件等待派发，不同目标可并行。
              </div>
              {loading.queue && queue.length === 0 ? (
                <div className="wb-loading-inline">
                  <span className="wb-spinner" /> 正在读取优先队列…
                </div>
              ) : errors.queue && queue.length === 0 ? (
                <div className="wb-error-card">
                  <div>读取队列失败：{errors.queue}</div>
                  <button type="button" className="wb-btn wb-btn-sm" onClick={onRefreshQueue}>
                    <RefreshIcon size={13} /> 重试
                  </button>
                </div>
              ) : queue.length === 0 ? (
                <div className="wb-empty">
                  <div className="wb-empty-icon">✓</div>
                  <div className="wb-empty-title">队列为空</div>
                  <div className="wb-empty-desc">当前没有等待派发的事件，所有事件均已被调度处理。</div>
                </div>
              ) : (
                <div className="wb-q-list">
                  {queue.map((ev, i) => (
                    <div key={ev.id} className={`wb-q-item ${priorityClass(ev.priority)}`}>
                      <div className="wb-q-rank">#{i + 1}</div>
                      <div className="wb-q-body">
                        <div className="wb-q-top">
                          <span className={`wb-prio-pill ${priorityClass(ev.priority)}`}>P{ev.priority}</span>
                          <span className={`wb-type-chip wb-type-${ev.type}`}>{ev.type}</span>
                          <span className="wb-q-route">
                            {SOURCE_LABEL[ev.source] ?? ev.source} → {ROLE_LABEL[ev.targetRole] ?? ev.targetRole}{' '}
                            <b>{resolveTarget(ev, assistants, agentList)}</b>
                          </span>
                          <span className={`wb-ev-status status-${ev.status}`}>{STATUS_LABEL[ev.status] ?? ev.status}</span>
                        </div>
                        <div className="wb-q-summary">{summarizePayload(ev.payload)}</div>
                        <div className="wb-ev-meta">
                          <span className="wb-mono">seq #{ev.seq}</span>
                          <span>{formatTime(ev.createdAt)}</span>
                          {ev.taskId && <span title={`taskId: ${ev.taskId}`}>task {shortId(ev.taskId, 6)}</span>}
                          {ev.parentEventId && (
                            <span title={`parentEventId: ${ev.parentEventId}`}>parent {shortId(ev.parentEventId, 6)}</span>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {tab === 'events' && (
            <>
              <section className="wb-card-box">
                <div className="wb-card-box-head">
                  <h4>注入事件</h4>
                  <span className="wb-card-box-sub">POST /api/events</span>
                </div>
                <div className="wb-inline-form">
                  <div className="wb-form-grid-3">
                    <label className="wb-field">
                      <span className="wb-label">类型 type</span>
                      <select
                        className="wb-select"
                        value={injectType}
                        onChange={(e) => setInjectType(e.target.value as EventType)}
                      >
                        {EVENT_TYPES.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="wb-field">
                      <span className="wb-label">优先级 priority</span>
                      <select
                        className="wb-select"
                        value={injectPriority}
                        onChange={(e) => setInjectPriority(Number(e.target.value) as Priority)}
                      >
                        {PRIORITIES.map((p) => (
                          <option key={p} value={p}>
                            P{p}
                            {p === 5 ? '（最高）' : p === 1 ? '（最低）' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="wb-field">
                      <span className="wb-label">目标角色 targetRole</span>
                      <select
                        className="wb-select"
                        value={injectTargetRole}
                        onChange={(e) => {
                          setInjectTargetRole(e.target.value as EventTargetRole);
                          setInjectTargetId('');
                        }}
                      >
                        {TARGET_ROLES.map((r) => (
                          <option key={r} value={r}>
                            {r}（{ROLE_LABEL[r]}）
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {injectTargetRole === 'user' && (
                    <div className="wb-field-hint">目标固定为 user（用户收件箱），只记录到事件总线，不驱动模型调用。</div>
                  )}
                  {injectTargetRole === 'assistant' && (
                    <label className="wb-field">
                      <span className="wb-label">目标助手 targetId</span>
                      <select
                        className="wb-select"
                        value={injectTargetId}
                        onChange={(e) => setInjectTargetId(e.target.value)}
                      >
                        <option value="">自动（仅一个助手时取之，否则 user）</option>
                        {assistants.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {injectTargetRole === 'subagent' && (
                    <label className="wb-field">
                      <span className="wb-label">目标子智能体 ID targetId</span>
                      <input
                        className="wb-input wb-mono"
                        value={injectTargetId}
                        onChange={(e) => setInjectTargetId(e.target.value)}
                        placeholder="agent id（可留空）"
                      />
                    </label>
                  )}

                  <label className="wb-field">
                    <span className="wb-label">摘要 summary（写入 payload.summary）</span>
                    <input
                      className="wb-input"
                      value={injectSummary}
                      onChange={(e) => setInjectSummary(e.target.value)}
                      placeholder="例如：外部系统推送了一条告警摘要"
                    />
                  </label>

                  {injectError && (
                    <div className="wb-inline-error" role="alert">
                      <span>⚠ {injectError}</span>
                    </div>
                  )}
                  {injectSuccess && <div className="wb-inline-success">✓ {injectSuccess}</div>}

                  <div className="wb-form-actions-row">
                    <button
                      type="button"
                      className="wb-btn wb-btn-primary wb-btn-sm"
                      onClick={() => void handleInject()}
                      disabled={injecting}
                    >
                      <PlusIcon size={14} /> {injecting ? '注入中…' : '注入事件'}
                    </button>
                  </div>
                </div>
              </section>

              <section className="wb-list-section">
                <div className="wb-sec-head">
                  <h4>最近事件（最新在前）</h4>
                  <span className="wb-count">{events.length} 条</span>
                  <button type="button" className="wb-link-btn" onClick={onRefreshEvents}>
                    刷新
                  </button>
                </div>
                {loading.events && events.length === 0 ? (
                  <div className="wb-loading-inline">
                    <span className="wb-spinner" /> 正在读取事件…
                  </div>
                ) : errors.events && events.length === 0 ? (
                  <div className="wb-error-card">
                    <div>读取事件失败：{errors.events}</div>
                    <button type="button" className="wb-btn wb-btn-sm" onClick={onRefreshEvents}>
                      <RefreshIcon size={13} /> 重试
                    </button>
                  </div>
                ) : events.length === 0 ? (
                  <div className="wb-empty wb-empty-sm">暂无事件记录</div>
                ) : (
                  <div className="wb-ev-list">
                    {events.map((ev) => (
                      <div key={ev.id} className={`wb-ev-item ${priorityClass(ev.priority)}`}>
                        <div className="wb-ev-top">
                          <span className={`wb-prio-pill ${priorityClass(ev.priority)}`}>P{ev.priority}</span>
                          <span className={`wb-type-chip wb-type-${ev.type}`}>{ev.type}</span>
                          <span className="wb-ev-route">
                            {SOURCE_LABEL[ev.source] ?? ev.source} → {ROLE_LABEL[ev.targetRole] ?? ev.targetRole}{' '}
                            <b>{resolveTarget(ev, assistants, agentList)}</b>
                          </span>
                          <span className={`wb-ev-status status-${ev.status}`}>{STATUS_LABEL[ev.status] ?? ev.status}</span>
                        </div>
                        <div className="wb-ev-summary">{summarizePayload(ev.payload)}</div>
                        <div className="wb-ev-meta">
                          <span className="wb-mono">#{ev.seq}</span>
                          <span title={ev.createdAt}>{timeAgo(ev.createdAt)}</span>
                          {ev.taskId && <span title={`taskId: ${ev.taskId}`}>task {shortId(ev.taskId, 6)}</span>}
                          {ev.parentEventId && (
                            <span title={`parentEventId: ${ev.parentEventId}`}>parent {shortId(ev.parentEventId, 6)}</span>
                          )}
                          <span className="wb-ev-id" title={`eventId: ${ev.id}`}>
                            {shortId(ev.id, 8)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}

          {tab === 'plugins' && (
            <>
              <div className="wb-drawer-note">
                数据源插件按 <code>intervalMs</code> 定时扫描或通过 Webhook 推送事件，产生的事件进入事件总线与优先队列。
              </div>

              <div className="wb-list-section">
                <div className="wb-sec-head">
                  <h4>插件列表</h4>
                  <span className="wb-count">{plugins.length} 个</span>
                  <button type="button" className="wb-link-btn" onClick={onRefreshPlugins}>
                    刷新
                  </button>
                  <button
                    type="button"
                    className="wb-btn wb-btn-primary wb-btn-sm wb-sec-action"
                    onClick={() => setShowNewPlugin((v) => !v)}
                  >
                    <PlusIcon size={13} /> {showNewPlugin ? '收起' : '新建插件'}
                  </button>
                </div>

                {showNewPlugin && (
                  <section className="wb-card-box wb-new-plugin-box">
                    <div className="wb-card-box-head">
                      <h4>新建数据源插件</h4>
                      <span className="wb-card-box-sub">POST /api/plugins</span>
                    </div>
                    <div className="wb-inline-form">
                      <div className="wb-form-grid-2">
                        <label className="wb-field">
                          <span className="wb-label">
                            名称 <em>*</em>
                          </span>
                          <input
                            className="wb-input"
                            value={pluginName}
                            onChange={(e) => setPluginName(e.target.value)}
                            placeholder="例如：工作区文件监控"
                          />
                        </label>
                        <label className="wb-field">
                          <span className="wb-label">类型 kind</span>
                          <select
                            className="wb-select"
                            value={pluginKind}
                            onChange={(e) => setPluginKind(e.target.value as PluginKind)}
                          >
                            {PLUGIN_KINDS.map((k) => (
                              <option key={k} value={k}>
                                {k}（{KIND_LABEL[k]}）
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>

                      {pluginKind !== 'webhook' && (
                        <div className="wb-form-grid-2">
                          <label className="wb-field">
                            <span className="wb-label">间隔（秒，≥ 1）</span>
                            <input
                              className="wb-input wb-mono"
                              type="number"
                              min={1}
                              value={pluginIntervalSec}
                              onChange={(e) => setPluginIntervalSec(e.target.value)}
                            />
                          </label>
                          <label className="wb-field">
                            <span className="wb-label">优先级 priority</span>
                            <select
                              className="wb-select"
                              value={pluginPriority}
                              onChange={(e) => setPluginPriority(Number(e.target.value) as Priority)}
                            >
                              {PRIORITIES.map((p) => (
                                <option key={p} value={p}>
                                  P{p}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      )}

                      {pluginKind === 'folder-scan' && (
                        <label className="wb-field">
                          <span className="wb-label">文件夹路径 folderPath（可留空）</span>
                          <input
                            className="wb-input wb-mono"
                            value={pluginFolder}
                            onChange={(e) => setPluginFolder(e.target.value)}
                            placeholder="留空则扫描所有助手绑定的文件夹"
                          />
                        </label>
                      )}

                      {pluginKind === 'timer' && (
                        <label className="wb-field">
                          <span className="wb-label">消息 message</span>
                          <input
                            className="wb-input"
                            value={pluginMessage}
                            onChange={(e) => setPluginMessage(e.target.value)}
                            placeholder="定时事件 payload.summary"
                          />
                        </label>
                      )}

                      {pluginKind === 'webhook' && (
                        <div className="wb-form-grid-2">
                          <label className="wb-field">
                            <span className="wb-label">默认事件类型 defaultType</span>
                            <select
                              className="wb-select"
                              value={pluginDefaultType}
                              onChange={(e) => setPluginDefaultType(e.target.value as EventType)}
                            >
                              {WEBHOOK_TYPES.map((t) => (
                                <option key={t} value={t}>
                                  {t}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="wb-field">
                            <span className="wb-label">优先级 priority</span>
                            <select
                              className="wb-select"
                              value={pluginPriority}
                              onChange={(e) => setPluginPriority(Number(e.target.value) as Priority)}
                            >
                              {PRIORITIES.map((p) => (
                                <option key={p} value={p}>
                                  P{p}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      )}

                      <div className="wb-form-grid-2">
                        <label className="wb-field">
                          <span className="wb-label">目标助手 targetAssistantId（可选）</span>
                          <select
                            className="wb-select"
                            value={pluginTarget}
                            onChange={(e) => setPluginTarget(e.target.value)}
                          >
                            <option value="">默认（自动）</option>
                            {assistants.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="wb-check-field wb-check-inline">
                          <input
                            type="checkbox"
                            checked={pluginEnabled}
                            onChange={(e) => setPluginEnabled(e.target.checked)}
                          />
                          <span>创建后立即启用</span>
                        </label>
                      </div>

                      {pluginKind === 'webhook' && (
                        <div className="wb-field-hint">
                          创建后会生成 Webhook 端点 URL，向该地址 POST 任意 JSON 即可触发一条事件。
                        </div>
                      )}
                      {pluginFormError && (
                        <div className="wb-inline-error" role="alert">
                          <span>⚠ {pluginFormError}</span>
                        </div>
                      )}
                      <div className="wb-form-actions-row">
                        <button
                          type="button"
                          className="wb-btn wb-btn-primary wb-btn-sm"
                          onClick={() => void handleCreatePlugin()}
                          disabled={pluginCreating}
                        >
                          <PlusIcon size={14} /> {pluginCreating ? '创建中…' : '创建插件'}
                        </button>
                        <button
                          type="button"
                          className="wb-btn wb-btn-sm"
                          onClick={() => setShowNewPlugin(false)}
                          disabled={pluginCreating}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  </section>
                )}

                {loading.plugins && plugins.length === 0 ? (
                  <div className="wb-loading-inline">
                    <span className="wb-spinner" /> 正在读取插件…
                  </div>
                ) : errors.plugins && plugins.length === 0 ? (
                  <div className="wb-error-card">
                    <div>读取插件失败：{errors.plugins}</div>
                    <button type="button" className="wb-btn wb-btn-sm" onClick={onRefreshPlugins}>
                      <RefreshIcon size={13} /> 重试
                    </button>
                  </div>
                ) : plugins.length === 0 ? (
                  <div className="wb-empty wb-empty-sm">还没有数据源插件，点击"新建插件"创建一个文件夹扫描或 Webhook 数据源。</div>
                ) : (
                  <div className="wb-plugin-list">
                    {plugins.map((p) => {
                      const isBusy = busyKey !== null && busyKey.startsWith(`${p.id}:`);
                      const webhookUrl = `${window.location.origin}${api.webhookUrl(p.id)}`;
                      return (
                        <div key={p.id} className={`wb-plugin-card${p.enabled ? '' : ' disabled'}`}>
                          <div className="wb-plugin-head">
                            <span className={`wb-kind-badge wb-kind-${p.kind}`}>
                              {KIND_ICON[p.kind]} {KIND_LABEL[p.kind]}
                            </span>
                            <div className="wb-plugin-title-wrap">
                              <div className="wb-plugin-name">{p.name}</div>
                              <div className="wb-plugin-id" title={`pluginId: ${p.id}`}>
                                id {shortId(p.id, 8)}
                              </div>
                            </div>
                            <label className="wb-switch" title={p.enabled ? '点击停用' : '点击启用'}>
                              <input
                                type="checkbox"
                                checked={p.enabled}
                                disabled={isBusy}
                                onChange={() => void togglePlugin(p)}
                                aria-label={`${p.enabled ? '停止' : '启用'}插件 ${p.name}`}
                              />
                              <span className="wb-switch-track">
                                <span className="wb-switch-thumb" />
                              </span>
                            </label>
                          </div>

                          <div className="wb-plugin-config">{pluginConfigSummary(p, assistants)}</div>

                          {p.kind === 'webhook' && (
                            <div className="wb-webhook-box">
                              <span className="wb-webhook-label">Webhook URL</span>
                              <code className="wb-webhook-url" title={webhookUrl}>
                                {webhookUrl}
                              </code>
                              <button
                                type="button"
                                className="wb-icon-btn wb-copy-btn"
                                onClick={() => void copyWebhook(p)}
                                title="复制 Webhook 地址"
                              >
                                {copiedId === p.id ? '✓' : <CopyIcon size={14} />}
                              </button>
                              <div className="wb-webhook-hint">
                                向此地址 POST 任意 JSON：<code>curl -X POST {webhookUrl} -H "Content-Type: application/json" -d '{"{...}"}'</code>
                              </div>
                            </div>
                          )}

                          <div className="wb-plugin-run-info">
                            {p.lastRunAt || p.lastStatus || p.lastMessage ? (
                              <>
                                {p.lastStatus && (
                                  <span className={`wb-plugin-last status-${p.lastStatus === 'ok' || p.lastStatus === 'success' ? 'done' : p.lastStatus === 'error' ? 'failed' : 'queued'}`}>
                                    {p.lastStatus}
                                  </span>
                                )}
                                {p.lastMessage && <span className="wb-plugin-last-msg">{p.lastMessage}</span>}
                                {p.lastRunAt && <span className="wb-plugin-last-time">最近运行 {timeAgo(p.lastRunAt)}</span>}
                              </>
                            ) : (
                              <span className="wb-plugin-last-time">尚未运行</span>
                            )}
                          </div>

                          <div className="wb-plugin-actions">
                            <button
                              type="button"
                              className="wb-btn wb-btn-sm"
                              onClick={() => void runPlugin(p)}
                              disabled={isBusy}
                            >
                              <PlayIcon size={12} /> {busyKey === `${p.id}:run` ? '执行中…' : pluginRunLabel(p.kind)}
                            </button>
                            <button
                              type="button"
                              className="wb-btn wb-btn-sm wb-btn-danger-ghost"
                              onClick={() => void deletePlugin(p)}
                              disabled={isBusy}
                            >
                              <TrashIcon size={13} /> 删除
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="wb-drawer-note wb-drawer-note-dim">
                提示：Webhook 端点无需插件启用也可查看地址；停用插件会停止定时扫描，但历史事件仍保留在事件总线中。
              </div>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
