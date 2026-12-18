import { useCallback, useEffect, useRef, useState } from 'react';

const BOTTOM_THRESHOLD = 110;

/**
 * 聊天滚动跟随：当用户位于底部（或接近底部）时，内容更新自动滚动到底；
 * 用户向上翻阅时不打断，并显示"回到底部"按钮。
 */
export function useStickyScroll(deps: unknown[]) {
  const ref = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_THRESHOLD;
    stickRef.current = near;
    if (near && showJump) setShowJump(false);
  }, [showJump]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (stickRef.current) {
      el.scrollTop = el.scrollHeight;
      if (showJump) setShowJump(false);
    } else {
      setShowJump(true);
    }
    // deps 由调用方提供（消息列表等），此处故意依赖 deps 引用变化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  const jumpToBottom = useCallback(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
    stickRef.current = true;
    setShowJump(false);
  }, []);

  return { scrollRef: ref, onScroll, showJump, jumpToBottom };
}

/** 多行输入框自动高度（上限 maxHeight px）。 */
export function useAutoResize(value: string, maxHeight = 180) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.min(el.scrollHeight, maxHeight);
    el.style.height = `${Math.max(next, 44)}px`;
  }, [value, maxHeight]);
  return ref;
}
