import http from 'node:http';
import { closeDb, getDbPath, initDb } from '../db/index.ts';
import { listAssistants } from '../db/repositories.ts';
import { PriorityQueue } from '../core/dispatcher/priority-queue.ts';
import { EventReceiver } from '../core/receiver.ts';
import { Dispatcher } from '../core/dispatcher/dispatcher.ts';
import { Orchestrator } from '../core/orchestrator.ts';
import { registerEngine } from '../engines/registry.ts';
import { claudeCodeAdapter } from '../engines/claude-code.ts';
import { piAdapter } from '../engines/pi.ts';
import { PluginRegistry } from '../plugins/registry.ts';
import { createRequestHandler } from './api.ts';
import { closeAllSseClients } from './sse.ts';

async function main(): Promise<void> {
  initDb();
  registerEngine(claudeCodeAdapter);
  registerEngine(piAdapter);

  const queue = new PriorityQueue();
  const receiver = new EventReceiver(queue);
  const dispatcher = new Dispatcher(queue, receiver);
  receiver.setDispatcher(dispatcher);
  const orchestrator = new Orchestrator(receiver, dispatcher);
  dispatcher.setHandlers(orchestrator);

  const plugins = new PluginRegistry({
    emitEvent: (input) => receiver.enqueue(input),
    listAssistants: () => listAssistants(),
  });
  plugins.init();

  const handler = createRequestHandler({
    receiver,
    orchestrator,
    plugins,
    dbPath: getDbPath(),
  });
  const server = http.createServer(handler);
  const port = Number(process.env.PORT) || 8787;
  const host = '127.0.0.1';

  await new Promise<void>((resolve, reject) => {
    server.once('error', (err) => reject(err));
    server.listen(port, host, () => resolve());
  });
  console.log(`[eventbus] server listening on http://${host}:${port} (db: ${getDbPath()})`);

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[eventbus] ${signal} received, shutting down...`);
    try {
      plugins.stopAll();
    } catch {
      /* ignore */
    }
    dispatcher.stop();
    closeAllSseClients();
    const timer = setTimeout(() => {
      closeDb();
      process.exit(0);
    }, 1500);
    timer.unref?.();
    server.close(() => {
      closeDb();
      process.exit(0);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('uncaughtException', (err) => {
    console.error('[eventbus] uncaughtException:', err);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[eventbus] unhandledRejection:', reason);
  });
}

main().catch((err) => {
  console.error('[eventbus] 启动失败：', err);
  process.exit(1);
});
