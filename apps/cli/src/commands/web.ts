// `virtualpod` / `virtualpod web`: start the service if needed, serve the web app on this machine and open it.
// The app is only a window: closing it (Ctrl+C) leaves the team working in the background service.
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { agileforgeHomeDir, type DaemonClient, type Endpoint } from "@agileforge/events";
import { DEFAULT_PORT, serveGateway, WEB_DIST } from "@agileforge/gateway";
import { dim, green } from "../table.ts";

const ROOT = resolve(import.meta.dir, "..", "..", "..", "..");
const PORT_TRIES = 10;

async function build(): Promise<void> {
  const built = join(WEB_DIST, "index.html");
  if (existsSync(built) && statSync(built).mtimeMs >= newest(join(ROOT, "apps", "web", "src"))) return;
  console.log("Building the web app…");
  const p = Bun.spawn([process.execPath, "run", "web:build"], { cwd: ROOT, stdout: "ignore", stderr: "inherit" });
  if ((await p.exited) !== 0) throw new Error("the web app did not build; run `bun run web:build` to see why");
}

/** A gateway for the same home that is already serving `port`, so a second `virtualpod` reuses it. */
async function running(port: number): Promise<string | null> {
  const url = `http://127.0.0.1:${port}`;
  const info = await fetch(`${url}/gw/health`, { signal: AbortSignal.timeout(800) })
    .then((r) => r.json() as Promise<{ home?: string }>)
    .catch(() => null);
  return info?.home === agileforgeHomeDir() ? url : null;
}

function openBrowser(url: string): void {
  const cmd =
    process.platform === "win32"
      ? ["rundll32", "url.dll,FileProtocolHandler", url]
      : [process.platform === "darwin" ? "open" : "xdg-open", url];
  try {
    Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore" }).unref();
  } catch {}
}

/** The newest change below `dir`, to notice a web app that was updated after it was built. */
function newest(dir: string): number {
  let at = 0;
  for (const f of new Bun.Glob("**/*").scanSync({ cwd: dir })) at = Math.max(at, statSync(join(dir, f)).mtimeMs);
  return at;
}

export async function runWeb(client: DaemonClient, args: string[], restart: () => Promise<Endpoint>): Promise<number> {
  const at = args.indexOf("--port");
  const wanted = at >= 0 ? Number(args[at + 1]) : DEFAULT_PORT;
  if (!Number.isInteger(wanted) || wanted < 1 || wanted > 65_535) {
    console.error("usage: virtualpod web [--port <n>] [--no-open]");
    return 2;
  }
  const open = args.includes("--no-open") ? () => undefined : openBrowser;
  await build();
  const already = await running(wanted);
  if (already) {
    console.log(`${green("●")} already open at ${already}`);
    open(already);
    return 0;
  }
  let gateway: ReturnType<typeof serveGateway> | null = null;
  for (let port = wanted; !gateway; port++) {
    try {
      gateway = serveGateway({ client, port, restart });
    } catch (e) {
      const busy = (e as { code?: string }).code === "EADDRINUSE";
      if (!busy || at >= 0 || port >= wanted + PORT_TRIES) throw e;
    }
  }
  console.log(`${green("●")} AgileForge is open at ${gateway.url}`);
  console.log(dim("  Ctrl+C closes this window; the team keeps working in the background."));
  open(gateway.url);
  await new Promise<void>((done) => {
    process.once("SIGINT", done);
    process.once("SIGTERM", done);
  });
  await gateway.stop();
  return 0;
}
