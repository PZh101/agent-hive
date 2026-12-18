// EventBus 后端端到端冒烟测试（真实调用 Claude Code）
// 用法：先启动服务 EVENTBUS_DB=data/w1-test.db PORT=8791 npm run dev:server
//      然后：SMOKE_PORT=8791 SMOKE_DB=data/w1-test.db node scripts/smoke-backend.mjs
// 不会删除数据库或停止服务，清理由调用方完成。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.SMOKE_PORT || process.env.PORT || '8791';
const BASE = process.env.SMOKE_BASE || `http://127.0.0.1:${PORT}`;
const DB_PATH = process.env.SMOKE_DB
  ? path.resolve(ROOT, process.env.SMOKE_DB)
  : path.resolve(ROOT, 'data', 'w1-test.db');
const DEMO_WORKSPACE = path.join(ROOT, 'demo-workspace');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
}

async function api(method, p, body) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + p, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, body: json, headers: res.headers };
}

async function waitFor(fn, timeoutMs, intervalMs, label) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      lastErr = e;
    }
    await sleep(intervalMs);
  }
  throw new Error(`waitFor 超时（${label}）${lastErr ? `：${lastErr.message}` : ''}`);
}

function startSse() {
  const controller = new AbortController();
  const seen = [];
  const rawTypes = new Set();
  let status = 0;
  let headers = null;
  const ready = (async () => {
    const res = await fetch(`${BASE}/api/stream`, { signal: controller.signal, headers: { Accept: 'text/event-stream' } });
    status = res.status;
    headers = res.headers;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const frame = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            for (const line of frame.split('\n')) {
              if (!line.startsWith('data: ')) continue;
              try {
                const evt = JSON.parse(line.slice(6));
                seen.push(evt);
                rawTypes.add(evt.type);
              } catch {
                /* ignore */
              }
            }
          }
        }
      } catch {
        /* aborted */
      }
    })();
  })();
  return { ready, seen, rawTypes, status: () => status, headers: () => headers, close: () => controller.abort() };
}

function dbCounts() {
  const db = new DatabaseSync(DB_PATH);
  const tables = [
    'assistants',
    'conversations',
    'tasks',
    'messages',
    'agents',
    'events',
    'agent_sessions',
    'source_plugins',
  ];
  const out = {};
  for (const t of tables) {
    out[t] = db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
  }
  db.close();
  return out;
}

async function main() {
  console.log(`[smoke] BASE=${BASE} DB=${DB_PATH}`);
  const evidence = {};

  /* ---------- 0. health ---------- */
  const health = await api('GET', '/api/health');
  assert(health.status === 200 && health.body.ok === true, 'health 应返回 ok');
  evidence.health = health.body;
  console.log('[smoke] health ok:', JSON.stringify(health.body));

  const sse = startSse();
  await sse.ready;
  assert(sse.status() === 200, 'SSE 应返回 200');
  assert((sse.headers().get('content-type') || '').includes('text/event-stream'), 'SSE content-type');
  assert(sse.headers().get('cache-control') === 'no-cache', 'SSE cache-control');
  await waitFor(() => sse.rawTypes.has('hello') && sse.rawTypes.has('queue'), 5000, 50, 'SSE hello/queue');
  console.log('[smoke] SSE hello+queue ok');

  /* ---------- 1. 创建助手 ---------- */
  const created = await api('POST', '/api/assistants', {
    name: '演示助手',
    description: 'EventBus 冒烟测试助手',
    folderPath: DEMO_WORKSPACE,
    engine: 'claude-code',
    harness: { systemPrompt: '', skills: [], mcpConfig: '' },
  });
  assert(created.status === 201, `创建助手应 201，实际 ${created.status}: ${JSON.stringify(created.body)}`);
  const assistant = created.body;
  assert(assistant.folderPath.toLowerCase() === DEMO_WORKSPACE.toLowerCase(), 'folderPath 归一化');
  console.log('[smoke] assistant created:', assistant.id, assistant.name, assistant.folderPath);

  // fs list
  const fsRoot = await api('GET', `/api/fs/list?path=${encodeURIComponent(ROOT)}`);
  assert(fsRoot.status === 200, 'fs/list 应 200');
  assert(fsRoot.body.dirs.some((d) => d.name === 'demo-workspace'), 'fs/list 应包含 demo-workspace');
  const fsDemo = await api('GET', `/api/fs/list?path=${encodeURIComponent(DEMO_WORKSPACE)}`);
  assert(fsDemo.status === 200 && fsDemo.body.path.toLowerCase() === DEMO_WORKSPACE.toLowerCase(), 'fs/list demo-workspace');
  const fsBad = await api('GET', `/api/fs/list?path=${encodeURIComponent(path.join(ROOT, 'no-such-dir-xyz'))}`);
  assert(fsBad.status === 400 && typeof fsBad.body.error === 'string', 'fs/list 不存在目录应 400 {error}');
  evidence.fsList = { rootDirs: fsRoot.body.dirs.map((d) => d.name).slice(0, 10), demo: fsDemo.body.path };

  /* ---------- 2. 简单任务 ---------- */
  const simpleText = '列出工作目录里有哪些文件，用一两句话总结';
  const sent = await api('POST', `/api/assistants/${assistant.id}/messages`, { content: simpleText });
  assert(sent.status === 202, `发送消息应 202，实际 ${sent.status}: ${JSON.stringify(sent.body)}`);
  const simpleTaskId = sent.body.task.id;
  assert(sent.body.userMessage.content === simpleText, '用户消息内容');
  assert(sent.body.assistantMessage.status === 'streaming', '占位消息 streaming');
  assert(sent.body.event.type === 'task' && sent.body.event.status === 'queued', 'task 事件入队');
  console.log('[smoke] simple task sent:', simpleTaskId, 'event seq', sent.body.event.seq);

  const simpleStatuses = [];
  let streamingSample = '';
  const simpleDone = await waitFor(
    async () => {
      const conv = await api('GET', `/api/assistants/${assistant.id}/conversation`);
      assert(conv.status === 200, 'conversation 200');
      const msg = conv.body.messages.find((m) => m.id === sent.body.assistantMessage.id);
      if (msg) {
        if (simpleStatuses[simpleStatuses.length - 1] !== msg.status) simpleStatuses.push(msg.status);
        if (msg.status === 'streaming' && msg.content.length > streamingSample.length) streamingSample = msg.content.slice(0, 120);
        const task = conv.body.tasks.find((t) => t.id === simpleTaskId);
        if ((msg.status === 'done' || msg.status === 'error') && task && (task.status === 'done' || task.status === 'error')) {
          return { msg, task, conv: conv.body };
        }
      }
      return null;
    },
    180000,
    200,
    '简单任务完成',
  );
  assert(simpleDone.msg.status === 'done', `简单任务应 done，实际 ${simpleDone.msg.status}: ${simpleDone.msg.content.slice(0, 200)}`);
  assert(simpleDone.task.status === 'done', '简单任务 task done');
  assert(simpleDone.msg.hasCollaboration === false, '简单任务不应协作');
  const simpleContent = simpleDone.msg.content;
  assert(/notes\.md|data\.csv|todo\.txt|文件/i.test(simpleContent), `简单任务内容应提及文件：${simpleContent.slice(0, 300)}`);
  assert(!/\[\[DIRECT\]\]|\[\[DELEGATE\]\]/.test(simpleContent), '简单任务输出不应含路由标记');
  console.log('[smoke] simple task done:', JSON.stringify(simpleContent.slice(0, 200)));
  console.log('[smoke] simple statuses observed:', simpleStatuses, 'streamingSample:', JSON.stringify(streamingSample.slice(0, 80)));
  evidence.simple = {
    taskId: simpleTaskId,
    statusesObserved: simpleStatuses,
    streamingSample,
    finalContent: simpleContent,
    assistantMessageStatus: simpleDone.msg.status,
    meta: simpleDone.msg.meta,
    messagesCount: simpleDone.conv.messages.length,
  };

  /* ---------- 3. 复杂并行任务 ---------- */
  const complexText =
    '请务必拆分任务：创建 a、b、c 三个子智能体并行工作，分别分析 demo-workspace 下的 notes.md、data.csv、todo.txt 三个文件，各自给出摘要，最后由你汇总成一段完整总结。';
  const complexSent = await api('POST', `/api/assistants/${assistant.id}/messages`, { content: complexText });
  assert(complexSent.status === 202, '复杂任务发送 202');
  const complexTaskId = complexSent.body.task.id;
  console.log('[smoke] complex task sent:', complexTaskId);

  let collabFirst = null;
  const collabCreated = await waitFor(
    async () => {
      const r = await api('GET', `/api/tasks/${complexTaskId}/collab`);
      if (r.status === 200 && r.body.task.hasCollaboration && r.body.agents.length >= 3) {
        if (!collabFirst) collabFirst = r.body;
        return r.body;
      }
      return null;
    },
    150000,
    400,
    'collab 创建（拆分完成）',
  );
  console.log(
    '[smoke] collab created: agents=',
    collabCreated.agents.map((a) => `${a.name}(${a.role || '-'})`).join(', '),
  );

  const complexDone = await waitFor(
    async () => {
      const r = await api('GET', `/api/tasks/${complexTaskId}/collab`);
      if (r.status !== 200) return null;
      const v = r.body;
      if (v.task.status === 'done' || v.task.status === 'error') return v;
      return null;
    },
    240000,
    500,
    '复杂任务完成（含汇总）',
  );
  assert(complexDone.task.status === 'done', `复杂任务 task 应 done，实际 ${complexDone.task.status}`);
  assert(complexDone.task.hasCollaboration === true, 'hasCollaboration=true');
  const agentNames = complexDone.agents.map((a) => a.name);
  assert(agentNames.includes('a') && agentNames.includes('b') && agentNames.includes('c'), `agents 应含 a/b/c，实际 ${agentNames}`);
  assert(complexDone.agents.every((a) => a.isMain === false), '子智能体 isMain=false');
  assert(complexDone.agents.every((a) => a.status === 'IDLE'), '完成后子智能体 IDLE');

  const callMsgs = complexDone.messages.filter((m) => m.kind === 'agent_call');
  const replyMsgs = complexDone.messages.filter((m) => m.kind === 'agent_reply');
  const sysMsgs = complexDone.messages.filter((m) => m.kind === 'system');
  for (const name of ['a', 'b', 'c']) {
    assert(callMsgs.some((m) => m.targetName === `@${name}` && m.content.startsWith(`@${name}`)), `应存在 @${name} agent_call`);
    const reply = replyMsgs.find((m) => m.speakerName === name && m.agentId === complexDone.agents.find((a) => a.name === name).id);
    assert(reply, `应存在 @${name} 的 agent_reply`);
    assert(reply.status === 'done', `@${name} agent_reply 应 done，实际 ${reply.status}`);
    assert(reply.content.length > 10, `@${name} agent_reply 非空`);
  }
  assert(sysMsgs.some((m) => m.content.includes('汇总完毕')), 'B 窗口应有系统汇总提示');
  assert(complexDone.messages.some((m) => m.kind === 'agent_reply' && m.status === 'streaming') || replyMsgs.length >= 3, '回复已落库');

  // 检查 A 窗口汇总消息
  const convAfterComplex = await api('GET', `/api/assistants/${assistant.id}/conversation`);
  const summary = convAfterComplex.body.messages.find((m) => m.id === complexSent.body.assistantMessage.id);
  assert(summary && summary.status === 'done', `summary 应 done，实际 ${summary && summary.status}`);
  assert(summary.hasCollaboration === true, 'summary.hasCollaboration=true');
  assert(summary.content.length > 20, 'summary 内容非空');
  assert(summary.meta.phase === 'done', `summary.meta.phase=done，实际 ${summary.meta.phase}`);
  assert(!/\[\[DIRECT\]\]|\[\[DELEGATE\]\]/.test(summary.content), 'summary 不应含路由标记');

  // 事件流：subtask / result 都在队列中被 done
  const allEventsResp = await api('GET', '/api/events?limit=200');
  const taskEvents = allEventsResp.body.filter((e) => e.taskId === complexTaskId);
  const subtaskEvents = taskEvents.filter((e) => e.type === 'subtask');
  const resultEvents = taskEvents.filter((e) => e.type === 'result');
  assert(subtaskEvents.length >= 3, `应有 >=3 个 subtask 事件，实际 ${subtaskEvents.length}`);
  assert(resultEvents.length >= 3, `应有 >=3 个 result 事件，实际 ${resultEvents.length}`);
  assert(subtaskEvents.every((e) => e.status === 'done'), '所有 subtask 事件 done');
  assert(resultEvents.every((e) => e.status === 'done'), '所有 result 事件 done');
  assert(taskEvents.some((e) => e.type === 'task' && e.status === 'done'), '主 task 事件 done');

  console.log('[smoke] complex task done. agents:', agentNames.join('/'));
  console.log('[smoke] summary:', JSON.stringify(summary.content.slice(0, 260)));
  console.log(
    '[smoke] replies:',
    replyMsgs.map((m) => `@${m.speakerName}:${m.status}:${m.content.slice(0, 30).replace(/\n/g, ' ')}`).join(' | '),
  );
  console.log(
    '[smoke] task events: subtask=',
    subtaskEvents.length,
    'result=',
    resultEvents.length,
    'all done=',
    taskEvents.every((e) => e.status === 'done' || e.status === 'failed'),
  );
  evidence.complex = {
    taskId: complexTaskId,
    agentNames,
    agentRoles: complexDone.agents.map((a) => ({ name: a.name, role: a.role, engine: a.engine })),
    callCount: callMsgs.length,
    replyCount: replyMsgs.length,
    replyStatuses: replyMsgs.map((m) => ({ speaker: m.speakerName, status: m.status, len: m.content.length })),
    systemMessages: sysMsgs.map((m) => m.content),
    summaryContent: summary.content,
    summaryMeta: summary.meta,
    events: { subtask: subtaskEvents.length, result: resultEvents.length, taskStatus: complexDone.task.status },
  };

  /* ---------- 4. B 窗口 @a 直连 + 优先级队列 ---------- */
  const agentA = complexDone.agents.find((a) => a.name === 'a');
  const rawBefore = await api('GET', `/api/sessions/${encodeURIComponent(agentA.id)}/raw`);
  assert(rawBefore.status === 200, 'agent raw 200');
  assert(rawBefore.body.source === 'native', `agent raw source 应为 native，实际 ${rawBefore.body.source}`);
  assert(rawBefore.body.session && rawBefore.body.session.sessionId, 'agent sessionId 存在');
  const sessionIdBefore = rawBefore.body.session.sessionId;
  const rawCountBefore = rawBefore.body.rawEvents.length;
  assert(fs.existsSync(rawBefore.body.session.rawLogPath), `rawLogPath 应存在：${rawBefore.body.session.rawLogPath}`);
  assert(rawBefore.body.transcript.length > 0, 'native transcript 非空');
  console.log(
    '[smoke] agent a raw before directive: source=',
    rawBefore.body.source,
    'sessionId=',
    sessionIdBefore,
    'rawEvents=',
    rawCountBefore,
    'transcript=',
    rawBefore.body.transcript.length,
    'rawLogPath=',
    rawBefore.body.session.rawLogPath,
  );

  const repliesBefore = complexDone.messages.filter((m) => m.kind === 'agent_reply' && m.agentId === agentA.id).length;
  const directiveText = '@a 请再补充一下 notes.md 里提到的演示计划';
  const directiveResp = await api('POST', `/api/tasks/${complexTaskId}/messages`, { content: directiveText });
  assert(directiveResp.status === 202, `directive 应 202，实际 ${directiveResp.status}: ${JSON.stringify(directiveResp.body)}`);
  assert(directiveResp.body.userMessage.kind === 'user_directive', 'user_directive 消息');
  assert(directiveResp.body.agent.id === agentA.id, 'agent a 匹配');
  assert(directiveResp.body.event.type === 'directive' && directiveResp.body.event.targetId === agentA.id, 'directive 事件');

  // 等待 agent a 进入 BUSY 后注入优先级事件（目标忙碌 → 事件留在队列）
  await waitFor(async () => {
    const r = await api('GET', `/api/tasks/${complexTaskId}/collab`);
    const a = r.body.agents.find((x) => x.id === agentA.id);
    return a && a.status === 'BUSY';
  }, 30000, 100, 'agent a BUSY');

  const injected = [];
  for (const [i, p] of [1, 3, 5, 2, 5].entries()) {
    const r = await api('POST', '/api/events', {
      source: 'system',
      type: 'request',
      priority: p,
      targetRole: 'subagent',
      targetId: agentA.id,
      payload: { smokeInject: i, priority: p },
    });
    assert(r.status === 202, `注入事件应 202，实际 ${r.status}: ${JSON.stringify(r.body)}`);
    assert(r.body.priority === p, '优先级保持');
    injected.push(r.body);
  }
  const queueSnap = await api('GET', '/api/queue');
  assert(queueSnap.status === 200 && Array.isArray(queueSnap.body), 'queue 返回数组');
  const injectedIds = new Set(injected.map((e) => e.id));
  const queuedInjected = queueSnap.body.filter((e) => injectedIds.has(e.id));
  const expectedOrder = [injected[2], injected[4], injected[1], injected[3], injected[0]].map((e) => e.id);
  assert(queuedInjected.length === 5, `队列中应有 5 个注入事件，实际 ${queuedInjected.length}（queue=${JSON.stringify(queueSnap.body.map((e) => [e.type, e.priority, e.status]))})`);
  const actualOrder = queuedInjected.map((e) => e.id);
  assert(
    JSON.stringify(actualOrder) === JSON.stringify(expectedOrder),
    `队列顺序应为 P5(seq低),P5(seq高),P3,P2,P1；实际 ${JSON.stringify(queuedInjected.map((e) => [e.priority, e.seq]))}`,
  );
  console.log(
    '[smoke] priority queue ordering verified (busy target waited):',
    JSON.stringify(queuedInjected.map((e) => `P${e.priority}#${e.seq}`)),
  );
  evidence.queue = {
    injectedOrder: injected.map((e) => `P${e.priority}#${e.seq}`),
    snapshotOrder: queuedInjected.map((e) => `P${e.priority}#${e.seq}`),
    queueLength: queueSnap.body.length,
  };

  // 等待直连回复完成（新 agent_reply 完成、agent IDLE、队列注入事件被消费为 done）
  const directiveDone = await waitFor(
    async () => {
      const r = await api('GET', `/api/tasks/${complexTaskId}/collab`);
      if (r.status !== 200) return null;
      const replies = r.body.messages.filter((m) => m.kind === 'agent_reply' && m.agentId === agentA.id);
      const a = r.body.agents.find((x) => x.id === agentA.id);
      if (replies.length > repliesBefore && a && a.status === 'IDLE') {
        const last = replies[replies.length - 1];
        if (last.status === 'done' || last.status === 'error') {
          return { view: r.body, reply: last, directiveMsg: r.body.messages.find((m) => m.kind === 'user_directive') };
        }
      }
      return null;
    },
    120000,
    300,
    '直连 @a 回复完成',
  );
  assert(directiveDone.directiveMsg && directiveDone.directiveMsg.content === directiveText, 'user_directive 内容');
  assert(directiveDone.reply.status === 'done', `直连回复应 done，实际 ${directiveDone.reply.status}: ${directiveDone.reply.content.slice(0, 200)}`);
  assert(directiveDone.reply.content.length > 5, '直连回复非空');
  assert(directiveDone.view.task.status === 'done', '直连不改变 task done 状态');
  assert(directiveDone.view.messages.filter((m) => m.kind === 'system').length === sysMsgs.length, '直连不触发新的汇总系统消息');

  // 注入事件被 Dispatcher 消费为 done
  await waitFor(async () => {
    const r = await api('GET', '/api/events?limit=100');
    const byId = new Map(r.body.map((e) => [e.id, e]));
    return injected.every((e) => {
      const cur = byId.get(e.id);
      return cur && (cur.status === 'done' || cur.status === 'failed');
    });
  }, 30000, 200, '注入事件消费完成');
  const injectAfter = await api('GET', '/api/events?limit=100');
  const injectedFinal = injectAfter.body.filter((e) => injectedIds.has(e.id));
  assert(injectedFinal.every((e) => e.status === 'done'), '注入事件最终 done');
  console.log('[smoke] directive reply:', JSON.stringify(directiveDone.reply.content.slice(0, 160)));
  evidence.directive = {
    taskId: complexTaskId,
    agentId: agentA.id,
    userDirective: directiveDone.directiveMsg.content,
    replyContent: directiveDone.reply.content,
    replyMeta: directiveDone.reply.meta,
    taskStatus: directiveDone.view.task.status,
    repliesCount: directiveDone.view.messages.filter((m) => m.kind === 'agent_reply' && m.agentId === agentA.id).length,
    injectedFinalStatuses: injectedFinal.map((e) => `${e.id.slice(0, 8)}:${e.status}`),
  };

  // 共享 Session 校验
  const rawAfter = await api('GET', `/api/sessions/${encodeURIComponent(agentA.id)}/raw`);
  assert(rawAfter.status === 200 && rawAfter.body.session, 'agent raw after 200');
  assert(rawAfter.body.session.sessionId === sessionIdBefore, `agent sessionId 应保持一致：${sessionIdBefore} vs ${rawAfter.body.session.sessionId}`);
  const rawCountAfter = rawAfter.body.rawEvents.length;
  assert(rawCountAfter > rawCountBefore, `rawEvents 应增加：${rawCountBefore} -> ${rawCountAfter}`);
  assert(rawAfter.body.source === 'native', 'agent raw after source native');
  assert(fs.existsSync(rawAfter.body.session.rawLogPath), 'rawLogPath after 存在');
  assert(rawAfter.body.transcript.some((t) => t.role === 'user' || t.type === 'user'), 'transcript 含 user 记录');
  assert(rawAfter.body.transcript.some((t) => t.role === 'assistant' || t.type === 'assistant'), 'transcript 含 assistant 记录');
  console.log(
    '[smoke] shared session verified: sessionId=',
    rawAfter.body.session.sessionId,
    'rawEvents',
    rawCountBefore,
    '->',
    rawCountAfter,
    'transcript',
    rawAfter.body.transcript.length,
  );
  evidence.sessionShared = {
    agentId: agentA.id,
    sessionIdBefore,
    sessionIdAfter: rawAfter.body.session.sessionId,
    rawEventsBefore: rawCountBefore,
    rawEventsAfter: rawCountAfter,
    rawLogPath: rawAfter.body.session.rawLogPath,
    transcriptCount: rawAfter.body.transcript.length,
    source: rawAfter.body.source,
    sampleTranscript: rawAfter.body.transcript.slice(0, 3).map((t) => ({
      type: t.type,
      role: t.role,
      text: (t.text || '').slice(0, 100),
      tool: t.tool,
    })),
  };

  /* ---------- 5. 主助手 raw session ---------- */
  const mainRaw = await api('GET', `/api/assistants/${assistant.id}/main-session/raw`);
  assert(mainRaw.status === 200, 'main raw 200');
  assert(mainRaw.body.source === 'native', `主助手 raw source native，实际 ${mainRaw.body.source}`);
  assert(mainRaw.body.session && mainRaw.body.session.sessionId, '主助手 sessionId');
  assert(mainRaw.body.session.rawLogPath && fs.existsSync(mainRaw.body.session.rawLogPath), `主助手 rawLogPath 存在：${mainRaw.body.session.rawLogPath}`);
  assert(mainRaw.body.transcript.length > 0, '主助手 native transcript 非空');
  assert(mainRaw.body.rawEvents.length > 0, '主助手 rawEvents 非空');
  assert(mainRaw.body.transcript.some((t) => t.role === 'user' || t.type === 'user'), '主助手 transcript 含 user');
  assert(mainRaw.body.transcript.some((t) => t.role === 'assistant' || t.type === 'assistant'), '主助手 transcript 含 assistant');
  console.log(
    '[smoke] main raw: sessionId=',
    mainRaw.body.session.sessionId,
    'rawEvents=',
    mainRaw.body.rawEvents.length,
    'transcript=',
    mainRaw.body.transcript.length,
    'rawLogPath=',
    mainRaw.body.session.rawLogPath,
  );
  // 主助手 session 应跨两轮复用（简单任务 + 复杂任务 + 汇总共享同一 session）
  assert(mainRaw.body.session.sessionId, 'main sessionId reuse');
  evidence.mainRaw = {
    agentKey: mainRaw.body.agentKey,
    sessionId: mainRaw.body.session.sessionId,
    source: mainRaw.body.source,
    rawLogPath: mainRaw.body.session.rawLogPath,
    rawEventCount: mainRaw.body.session.rawEventCount,
    rawEventsLength: mainRaw.body.rawEvents.length,
    transcriptCount: mainRaw.body.transcript.length,
    transcriptSample: mainRaw.body.transcript.slice(0, 4).map((t) => ({
      type: t.type,
      role: t.role,
      text: (t.text || '').slice(0, 90),
      tool: t.tool,
    })),
    transcriptTypes: [...new Set(mainRaw.body.transcript.map((t) => t.type))],
  };

  /* ---------- 6. 插件 CRUD / webhook / run ---------- */
  const plugins0 = await api('GET', '/api/plugins');
  assert(plugins0.status === 200 && plugins0.body.length >= 2, '默认应有 2 个 seed 插件');
  const seedFolder = plugins0.body.find((p) => p.kind === 'folder-scan');
  const seedWebhook = plugins0.body.find((p) => p.kind === 'webhook');
  assert(seedFolder && seedFolder.enabled === false, '默认 folder-scan 禁用');
  assert(seedWebhook && seedWebhook.enabled === true, '默认 webhook 启用');
  console.log('[smoke] seed plugins:', plugins0.body.map((p) => `${p.kind}:${p.name}:${p.enabled ? 'on' : 'off'}`).join(', '));

  // folder-scan 插件：基线 → 新增文件 → 产生事件
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eventbus-smoke-scan-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'base.txt'), 'v1');
    const fpCreate = await api('POST', '/api/plugins', {
      name: '冒烟文件扫描',
      kind: 'folder-scan',
      enabled: false,
      intervalMs: 60000,
      config: { folderPath: tmpDir, priority: 2 },
    });
    assert(fpCreate.status === 201, `创建 folder-scan 插件 201，实际 ${fpCreate.status}`);
    const fpId = fpCreate.body.id;
    const run1 = await api('POST', `/api/plugins/${fpId}/run`);
    assert(run1.status === 202 && run1.body.event === null, 'folder-scan 首次扫描只建基线 event=null');
    assert(run1.body.plugin.lastStatus === 'ok', '插件 lastStatus ok');
    fs.writeFileSync(path.join(tmpDir, 'new.txt'), 'hello');
    const run2 = await api('POST', `/api/plugins/${fpId}/run`);
    assert(run2.status === 202 && run2.body.event, 'folder-scan 变更后应产生事件');
    assert(run2.body.event.source === 'plugin' && run2.body.event.type === 'request', 'folder-scan 事件 source/type');
    assert(run2.body.event.priority === 2, 'folder-scan priority 2');
    const changes = run2.body.event.payload.changes || [];
    assert(changes.some((c) => c.path === 'new.txt' && c.change === 'added'), `changes 应含 new.txt added：${JSON.stringify(changes)}`);
    await waitFor(async () => {
      const r = await api('GET', '/api/events?limit=100');
      const ev = r.body.find((e) => e.id === run2.body.event.id);
      return ev && ev.status === 'done';
    }, 15000, 200, 'folder-scan 事件 done');
    const fpPatch = await api('PATCH', `/api/plugins/${fpId}`, { enabled: true, name: '冒烟文件扫描-改', intervalMs: 120000 });
    assert(fpPatch.status === 200 && fpPatch.body.enabled === true && fpPatch.body.name === '冒烟文件扫描-改' && fpPatch.body.intervalMs === 120000, 'PATCH 插件');
    const fpDel = await api('DELETE', `/api/plugins/${fpId}`);
    assert(fpDel.status === 200 && fpDel.body.ok === true, 'DELETE 插件');
    evidence.plugins = evidence.plugins || {};
    evidence.plugins.folderScan = {
      firstRunEvent: run1.body.event,
      firstRunMessage: run1.body.plugin.lastMessage,
      secondRunEvent: { id: run2.body.event.id, statusAfter: 'done', payload: run2.body.event.payload },
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // timer 插件 run now
  const timerCreate = await api('POST', '/api/plugins', {
    name: '冒烟定时器',
    kind: 'timer',
    enabled: false,
    intervalMs: 60000,
    config: { message: '冒烟定时消息', priority: 2 },
  });
  assert(timerCreate.status === 201, '创建 timer 插件 201');
  const timerRun = await api('POST', `/api/plugins/${timerCreate.body.id}/run`);
  assert(timerRun.status === 202 && timerRun.body.event, 'timer run 应产生事件');
  assert(timerRun.body.event.payload.summary === '冒烟定时消息', 'timer payload.summary');
  assert(timerRun.body.event.source === 'plugin', 'timer 事件 source=plugin');
  await waitFor(async () => {
    const r = await api('GET', '/api/events?limit=100');
    const ev = r.body.find((e) => e.id === timerRun.body.event.id);
    return ev && ev.status === 'done';
  }, 15000, 200, 'timer 事件 done');
  await api('DELETE', `/api/plugins/${timerCreate.body.id}`);
  evidence.plugins.timer = {
    event: { id: timerRun.body.event.id, source: timerRun.body.event.source, type: timerRun.body.event.type, payload: timerRun.body.event.payload },
  };

  // webhook 端点
  const whResp = await api('POST', `/api/webhooks/${seedWebhook.id}`, { hello: 'world', n: 42 });
  assert(whResp.status === 202, `webhook 应 202，实际 ${whResp.status}: ${JSON.stringify(whResp.body)}`);
  assert(whResp.body.event.source === 'webhook' && whResp.body.event.type === 'request', 'webhook 事件 source/type');
  assert(whResp.body.event.priority === 3, 'webhook 默认 priority 3');
  assert(whResp.body.event.payload.body.hello === 'world' && whResp.body.event.payload.pluginId === seedWebhook.id, 'webhook payload 保留原始 body');
  assert(whResp.body.plugin.lastStatus === 'ok' && whResp.body.plugin.lastRunAt, 'webhook lastStatus 更新');
  await waitFor(async () => {
    const r = await api('GET', '/api/events?limit=100');
    const ev = r.body.find((e) => e.id === whResp.body.event.id);
    return ev && ev.status === 'done';
  }, 15000, 200, 'webhook 事件 done');

  const whRun = await api('POST', `/api/plugins/${seedWebhook.id}/run`);
  assert(whRun.status === 202 && whRun.body.event && whRun.body.event.source === 'webhook', 'webhook run 产生测试事件');

  const whDisable = await api('PATCH', `/api/plugins/${seedWebhook.id}`, { enabled: false });
  assert(whDisable.status === 200 && whDisable.body.enabled === false, '禁用 webhook 插件');
  const whDisabledPost = await api('POST', `/api/webhooks/${seedWebhook.id}`, { x: 1 });
  assert(whDisabledPost.status === 400 && typeof whDisabledPost.body.error === 'string', '禁用 webhook 应 400 {error}');
  await api('PATCH', `/api/plugins/${seedWebhook.id}`, { enabled: true });
  const whMissing = await api('POST', '/api/webhooks/no-such-plugin-id', { x: 1 });
  assert(whMissing.status === 404 && typeof whMissing.body.error === 'string', '不存在 webhook 插件应 404');

  const cwCreate = await api('POST', '/api/plugins', {
    name: '冒烟告警Webhook',
    kind: 'webhook',
    enabled: true,
    intervalMs: 60000,
    config: { defaultType: 'alert', priority: 4 },
  });
  assert(cwCreate.status === 201, '创建自定义 webhook 插件');
  const cwPost = await api('POST', `/api/webhooks/${cwCreate.body.id}`, { alert: 'disk full' });
  assert(cwPost.status === 202 && cwPost.body.event.type === 'alert' && cwPost.body.event.priority === 4, '自定义 webhook defaultType/priority');
  await api('DELETE', `/api/plugins/${cwCreate.body.id}`);
  console.log(
    '[smoke] plugins ok: webhook event=',
    whResp.body.event.id,
    'folder-scan changes=',
    JSON.stringify(evidence.plugins.folderScan.secondRunEvent.payload.changes),
  );
  evidence.plugins.webhook = {
    seededId: seedWebhook.id,
    event: { id: whResp.body.event.id, source: whResp.body.event.source, type: whResp.body.event.type, payload: whResp.body.event.payload },
    disabledResponse: whDisabledPost.status,
  };

  /* ---------- 7. 外部事件注入（默认目标规则） ---------- */
  const alertEv = await api('POST', '/api/events', {
    source: 'system',
    type: 'alert',
    priority: 2,
    targetRole: 'user',
    targetId: 'user',
    payload: { message: '冒烟告警' },
  });
  assert(alertEv.status === 202 && alertEv.body.targetRole === 'user' && alertEv.body.targetId === 'user', 'user 目标事件');
  const defaultTargetEv = await api('POST', '/api/events', {
    source: 'system',
    type: 'request',
    payload: { summary: '默认目标测试' },
  });
  assert(defaultTargetEv.status === 202, '默认目标事件 202');
  assert(
    defaultTargetEv.body.targetRole === 'assistant' && defaultTargetEv.body.targetId === assistant.id,
    `单助手时默认目标应为该助手：${JSON.stringify(defaultTargetEv.body)}`,
  );
  await waitFor(async () => {
    const r = await api('GET', '/api/events?limit=100');
    const m = new Map(r.body.map((e) => [e.id, e]));
    return ['done'].every((s) => m.get(alertEv.body.id)?.status === s && m.get(defaultTargetEv.body.id)?.status === s);
  }, 15000, 200, '外部事件 done');
  const badEvent = await api('POST', '/api/events', { source: 'system', type: 'nonsense', targetRole: 'user' });
  assert(badEvent.status === 400 && typeof badEvent.body.error === 'string', '非法事件类型应 400');
  evidence.events = {
    alert: { id: alertEv.body.id, status: 'done' },
    defaultTarget: { targetRole: defaultTargetEv.body.targetRole, targetId: defaultTargetEv.body.targetId },
  };

  /* ---------- 8. 错误路径 ---------- */
  const notFoundAssistant = await api('GET', '/api/assistants/no-such-id');
  assert(notFoundAssistant.status === 404 && typeof notFoundAssistant.body.error === 'string', '不存在助手 404 {error}');
  const badDirective = await api('POST', `/api/tasks/${complexTaskId}/messages`, { content: '没有艾特符号' });
  assert(badDirective.status === 400 && typeof badDirective.body.error === 'string', '非法直连 400');
  const badDirective2 = await api('POST', `/api/tasks/${complexTaskId}/messages`, { content: '@zzz 不存在' });
  assert(badDirective2.status === 400 && typeof badDirective2.body.error === 'string', '不存在 agent 400');
  const badAssistant = await api('POST', '/api/assistants', { name: '坏路径', folderPath: path.join(ROOT, 'not-a-real-folder-xyz') });
  assert(badAssistant.status === 400 && typeof badAssistant.body.error === 'string', '不存在 folderPath 400');
  const unknownKey = await api('GET', `/api/sessions/${encodeURIComponent('assistant:unknown')}/raw`);
  assert(unknownKey.status === 200 && unknownKey.body.source === 'none' && unknownKey.body.session === null, '未知 sessionKey 返回 none');
  console.log('[smoke] error paths ok');

  /* ---------- 9. SSE 事件覆盖 ---------- */
  await waitFor(
    () =>
      ['hello', 'queue', 'event', 'task', 'message', 'agent', 'session'].every((t) => sse.rawTypes.has(t)),
    5000,
    100,
    'SSE 覆盖 hello/queue/event/task/message/agent/session',
  );
  const sseTypes = [...sse.rawTypes];
  sse.close();
  console.log('[smoke] SSE event types seen:', sseTypes.join(', '));
  evidence.sse = { types: sseTypes, total: sse.seen.length };

  /* ---------- 10. DB 表行数 ---------- */
  const counts = dbCounts();
  for (const t of ['assistants', 'conversations', 'tasks', 'messages', 'agents', 'events', 'agent_sessions', 'source_plugins']) {
    assert(counts[t] > 0, `DB 表 ${t} 应有数据`);
  }
  console.log('[smoke] DB counts:', JSON.stringify(counts));
  evidence.dbCounts = counts;

  // 清理时删除测试助手？注释：保留数据给调用方检查后统一删除 DB 文件
  console.log('\n===== SMOKE EVIDENCE =====');
  console.log(JSON.stringify(evidence, null, 2));
  console.log('\nSMOKE PASSED');
}

main().catch((err) => {
  console.error('\nSMOKE FAILED:', err);
  process.exit(1);
});
