import type { EventDraft } from '../types';

export interface Preset {
  key: string;
  label: string;
  icon: string;
  desc: string;
  build: () => EventDraft[];
}

const draft = (partial: Partial<EventDraft> & Pick<EventDraft, 'title' | 'type' | 'priority' | 'sender' | 'senderKind' | 'target' | 'targetKind'>): EventDraft => ({
  workTicks: 3,
  ...partial,
});

export const PRESETS: Preset[] = [
  {
    key: 'normal',
    label: '普通请求入队',
    icon: '📨',
    desc: '用户 → 执行 Agent（P2）',
    build: () => [
      draft({
        title: '页面渲染异常排查',
        type: 'request',
        priority: 2,
        sender: '用户',
        senderKind: 'user',
        target: 'agent-2',
        targetKind: 'agent',
        workTicks: 4,
      }),
    ],
  },
  {
    key: 'jump',
    label: '高优先级插队',
    icon: '⚡',
    desc: '外部告警（P5）直接插到队首',
    build: () => [
      draft({
        title: '支付网关超时告警',
        type: 'alert',
        priority: 5,
        sender: '外部系统',
        senderKind: 'external',
        target: 'agent-2',
        targetKind: 'agent',
        workTicks: 2,
      }),
    ],
  },
  {
    key: 'busy',
    label: 'Agent 忙碌排队',
    icon: '⏳',
    desc: '连发 3 条任务给忙碌中的执行 Agent',
    build: () => [
      draft({
        title: '订单对账脚本修复',
        type: 'task',
        priority: 3,
        sender: '外部系统',
        senderKind: 'external',
        target: 'agent-2',
        targetKind: 'agent',
        workTicks: 6,
      }),
      draft({
        title: '导出用户反馈汇总',
        type: 'request',
        priority: 2,
        sender: '用户',
        senderKind: 'user',
        target: 'agent-2',
        targetKind: 'agent',
        workTicks: 3,
      }),
      draft({
        title: '刷新缓存索引',
        type: 'task',
        priority: 4,
        sender: '外部系统',
        senderKind: 'external',
        target: 'agent-2',
        targetKind: 'agent',
        workTicks: 3,
      }),
    ],
  },
  {
    key: 'question',
    label: 'Agent 提问回流',
    icon: '❓',
    desc: '执行中提问 → 用户回复 → 再次分发',
    build: () => [
      draft({
        title: '生成季度数据报告',
        type: 'task',
        priority: 3,
        sender: '用户',
        senderKind: 'user',
        target: 'agent-1',
        targetKind: 'agent',
        workTicks: 10,
        question: '需要按哪个季度口径统计？',
      }),
    ],
  },
  {
    key: 'direct-user',
    label: '直接发给用户',
    icon: '👤',
    desc: '外部通知（P3）路由给用户',
    build: () => [
      draft({
        title: '新版本发布通知',
        type: 'request',
        priority: 3,
        sender: '外部系统',
        senderKind: 'external',
        target: 'user',
        targetKind: 'user',
        workTicks: 1,
      }),
    ],
  },
];

export const PRESET_MAP: Record<string, Preset> = Object.fromEntries(
  PRESETS.map((p) => [p.key, p]),
);

export function jumpDraft(): EventDraft {
  return draft({
    title: '生产环境延迟飙升（紧急插队）',
    type: 'alert',
    priority: 5,
    sender: '外部系统',
    senderKind: 'external',
    target: 'agent-2',
    targetKind: 'agent',
    workTicks: 2,
  });
}

const BURST_TITLES = ['同步埋点数据', '校验接口文档', '更新灰度配置'];

export function burstDrafts(count = 3): EventDraft[] {
  return Array.from({ length: count }, (_, i) =>
    draft({
      title: `${BURST_TITLES[i % BURST_TITLES.length]} #${i + 1}`,
      type: 'request',
      priority: ((i % 3) + 1) as EventDraft['priority'],
      sender: i % 2 === 0 ? '外部系统' : '用户',
      senderKind: i % 2 === 0 ? 'external' : 'user',
      target: i % 2 === 0 ? 'agent-2' : 'agent-1',
      targetKind: 'agent',
      workTicks: 3,
    }),
  );
}

/** Scripted full demo: normal enqueue → preemption → busy queue → question loop. */
export interface DemoTick {
  delay: number;
  drafts: EventDraft[];
}

export const DEMO_STEPS: DemoTick[] = [
  {
    delay: 0,
    drafts: [
      draft({
        title: '页面渲染异常排查',
        type: 'request',
        priority: 2,
        sender: '用户',
        senderKind: 'user',
        target: 'agent-2',
        targetKind: 'agent',
        workTicks: 7,
      }),
    ],
  },
  {
    // Burst of ordinary events builds a backlog in the priority queue so the
    // P5 alert below visibly overtakes them (插队).
    delay: 1400,
    drafts: [
      draft({
        title: '样式错位修复请求',
        type: 'request',
        priority: 2,
        sender: '外部系统',
        senderKind: 'external',
        target: 'agent-2',
        targetKind: 'agent',
        workTicks: 4,
      }),
      draft({
        title: '导出用户反馈汇总',
        type: 'request',
        priority: 1,
        sender: '用户',
        senderKind: 'user',
        target: 'agent-2',
        targetKind: 'agent',
        workTicks: 3,
      }),
      draft({
        title: '刷新缓存索引',
        type: 'task',
        priority: 3,
        sender: '外部系统',
        senderKind: 'external',
        target: 'agent-2',
        targetKind: 'agent',
        workTicks: 3,
      }),
    ],
  },
  {
    delay: 2400,
    drafts: [
      draft({
        title: '支付网关超时告警',
        type: 'alert',
        priority: 5,
        sender: '外部系统',
        senderKind: 'external',
        target: 'agent-2',
        targetKind: 'agent',
        workTicks: 2,
      }),
    ],
  },
  {
    delay: 4200,
    drafts: [
      draft({
        title: '生成季度数据报告',
        type: 'task',
        priority: 3,
        sender: '用户',
        senderKind: 'user',
        target: 'agent-1',
        targetKind: 'agent',
        workTicks: 10,
        question: '需要按哪个季度口径统计？',
      }),
      draft({
        title: '补充数据源配置',
        type: 'request',
        priority: 2,
        sender: '外部系统',
        senderKind: 'external',
        target: 'agent-1',
        targetKind: 'agent',
        workTicks: 3,
      }),
    ],
  },
];
