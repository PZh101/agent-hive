import type { LogEntry } from '../types';
import { PRIORITY_META } from '../types';

interface TimelineProps {
  log: LogEntry[];
}

const KIND_META: Record<LogEntry['kind'], { icon: string; label: string; cls: string }> = {
  receive: { icon: '📥', label: '接收', cls: 'k-receive' },
  enqueue: { icon: '➕', label: '入队', cls: 'k-enqueue' },
  jump: { icon: '⚡', label: '插队', cls: 'k-jump' },
  route: { icon: '🎯', label: '路由', cls: 'k-route' },
  dispatch: { icon: '📨', label: '分发', cls: 'k-dispatch' },
  busy: { icon: '⏳', label: '排队', cls: 'k-busy' },
  start: { icon: '▶️', label: '开始', cls: 'k-start' },
  done: { icon: '✅', label: '完成', cls: 'k-done' },
  question: { icon: '❓', label: '提问', cls: 'k-question' },
  reply: { icon: '💬', label: '回复', cls: 'k-reply' },
};

function formatTime(time: number): string {
  const d = new Date(time);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function Timeline({ log }: TimelineProps) {
  return (
    <section className="panel timeline-panel">
      <div className="panel-header">
        <div>
          <div className="panel-title">🕒 事件时间轴 / 日志</div>
          <div className="panel-sub">最新记录在最上方，共 {log.length} 条</div>
        </div>
      </div>
      <div className="timeline-list">
        {log.length === 0 ? (
          <div className="empty-hint">暂无日志，点击左侧触发器或「自动演示」开始。</div>
        ) : (
          log.map((entry) => {
            const meta = KIND_META[entry.kind];
            const p = entry.priority ? PRIORITY_META[entry.priority] : null;
            return (
              <div key={entry.id} className={`log-row ${meta.cls}`}>
                <span className="log-tick">#{entry.tick}</span>
                <span className="log-icon">{meta.icon}</span>
                <span className="log-text">{entry.text}</span>
                {p && (
                  <span className="priority-pill small" style={{ background: p.color }}>
                    {p.label}
                  </span>
                )}
                <span className="log-time">{formatTime(entry.time)}</span>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
