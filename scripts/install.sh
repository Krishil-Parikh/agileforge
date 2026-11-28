#!/usr/bin/env bash
# One-time install of `virtualpod` on macOS / Linux. From the repository folder:  bash scripts/install.sh
# Checks Bun and git, installs dependencies, links the `virtualpod` command, makes sure it is on PATH, then runs the
# guided setup (connect a Gemini key and/or a local Ollama). Safe to re-run.
set -euo pipefail
cd "$(dirname "$0")/.."
say() { printf '  %s\n' "$*"; }
printf '\033[36mvirtualpod install\033[0m\n'

if ! command -v bun >/dev/null 2>&1; then
  printf 'Bun (the JavaScript runtime virtualpod runs on) is not installed.\n'
  read -r -p "Install it now from https://bun.sh? [Y/n] " ans
  if [[ -z "$ans" || "$ans" =~ ^[Yy] ]]; then
    curl -fsSL https://bun.sh/install | bash
    export PATH="$HOME/.bun/bin:$PATH"
  else
    echo "Install Bun from https://bun.sh, then run this script again."; exit 1
  fi
fi
say "bun $(bun --version)"
command -v git >/dev/null 2>&1 || { echo "git is required: install it, then run this script again."; exit 1; }
say "$(git --version | sed 's/git version /git /')"

say "installing dependencies…"
bun install --silent >/dev/null
(cd apps/cli && bun link --silent >/dev/null)

case ":$PATH:" in
  *":$HOME/.bun/bin:"*) ;;
  *)
    rc="$HOME/.bashrc"; [[ "${SHELL:-}" == */zsh ]] && rc="$HOME/.zshrc"
    echo 'export PATH="$HOME/.bun/bin:$PATH"' >>"$rc"
    export PATH="$HOME/.bun/bin:$PATH"
    say "added ~/.bun/bin to your PATH in $rc"
    ;;
esac
say "virtualpod command installed"

echo
if virtualpod setup; then
  echo
  printf '\033[32mDone. Open a new terminal anywhere and type:  virtualpod\033[0m\n'
fi
