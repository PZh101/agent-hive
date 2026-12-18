import type { EngineId } from '../../types/index.ts';
import { ENGINE_META } from '../../types/index.ts';
import { ClaudeCodeIcon, PiIcon, CheckIcon } from './icons';

const ENGINES: EngineId[] = ['claude-code', 'pi'];

export function EngineIcon({ id, size = 16 }: { id: EngineId; size?: number }) {
  if (id === 'pi') return <PiIcon size={size} className="wb-engine-icon wb-engine-icon-pi" />;
  return <ClaudeCodeIcon size={size} className="wb-engine-icon wb-engine-icon-claude" />;
}

export function EngineBadge({ id, small = false }: { id: EngineId; small?: boolean }) {
  const meta = ENGINE_META[id] ?? { name: id, vendor: '' };
  return (
    <span className={`wb-engine-badge wb-engine-badge-${id}${small ? ' small' : ''}`} title={`${meta.name} · ${meta.vendor}`}>
      <EngineIcon id={id} size={small ? 12 : 14} />
      <span>{meta.name}</span>
    </span>
  );
}

export interface EngineSelectorProps {
  value: EngineId;
  onChange: (next: EngineId) => void;
  disabled?: boolean;
  pending?: boolean;
}

/** 引擎分段选择器：每个选项都有 SVG 图标 + 名称，选中态明显。 */
export default function EngineSelector({ value, onChange, disabled = false, pending = false }: EngineSelectorProps) {
  return (
    <div className={`wb-engine-selector${pending ? ' is-pending' : ''}`} role="group" aria-label="选择执行引擎">
      {ENGINES.map((id) => {
        const meta = ENGINE_META[id];
        const active = value === id;
        return (
          <button
            key={id}
            type="button"
            className={`wb-engine-opt wb-engine-opt-${id}${active ? ' active' : ''}`}
            aria-pressed={active}
            disabled={disabled || pending}
            title={`${meta.name} · ${meta.vendor}`}
            onClick={() => {
              if (!active) onChange(id);
            }}
          >
            <EngineIcon id={id} size={16} />
            <span className="wb-engine-opt-text">
              <span className="wb-engine-opt-name">{meta.name}</span>
              <span className="wb-engine-opt-vendor">{meta.vendor}</span>
            </span>
            {active && <CheckIcon size={13} className="wb-engine-opt-check" />}
          </button>
        );
      })}
    </div>
  );
}
