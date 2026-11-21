// Clones every upstream harness into .upstream/<name> at the SHA pinned in vendor/upstream.lock.json.
// Usage: bun scripts/vendor-sync.ts            # clone/checkout pinned SHAs
//        bun scripts/vendor-sync.ts --update   # move pins to upstream HEAD of the default branch
//        bun scripts/vendor-sync.ts --status   # show how far each pin is behind upstream
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface Pin {
  repo: string;
  branch: string;
  sha: string | null;
  license: string;
}
type Lock = Record<string, Pin>;

const ROOT = join(import.meta.dir, "..");
const LOCK = join(ROOT, "vendor", "upstream.lock.json");
const UP = join(ROOT, ".upstream");

function git(args: string[], cwd = ROOT): string {
  const p = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${p.stderr.toString()}`);
  return p.stdout.toString().trim();
}

const lock: Lock = JSON.parse(readFileSync(LOCK, "utf8"));
const mode = process.argv[2] ?? "--sync";
mkdirSync(UP, { recursive: true });

for (const [name, pin] of Object.entries(lock)) {
  const dir = join(UP, name);
  if (!existsSync(join(dir, ".git"))) {
    console.log(`clone ${pin.repo} → .upstream/${name}`);
    git(["clone", "--filter=blob:none", "--no-checkout", `https://github.com/${pin.repo}.git`, dir]);
  } else {
    git(["fetch", "--quiet", "origin", pin.branch], dir);
  }
  const head = git(["rev-parse", `origin/${pin.branch}`], dir);
  if (mode === "--update" || pin.sha === null) pin.sha = head;
  if (mode === "--status") {
    const behind = git(["rev-list", "--count", `${pin.sha}..${head}`], dir);
    console.log(`${name.padEnd(18)} ${pin.sha.slice(0, 10)}  ${behind} commits behind ${pin.branch}`);
    continue;
  }
  git(["-c", "advice.detachedHead=false", "checkout", "--quiet", "--force", pin.sha], dir);
  console.log(`${name.padEnd(18)} @ ${pin.sha.slice(0, 10)} (${pin.license})`);
}
writeFileSync(LOCK, JSON.stringify(lock, null, 2) + "\n");
