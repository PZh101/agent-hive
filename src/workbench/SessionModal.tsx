import { useCallback, useEffect, useMemo, useState } from 'react';
import type { RawTranscriptEntry, RawSessionSource, SessionRawView } from '../../types/index.ts';
import { api, errorMessage } from './api';
import { CloseIcon, RefreshIcon, SessionIcon } from './icons';
import { formatDateTime, prettyJson } from './util';

export interface SessionModalProps {
  agentKey: string;
  title?: string;
  closing?: boolean;
  onClose: () => void;
}

const SOURCE_LABEL: Record<RawSessionSource, string> = {
  native: '原生 JSONL',
  db: 'DB 捕获事件',
  none: '无记录',
};

const MAX_RAW_EVENTS = 120;

function sourceTone(source: RawSessionSource): string {
  if (source === 'native') return 'green';
  if (source === 'db') return 'sky';
  return 'idle';
}

export default function SessionModal({ agentKey, title, closing = false, onClose }: SessionModalProps) {
  const [data, setData] = useState<SessionRawView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [showRawEvents, setShowRawEvents] = useState(false);
  const [rawLimit, setRawLimit] = useState(MAX_RAW_EVENTS);

  useEffect(() => {
    setExpanded({});
    setShowRawEvents(false);
    setRawLimit(MAX_RAW_EVENTS);
  }, [agentKey]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const run = async () => {
      try {
        const res = await api.getSessionRaw(agentKey);
        if (!cancelled) setData(res);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [agentKey, reloadTick]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => { try { window.removeEventListener('keydown', onKey); } catch { /* 某些扩展会劫持 removeEventListener */ } };
  }, [onClose]);

  const toggleEntry = useCallback((index: number) => {
    setExpanded((prev) => ({ ...prev, [index]: !prev[index] }));
  }, []);

  const session = data?.session ?? null;
  const transcript: RawTranscriptEntry[] = data?.transcript ?? [];
  const rawEvents: unknown[] = data?.rawEvents ?? [];
  const source: RawSessionSource = data?.source ?? 'none';
  const isEmpty = source === 'none' && !session && transcript.length === 0 && rawEvents.length === 0;

  const rawPreview = useMemo(() => rawEvents.slice(0, rawLimit), [rawEvents, rawLimit]);

  return (
    <div
      className={`wb-modal-backdrop wb-session-backdrop${closing ? ' wb-closing' : ''}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !closing) onClose();
      }}
    >
      <div className="wb-modal wb-session-modal" role="dialog" aria-modal="true" aria-label="底层 Session 查看器">
        <div className="wb-modal-head">
          <div className="wb-modal-title-wrap">
            <h3>
              <SessionIcon size={18} /> 底层 Session
            </h3>
            <div className="wb-modal-sub">
              {title ? <span className="wb-session-title">{title}</span> : null}
              <code className="wb-agent-key" title={agentKey}>
                {agentKey}
              </code>
            </div>
          </div>
          <div className="wb-modal-actions">
            <button
              type="button"
              className="wb-btn wb-btn-sm"
              onClick={() => setReloadTick((t) => t + 1)}
              disabled={loading}
              title="重新读取最新 Session 与日志"
            >
              <RefreshIcon size={14} /> 刷新
            </button>
            <button type="button" className="wb-icon-btn" onClick={onClose} title="关闭">
              <CloseIcon size={16} />
            </button>
          </div>
        </div>

        <div className="wb-modal-body">
          {loading && !data ? (
            <div className="wb-loading-inline">
              <span className="wb-spinner" /> 正在读取原始 Session…
            </div>
          ) : error ? (
            <div className="wb-error-card">
              <div>读取 Session 失败：{error}</div>
              <button type="button" className="wb-btn wb-btn-sm" onClick={() => setReloadTick((t) => t + 1)}>
                <RefreshIcon size={13} /> 重试
              </button>
            </div>
          ) : data ? (
            <>
              <div className="wb-session-meta">
                <div className="wb-meta-item">
                  <span className="wb-meta-label">数据来源 Source</span>
                  <span className={`wb-source-badge tone-${sourceTone(source)}`}>
                    <b>{source}</b> · {SOURCE_LABEL[source]}
                  </span>
                </div>
                <div className="wb-meta-item">
                  <span className="wb-meta-label">引擎 Engine</span>
                  <span className="wb-meta-value">{session?.engine ?? '—'}</span>
                </div>
                <div className="wb-meta-item wb-meta-wide">
                  <span className="wb-meta-label">Session ID</span>
                  <code className="wb-meta-code">{session?.sessionId ?? '—'}</code>
                </div>
                <div className="wb-meta-item wb-meta-wide">
                  <span className="wb-meta-label">工作目录 cwd</span>
                  <code className="wb-meta-code">{session?.cwd ?? '—'}</code>
                </div>
                <div className="wb-meta-item wb-meta-wide">
                  <span className="wb-meta-label">原始日志 rawLogPath</span>
                  <code className="wb-meta-code">{session?.rawLogPath ?? '—'}</code>
                </div>
                <div className="wb-meta-item">
                  <span className="wb-meta-label">最近更新</span>
                  <span className="wb-meta-value">{formatDateTime(session?.updatedAt)}</span>
                </div>
                <div className="wb-meta-item">
                  <span className="wb-meta-label">捕获事件 Raw Events</span>
                  <span className="wb-meta-value">{rawEvents.length} 条</span>
                </div>
              </div>

              {isEmpty ? (
                <div className="wb-empty">
                  <div className="wb-empty-icon">
                    <SessionIcon size={24} />
                  </div>
                  <div className="wb-empty-title">该智能体尚未产生引擎记录</div>
                  <div className="wb-empty-desc">
                    当主助手或子智能体完成一次引擎调用后，这里会展示真实的 Claude Code / Pi 原始会话记录。
                  </div>
                </div>
              ) : (
                <>
                  <section className="wb-session-section">
                    <div className="wb-sec-head">
                      <h4>Transcript 对话记录</h4>
                      <span className="wb-count">{transcript.length} 条</span>
                      {source === 'native' && <span className="wb-tag wb-tag-green">原生 JSONL</span>}
                      {source === 'db' && <span className="wb-tag wb-tag-sky">由流事件提取</span>}
                    </div>
                    {transcript.length === 0 ? (
                      <div className="wb-empty wb-empty-sm">
                        暂无 transcript 记录（{rawEvents.length > 0 ? '可查看下方 rawEvents' : '该会话尚未写入文本消息'}）
                      </div>
                    ) : (
                      <div className="wb-transcript">
                        {transcript.map((entry) => {
                          const open = Boolean(expanded[entry.index]);
                          return (
                            <div key={entry.index} className={`wb-tr-entry${open ? ' open' : ''}${entry.tool ? ' has-tool' : ''}`}>
                              <button
                                type="button"
                                className="wb-tr-row"
                                onClick={() => toggleEntry(entry.index)}
                                aria-expanded={open}
                                title={open ? '收起原始 JSON' : '展开查看原始 JSON'}
                              >
                                <span className="wb-tr-idx">#{entry.index + 1}</span>
                                <span className="wb-tr-type">{entry.type || 'entry'}</span>
                                {entry.role && <span className={`wb-tr-role wb-tr-role-${entry.role}`}>{entry.role}</span>}
                                {entry.tool && <span className="wb-tr-tool">tool · {entry.tool}</span>}
                                <span className="wb-tr-time">{entry.timestamp ? formatDateTime(entry.timestamp) : ''}</span>
                                <span className="wb-tr-caret" aria-hidden="true">
                                  {open ? '▾' : '▸'}
                                </span>
                              </button>
                              {entry.text && <div className="wb-tr-text">{entry.text}</div>}
                              {open && (
                                <pre className="wb-json" tabIndex={0}>
                                  {prettyJson(entry.raw)}
                                </pre>
                              )}
                              {!entry.text && !open && (
                                <div className="wb-tr-nolabel">点击展开查看原始 JSON</div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  <section className="wb-session-section">
                    <div className="wb-sec-head">
                      <h4>Raw Events 原始流事件</h4>
                      <span className="wb-count">{rawEvents.length} 条</span>
                      <button
                        type="button"
                        className="wb-link-btn"
                        onClick={() => setShowRawEvents((v) => !v)}
                      >
                        {showRawEvents ? '收起列表' : '展开列表'}
                      </button>
                    </div>
                    {showRawEvents &&
                      (rawEvents.length === 0 ? (
                        <div className="wb-empty wb-empty-sm">暂无捕获的 rawEvents</div>
                      ) : (
                        <>
                          <div className="wb-raw-list">
                            {rawPreview.map((evt, i) => (
                              <div key={i} className="wb-raw-item">
                                <div className="wb-raw-idx">#{i + 1}</div>
                                <pre className="wb-json">{prettyJson(evt)}</pre>
                              </div>
                            ))}
                          </div>
                          {rawEvents.length > rawLimit && (
                            <button
                              type="button"
                              className="wb-btn wb-btn-sm wb-more-btn"
                              onClick={() => setRawLimit((n) => n + MAX_RAW_EVENTS)}
                            >
                              再加载 {Math.min(MAX_RAW_EVENTS, rawEvents.length - rawLimit)} 条（剩余{' '}
                              {rawEvents.length - rawLimit} 条）
                            </button>
                          )}
                        </>
                      ))}
                  </section>
                </>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
