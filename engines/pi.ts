import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../db/index.ts';
import type {
  EngineAdapter,
  EngineRunOptions,
  EngineRunResult,
  EngineStreamEvent,
} from '../types/index.ts';

interface PiCommand {
  command: string;
  args: string[];
}

function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function findOnPath(names: string[]): string | null {
  const pathEnv = process.env.PATH || process.env.Path || '';
  for (const dir of pathEnv.split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
      } catch {
        /* ignore */
      }
    }
  }
  return null;
}

function quoteWinArg(arg: string): string {
  return `"${arg.replace(/\r?\n/g, ' ').replace(/"/g, '\\"')}"`;
}

function resolvePi(args: string[]): PiCommand {
  const isWin = process.platform === 'win32';
  const envBin = process.env.PI_BIN;
  if (envBin && fs.existsSync(envBin)) {
    if (isWin && /\.(cmd|bat)$/i.test(envBin)) {
      const comspec = process.env.ComSpec || 'cmd.exe';
      return { command: comspec, args: ['/d', '/s', '/c', [quoteWinArg(envBin), ...args.map(quoteWinArg)].join(' ')] };
    }
    return { command: envBin, args };
  }
  if (isWin) {
    const local = path.join(
      path.dirname(process.execPath),
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      'dist',
      'bundle',
      'cli.js',
    );
    if (fs.existsSync(local)) {
      return { command: process.execPath, args: [local, ...args] };
    }
    const onPath = findOnPath(['pi.exe', 'pi.cmd', 'pi.bat']);
    if (onPath) {
      if (/\.exe$/i.test(onPath)) return { command: onPath, args };
      const comspec = process.env.ComSpec || 'cmd.exe';
      return { command: comspec, args: ['/d', '/s', '/c', [quoteWinArg(onPath), ...args.map(quoteWinArg)].join(' ')] };
    }
  } else {
    const onPath = findOnPath(['pi']);
    if (onPath) return { command: onPath, args };
  }
  throw new Error('未找到 Pi CLI（pi），可通过 PI_BIN 环境变量指定');
}

function attachErrorData(err: Error, data: { rawEvents?: unknown[]; sessionId?: string }): Error {
  const anyErr = err as Error & { rawEvents?: unknown[]; sessionId?: string };
  if (data.rawEvents) anyErr.rawEvents = data.rawEvents;
  if (data.sessionId) anyErr.sessionId = data.sessionId;
  return err;
}

export const piAdapter: EngineAdapter = {
  id: 'pi',
  name: 'Pi',

  async run(options: EngineRunOptions): Promise<EngineRunResult> {
    const sessionId: string = options.sessionId || randomUUID();
    const cwd = options.cwd && isDirectory(options.cwd) ? options.cwd : PROJECT_ROOT;
    const timeoutMs = Number(process.env.EVENTBUS_ENGINE_TIMEOUT_MS) || 300000;

    let systemPrompt = (options.systemPrompt || '').trim();
    if (options.skills && options.skills.length > 0) {
      systemPrompt += `\n\n可用技能：${options.skills.join(', ')}`;
    }
    if (systemPrompt.length > 12000) systemPrompt = systemPrompt.slice(0, 12000);

    const args: string[] = ['--mode', 'json', '-p', '--session-id', sessionId];
    if (systemPrompt) args.push('--system-prompt', systemPrompt);
    if (options.model && options.model.trim()) args.push('--model', options.model.trim());
    args.push('--', options.prompt ?? '');

    const resolved = resolvePi(args);
    const rawEvents: unknown[] = [];
    const emit = (evt: EngineStreamEvent) => {
      try {
        options.onEvent?.(evt);
      } catch {
        /* ignore */
      }
    };

    return new Promise<EngineRunResult>((resolve, reject) => {
      let settled = false;
      let stdoutBuf = '';
      let stderr = '';
      let streamText = '';
      let assistantText = '';
      let finalText: string | null = null;
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let childRef: ReturnType<typeof spawn> | null = null;

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        reject(attachErrorData(err, { rawEvents, sessionId }));
      };

      const handleLine = (rawLine: string) => {
        const line = rawLine.replace(/\r$/, '');
        if (!line.trim()) return;
        let obj: Record<string, unknown>;
        try {
          const parsed = JSON.parse(line) as unknown;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
          obj = parsed as Record<string, unknown>;
        } catch {
          if (rawEvents.length < 5000) rawEvents.push({ type: 'raw_text', text: line.slice(0, 2000) });
          return;
        }
        if (rawEvents.length < 5000) rawEvents.push(obj);

        if (typeof obj.sessionId === 'string' && obj.sessionId) {
          options.onSession?.(obj.sessionId, null);
        }

        // pi 常见事件：assistantMessageEvent / message_update 等，按结构宽松解析
        const ame = (obj.assistantMessageEvent ?? obj.delta ?? obj.event) as Record<string, unknown> | undefined;
        if (ame && typeof ame === 'object') {
          const dt = ame.type;
          const deltaText = typeof ame.delta === 'string' ? ame.delta : typeof ame.text === 'string' ? ame.text : undefined;
          if ((dt === 'text_delta' || dt === 'text' || dt === 'content_delta') && deltaText) {
            streamText += deltaText;
            emit({ type: 'text_delta', text: deltaText, raw: obj });
            return;
          }
          if (dt === 'thinking_delta' && typeof deltaText === 'string') {
            emit({ type: 'thinking_delta', text: deltaText, raw: obj });
            return;
          }
        }

        if (typeof obj.delta === 'string' && (obj.type === 'text_delta' || obj.type === 'content_block_delta')) {
          streamText += obj.delta;
          emit({ type: 'text_delta', text: obj.delta, raw: obj });
          return;
        }

        const message = (obj.message ?? obj.assistantMessage) as Record<string, unknown> | undefined;
        if (message && typeof message === 'object') {
          const content = message.content;
          if (Array.isArray(content)) {
            const parts: string[] = [];
            for (const block of content) {
              if (!block || typeof block !== 'object') continue;
              const b = block as Record<string, unknown>;
              if (b.type === 'tool_use' || b.type === 'toolCall') {
                emit({ type: 'tool_use', tool: typeof b.name === 'string' ? b.name : 'tool', raw: b });
              } else if (b.type === 'text' && typeof b.text === 'string') {
                parts.push(b.text);
              }
            }
            if (parts.length) assistantText = parts.join('');
          } else if (typeof content === 'string') {
            assistantText = content;
          }
          return;
        }

        if (typeof obj.text === 'string' && (obj.type === 'text' || obj.type === 'assistant' || obj.type === 'message')) {
          assistantText = obj.text;
          return;
        }

        if (typeof obj.result === 'string') {
          finalText = obj.result;
          return;
        }
        if (typeof obj.error === 'string') {
          stderr += `\n${obj.error}`;
        }
      };

      try {
        childRef = spawn(resolved.command, resolved.args, {
          cwd,
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env },
        });
      } catch (err) {
        fail(new Error(`启动 Pi 失败：${err instanceof Error ? err.message : String(err)}`));
        return;
      }

      const child = childRef;
      timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      }, timeoutMs);

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        stdoutBuf += chunk;
        let idx: number;
        while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
          const line = stdoutBuf.slice(0, idx);
          stdoutBuf = stdoutBuf.slice(idx + 1);
          handleLine(line);
        }
      });
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        stderr += chunk;
        if (stderr.length > 100_000) stderr = stderr.slice(-50_000);
      });
      child.on('error', (err) => fail(new Error(`启动 Pi 失败：${err.message}`)));
      child.on('close', (code) => {
        if (settled) return;
        if (stdoutBuf.trim()) handleLine(stdoutBuf);
        if (timer) clearTimeout(timer);
        if (timedOut) {
          fail(new Error(`Pi 执行超时（${timeoutMs}ms）`));
          return;
        }
        const text = finalText ?? (assistantText || streamText);
        if (code !== 0 && !text) {
          fail(new Error(`Pi 退出码 ${code ?? 'unknown'}${stderr.trim() ? `：${stderr.trim().slice(0, 1000)}` : ''}`));
          return;
        }
        if (!text) {
          fail(new Error(`Pi 未返回可解析的输出${stderr.trim() ? `：${stderr.trim().slice(0, 1000)}` : ''}`));
          return;
        }
        settled = true;
        emit({ type: 'status', text: 'done' });
        resolve({ sessionId, text, rawEvents, rawLogPath: null, isError: false });
      });
    });
  },
};
