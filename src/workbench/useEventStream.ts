import { useEffect, useRef, useState } from 'react';
import type { SseEvent } from '../../types/index.ts';
import { api } from './api';

export type SseStatus = 'connecting' | 'connected' | 'reconnecting';

/**
 * 订阅 /api/stream。
 *
 * 这里刻意不用 EventSource：部分浏览器扩展会劫持 EventSource / EventTarget 的方法与
 * 属性 setter（如给 onopen 赋值或在 removeEventListener 时报 "Illegal invocation"），
 * 导致 React effect 崩溃白屏。改用 fetch + ReadableStream 自行解析 SSE 帧，
 * 用 AbortController 取消连接，并在断开后自动重连。
 */
export function useEventStream(onEvent: (evt: SseEvent) => void, onOpen?: () => void): SseStatus {
  const [status, setStatus] = useState<SseStatus>('connecting');
  const onEventRef = useRef(onEvent);
  const onOpenRef = useRef(onOpen);
  onEventRef.current = onEvent;
  onOpenRef.current = onOpen;

  useEffect(() => {
    if (typeof fetch === 'undefined' || typeof ReadableStream === 'undefined') {
      setStatus('reconnecting');
      return;
    }

    let cancelled = false;
    let controller: AbortController | null = null;
    let retryTimer: number | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

    const handleFrame = (chunk: string): void => {
      // 一个 SSE 帧可能包含多行 data:；注释行（: ping）忽略。
      const dataLines: string[] = [];
      for (const rawLine of chunk.split('\n')) {
        const line = rawLine.replace(/\r$/, '');
        if (!line.startsWith('data:')) continue;
        dataLines.push(line.slice(5).replace(/^ /, ''));
      }
      if (dataLines.length === 0) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(dataLines.join('\n'));
      } catch {
        return;
      }
      if (parsed && typeof parsed === 'object' && 'type' in parsed && 'data' in parsed) {
        onEventRef.current(parsed as SseEvent);
      }
    };

    const connect = async (): Promise<void> => {
      controller = new AbortController();
      try {
        const res = await fetch(api.streamUrl, {
          method: 'GET',
          headers: { Accept: 'text/event-stream' },
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          throw new Error(`SSE HTTP ${res.status}`);
        }
        if (cancelled) return;
        setStatus('connected');
        onOpenRef.current?.();

        reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (!cancelled) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          // 统一换行后按空行切帧
          let sep = buffer.indexOf('\n\n');
          while (sep !== -1) {
            const chunk = buffer.slice(0, sep);
            buffer = buffer.slice(sep + 2);
            handleFrame(chunk);
            sep = buffer.indexOf('\n\n');
          }
        }
      } catch {
        // 网络错误 / 主动 abort：统一在下方进入重连逻辑
      } finally {
        try {
          reader?.releaseLock();
        } catch {
          /* ignore */
        }
        reader = null;
      }

      if (cancelled) return;
      setStatus('reconnecting');
      retryTimer = window.setTimeout(() => {
        if (!cancelled) void connect();
      }, 1500);
    };

    void connect();

    return () => {
      cancelled = true;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      try {
        controller?.abort();
      } catch {
        /* ignore */
      }
    };
  }, []);

  return status;
}
