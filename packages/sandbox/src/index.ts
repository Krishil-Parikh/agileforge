export { DEFAULT_IMAGE, DockerSandbox, dockerArgs, dockerAvailable, mounts } from "./docker.ts";
export { killTree, NoneSandbox, shellArgv } from "./none.ts";
export { isInside } from "./paths.ts";
export { sandboxPlugin } from "./plugin.ts";
export { agentPolicy, chooseSandbox, createSandbox, type SandboxChoice, type SandboxKind } from "./select.ts";
export {
  DEFAULT_ALLOWED_DOMAINS,
  installWindowsSrt,
  type SrtAvailability,
  SrtSandbox,
  srtAvailability,
  srtConfig,
} from "./srt.ts";
export const PACKAGE_NAME = "@agileforge/sandbox";
