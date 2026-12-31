import React, { useCallback, useState } from 'react';
import { Daemon } from '../api/daemon';
import { CommandPalette, usePaletteKey } from '../components/palette/CommandPalette';
import { WorkspaceProvider } from '../state/WorkspaceProvider';
import type { WorkspaceRepository } from '../repositories/WorkspaceRepository';
import { MachinePage } from '../views/projects/MachinePage';
import { NewProjectPage } from '../views/projects/NewProjectPage';
import { ProjectsPage } from '../views/projects/ProjectsPage';
import { PageFrame } from './PageFrame';
import { ProjectProvider } from './ProjectContext';
import { navigate, projectHref, useRoute } from './route';
import { WorkspaceShell } from './WorkspaceShell';

/** The app with a real backend: the address decides what is open. */
export function LiveApp({ repository, baseUrl }: { repository: WorkspaceRepository; baseUrl: string }) {
  const route = useRoute();
  const [daemon] = useState(() => new Daemon(baseUrl));
  const [palette, setPalette] = useState(false);
  const open = useCallback(() => setPalette(true), []);
  usePaletteKey(open);
  return (
    <>
      {route.page === 'project' ? (
        <WorkspaceProvider key={route.id} workspaceId={route.id} repository={repository}>
          <ProjectProvider daemon={daemon} id={route.id}>
            <WorkspaceShell mode={route.view} onModeChange={(view) => navigate(projectHref(route.id, view))} onPalette={open} />
          </ProjectProvider>
        </WorkspaceProvider>
      ) : (
        <PageFrame page={route.page}>
          {route.page === 'new' ? <NewProjectPage daemon={daemon} /> : route.page === 'machine' ? <MachinePage daemon={daemon} /> : <ProjectsPage daemon={daemon} />}
        </PageFrame>
      )}
      {palette && <CommandPalette daemon={daemon} projectId={route.page === 'project' ? route.id : null} onClose={() => setPalette(false)} />}
    </>
  );
}
