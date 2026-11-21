// Small HTTP helpers for the daemon API: JSON envelopes, errors, a tiny path router.
import { AppError } from "@agileforge/shared";

export const json = (data: unknown, status = 200) => Response.json({ data }, { status });

export function fail(status: number, code: string, message: string, details?: unknown): Response {
  return Response.json({ error: { code, message, ...(details ? { details } : {}) } }, { status });
}

export function errorResponse(e: unknown): Response {
  if (e instanceof AppError) {
    const status = e.code === "not_found" ? 404 : e.code === "conflict" ? 409 : e.code === "bad_request" ? 400 : 500;
    return fail(status, e.code, e.message, e.details);
  }
  if (e && typeof e === "object" && "issues" in e)
    return fail(400, "bad_request", "invalid request body", (e as { issues: unknown }).issues);
  // Malformed client input (bad JSON / YAML in a request body) is the caller's error, not ours.
  if (e instanceof SyntaxError || (e instanceof Error && /^YAML/.test(e.name)))
    return fail(400, "bad_request", e.message);
  return fail(500, "internal", e instanceof Error ? e.message : String(e));
}

export type Params = Record<string, string>;
export type Handler = (req: Request, p: Params, url: URL) => Response | Promise<Response>;

interface Route {
  method: string;
  re: RegExp;
  keys: string[];
  h: Handler;
}

export class HttpRouter {
  private routes: Route[] = [];

  on(method: string, path: string, h: Handler): this {
    const keys: string[] = [];
    const re = new RegExp(
      `^${path.replace(/:[a-zA-Z]+/g, (m) => {
        keys.push(m.slice(1));
        return "([^/]+)";
      })}$`,
    );
    this.routes.push({ method, re, keys, h });
    return this;
  }
  get(p: string, h: Handler) {
    return this.on("GET", p, h);
  }
  post(p: string, h: Handler) {
    return this.on("POST", p, h);
  }

  async handle(req: Request): Promise<Response | undefined> {
    const url = new URL(req.url);
    for (const r of this.routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      const params: Params = {};
      r.keys.forEach((k, i) => {
        params[k] = decodeURIComponent(m[i + 1]!);
      });
      try {
        return await r.h(req, params, url);
      } catch (e) {
        return errorResponse(e);
      }
    }
    return undefined;
  }
}

export const notImplemented = (what: string) => fail(501, "not_implemented", `${what} is not implemented yet`);
