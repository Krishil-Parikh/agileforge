import { useSyncExternalStore } from 'react';

export type ProjectView = 'genui' | 'control-plane' | 'standup' | 'workbench';
const VIEWS: ProjectView[] = ['genui', 'control-plane', 'standup', 'workbench'];

export type Route =
  | { page: 'projects' }
  | { page: 'new' }
  | { page: 'machine' }
  | { page: 'project'; id: string; view: ProjectView; section: string; item: string };

/** `#/p/<project>/<view>/<section>/<item>`: every screen has an address, so a reload or a shared link opens the same one. */
export function parseRoute(hash: string): Route {
  const [first, id, view, section = '', ...rest] = hash.replace(/^#\/?/, '').split('/').map((part) => {
    try { return decodeURIComponent(part); } catch { return part; }
  });
  if (first === 'new') return { page: 'new' };
  if (first === 'machine') return { page: 'machine' };
  if (first === 'p' && id) return { page: 'project', id, view: VIEWS.includes(view as ProjectView) ? (view as ProjectView) : 'genui', section, item: rest.join('/') };
  return { page: 'projects' };
}

export function projectHref(id: string, view: ProjectView = 'genui', section = '', item = ''): string {
  return `#/${['p', id, view, ...(section ? [section] : []), ...(item ? [item] : [])].map(encodeURIComponent).join('/')}`;
}

export function navigate(href: string): void {
  window.location.hash = href.replace(/^#/, '');
}

const subscribe = (listener: () => void) => {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
};

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  return parseRoute(hash);
}
