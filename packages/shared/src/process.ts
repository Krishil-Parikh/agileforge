// Stopping a command means stopping everything it started: killing only the shell leaves its children running.

/** Kills a process and its children (Windows: taskkill /T; POSIX: process group via negative pid). */
export function killTree(pid: number | undefined, signal: "SIGTERM" | "SIGKILL" = "SIGTERM"): void {
  if (!pid) return;
  try {
    if (process.platform === "win32")
      Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdout: "ignore",
        stderr: "ignore",
      });
    else process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {}
  }
}

/** Spawn option that makes the child a group leader on POSIX, so killTree reaches its children. */
export const ownGroup: { detached?: boolean } = process.platform === "win32" ? {} : { detached: true };
