import { useState } from 'react';
import { WorkspaceProvider } from './state/WorkspaceProvider';
import { WorkspaceShell } from './app/WorkspaceShell';
import { createRepositoryFromConfig } from './repositories/createRepositoryFromConfig';
import type { WorkspaceRepository } from './repositories/WorkspaceRepository';
import { LiveApp } from './app/LiveApp';
import { readConfig } from './app/config';

const appConfig = readConfig();

export default function App() {
  const [repository] = useState<WorkspaceRepository>(() => createRepositoryFromConfig(appConfig));

  if (repository.live) return <LiveApp repository={repository} baseUrl={appConfig.apiBaseUrl} />;
  return (
    <WorkspaceProvider workspaceId={appConfig.workspaceId} repository={repository}>
      <WorkspaceShell />
    </WorkspaceProvider>
  );
}
