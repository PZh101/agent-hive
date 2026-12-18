import { isValidElement, useMemo, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import MermaidDiagram from './MermaidDiagram';

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (isValidElement(node)) {
    const props = node.props as { children?: ReactNode };
    return extractText(props.children);
  }
  return '';
}

function isMermaidClass(className: unknown): boolean {
  return typeof className === 'string' && /\blanguage-(mermaid|mmd)\b/.test(className);
}

export interface MarkdownMessageProps {
  content: string;
  /** 消息仍在流式输出（用于 Mermaid 防抖与错误降级） */
  streaming?: boolean;
  className?: string;
}

/**
 * 对话消息 Markdown 渲染：GFM（表格 / 任务列表 / 删除线）+ 代码块 + Mermaid 图表。
 * 不使用 rehype-raw，默认不渲染原始 HTML，避免注入风险。
 */
export default function MarkdownMessage({ content, streaming = false, className }: MarkdownMessageProps) {
  const components = useMemo<Components>(
    () => ({
      pre({ children }) {
        const child = Array.isArray(children) ? children[0] : children;
        if (isValidElement(child)) {
          const props = child.props as { className?: string; children?: ReactNode };
          if (isMermaidClass(props.className)) {
            return <MermaidDiagram code={extractText(props.children)} streaming={streaming} />;
          }
        }
        return <pre className="wb-md-pre">{children}</pre>;
      },
      table({ children }) {
        return (
          <div className="wb-md-table-wrap">
            <table>{children}</table>
          </div>
        );
      },
      a({ href, children }) {
        return (
          <a href={href} target="_blank" rel="noreferrer noopener">
            {children}
          </a>
        );
      },
    }),
    [streaming],
  );

  return (
    <div className={`wb-md${className ? ` ${className}` : ''}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
}
