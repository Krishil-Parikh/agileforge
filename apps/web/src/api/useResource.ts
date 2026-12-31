import { useCallback, useEffect, useRef, useState } from 'react';

export interface Resource<T> { data: T | null; error: Error | null; loading: boolean; reload: () => void }

/** Loads something, keeps it fresh every `everyMs` while the tab is visible, and whenever `key` changes. An answer for an old key is dropped. */
export function useResource<T>(load: (() => Promise<T>) | null, key: string, everyMs = 0): Resource<T> {
  const [state, setState] = useState<{ key: string; data: T | null; error: Error | null }>({ key, data: null, error: null });
  const loader = useRef(load);
  loader.current = load;
  const current = useRef(key);
  current.current = key;

  const reload = useCallback(() => {
    const run = loader.current;
    if (!run) return;
    const asked = current.current;
    run().then(
      (data) => { if (current.current === asked) setState({ key: asked, data, error: null }); },
      (caught: unknown) => {
        if (current.current !== asked) return;
        const error = caught instanceof Error ? caught : new Error(String(caught));
        setState((previous) => ({ key: asked, data: previous.key === asked ? previous.data : null, error }));
      },
    );
  }, []);

  useEffect(() => {
    reload();
    if (!everyMs) return;
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') reload(); }, everyMs);
    return () => clearInterval(timer);
  }, [key, everyMs, reload]);

  const fresh = state.key === key;
  return { data: fresh ? state.data : null, error: fresh ? state.error : null, loading: !fresh || (!state.data && !state.error), reload };
}

export interface Action { busy: boolean; error: string | null; done: string | null; run: (work: () => Promise<unknown>, done?: string) => Promise<boolean>; clear: () => void }

/** One button press: busy while it runs, then what went wrong or a line saying it worked. */
export function useAction(): Action {
  const [state, setState] = useState<{ busy: boolean; error: string | null; done: string | null }>({ busy: false, error: null, done: null });
  const run = useCallback(async (work: () => Promise<unknown>, done?: string) => {
    setState({ busy: true, error: null, done: null });
    try {
      await work();
      setState({ busy: false, error: null, done: done ?? null });
      return true;
    } catch (caught) {
      setState({ busy: false, error: caught instanceof Error ? caught.message : String(caught), done: null });
      return false;
    }
  }, []);
  const clear = useCallback(() => setState({ busy: false, error: null, done: null }), []);
  return { ...state, run, clear };
}
