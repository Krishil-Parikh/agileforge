import { expect, test } from "bun:test";
import { join } from "node:path";

// A PowerShell PATH has System32's bash.exe (the WSL launcher) and only Git\cmd, not Git's bash. With no Linux
// distribution installed that launcher fails every command, and QA sent finished work back with "0 failing".
test.skipIf(process.platform !== "win32")(
  "QA runs its command when the only bash on PATH is the WSL launcher",
  () => {
    const code = `
    const { runSuite } = await import(${JSON.stringify(join(import.meta.dir, "../src/index.ts"))});
    const r = await runSuite(process.cwd(), { override: "echo one && test -n \\"$BASH_VERSION\\" && uname -s" });
    console.log(JSON.stringify({ ok: r.ok, output: r.output }));`;
    const root = process.env.SystemRoot ?? "C:\\Windows";
    const env: Record<string, string | undefined> = { ...process.env };
    for (const k of Object.keys(env)) if (k.toLowerCase() === "path") delete env[k];
    env.PATH = `${root}\\System32;${root}`;
    const p = Bun.spawnSync([process.execPath, "-e", code], { env, stdout: "pipe", stderr: "pipe" });
    const r = JSON.parse(p.stdout.toString().trim().split("\n").pop() ?? "{}") as { ok: boolean; output: string };
    expect(r.output).toMatch(/one\s+(MINGW|MSYS)/);
    expect(r.ok).toBe(true);
  },
  60_000,
);
