import type { ServerResponse } from 'node:http';
import type { Event, SseEvent } from '../types/index.ts';

const clients = new Set<ServerResponse>();
let pingTimer: ReturnType<typeof setInterval> | null = null;

export function formatSse(evt: SseEvent): string {
  return `data: ${JSON.stringify(evt)}\n\n`;
}

function writeSafe(res: ServerResponse, chunk: string): void {
  try {
    if (res.writableEnded || res.destroyed) {
      clients.delete(res);
      return;
    }
    res.write(chunk);
  } catch {
    clients.delete(res);
  }
}

function ensurePing(): void {
  if (pingTimer) return;
  pingTimer = setInterval(() => {
    for (const res of [...clients]) writeSafe(res, ': ping\n\n');
  }, 15000);
  pingTimer.unref?.();
}

function stopPingIfIdle(): void {
  if (clients.size === 0 && pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
}

export function addSseClient(res: ServerResponse, queueSnapshot: Event[]): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'Access-Control-Allow-Origin': '*',
  });
  res.write(': connected\n\n');
  clients.add(res);
  writeSafe(res, formatSse({ type: 'hello', data: { time: new Date().toISOString() } }));
  writeSafe(res, formatSse({ type: 'queue', data: queueSnapshot }));
  ensurePing();
  const cleanup = () => {
    clients.delete(res);
    stopPingIfIdle();
  };
  res.on('close', cleanup);
  res.on('error', cleanup);
}

export function broadcast(evt: SseEvent): void {
  if (clients.size === 0) return;
  const payload = formatSse(evt);
  for (const res of [...clients]) writeSafe(res, payload);
}

export function clientCount(): number {
  return clients.size;
}

export function closeAllSseClients(): void {
  for (const res of [...clients]) {
    try {
      res.end();
    } catch {
      /* ignore */
    }
  }
  clients.clear();
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
}
