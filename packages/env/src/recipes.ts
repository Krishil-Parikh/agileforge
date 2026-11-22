// Install recipes per OS (TA §21.2): the exact command shown on the approval card before anything runs.
// Ordered by preference; the installer tries at most two.
export interface Recipe {
  manager: string;
  command: string;
  /** Needs admin / sudo / UAC. */
  elevated: boolean;
  /** How to undo it (shown as "reversible?"). */
  undo?: string;
  note?: string;
}

type Os = "win32" | "darwin" | "linux";

const R = (manager: string, command: string, elevated = false, undo?: string, note?: string): Recipe => ({
  manager,
  command,
  elevated,
  ...(undo ? { undo } : {}),
  ...(note ? { note } : {}),
});

export const RECIPES: Record<string, Partial<Record<Os, Recipe[]>>> = {
  git: {
    win32: [R("winget", "winget install --id Git.Git -e --silent", false, "winget uninstall --id Git.Git")],
    darwin: [R("brew", "brew install git", false, "brew uninstall git")],
    linux: [R("apt", "sudo apt-get install -y git", true, "sudo apt-get remove -y git")],
  },
  node: {
    win32: [
      R(
        "winget",
        "winget install --id OpenJS.NodeJS.LTS -e --silent",
        false,
        "winget uninstall --id OpenJS.NodeJS.LTS",
      ),
    ],
    darwin: [R("brew", "brew install node", false, "brew uninstall node")],
    linux: [R("apt", "sudo apt-get install -y nodejs npm", true, "sudo apt-get remove -y nodejs npm")],
  },
  python: {
    win32: [
      R(
        "winget",
        "winget install --id Python.Python.3.12 -e --silent",
        false,
        "winget uninstall --id Python.Python.3.12",
      ),
    ],
    darwin: [R("brew", "brew install python@3.12", false, "brew uninstall python@3.12")],
    linux: [R("apt", "sudo apt-get install -y python3 python3-venv python3-pip", true)],
  },
  uv: {
    win32: [
      R("pip", "pip install uv", false, "pip uninstall -y uv"),
      R("winget", "winget install --id astral-sh.uv -e --silent"),
    ],
    darwin: [R("brew", "brew install uv", false, "brew uninstall uv")],
    linux: [R("script", "curl -LsSf https://astral.sh/uv/install.sh | sh", false, "rm ~/.local/bin/uv")],
  },
  docker: {
    win32: [
      R(
        "winget",
        "winget install --id Docker.DockerDesktop -e --silent",
        true,
        "winget uninstall --id Docker.DockerDesktop",
        "Docker Desktop also needs WSL2 and a restart; after install, start Docker Desktop.",
      ),
    ],
    darwin: [
      R(
        "brew",
        "brew install --cask docker",
        false,
        "brew uninstall --cask docker",
        "Open Docker.app once to start the daemon.",
      ),
    ],
    linux: [
      R(
        "script",
        "curl -fsSL https://get.docker.com | sh",
        true,
        undefined,
        "Adds the docker apt repo and installs docker-ce.",
      ),
    ],
  },
  gh: {
    win32: [R("winget", "winget install --id GitHub.cli -e --silent", false, "winget uninstall --id GitHub.cli")],
    darwin: [R("brew", "brew install gh", false, "brew uninstall gh")],
    linux: [R("apt", "sudo apt-get install -y gh", true)],
  },
  graphify: {
    win32: [
      R("uv", "uv tool install graphifyy", false, "uv tool uninstall graphifyy"),
      R("pip", "pip install graphifyy"),
    ],
    darwin: [R("uv", "uv tool install graphifyy", false, "uv tool uninstall graphifyy")],
    linux: [R("uv", "uv tool install graphifyy", false, "uv tool uninstall graphifyy")],
  },
  mmdc: {
    win32: [R("npm", "npm install -g @mermaid-js/mermaid-cli", false, "npm uninstall -g @mermaid-js/mermaid-cli")],
    darwin: [R("npm", "npm install -g @mermaid-js/mermaid-cli", false, "npm uninstall -g @mermaid-js/mermaid-cli")],
    linux: [R("npm", "npm install -g @mermaid-js/mermaid-cli", false, "npm uninstall -g @mermaid-js/mermaid-cli")],
  },
  "ts-lsp": {
    win32: [
      R(
        "npm",
        "npm install -g typescript typescript-language-server",
        false,
        "npm uninstall -g typescript-language-server",
      ),
    ],
    darwin: [R("npm", "npm install -g typescript typescript-language-server", false)],
    linux: [R("npm", "npm install -g typescript typescript-language-server", false)],
  },
  pyright: {
    win32: [R("npm", "npm install -g pyright", false, "npm uninstall -g pyright")],
    darwin: [R("npm", "npm install -g pyright", false)],
    linux: [R("npm", "npm install -g pyright", false)],
  },
  playwright: {
    win32: [R("npm", "npx --yes playwright install chromium", false)],
    darwin: [R("npm", "npx --yes playwright install chromium", false)],
    linux: [R("npm", "npx --yes playwright install --with-deps chromium", true)],
  },
  ollama: {
    win32: [R("winget", "winget install --id Ollama.Ollama -e --silent", false, "winget uninstall --id Ollama.Ollama")],
    darwin: [R("brew", "brew install ollama", false, "brew uninstall ollama")],
    linux: [R("script", "curl -fsSL https://ollama.com/install.sh | sh", true)],
  },
  "ollama-embed": {
    win32: [R("ollama", "ollama pull nomic-embed-text", false, "ollama rm nomic-embed-text")],
    darwin: [R("ollama", "ollama pull nomic-embed-text", false, "ollama rm nomic-embed-text")],
    linux: [R("ollama", "ollama pull nomic-embed-text", false, "ollama rm nomic-embed-text")],
  },
  "local-embed": {
    win32: [
      R(
        "bun",
        "bun add -g @huggingface/transformers",
        false,
        "bun remove -g @huggingface/transformers",
        "Downloads ~35 MB model on first use.",
      ),
    ],
    darwin: [R("bun", "bun add -g @huggingface/transformers", false)],
    linux: [R("bun", "bun add -g @huggingface/transformers", false)],
  },
  "srt-windows": {
    win32: [
      R(
        "srt",
        "npx @anthropic-ai/sandbox-runtime windows-install",
        true,
        "npx @anthropic-ai/sandbox-runtime windows-uninstall",
        "One UAC prompt: creates the srt-sandbox account and the WFP egress fence.",
      ),
    ],
  },
};

export function recipesFor(tool: string, os: string = process.platform): Recipe[] {
  return RECIPES[tool]?.[os as Os] ?? [];
}
