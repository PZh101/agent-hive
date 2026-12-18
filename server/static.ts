import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { PROJECT_ROOT } from '../db/index.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

const DIST_DIR = path.join(PROJECT_ROOT, 'dist');
const INDEX_HTML = path.join(DIST_DIR, 'index.html');

function sendNotFound(res: ServerResponse): void {
  const msg = '前端尚未构建：请先运行 npm run build，或使用 vite dev 开发服务器 (http://localhost:5173)。';
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(msg);
}

export function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): void {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }
  if (!fs.existsSync(INDEX_HTML)) {
    sendNotFound(res);
    return;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }
  if (decoded.includes('\0')) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }
  const rel = decoded === '/' ? '/index.html' : decoded;
  const candidate = path.resolve(DIST_DIR, `.${rel}`);
  const distRoot = path.resolve(DIST_DIR);
  const inside = candidate === distRoot || candidate.startsWith(distRoot + path.sep);
  let filePath: string | null = null;
  if (inside && fs.existsSync(candidate)) {
    try {
      if (fs.statSync(candidate).isFile()) filePath = candidate;
    } catch {
      /* ignore */
    }
  }
  if (!filePath) {
    // 未知路径回退 index.html（SPA 路由）
    filePath = INDEX_HTML;
  }
  let data: Buffer;
  try {
    data = fs.readFileSync(filePath);
  } catch {
    sendNotFound(res);
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const headers: Record<string, string> = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': String(data.length),
    'Cache-Control': filePath === INDEX_HTML ? 'no-cache' : 'public, max-age=3600',
  };
  res.writeHead(200, headers);
  if (method === 'HEAD') res.end();
  else res.end(data);
}
