// Finds the daemon, starting it in the background if needed (TA §5, design §6.1).
import { join, resolve } from "node:path";
import { DaemonClient, discover, type Endpoint, ensure } from "@agileforge/events";

export const DAEMON_ENTRY = resolve(join(import.meta.dir, "..", "..", "daemon", "src", "main.ts"));

export function daemonCommand(): string[] {
  return [process.execPath, DAEMON_ENTRY];
}

export async function connect(opts: { start?: boolean; quiet?: boolean } = {}): Promise<DaemonClient> {
  let ep: Endpoint | undefined = await discover();
  if (!ep) {
    if (opts.start === false) throw new Error("agileforged is not running (start it with `agileforge daemon start`)");
    ep = await ensure({
      command: daemonCommand(),
      onStart: () => {
        if (!opts.quiet) process.stderr.write("starting agileforged…\n");
      },
    });
  }
  return new DaemonClient(ep);
}
