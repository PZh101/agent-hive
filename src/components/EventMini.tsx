import type { BusEvent } from '../types';
import { EVENT_TYPE_META, PRIORITY_META, SENDER_KIND_META } from '../types';

interface EventMiniProps {
  event: BusEvent;
  targetName?: string;
  className?: string;
  showMeta?: boolean;
}

export function EventMini({ event, targetName, className = '', showMeta = true }: EventMiniProps) {
  const p = PRIORITY_META[event.priority];
  const type = EVENT_TYPE_META[event.type];
  const sender = SENDER_KIND_META[event.senderKind];

  return (
    <div className={`event-card ${p.className} ${className}`}>
      <div className="event-card-head">
        <span className="priority-pill" style={{ background: p.color }}>
          {p.label}
        </span>
        <span className="event-type">
          {type.icon} {type.label}
        </span>
      </div>
      <div className="event-title" title={event.title}>
        {event.title}
      </div>
      {showMeta && (
        <div className="event-meta">
          <span>
            {sender.icon} {event.sender}
          </span>
          <span className="meta-arrow">→</span>
          <span>{targetName ?? event.target}</span>
        </div>
      )}
    </div>
  );
}
