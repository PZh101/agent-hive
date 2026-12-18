import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');

let db: DatabaseSync | null = null;
let currentDbPath: string | null = null;

export function resolveDbPath(): string {
  const raw = process.env.EVENTBUS_DB || 'data/eventbus.db';
  return path.isAbsolute(raw) ? raw : path.resolve(PROJECT_ROOT, raw);
}

export function initDb(dbPath?: string): DatabaseSync {
  if (db) return db;
  const file = dbPath || resolveDbPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const d = new DatabaseSync(file);
  d.exec('PRAGMA busy_timeout = 5000;');
  const schemaPath = path.join(__dirname, 'schema.sql');
  d.exec(fs.readFileSync(schemaPath, 'utf8'));
  db = d;
  currentDbPath = file;
  return d;
}

export function getDb(): DatabaseSync {
  if (!db) initDb();
  return db as DatabaseSync;
}

export function getDbPath(): string {
  return currentDbPath || resolveDbPath();
}

export function closeDb(): void {
  if (db) {
    try {
      db.close();
    } catch {
      /* ignore */
    }
    db = null;
    currentDbPath = null;
  }
}

export function queryAll<T = Record<string, unknown>>(sql: string, params: SQLInputValue[] = []): T[] {
  const stmt = getDb().prepare(sql);
  return stmt.all(...params) as unknown as T[];
}

export function queryOne<T = Record<string, unknown>>(sql: string, params: SQLInputValue[] = []): T | undefined {
  const stmt = getDb().prepare(sql);
  return stmt.get(...params) as unknown as T | undefined;
}

export function run(sql: string, params: SQLInputValue[] = []): { changes: number; lastInsertRowid: number | bigint } {
  const stmt = getDb().prepare(sql);
  const result = stmt.run(...params);
  return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
}

export function exec(sql: string): void {
  getDb().exec(sql);
}

export function newId(): string {
  return randomUUID();
}
