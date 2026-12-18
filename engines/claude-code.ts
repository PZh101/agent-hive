import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROJECT_ROOT } from '../db/index.ts';
import type {
  EngineAdapter,
  EngineRunOptions,
  EngineRunResult,
  EngineStreamEvent,
  RawTranscriptEntry,
} from '../types/index.ts';

/** Claude Code 原生会话日志目录：~/.claude/projects/<encoded>/<sessionId>.jsonl */
export function claudeProjectsDir(): string {
  return path.join(os.homedir(), '.claude', 'projects');
}

export function findClaudeSessionLog(sessionId: string): string | null {
  if (!sessionId) return null;
  const root = claudeProjectsDir();
  if (!fs.existsSync(root)) return null;
  try {
    for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const candidate = path.join(root, dir.name, `${sessionId}.jsonl`);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function extractContentText(content: unknown): { text: string; tools: string[] } {
  const tools: string[] = [];
  if (typeof content === 'string') return { text: content, tools };
  if (!Array.isArray(content)) return { text: '', tools };
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const b = block as Record<string, unknown>;
    if (b.type === 'text' && typeof b.text === 'string') {
      parts.push(b.text);
    } else if (b.type === 'thinking' && typeof b.thinking === 'string') {
      parts.push(`[thinking] ${b.thinking}`);
    } else if (b.type === 'tool_use') {
      const name = typeof b.name === 'string' ? b.name : 'tool';
      tools.push(name);
      parts.push(`[tool_use: ${name}]`);
    } else if (b.type === 'tool_result') {
      const out = typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? '');
      parts.push(`[tool_result] ${out.slice(0, 500)}`);
    }
  }
  return { text: parts.join('\n'), tools };
}

/** 解析 Claude Code 原生 JSONL，生成 SessionRawView.transcript */
export function buildTranscriptFromNative(rawLogPath: string): RawTranscriptEntry[] {
  let raw: string;
  try {
    raw = fs.readFileSync(rawLogPath, 'utf8');
  } catch {
    return [];
  }
  const entries: RawTranscriptEntry[] = [];
  let index = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let obj: unknown;
    try {
      obj = JSON.parse(line);
    } catch {
      entries.push({ index: index++, type: 'raw_text', text: line.slice(0, 2000), raw: line });
      continue;
    }
    const o = (obj ?? {}) as Record<string, unknown>;
    const type = typeof o.type === 'string' ? o.type : 'unknown';
    const message = (o.message ?? {}) as Record<string, unknown>;
    const role = typeof message.role === 'string' ? message.role : typeof o.role === 'string' ? o.role : undefined;
    const timestamp = typeof o.timestamp === 'string' ? o.timestamp : undefined;
    let text: string | undefined;
    let tool: string | undefined;
    if (message && message.content !== undefined) {
      const extracted = extractContentText(message.content);
      if (extracted.text) text = extracted.text;
      if (extracted.tools.length) tool = extracted.tools.join(', ');
    } else if (typeof o.content === 'string') {
      text = o.content;
    } else if (typeof o.summary === 'string') {
      text = o.summary;
    }
    const entry: RawTranscriptEntry = { index: index++, type, raw: obj };
    if (role) entry.role = role;
    if (timestamp) entry.timestamp = timestamp;
    if (text) entry.text = text;
    if (tool) entry.tool = tool;
    entries.push(entry);
  }
  return entries;
}

interface ResolvedExecutable {
  command: string;
  prefixArgs: string[];
  /** 是否经由 cmd.exe 启动 .cmd 包装脚本 */
  viaCmd: boolean;
  target: string;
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
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) {
        try {
          if (fs.statSync(candidate).isFile()) return candidate;
        } catch {
          /* ignore */
        }
      }
    }
  }
  return null;
}

function quoteWinArg(arg: string): string {
  const cleaned = arg.replace(/\r?\n/g, ' ').replace(/"/g, '\\"');
  return `"${cleaned}"`;
}

export function resolveClaudeExecutable(): ResolvedExecutable {
  const isWin = process.platform === 'win32';
  const envBin = process.env.CLAUDE_BIN;
  let target: string | null = null;
  if (envBin && fs.existsSync(envBin)) {
    target = envBin;
  }
  if (!target && isWin) {
    const localExe = path.join(
      path.dirname(process.execPath),
      'node_modules',
      '@anthropic-ai',
      'claude-code',
      'bin',
      'claude.exe',
    );
    if (fs.existsSync(localExe)) target = localExe;
  }
  if (!target && isWin) {
    target = findOnPath(['claude.exe', 'claude.cmd', 'claude.bat']);
  }
  if (!target && !isWin) {
    target = findOnPath(['claude']);
  }
  if (!target) {
    throw new Error('未找到 Claude Code 可执行文件（可通过 CLAUDE_BIN 环境变量指定）');
  }
  if (isWin && /\.(cmd|bat)$/i.test(target)) {
    const comspec = process.env.ComSpec || 'cmd.exe';
    return { command: comspec, prefixArgs: ['/d', '/s', '/c'], viaCmd: true, target };
  }
  return { command: target, prefixArgs: [], viaCmd: false, target };
}

function buildFinalCommand(resolved: ResolvedExecutable, args: string[]): { command: string; args: string[] } {
  if (!resolved.viaCmd) {
    return { command: resolved.command, args: [...resolved.prefixArgs, ...args] };
  }
  // .cmd 包装脚本：通过 cmd.exe 执行整条命令行
  const line = [quoteWinArg(resolved.target), ...args.map(quoteWinArg)].join(' ');
  return { command: resolved.command, args: [...resolved.prefixArgs, line] };
}

const MAX_RAW_EVENTS = 5000;
const MAX_SYSTEM_PROMPT_CHARS = 20000;

function buildSystemPrompt(options: EngineRunOptions): string {
  const parts: string[] = [];
  if (options.systemPrompt && options.systemPrompt.trim()) parts.push(options.systemPrompt.trim());
  if (options.skills && options.skills.length > 0) {
    parts.push(`可用技能（按需参考）：${options.skills.join(', ')}`);
  }
  let combined = parts.join('\n\n');
  if (combined.length > MAX_SYSTEM_PROMPT_CHARS) combined = combined.slice(0, MAX_SYSTEM_PROMPT_CHARS);
  return combined;
}

function attachErrorData(err: Error, data: { rawEvents?: unknown[]; rawLogPath?: string | null; sessionId?: string }): Error {
  const anyErr = err as Error & { rawEvents?: unknown[]; rawLogPath?: string | null; sessionId?: string };
  if (data.rawEvents) anyErr.rawEvents = data.rawEvents;
  if (data.rawLogPath !== undefined) anyErr.rawLogPath = data.rawLogPath;
  if (data.sessionId) anyErr.sessionId = data.sessionId;
  return err;
}

export const claudeCodeAdapter: EngineAdapter = {
  id: 'claude-code',
  name: 'Claude Code',

  async run(options: EngineRunOptions): Promise<EngineRunResult> {
    const resolved = resolveClaudeExecutable();

    const isResume = Boolean(options.sessionId);
    const sessionId: string = options.sessionId || randomUUID();
    const cwd = options.cwd && isDirectory(options.cwd) ? options.cwd : PROJECT_ROOT;

    const args: string[] = [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      ...(isResume ? ['--resume', sessionId] : ['--session-id', sessionId]),
      '--permission-mode',
      'acceptEdits',
      '--allowedTools',
      'Read Glob Grep LS Bash Write Edit',
    ];

    if (options.model && options.model.trim()) {
      args.push('--model', options.model.trim());
    }

    const systemPrompt = buildSystemPrompt(options);
    if (systemPrompt) {
      args.push('--append-system-prompt', systemPrompt);
    }

    // mcpConfig：仅当是合法 JSON 时写入临时文件并通过 --mcp-config 传入
    let tmpMcpFile: string | null = null;
    if (options.mcpConfig && options.mcpConfig.trim()) {
      try {
        JSON.parse(options.mcpConfig);
        tmpMcpFile = path.join(os.tmpdir(), `eventbus-mcp-${randomUUID()}.json`);
        fs.writeFileSync(tmpMcpFile, options.mcpConfig, 'utf8');
        args.push('--mcp-config', tmpMcpFile);
      } catch {
        // 非法 JSON 忽略 mcpConfig，不影响主流程
      }
    }

    const timeoutMs = Number(process.env.EVENTBUS_ENGINE_TIMEOUT_MS) || 300000;

    const rawEvents: unknown[] = [];
    let streamText = '';
    let assistantText = '';
    let resultText: string | null = null;
    let resultObj: Record<string, unknown> | null = null;
    let resultSeen = false;
    let resultError: string | null = null;
    let reportedSession = '';
    let stderr = '';
    let stdoutBuf = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let child: ChildProcessWithoutNullStreams | null = null;

    const cleanupTmp = () => {
      if (tmpMcpFile) {
        try {
          fs.unlinkSync(tmpMcpFile);
        } catch {
          /* ignore */
        }
        tmpMcpFile = null;
      }
    };

    const pushRaw = (obj: unknown) => {
      if (rawEvents.length < MAX_RAW_EVENTS) rawEvents.push(obj);
    };

    const reportInit = (sid: string) => {
      if (!sid || reportedSession === sid) return;
      reportedSession = sid;
      try {
        options.onSession?.(sid, null);
      } catch {
        /* ignore callback errors */
      }
      emitEvent({ type: 'session_init', text: sid, raw: { session_id: sid } });
    };

    const emitEvent = (evt: EngineStreamEvent) => {
      try {
        options.onEvent?.(evt);
      } catch {
        /* ignore callback errors */
      }
    };

    return new Promise<EngineRunResult>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        cleanupTmp();
        const rawLogPath = findClaudeSessionLog(sessionId);
        reject(attachErrorData(err, { rawEvents, rawLogPath, sessionId }));
      };

      try {
        const { command, args: finalArgs } = buildFinalCommand(resolved, args);
        if (resolved.viaCmd) {
          // cmd 下无法通过 shell 安全传递超长 system prompt；警告不中断
          if (systemPrompt.length > 4000) {
            stderr += '\n[eventbus] system prompt 较长，cmd 包装方式可能截断。\n';
          }
        }
        child = spawn(command, finalArgs, {
          cwd,
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: { ...process.env },
        }) as ChildProcessWithoutNullStreams;

        timer = setTimeout(() => {
          timedOut = true;
          try {
            child?.kill();
          } catch {
            /* ignore */
          }
        }, timeoutMs);

        const onAbort = () => {
          aborted = true;
          try {
            child?.kill();
          } catch {
            /* ignore */
          }
        };
        if (options.signal) {
          if (options.signal.aborted) onAbort();
          else options.signal.addEventListener('abort', onAbort, { once: true });
        }

        const handleLine = (rawLine: string) => {
          const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
          if (!line.trim()) return;
          let obj: Record<string, unknown>;
          try {
            const parsed = JSON.parse(line) as unknown;
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
            obj = parsed as Record<string, unknown>;
          } catch {
            // 非 JSON 行（例如 [claude-code:unrecognized_model] {...}）容错跳过/记录
            pushRaw({ type: 'raw_text', text: line.slice(0, 2000) });
            return;
          }
          pushRaw(obj);
          const type = obj.type;

          if (typeof obj.session_id === 'string' && obj.session_id) {
            reportInit(obj.session_id);
          }

          if (type === 'system' && obj.subtype === 'init') {
            if (typeof obj.session_id === 'string' && obj.session_id) reportInit(obj.session_id);
            return;
          }

          if (type === 'stream_event') {
            const ev = (obj.event ?? {}) as Record<string, unknown>;
            if (ev.type === 'content_block_delta') {
              const delta = (ev.delta ?? {}) as Record<string, unknown>;
              if (delta.type === 'text_delta' && typeof delta.text === 'string') {
                streamText += delta.text;
                emitEvent({ type: 'text_delta', text: delta.text, raw: obj });
              } else if (delta.type === 'thinking_delta') {
                const thinking = typeof delta.thinking === 'string' ? delta.thinking : '';
                if (thinking) emitEvent({ type: 'thinking_delta', text: thinking, raw: obj });
              }
            }
            return;
          }

          if (type === 'assistant') {
            const message = (obj.message ?? {}) as Record<string, unknown>;
            const content = message.content;
            if (Array.isArray(content)) {
              const textParts: string[] = [];
              for (const block of content) {
                if (!block || typeof block !== 'object') continue;
                const b = block as Record<string, unknown>;
                if (b.type === 'tool_use') {
                  emitEvent({
                    type: 'tool_use',
                    tool: typeof b.name === 'string' ? b.name : 'tool',
                    raw: b,
                  });
                } else if (b.type === 'text' && typeof b.text === 'string') {
                  textParts.push(b.text);
                }
              }
              const joined = textParts.join('');
              if (joined) assistantText = joined;
            }
            return;
          }

          if (type === 'user') {
            const message = (obj.message ?? {}) as Record<string, unknown>;
            if (Array.isArray(message.content)) {
              for (const block of message.content) {
                if (block && typeof block === 'object') {
                  const b = block as Record<string, unknown>;
                  if (b.type === 'tool_result') {
                    emitEvent({ type: 'tool_result', raw: b });
                  }
                }
              }
            }
            return;
          }

          if (type === 'result') {
            resultSeen = true;
            resultObj = obj;
            if (typeof obj.session_id === 'string' && obj.session_id) reportInit(obj.session_id);
            if (typeof obj.result === 'string') resultText = obj.result;
            const subtype = typeof obj.subtype === 'string' ? obj.subtype : '';
            const isErr = obj.is_error === true || (subtype !== '' && subtype !== 'success' && subtype.startsWith('error'));
            if (isErr) {
              const errText =
                typeof obj.error === 'string'
                  ? obj.error
                  : resultText && resultText.trim()
                    ? resultText
                    : `Claude Code 执行错误（${subtype || 'unknown'}）`;
              resultError = errText.slice(0, 2000);
            }
            return;
          }
        };

        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
          stdoutBuf += chunk;
          let idx: number;
          while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
            const line = stdoutBuf.slice(0, idx);
            stdoutBuf = stdoutBuf.slice(idx + 1);
            handleLine(line);
          }
          if (stdoutBuf.length > 2_000_000) {
            // 防御超大单行
            stdoutBuf = stdoutBuf.slice(-100_000);
          }
        });

        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk: string) => {
          stderr += chunk;
          if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
        });

        child.on('error', (err) => {
          finishReject(new Error(`启动 Claude Code 失败：${err.message}`));
        });

        child.on('close', (code, signal) => {
          if (settled) return;
          if (stdoutBuf.trim()) handleLine(stdoutBuf);
          if (options.signal) options.signal.removeEventListener('abort', onAbort);
          const rawLogPath = findClaudeSessionLog(sessionId);
          if (rawLogPath && reportedSession) {
            try {
              options.onSession?.(sessionId, rawLogPath);
            } catch {
              /* ignore */
            }
          }
          if (timedOut) {
            finishReject(new Error(`Claude Code 执行超时（${timeoutMs}ms）`));
            return;
          }
          if (aborted) {
            finishReject(new Error('Claude Code 执行已中止'));
            return;
          }
          if (resultError) {
            finishReject(new Error(resultError));
            return;
          }
          if (!resultSeen && (code !== 0 || (!streamText && !assistantText))) {
            const detail = stderr.trim().slice(0, 1000);
            finishReject(
              new Error(
                code !== 0
                  ? `Claude Code 退出码 ${code ?? signal ?? 'unknown'}${detail ? `：${detail}` : ''}`
                  : `Claude Code 未返回结果${detail ? `：${detail}` : ''}`,
              ),
            );
            return;
          }
          settled = true;
          if (timer) clearTimeout(timer);
          cleanupTmp();
          let text = '';
          if (resultText !== null && resultText.trim() !== '') text = resultText;
          else if (assistantText.trim() !== '') text = assistantText;
          else text = streamText;
          emitEvent({ type: 'status', text: 'done' });
          resolve({
            sessionId,
            text,
            rawEvents,
            result: resultObj ?? undefined,
            rawLogPath,
            isError: false,
          });
        });

        // prompt 通过 stdin 传入并关闭 stdin（`-p` 从 stdin 读取）
        try {
          child.stdin.write(options.prompt ?? '', 'utf8');
          child.stdin.end();
        } catch {
          /* ignore stdin write failures; close handler will report */
        }
      } catch (err) {
        finishReject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  },
};
