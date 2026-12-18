import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';
import type { Flight } from '../types';
import { EVENT_TYPE_META, PRIORITY_META } from '../types';

export type AnchorMap = Record<string, HTMLElement | null>;

interface FlightLayerProps {
  flights: Flight[];
  anchorsRef: RefObject<AnchorMap | null>;
  containerRef: RefObject<HTMLElement | null>;
}

type FlightVars = CSSProperties & {
  '--fx'?: string;
  '--fy'?: string;
  '--tx'?: string;
  '--ty'?: string;
};

function FlightChip({
  flight,
  anchorsRef,
  containerRef,
}: {
  flight: Flight;
  anchorsRef: RefObject<AnchorMap | null>;
  containerRef: RefObject<HTMLElement | null>;
}) {
  const [style, setStyle] = useState<FlightVars | null>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const anchors = anchorsRef.current;
    if (!container || !anchors) return;
    const fromEl = anchors[flight.from];
    const toEl = anchors[flight.to];
    if (!fromEl || !toEl) return;

    const c = container.getBoundingClientRect();
    const f = fromEl.getBoundingClientRect();
    const t = toEl.getBoundingClientRect();
    if (c.width === 0 || c.height === 0) return;

    const fx = f.left + f.width / 2 - c.left;
    const fy = f.top + f.height / 2 - c.top;
    const tx = t.left + t.width / 2 - c.left;
    const ty = t.top + t.height / 2 - c.top;

    setStyle({
      '--fx': `${fx}px`,
      '--fy': `${fy}px`,
      '--tx': `${tx}px`,
      '--ty': `${ty}px`,
    });
  }, [flight.id, flight.from, flight.to, anchorsRef, containerRef]);

  if (!style) return null;

  const p = PRIORITY_META[flight.event.priority];
  const type = EVENT_TYPE_META[flight.event.type];
  const title = flight.event.title.length > 14 ? `${flight.event.title.slice(0, 14)}…` : flight.event.title;

  return (
    <div className={`flight-chip ${p.className}`} style={style}>
      <span className="flight-dot" style={{ background: p.color }} />
      <span className="flight-type">{type.icon}</span>
      <span className="flight-title">{title}</span>
      <span className="flight-priority" style={{ color: p.color }}>
        {p.label}
      </span>
    </div>
  );
}

export function FlightLayer({ flights, anchorsRef, containerRef }: FlightLayerProps) {
  if (flights.length === 0) return null;

  return (
    <div className="flight-layer" aria-hidden="true">
      {flights.map((flight) => (
        <FlightChip
          key={flight.id}
          flight={flight}
          anchorsRef={anchorsRef}
          containerRef={containerRef}
        />
      ))}
    </div>
  );
}
