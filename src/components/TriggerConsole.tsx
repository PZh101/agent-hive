import { useState, type FormEvent } from 'react';
import type { EventDraft, EventType, Priority, SenderKind } from '../types';
import { SENDER_KIND_META } from '../types';
import { PRESETS, burstDrafts, jumpDraft } from '../engine/presets';

interface TriggerConsoleProps {
  onInject: (drafts: EventDraft[]) => void;
}

const EVENT_TYPES: EventType[] = ['request', 'alert', 'task'];
const SENDER_KINDS: SenderKind[] = ['user', 'external', 'agent'];
const TARGETS = [
  { id: 'agent-1', label: '🔎 分析 Agent' },
  { id: 'agent-2', label: '⚙️ 执行 Agent' },
  { id: 'user', label: '👤 用户' },
];

export function TriggerConsole({ onInject }: TriggerConsoleProps) {
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<Priority>(2);
  const [type, setType] = useState<EventType>('request');
  const [senderKind, setSenderKind] = useState<SenderKind>('user');
  const [targetId, setTargetId] = useState('agent-2');
  const [withQuestion, setWithQuestion] = useState(false);
  const [question, setQuestion] = useState('');

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const targetKind: EventDraft['targetKind'] = targetId === 'user' ? 'user' : 'agent';
    const senderLabel =
      senderKind === 'agent' ? '分析 Agent' : SENDER_KIND_META[senderKind].label;

    const draft: EventDraft = {
      title: title.trim() || '自定义事件',
      type,
      priority,
      sender: senderLabel,
      senderKind,
      target: targetId,
      targetKind,
      workTicks: targetKind === 'user' ? 1 : withQuestion ? 8 : priority === 5 ? 2 : 4,
    };

    if (withQuestion && targetKind === 'agent') {
      draft.question = question.trim() || '需要确认处理口径？';
    }

    onInject([draft]);
    setTitle('');
    setQuestion('');
  };

  return (
    <section className="panel console-panel">
      <div className="panel-header">
        <div>
          <div className="panel-title">🎛️ 事件触发器</div>
          <div className="panel-sub">预设场景 + 自定义事件，随时插队 / 连发</div>
        </div>
      </div>

      <div className="preset-grid">
        {PRESETS.map((preset) => (
          <button
            key={preset.key}
            type="button"
            className="preset-btn"
            onClick={() => onInject(preset.build())}
          >
            <span className="preset-icon">{preset.icon}</span>
            <span className="preset-text">
              <span className="preset-label">{preset.label}</span>
              <span className="preset-desc">{preset.desc}</span>
            </span>
          </button>
        ))}
      </div>

      <div className="quick-row">
        <button type="button" className="quick-btn jump" onClick={() => onInject([jumpDraft()])}>
          ⚡ 一键插队（P5）
        </button>
        <button type="button" className="quick-btn burst" onClick={() => onInject(burstDrafts(3))}>
          📚 连发 3 条
        </button>
      </div>

      <form className="event-form" onSubmit={handleSubmit}>
        <div className="form-title">自定义事件</div>
        <div className="form-row">
          <label className="form-field grow">
            <span>事件标题</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：用户登录异常反馈"
            />
          </label>
        </div>
        <div className="form-row">
          <label className="form-field">
            <span>来源</span>
            <select value={senderKind} onChange={(e) => setSenderKind(e.target.value as SenderKind)}>
              {SENDER_KINDS.map((k) => (
                <option key={k} value={k}>
                  {SENDER_KIND_META[k].icon} {SENDER_KIND_META[k].label}
                </option>
              ))}
            </select>
          </label>
          <label className="form-field">
            <span>类型</span>
            <select value={type} onChange={(e) => setType(e.target.value as EventType)}>
              {EVENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <label className="form-field">
            <span>优先级</span>
            <select value={priority} onChange={(e) => setPriority(Number(e.target.value) as Priority)}>
              {([1, 2, 3, 4, 5] as Priority[]).map((p) => (
                <option key={p} value={p}>
                  P{p}
                </option>
              ))}
            </select>
          </label>
          <label className="form-field">
            <span>目标角色</span>
            <select value={targetId} onChange={(e) => setTargetId(e.target.value)}>
              {TARGETS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="form-row question-row">
          <label className="check-field">
            <input
              type="checkbox"
              checked={withQuestion}
              disabled={targetId === 'user'}
              onChange={(e) => setWithQuestion(e.target.checked)}
            />
            <span>处理中会向用户提问（触发回流闭环）</span>
          </label>
          {withQuestion && targetId !== 'user' && (
            <input
              className="question-input"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="疑问内容，例如：需要按哪个口径统计？"
            />
          )}
        </div>
        <div className="form-actions">
          <button type="submit" className="submit-btn">
            🚀 发起事件
          </button>
        </div>
      </form>
    </section>
  );
}
