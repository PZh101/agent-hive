import { useCallback, useEffect, useRef, useState } from 'react';
import type { EngineState, EventDraft } from './types';
import { createInitialState, injectEvents, tickEngine } from './engine/simulator';
import { DEMO_STEPS } from './engine/presets';
import { Canvas } from './components/Canvas';
import { TriggerConsole } from './components/TriggerConsole';
import { Timeline } from './components/Timeline';

const BASE_INTERVAL = 700;
const SPEEDS = [0.5, 1, 2];

export interface DemoAppProps {
  onOpenWorkbench?: () => void;
}

export default function DemoApp({ onOpenWorkbench }: DemoAppProps) {
  const [state, setState] = useState<EngineState>(() => createInitialState());
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [demoRunning, setDemoRunning] = useState(false);
  const demoTimers = useRef<number[]>([]);

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setState((s) => tickEngine(s));
    }, BASE_INTERVAL / speed);
    return () => window.clearInterval(id);
  }, [playing, speed]);

  useEffect(() => {
    return () => {
      demoTimers.current.forEach((id) => window.clearTimeout(id));
    };
  }, []);

  const clearDemoTimers = useCallback(() => {
    demoTimers.current.forEach((id) => window.clearTimeout(id));
    demoTimers.current = [];
    setDemoRunning(false);
  }, []);

  const handleInject = useCallback((drafts: EventDraft[]) => {
    setState((s) => injectEvents(s, drafts));
    setPlaying(true);
  }, []);

  const startDemo = () => {
    clearDemoTimers();
    setState(createInitialState());
    setPlaying(true);
    DEMO_STEPS.forEach((step) => {
      const id = window.setTimeout(() => {
        setState((s) => injectEvents(s, step.drafts));
      }, step.delay + 150);
      demoTimers.current.push(id);
    });
    setDemoRunning(true);
    const endId = window.setTimeout(() => {
      setDemoRunning(false);
    }, 22000);
    demoTimers.current.push(endId);
  };

  const reset = () => {
    clearDemoTimers();
    setState(createInitialState());
    setPlaying(true);
  };

  const activeAgents = state.agents.filter((a) => a.status !== 'idle').length;
  const dispatching = state.dispatcher ? 1 : 0;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="brand-logo">⚡</div>
          <div>
            <h1 className="brand-title">EventBus 事件流转演示</h1>
            <p className="brand-sub">
              多源接入 → 优先队列插队 → Dispatcher 路由 → Agent / 用户状态机 → 提问回流闭环
            </p>
          </div>
        </div>

        <div className="stats-row">
          <div className="stat-chip">
            <span className="stat-label">回合</span>
            <span className="stat-value">#{state.tick}</span>
          </div>
          <div className="stat-chip">
            <span className="stat-label">优先队列</span>
            <span className="stat-value accent-sky">{state.queue.length}</span>
          </div>
          <div className="stat-chip">
            <span className="stat-label">处理中</span>
            <span className="stat-value accent-amber">{activeAgents + dispatching}</span>
          </div>
          <div className="stat-chip">
            <span className="stat-label">已完成</span>
            <span className="stat-value accent-green">{state.stats.completed}</span>
          </div>
          <div className="stat-chip">
            <span className="stat-label">插队次数</span>
            <span className="stat-value accent-rose">{state.stats.jumped}</span>
          </div>
          <div className="stat-chip">
            <span className="stat-label">提问回流</span>
            <span className="stat-value accent-violet">{state.stats.questions}</span>
          </div>
        </div>

        <div className="controls">
          <button type="button" className="ctrl-btn primary" onClick={startDemo}>
            {demoRunning ? '🔁 重新演示' : '▶ 自动演示'}
          </button>
          <button type="button" className="ctrl-btn" onClick={() => setPlaying((p) => !p)}>
            {playing ? '⏸ 暂停' : '▶ 继续'}
          </button>
          <button type="button" className="ctrl-btn" onClick={reset}>
            ↺ 重置
          </button>
          <button type="button" className="ctrl-btn" onClick={onOpenWorkbench}>
            🤖 多智能体工作台
          </button>
          <div className="speed-group" role="group" aria-label="模拟速度">
            {SPEEDS.map((sp) => (
              <button
                key={sp}
                type="button"
                className={`speed-btn${speed === sp ? ' active' : ''}`}
                onClick={() => setSpeed(sp)}
              >
                {sp}×
              </button>
            ))}
          </div>
        </div>
      </header>

      <Canvas state={state} />

      <div className="bottom-grid">
        <TriggerConsole onInject={handleInject} />
        <Timeline log={state.log} />
      </div>
    </div>
  );
}
