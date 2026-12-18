// 同时启动后端（server/index.ts）与 Vite 开发服务器
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const backend = spawn(
  process.execPath,
  ['--disable-warning=ExperimentalWarning', path.join(root, 'server', 'index.ts')],
  { cwd: root, stdio: 'inherit', env: process.env },
);

const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
const vite = spawn(process.execPath, [viteBin], { cwd: root, stdio: 'inherit', env: process.env });

let exiting = false;
function killAll(code = 0) {
  if (exiting) return;
  exiting = true;
  for (const child of [backend, vite]) {
    if (child && !child.killed) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
  }
  process.exit(code);
}

backend.on('exit', (code) => {
  if (!exiting) {
    console.error(`[dev-all] 后端退出（code=${code}）`);
    killAll(code ?? 1);
  }
});
vite.on('exit', (code) => {
  if (!exiting) {
    console.error(`[dev-all] vite 退出（code=${code}）`);
    killAll(code ?? 1);
  }
});
process.on('SIGINT', () => killAll(0));
process.on('SIGTERM', () => killAll(0));
