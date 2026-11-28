// Finds the daemon, starting it in the background if needed (TA §5, design §6.1).
import { join, resolve } from "node:path";
import { codeStamp, DaemonClient, discover, type Endpoint, ensure, readService, stop } from "@agileforge/events";

export const DAEMON_ENTRY = resolve(join(import.meta.dir, "..", "..", "daemon", "src", "main.ts"));

export function daemonCommand(): string[] {
  return [process.execPath, DAEMON_ENTRY];
}

export async function connect(opts: { start?: boolean; quiet?: boolean } = {}): Promise<DaemonClient> {
  let ep: Endpoint | undefined = await discover();
  // A daemon started before the code on disk changed runs old code: restart it (AF_NO_AUTORESTART=1 opts out).
  const info = readService();
  if (ep && info && process.env.AF_NO_AUTORESTART !== "1" && (info.codeStamp ?? 0) < codeStamp()) {
    if (!opts.quiet) process.stderr.write("updating the background service to the new code…\n");
    await stop();
    ep = undefined;
  }
  if (!ep) {
    if (opts.start === false)
      throw new Error("the background service is not running (start it with `virtualpod daemon start`)");
    ep = await ensure({
      command: daemonCommand(),
      onStart: () => {
        if (!opts.quiet) process.stderr.write("starting the background service…\n");
      },
    });
  }
  return new DaemonClient(ep, () => discover());
}
