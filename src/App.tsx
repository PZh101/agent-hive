import { useCallback, useEffect, useState } from 'react';
import DemoApp from './DemoApp';
import Workbench from './workbench/Workbench';

type View = 'demo' | 'workbench';

function parseHash(): View {
  const raw = window.location.hash.replace(/^#\/?/, '').split('?')[0] ?? '';
  return raw.toLowerCase().startsWith('workbench') ? 'workbench' : 'demo';
}

function hashFor(view: View): string {
  return view === 'workbench' ? '#/workbench' : '#/demo';
}

export default function App() {
  const [view, setView] = useState<View>(() => parseHash());

  useEffect(() => {
    // Normalize the URL so refresh / back-forward always keeps a concrete view.
    if (!window.location.hash || window.location.hash === '#' || window.location.hash === '#/') {
      window.history.replaceState(null, '', hashFor(parseHash()));
    }
    const onHashChange = () => setView(parseHash());
    window.addEventListener('hashchange', onHashChange);
    return () => { try { window.removeEventListener('hashchange', onHashChange); } catch { /* 某些扩展会劫持 removeEventListener */ } };
  }, []);

  const go = useCallback((next: View) => {
    const target = hashFor(next);
    if (window.location.hash !== target) {
      window.location.hash = target;
    }
    setView(next);
  }, []);

  if (view === 'workbench') {
    return <Workbench onOpenDemo={() => go('demo')} />;
  }
  return <DemoApp onOpenWorkbench={() => go('workbench')} />;
}
