import { useEffect, useMemo, useRef, useState } from 'react';
import type { Assistant, AssistantInput, EngineId, HarnessConfig } from '../../types/index.ts';
import { api, errorMessage, type FsListResult } from './api';
import EngineSelector from './EngineSelector';
import {
  BotIcon,
  CloseIcon,
  FolderIcon,
  RefreshIcon,
  TrashIcon,
  ChevronRightIcon,
} from './icons';
import { splitSkills, validateMcpConfig } from './util';

export interface AssistantFormModalProps {
  /** 传入则为编辑模式，否则为新建 */
  assistant?: Assistant;
  /** 关闭过渡中（由父级延迟卸载） */
  closing?: boolean;
  onClose: () => void;
  onSaved: (assistant: Assistant, created: boolean) => void;
  onDeleted?: (id: string) => void;
}

interface FolderBrowserModalProps {
  initialPath?: string;
  closing?: boolean;
  onCancel: () => void;
  onSelect: (path: string) => void;
}

function FolderBrowserModal({ initialPath, closing = false, onCancel, onSelect }: FolderBrowserModalProps) {
  const [data, setData] = useState<FsListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const start = initialPath?.trim() ?? '';
    setLoading(true);
    setError(null);
    setNotice(null);
    const run = async () => {
      try {
        const res = await api.listFs(start || undefined);
        if (!cancelled) setData(res);
      } catch (err) {
        if (cancelled) return;
        if (start) {
          try {
            const fallback = await api.listFs();
            if (cancelled) return;
            setData(fallback);
            setNotice('原路径不可用，已打开默认目录');
          } catch (err2) {
            if (!cancelled) setError(errorMessage(err2));
          }
        } else {
          setError(errorMessage(err));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [initialPath, reloadTick]);

  const navigate = async (path?: string) => {
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.listFs(path);
      setData(res);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => { try { window.removeEventListener('keydown', onKey); } catch { /* 某些扩展会劫持 removeEventListener */ } };
  }, [onCancel]);

  return (
    <div
      className={`wb-modal-backdrop wb-folder-backdrop${closing ? ' wb-closing' : ''}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !closing) onCancel();
      }}
    >
      <div className="wb-modal wb-folder-modal" role="dialog" aria-modal="true" aria-label="浏览文件夹">
        <div className="wb-modal-head">
          <div className="wb-modal-title-wrap">
            <h3>
              <FolderIcon size={17} /> 浏览文件夹
            </h3>
            <div className="wb-modal-sub">逐级进入子目录，选择要绑定给助手的本地工作空间</div>
          </div>
          <button type="button" className="wb-icon-btn" onClick={onCancel} title="关闭">
            <CloseIcon size={16} />
          </button>
        </div>

        <div className="wb-folder-bar">
          <span className="wb-folder-current" title={data?.path ?? ''}>
            <FolderIcon size={14} />
            <code>{data?.path ?? '正在读取…'}</code>
          </span>
          <button
            type="button"
            className="wb-btn wb-btn-sm"
            disabled={!data?.parent || loading}
            onClick={() => {
              if (data?.parent) void navigate(data.parent);
            }}
            title={data?.parent ? `前往上一级：${data.parent}` : '已经是根目录'}
          >
            上一级
          </button>
        </div>

        <div className="wb-modal-body wb-folder-body">
          {notice && <div className="wb-notice-inline">{notice}</div>}
          {loading ? (
            <div className="wb-loading-inline">
              <span className="wb-spinner" /> 正在读取目录…
            </div>
          ) : error ? (
            <div className="wb-error-card">
              <div>目录读取失败：{error}</div>
              <button type="button" className="wb-btn wb-btn-sm" onClick={() => setReloadTick((t) => t + 1)}>
                <RefreshIcon size={13} /> 重试
              </button>
            </div>
          ) : data && data.dirs.length > 0 ? (
            <div className="wb-dir-list">
              {data.dirs.map((dir) => (
                <button
                  key={dir.path}
                  type="button"
                  className="wb-dir-item"
                  onClick={() => void navigate(dir.path)}
                  title={dir.path}
                >
                  <FolderIcon size={15} />
                  <span className="wb-dir-name">{dir.name}</span>
                  <ChevronRightIcon size={14} className="wb-dir-arrow" />
                </button>
              ))}
            </div>
          ) : (
            <div className="wb-empty wb-empty-sm">此文件夹下没有子目录，可直接选择当前文件夹</div>
          )}
        </div>

        <div className="wb-modal-foot">
          <div className="wb-foot-left">
            <span className="wb-foot-hint">当前选择：{data?.path ?? '—'}</span>
          </div>
          <button type="button" className="wb-btn" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="wb-btn wb-btn-primary"
            disabled={!data || loading}
            onClick={() => {
              if (data) onSelect(data.path);
            }}
          >
            选择当前文件夹
          </button>
        </div>
      </div>
    </div>
  );
}

export default function AssistantFormModal({
  assistant,
  closing = false,
  onClose,
  onSaved,
  onDeleted,
}: AssistantFormModalProps) {
  const editing = Boolean(assistant);
  const [name, setName] = useState(assistant?.name ?? '');
  const [description, setDescription] = useState(assistant?.description ?? '');
  const [folderPath, setFolderPath] = useState(assistant?.folderPath ?? '');
  const [engine, setEngine] = useState<EngineId>(assistant?.engine ?? 'claude-code');
  const [systemPrompt, setSystemPrompt] = useState(assistant?.harness.systemPrompt ?? '');
  const [skillsText, setSkillsText] = useState((assistant?.harness.skills ?? []).join(', '));
  const [mcpConfig, setMcpConfig] = useState(assistant?.harness.mcpConfig ?? '');
  const [model, setModel] = useState(assistant?.harness.model ?? '');

  const [browserOpen, setBrowserOpen] = useState(false);
  const [browserClosing, setBrowserClosing] = useState(false);
  const browserTimerRef = useRef<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [folderInvalid, setFolderInvalid] = useState(false);
  const [nameInvalid, setNameInvalid] = useState(false);

  const mcpCheck = useMemo(() => validateMcpConfig(mcpConfig), [mcpConfig]);
  const skillList = useMemo(() => splitSkills(skillsText), [skillsText]);

  useEffect(() => {
    return () => {
      if (browserTimerRef.current !== null) window.clearTimeout(browserTimerRef.current);
    };
  }, []);

  const openBrowser = () => {
    if (browserTimerRef.current !== null) {
      window.clearTimeout(browserTimerRef.current);
      browserTimerRef.current = null;
    }
    setBrowserClosing(false);
    setBrowserOpen(true);
  };

  const closeBrowser = () => {
    if (browserTimerRef.current !== null) return;
    setBrowserClosing(true);
    browserTimerRef.current = window.setTimeout(() => {
      browserTimerRef.current = null;
      setBrowserClosing(false);
      setBrowserOpen(false);
    }, 170);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !browserOpen && !saving && !deleting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => { try { window.removeEventListener('keydown', onKey); } catch { /* 某些扩展会劫持 removeEventListener */ } };
  }, [browserOpen, saving, deleting, onClose]);

  const handleSubmit = async () => {
    const trimmedName = name.trim();
    const trimmedFolder = folderPath.trim();
    setNameInvalid(!trimmedName);
    setFolderInvalid(!trimmedFolder);
    setError(null);

    if (!trimmedName) {
      setError('请输入助手名称');
      return;
    }
    if (!trimmedFolder) {
      setError('请先绑定一个本地文件夹（可点击"浏览文件夹"选择）');
      return;
    }
    const check = validateMcpConfig(mcpConfig);
    if (!check.ok) {
      setError(`MCP Config 校验失败：${check.message}`);
      return;
    }

    const harness: HarnessConfig = {
      systemPrompt,
      skills: skillList,
      mcpConfig: mcpConfig.trim(),
    };
    if (model.trim()) harness.model = model.trim();

    const payload: AssistantInput = {
      name: trimmedName,
      description: description.trim(),
      folderPath: trimmedFolder,
      engine,
      harness,
    };

    setSaving(true);
    try {
      if (assistant) {
        const updated = await api.updateAssistant(assistant.id, payload);
        onSaved(updated, false);
      } else {
        const created = await api.createAssistant(payload);
        onSaved(created, true);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!assistant || !onDeleted) return;
    const ok = window.confirm(`确定删除助手"${assistant.name}"吗？该操作不可恢复。`);
    if (!ok) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteAssistant(assistant.id);
      onDeleted(assistant.id);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setDeleting(false);
    }
  };

  const busy = saving || deleting;

  return (
    <>
      <div
        className={`wb-modal-backdrop${closing ? ' wb-closing' : ''}`}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && !busy && !closing) onClose();
        }}
      >
        <div className="wb-modal wb-assistant-modal" role="dialog" aria-modal="true" aria-label={editing ? '编辑助手' : '新建助手'}>
          <div className="wb-modal-head">
            <div className="wb-modal-title-wrap">
              <h3>
                <BotIcon size={18} /> {editing ? '编辑助手' : '新建助手'}
              </h3>
              <div className="wb-modal-sub">
                {editing ? '修改名称、绑定文件夹、引擎与 Harness 配置' : '创建一个绑定本地文件夹的智能体助手'}
              </div>
            </div>
            <button type="button" className="wb-icon-btn" onClick={onClose} disabled={busy} title="关闭">
              <CloseIcon size={16} />
            </button>
          </div>

          <div className="wb-modal-body">
            {error && (
              <div className="wb-form-error" role="alert">
                {error}
              </div>
            )}

            <section className="wb-form-section">
              <h4 className="wb-form-section-title">基础信息</h4>
              <div className="wb-field-row">
                <label className="wb-field">
                  <span className="wb-label">
                    名称 <em>*</em>
                  </span>
                  <input
                    className={`wb-input${nameInvalid ? ' invalid' : ''}`}
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      if (nameInvalid) setNameInvalid(false);
                    }}
                    placeholder="例如：代码分析助手 / 文档研究员"
                    autoFocus
                  />
                </label>
                <label className="wb-field">
                  <span className="wb-label">描述</span>
                  <input
                    className="wb-input"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="一句话描述这位助手的职责"
                  />
                </label>
              </div>

              <label className="wb-field">
                <span className="wb-label">
                  绑定本地文件夹 <em>*</em>
                </span>
                <div className="wb-input-row">
                  <input
                    className={`wb-input wb-mono${folderInvalid ? ' invalid' : ''}`}
                    value={folderPath}
                    onChange={(e) => {
                      setFolderPath(e.target.value);
                      if (folderInvalid) setFolderInvalid(false);
                    }}
                    placeholder="例如：D:\code\my-workspace（需为存在的绝对路径）"
                  />
                  <button
                    type="button"
                    className="wb-btn"
                    onClick={openBrowser}
                    disabled={busy}
                  >
                    <FolderIcon size={15} /> 浏览文件夹
                  </button>
                </div>
                {folderInvalid ? (
                  <span className="wb-field-error">文件夹路径不能为空</span>
                ) : (
                  <span className="wb-field-hint">子智能体将在此工作目录内执行任务，并可读写文件。</span>
                )}
              </label>
            </section>

            <section className="wb-form-section">
              <h4 className="wb-form-section-title">执行引擎</h4>
              <EngineSelector value={engine} onChange={setEngine} disabled={busy} />
              <span className="wb-field-hint">
                引擎决定主助手与子智能体实际调用的 CLI；切换后可在对话输入框下方随时再切换。
              </span>
            </section>

            <section className="wb-form-section">
              <h4 className="wb-form-section-title">Harness 配置</h4>

              <label className="wb-field">
                <span className="wb-label">System Prompt</span>
                <textarea
                  className="wb-textarea"
                  rows={4}
                  value={systemPrompt}
                  onChange={(e) => setSystemPrompt(e.target.value)}
                  placeholder="附加给引擎的系统提示词，例如：你是一名严谨的工程助手，回答简洁、面向用户…"
                />
              </label>

              <div className="wb-field-row">
                <label className="wb-field wb-grow">
                  <span className="wb-label">Skills（逗号分隔）</span>
                  <input
                    className="wb-input"
                    value={skillsText}
                    onChange={(e) => setSkillsText(e.target.value)}
                    placeholder="例如：code-review, testing, doc-summary"
                  />
                  {skillList.length > 0 && (
                    <span className="wb-skill-preview">
                      {skillList.map((s) => (
                        <span key={s} className="wb-skill-chip">
                          {s}
                        </span>
                      ))}
                    </span>
                  )}
                </label>
                <label className="wb-field wb-model-field">
                  <span className="wb-label">模型（可选）</span>
                  <input
                    className="wb-input wb-mono"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="留空使用引擎默认"
                  />
                </label>
              </div>

              <label className="wb-field">
                <span className="wb-label">MCP Config（JSON）</span>
                <textarea
                  className={`wb-textarea wb-mono${!mcpCheck.ok ? ' invalid' : ''}`}
                  rows={4}
                  value={mcpConfig}
                  onChange={(e) => setMcpConfig(e.target.value)}
                  placeholder={'{"mcpServers": {"filesystem": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]}}}'}
                  spellCheck={false}
                />
                <span className={`wb-field-hint ${mcpCheck.ok ? (mcpCheck.empty ? '' : 'ok') : 'err'}`}>
                  {mcpCheck.message}
                </span>
              </label>
            </section>
          </div>

          <div className="wb-modal-foot">
            <div className="wb-foot-left">
              {editing && onDeleted && (
                <button
                  type="button"
                  className="wb-btn wb-btn-danger"
                  onClick={() => void handleDelete()}
                  disabled={busy}
                >
                  <TrashIcon size={14} /> {deleting ? '删除中…' : '删除助手'}
                </button>
              )}
            </div>
            <button type="button" className="wb-btn" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button
              type="button"
              className="wb-btn wb-btn-primary"
              onClick={() => void handleSubmit()}
              disabled={busy || (!mcpCheck.ok && mcpConfig.trim() !== '')}
            >
              {saving ? '保存中…' : editing ? '保存修改' : '创建助手'}
            </button>
          </div>
        </div>
      </div>

      {browserOpen && (
        <FolderBrowserModal
          initialPath={folderPath.trim() || undefined}
          closing={browserClosing}
          onCancel={closeBrowser}
          onSelect={(path) => {
            setFolderPath(path);
            setFolderInvalid(false);
            closeBrowser();
          }}
        />
      )}
    </>
  );
}
