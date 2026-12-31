export interface AppConfig {
  apiBaseUrl: string;
  workspaceId: string;
  transport: 'mock' | 'http-sse' | 'http-websocket';
  enableSimulation: boolean;
}

export function readConfig(env: Record<string, string | undefined> = import.meta.env): AppConfig {
  const rawTransport = env.VITE_TRANSPORT;
  // The demo is for tests and design work: without a setting the app talks to the gateway that serves it.
  const transport: AppConfig['transport'] = rawTransport === 'mock' || rawTransport === 'http-websocket' ? rawTransport : 'http-sse';
  return {
    apiBaseUrl: env.VITE_API_BASE_URL ?? '',
    workspaceId: env.VITE_WORKSPACE_ID ?? 'workspace-demo',
    transport,
    enableSimulation: env.VITE_ENABLE_SIMULATION !== 'false',
  };
}
