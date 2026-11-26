export { type A2aDeps, a2aRoutes, routerFor } from "./a2a-routes.ts";
export { type DocumentsDeps, documentsRoutes } from "./documents.ts";
export { errorResponse, fail, type Handler, HttpRouter, json } from "./http.ts";
export { type RunningDaemon, type StartOptions, startDaemon, VERSION } from "./main.ts";
export { type MeetingDeps, type MeetingTurn, meetingRoutes } from "./meetings.ts";
export { buildRouter, type DaemonContext, serve } from "./server.ts";
export { type TaskControlDeps, taskControlRoutes } from "./task-control.ts";
export { type TeamDeps, teamRoutes } from "./team-api.ts";
export const PACKAGE_NAME = "@agileforge/daemon";
