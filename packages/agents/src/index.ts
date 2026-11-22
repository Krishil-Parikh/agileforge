export {
  type ComposeInput,
  composeMiddleware,
  modeFragment,
  PROMPTS_DIR,
  projectInstructions,
  readPrompt,
} from "./compose.ts";
export {
  loadProfile,
  loadProfiles,
  type Profile,
  type ProfileMeta,
  ProfileSchema,
  parseProfile,
  renderTemplate,
} from "./profile-loader.ts";
export * from "./types.ts";
export const PROFILES_DIR = new URL("../../../profiles", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
export const PACKAGE_NAME = "@agileforge/agents";
export { type MemoryAccess, MemoryReader, memoryPackProvider, memoryTools, type PackRequest } from "./memory.ts";
