// What the preflight scan looks for (TA §21.1). Core tools are needed by AgileForge itself; the rest are
// needed only when a project's stack tags, TA document or task cards ask for them.
import type { ToolSpec } from "./types.ts";

const v = /(\d+\.\d+(?:\.\d+)?)/;

export const TOOLS: ToolSpec[] = [
  { id: "git", label: "git", bins: ["git"], versionArgs: ["--version"], versionRe: v, min: "2.38", core: true },
  { id: "bun", label: "bun", bins: ["bun"], versionArgs: ["--version"], versionRe: v, min: "1.2", core: true },
  { id: "node", label: "node", bins: ["node"], versionArgs: ["--version"], versionRe: v, min: "20.0", core: false },
  { id: "npm", label: "npm", bins: ["npm"], versionArgs: ["--version"], versionRe: v, core: false },
  {
    id: "python",
    label: "python",
    bins: ["python3", "python"],
    versionArgs: ["--version"],
    versionRe: v,
    min: "3.10",
    core: false,
  },
  { id: "uv", label: "uv", bins: ["uv"], versionArgs: ["--version"], versionRe: v, core: false },
  { id: "pip", label: "pip", bins: ["pip3", "pip"], versionArgs: ["--version"], versionRe: v, core: false },
  {
    id: "docker",
    label: "docker",
    bins: ["docker", "podman"],
    versionArgs: ["--version"],
    versionRe: v,
    core: false,
    degradedMode: "no_docker",
    probe: {
      args: ["info", "--format", "{{.ServerVersion}}"],
      okDetail: "daemon running",
      failStatus: "degraded",
      failDetail: "installed, but the daemon is not running",
    },
  },
  { id: "gh", label: "GitHub CLI", bins: ["gh"], versionArgs: ["--version"], versionRe: v, core: false },
  {
    id: "graphify",
    label: "graphify",
    bins: ["graphify", "graphify-rs"],
    versionArgs: ["--version"],
    versionRe: v,
    core: false,
    degradedMode: "no_graphify",
  },
  { id: "mmdc", label: "mermaid-cli", bins: ["mmdc"], versionArgs: ["--version"], versionRe: v, core: false },
  {
    id: "ts-lsp",
    label: "typescript-language-server",
    bins: ["typescript-language-server"],
    versionArgs: ["--version"],
    versionRe: v,
    core: false,
    degradedMode: "no_lsp:typescript",
  },
  {
    id: "pyright",
    label: "pyright",
    bins: ["pyright-langserver", "pyright", "basedpyright"],
    versionArgs: ["--version"],
    versionRe: v,
    core: false,
    degradedMode: "no_lsp:python",
  },
  {
    id: "gopls",
    label: "gopls",
    bins: ["gopls"],
    versionArgs: ["version"],
    versionRe: v,
    core: false,
    degradedMode: "no_lsp:go",
  },
  {
    id: "rust-analyzer",
    label: "rust-analyzer",
    bins: ["rust-analyzer"],
    versionArgs: ["--version"],
    versionRe: v,
    core: false,
    degradedMode: "no_lsp:rust",
  },
  { id: "ollama", label: "ollama", bins: ["ollama"], versionArgs: ["--version"], versionRe: v, core: false },
  {
    id: "playwright",
    label: "playwright",
    bins: ["playwright"],
    versionArgs: ["--version"],
    versionRe: v,
    core: false,
    degradedMode: "no_browser",
  },
  {
    id: "nvidia-smi",
    label: "GPU (nvidia-smi)",
    bins: ["nvidia-smi"],
    versionArgs: ["--version"],
    versionRe: v,
    core: false,
    degradedMode: "no_gpu",
  },
];

export const PACKAGE_MANAGERS: ToolSpec[] = [
  { id: "winget", label: "winget", bins: ["winget"], versionArgs: ["--version"], versionRe: v, core: false },
  { id: "choco", label: "chocolatey", bins: ["choco"], versionArgs: ["--version"], versionRe: v, core: false },
  { id: "scoop", label: "scoop", bins: ["scoop"], versionArgs: ["--version"], versionRe: v, core: false },
  { id: "brew", label: "homebrew", bins: ["brew"], versionArgs: ["--version"], versionRe: v, core: false },
  { id: "apt", label: "apt", bins: ["apt-get"], versionArgs: ["--version"], versionRe: v, core: false },
  { id: "dnf", label: "dnf", bins: ["dnf"], versionArgs: ["--version"], versionRe: v, core: false },
];

export const toolById = (id: string) => [...TOOLS, ...PACKAGE_MANAGERS].find((t) => t.id === id);
