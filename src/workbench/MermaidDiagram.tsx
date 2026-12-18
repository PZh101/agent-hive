import { useEffect, useState } from 'react';

type MermaidApi = typeof import('mermaid')['default'];

let mermaidLoader: Promise<MermaidApi> | null = null;
let renderSeq = 0;

async function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidLoader) {
    mermaidLoader = import('mermaid')
      .then(({ default: mermaid }) => {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'dark',
          fontFamily: '"Segoe UI", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif',
          themeVariables: {
            darkMode: true,
            background: 'transparent',
            fontSize: '13px',
            primaryColor: '#1b2b4f',
            primaryTextColor: '#e6edf7',
            primaryBorderColor: '#38bdf8',
            lineColor: '#7dd3fc',
            secondaryColor: '#2a2150',
            secondaryTextColor: '#e6edf7',
            secondaryBorderColor: '#a78bfa',
            tertiaryColor: '#102039',
            tertiaryTextColor: '#e6edf7',
            tertiaryBorderColor: '#38bdf8',
            textColor: '#e6edf7',
            mainBkg: '#16223d',
            clusterBkg: 'rgba(30, 41, 59, 0.55)',
            clusterBorder: 'rgba(148, 163, 184, 0.35)',
            edgeLabelBackground: '#0d1528',
            noteBkgColor: '#1c2a4a',
            noteTextColor: '#e6edf7',
            noteBorderColor: '#38bdf8',
          },
        });
        return mermaid;
      })
      .catch((err: unknown) => {
        // 失败后允许下次重新加载
        mermaidLoader = null;
        throw err;
      });
  }
  return mermaidLoader;
}

export interface MermaidDiagramProps {
  code: string;
  /** 消息仍在流式输出：内容可能不完整，避免抛出刺眼的语法错误 */
  streaming?: boolean;
}

export default function MermaidDiagram({ code, streaming = false }: MermaidDiagramProps) {
  const [svg, setSvg] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const source = code.trim();

  useEffect(() => {
    if (!source) {
      setSvg('');
      setError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    const run = async (): Promise<void> => {
      try {
        const mermaid = await loadMermaid();
        if (cancelled) return;
        const id = `wb-mermaid-${++renderSeq}`;
        const result = await mermaid.render(id, source, { id });
        if (cancelled) return;
        setSvg(result.svg);
        setError(null);
      } catch (err: unknown) {
        if (cancelled) return;
        setSvg('');
        if (!streaming) {
          const raw = err instanceof Error ? err.message : String(err);
          const firstLine = raw.split('\n').find((l) => l.trim().length > 0) ?? 'Mermaid 语法解析失败';
          setError(firstLine.trim());
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    // 流式输出时防抖，等代码块稳定后再渲染，避免每个 token 都重绘图表。
    const timer = window.setTimeout(() => void run(), streaming ? 450 : 30);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [source, streaming]);

  return (
    <div
      className={`wb-mermaid${streaming ? ' is-streaming' : ''}${error ? ' has-error' : ''}`}
      data-mermaid-state={svg ? 'ready' : error ? 'error' : loading ? 'loading' : 'pending'}
    >
      <div className="wb-mermaid-head">
        <span className="wb-mermaid-label">
          <span className="wb-mermaid-dot" aria-hidden="true" />
          Mermaid 图表
        </span>
        {streaming && svg && <span className="wb-mermaid-state">生成中…</span>}
      </div>
      {svg ? (
        <div className="wb-mermaid-canvas" dangerouslySetInnerHTML={{ __html: svg }} />
      ) : loading ? (
        <div className="wb-mermaid-loading">
          <span className="wb-spinner wb-spinner-sm" aria-hidden="true" /> 正在渲染 Mermaid 图表…
        </div>
      ) : error ? (
        <div className="wb-mermaid-fallback">
          <div className="wb-mermaid-error">Mermaid 渲染失败：{error}</div>
          <pre className="wb-md-pre">
            <code>{source}</code>
          </pre>
        </div>
      ) : (
        <div className="wb-mermaid-loading">图表将在内容完成后渲染…</div>
      )}
    </div>
  );
}
