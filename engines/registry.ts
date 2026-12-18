import type { EngineAdapter, EngineId } from '../types/index.ts';

const adapters = new Map<EngineId, EngineAdapter>();

export function registerEngine(adapter: EngineAdapter): void {
  adapters.set(adapter.id, adapter);
}

export function getEngine(id: EngineId): EngineAdapter {
  const adapter = adapters.get(id);
  if (!adapter) {
    throw new Error(`未知引擎：${String(id)}`);
  }
  return adapter;
}

export function hasEngine(id: string): id is EngineId {
  return adapters.has(id as EngineId);
}

export function listEngines(): EngineAdapter[] {
  return [...adapters.values()];
}
