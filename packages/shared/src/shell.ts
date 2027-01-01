// The shell every part of AgileForge runs a command line with: the worker, QA and the contract checks must agree,
// or a command that passes for the developer fails for QA.
import { existsSync } from "node:fs";

/** Windows PATH can hold a `bash.exe` that is really a broken WSL launcher; candidates are probed once, then cached. */
const WIN_BASH_FALLBACKS = ["C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files\\Git\\usr\\bin\\bash.exe"];
let probedBash: string | null | undefined;
export function workingBash(): string | null {
  if (probedBash !== undefined) return probedBash;
  const which = Bun.which("bash");
  const exists = WIN_BASH_FALLBACKS.filter((c) => existsSync(c));
  const candidates = which ? [...exists, which, ...WIN_BASH_FALLBACKS.filter((c) => c !== which)] : exists;
  probedBash = null;
  for (const c of candidates) {
    try {
      const r = Bun.spawnSync([c, "-lc", "exit 0"], {
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
        timeout: 4000,
      });
      if (r.exitCode === 0) {
        probedBash = c;
        break;
      }
    } catch {}
  }
  return probedBash;
}

export function shellArgv(command: string): string[] {
  if (process.platform === "win32") {
    const bash = workingBash();
    return bash ? [bash, "-lc", command] : ["cmd.exe", "/d", "/s", "/c", command];
  }
  return ["/bin/sh", "-c", command];
}
