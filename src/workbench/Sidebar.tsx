import type { Assistant } from '../../types/index.ts';
import { EngineIcon } from './EngineSelector';
import { EditIcon, FolderIcon, PlusIcon, RefreshIcon } from './icons';
import { ENGINE_META } from '../../types/index.ts';

export interface SidebarProps {
  assistants: Assistant[];
  selectedId: string | null;
  loading: boolean;
  error: string | null;
  open: boolean;
  onSelect: (id: string) => void;
  onNew: () => void;
  onEdit: (assistant: Assistant) => void;
  onRetry: () => void;
}

function avatarLabel(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'A';
  return Array.from(trimmed)[0]?.toUpperCase() ?? 'A';
}

export default function Sidebar({
  assistants,
  selectedId,
  loading,
  error,
  open,
  onSelect,
  onNew,
  onEdit,
  onRetry,
}: SidebarProps) {
  return (
    <aside className={`wb-side${open ? '' : ' wb-side-collapsed'}`} aria-label="助手列表">
      <div className="wb-side-head">
        <div className="wb-side-head-text">
          <div className="wb-side-title">助手</div>
          <div className="wb-side-sub">多智能体工作台 · {assistants.length} 个</div>
        </div>
        <button type="button" className="wb-btn wb-btn-primary wb-btn-sm" onClick={onNew} title="新建助手">
          <PlusIcon size={14} /> 新建
        </button>
      </div>

      <div className="wb-side-list">
        {loading && assistants.length === 0 && (
          <div className="wb-side-skeleton" aria-hidden="true">
            <div className="wb-skel-row" />
            <div className="wb-skel-row" />
            <div className="wb-skel-row" />
          </div>
        )}

        {!loading && error && assistants.length === 0 && (
          <div className="wb-side-error">
            <div className="wb-side-error-title">无法加载助手列表</div>
            <div className="wb-side-error-msg">{error}</div>
            <button type="button" className="wb-btn wb-btn-sm" onClick={onRetry}>
              <RefreshIcon size={13} /> 重试
            </button>
          </div>
        )}

        {!loading && !error && assistants.length === 0 && (
          <div className="wb-side-empty">
            <div className="wb-side-empty-icon">🤖</div>
            <div className="wb-side-empty-title">还没有助手</div>
            <div className="wb-side-empty-desc">创建第一个助手，绑定本地文件夹并配置引擎与 Harness。</div>
            <button type="button" className="wb-btn wb-btn-primary wb-btn-sm" onClick={onNew}>
              <PlusIcon size={14} /> 创建助手
            </button>
          </div>
        )}

        {assistants.map((assistant) => {
          const active = assistant.id === selectedId;
          const meta = ENGINE_META[assistant.engine] ?? { name: assistant.engine, vendor: '' };
          return (
            <div
              key={assistant.id}
              className={`wb-assistant-item${active ? ' active' : ''}`}
              role="button"
              tabIndex={0}
              onClick={() => onSelect(assistant.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelect(assistant.id);
                }
              }}
              title={assistant.description || assistant.name}
            >
              <div className="wb-assistant-avatar" aria-hidden="true">
                {avatarLabel(assistant.name)}
              </div>
              <div className="wb-assistant-info">
                <div className="wb-assistant-name-row">
                  <span className="wb-assistant-name">{assistant.name}</span>
                  <span className={`wb-engine-mini wb-engine-mini-${assistant.engine}`} title={`${meta.name} · ${meta.vendor}`}>
                    <EngineIcon id={assistant.engine} size={12} />
                    <span>{meta.name}</span>
                  </span>
                </div>
                {assistant.description && <div className="wb-assistant-desc">{assistant.description}</div>}
                <div className="wb-assistant-folder" title={assistant.folderPath}>
                  <FolderIcon size={11} />
                  <span>{assistant.folderPath}</span>
                </div>
              </div>
              <button
                type="button"
                className="wb-icon-btn wb-assistant-edit"
                title="编辑助手"
                onClick={(e) => {
                  e.stopPropagation();
                  onEdit(assistant);
                }}
              >
                <EditIcon size={14} />
              </button>
            </div>
          );
        })}
      </div>

      <div className="wb-side-foot">
        <div className="wb-side-foot-card">
          <div className="wb-side-foot-title">A / B 双窗口</div>
          <div className="wb-side-foot-text">
            <b>A 窗口</b> 主对话与最终汇总；触发协作后点击回答进入 <b>B 窗口</b> 查看子智能体并行过程，并可 <code>@a</code> 直连追问。
          </div>
        </div>
      </div>
    </aside>
  );
}
