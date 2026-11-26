// Adapted from can1357/oh-my-pi@2843591798:packages/coding-agent/test/non-interactive-env.test.ts — import path changed;
// the dotenv-filtering case is omitted (it tests oh-my-pi's env loader, which is not vendored). Assertions unchanged; one `!` for our noUncheckedIndexedAccess.
import { describe, expect, it } from "bun:test";
import { buildNonInteractiveEnv, NON_INTERACTIVE_ENV } from "../src/non-interactive-env.ts";

describe("buildNonInteractiveEnv", () => {
  it("defaults Windows child-process encoding to UTF-8 when inherited env is unset", () => {
    const env = buildNonInteractiveEnv(undefined, { baseEnv: {}, platform: "win32" });

    expect(env.PYTHONIOENCODING).toBe("utf-8");
    expect(env.PYTHONUTF8).toBe("1");
    expect(env.LANG).toBe("C.UTF-8");
    expect(env.LC_ALL).toBe("C.UTF-8");
  });

  // An inherited `LANG=en_US.UTF-8` made `sort` collate while byte-order
  // tools (comm, git) disagreed, and localized messages vary by machine.
  it("pins the agent locale over an inherited one on every platform", () => {
    for (const platform of ["linux", "win32"] as const) {
      const env = buildNonInteractiveEnv(undefined, {
        baseEnv: { LANG: "de_DE.UTF-8", LC_ALL: "de_DE.UTF-8", PYTHONUTF8: "0" },
        platform,
      });

      expect(env.LANG).toBe("C.UTF-8");
      expect(env.LC_ALL).toBe("C.UTF-8");
      expect(env.PYTHONIOENCODING).toBeUndefined();
      expect(env.PYTHONUTF8).toBeUndefined();
    }
  });

  // macOS ships no `C.UTF-8`: `initdb` refused to start and `perl` warned on every run (#18540).
  it("pins a locale macOS can load, C in every category but a UTF-8 LC_CTYPE", () => {
    const baseEnv = { LANG: "de_DE.UTF-8", LC_ALL: "de_DE.UTF-8", LC_COLLATE: "de_DE.UTF-8", LC_NUMERIC: "de_DE" };
    const env: Record<string, string> = {
      ...baseEnv,
      ...buildNonInteractiveEnv(undefined, { baseEnv, platform: "darwin" }),
    };
    // POSIX lookup: the first non-empty of LC_ALL, the category, then LANG.
    const effective = (category: string) => [env.LC_ALL, env[category], env.LANG].find((value) => value);

    for (const category of ["LC_COLLATE", "LC_MESSAGES", "LC_MONETARY", "LC_NUMERIC", "LC_TIME"]) {
      expect(effective(category)).toBe("C");
    }
    expect(effective("LC_CTYPE")).toBe("en_US.UTF-8");
  });

  it("lets a per-command locale or encoding replace the defaults", () => {
    const env = buildNonInteractiveEnv(
      { PYTHONUTF8: "0", LC_CTYPE: "en_US.UTF-8" },
      { baseEnv: {}, platform: "win32" },
    );

    expect(env.PYTHONIOENCODING).toBeUndefined();
    expect(env.PYTHONUTF8).toBe("0");
    expect(env.LANG).toBeUndefined();
    expect(env.LC_ALL).toBeUndefined();
    expect(env.LC_CTYPE).toBe("en_US.UTF-8");
  });

  it("keeps the inherited locale for user-shell commands, defaulting Windows to UTF-8", () => {
    const posix = buildNonInteractiveEnv(undefined, { baseEnv: {}, platform: "darwin", inheritLocale: true });
    expect(posix.LANG).toBeUndefined();
    expect(posix.LC_ALL).toBeUndefined();

    const windowsUnset = buildNonInteractiveEnv(undefined, { baseEnv: {}, platform: "win32", inheritLocale: true });
    expect(windowsUnset.LC_ALL).toBe("C.UTF-8");

    const windowsInherited = buildNonInteractiveEnv(undefined, {
      baseEnv: { LC_CTYPE: "en_US.UTF-8" },
      platform: "win32",
      inheritLocale: true,
    });
    expect(windowsInherited.LANG).toBeUndefined();
    expect(windowsInherited.LC_ALL).toBeUndefined();
  });

  it("does not invent a bogus GPG_TTY", () => {
    const env = buildNonInteractiveEnv(undefined, { baseEnv: {}, platform: "linux" });

    expect(env).not.toHaveProperty("GPG_TTY");
  });

  it("preserves per-command GPG_TTY overrides", () => {
    const env = buildNonInteractiveEnv({ GPG_TTY: "/dev/pts/7" }, { baseEnv: {}, platform: "linux" });

    expect(env.GPG_TTY).toBe("/dev/pts/7");
  });

  it("uses an executable SSH askpass rejector on POSIX", async () => {
    if (process.platform === "win32") return;
    const proc = Bun.spawn([NON_INTERACTIVE_ENV.SSH_ASKPASS!], {
      stdout: "ignore",
      stderr: "ignore",
    });

    expect(await proc.exited).toBe(1);
  });

  it("injects clap-compatible CI=true by default", () => {
    expect(buildNonInteractiveEnv(undefined, { baseEnv: {}, platform: "linux" }).CI).toBe("true");
    expect(buildNonInteractiveEnv(undefined, { baseEnv: {}, platform: "win32" }).CI).toBe("true");
  });

  it("drops CI when PI_BASH_NO_CI or its legacy alias is set", () => {
    expect(
      buildNonInteractiveEnv(undefined, { baseEnv: { PI_BASH_NO_CI: "1" }, platform: "linux" }),
    ).not.toHaveProperty("CI");
    expect(
      buildNonInteractiveEnv(undefined, { baseEnv: { CLAUDE_BASH_NO_CI: "1" }, platform: "linux" }),
    ).not.toHaveProperty("CI");
    expect(
      buildNonInteractiveEnv(undefined, { baseEnv: { PI_BASH_NO_CI: "1" }, platform: "win32" }),
    ).not.toHaveProperty("CI");
  });

  it("lets a per-command CI override win over the opt-out", () => {
    expect(buildNonInteractiveEnv({ CI: "0" }, { baseEnv: { PI_BASH_NO_CI: "1" }, platform: "linux" }).CI).toBe("0");
  });
});
