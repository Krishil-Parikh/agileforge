export { type AgentConfig, AgentRuntime, type TaskAssignment, taskCardText } from "./agent.ts";
export { DaemonLink, type WorkerEnv } from "./daemon-link.ts";
export { startWorker } from "./main.ts";
export { evaluate, globToRegExp, permissionHook } from "./permissions.ts";
export const WORKER_ENTRY = new URL("./main.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
export const PACKAGE_NAME = "@agileforge/worker";
