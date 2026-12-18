import type { StatusInfo } from './util';

export function StatusPill({ info }: { info: StatusInfo }) {
  return (
    <span
      className={`wb-status-pill tone-${info.tone}${info.active ? ' active' : ''}`}
      title={info.label}
    >
      <i className="wb-pill-dot" aria-hidden="true" />
      <span>{info.label}</span>
    </span>
  );
}

export function TypingDots() {
  return (
    <span className="wb-typing" aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}
