import { lazy } from 'react';
import { GenUIView } from './GenUIView/GenUIView';

export type WorkspaceMode = 'genui' | 'control-plane' | 'standup' | 'workbench';

type ViewComponent = React.ComponentType | React.LazyExoticComponent<React.ComponentType>;

// Control Plane loads on demand so the default GenUI view paints without
// the delegation-graph code. The boundary already guarantees GenUI never
// imports control-plane modules, so the split is clean by construction.
const LazyControlPlaneView = lazy(() =>
  import('./control-plane/WorkspaceControlPlaneView').then((module) => ({ default: module.WorkspaceControlPlaneView })),
);

// The formal Scrum meetings (live and replayable) load on demand too.
const LazyStandupView = lazy(() => import('./standup/routes/StandupRoute').then((module) => ({ default: module.StandupRoute })));

// Everything the shared contract does not carry (board, code, costs, logs...): only with a real project open.
const LazyWorkbenchView = lazy(() => import('./workbench/WorkbenchView').then((module) => ({ default: module.WorkbenchView })));

export const VIEW_REGISTRY: Record<WorkspaceMode, { id: WorkspaceMode; label: string; Component: ViewComponent }> = {
  genui: { id: 'genui', label: 'GenUI', Component: GenUIView },
  'control-plane': { id: 'control-plane', label: 'Control Plane', Component: LazyControlPlaneView },
  standup: { id: 'standup', label: 'Standup', Component: LazyStandupView },
  workbench: { id: 'workbench', label: 'Workbench', Component: LazyWorkbenchView },
};

export const VIEW_ORDER: WorkspaceMode[] = ['genui', 'control-plane', 'standup'];
export const PROJECT_VIEW_ORDER: WorkspaceMode[] = [...VIEW_ORDER, 'workbench'];
