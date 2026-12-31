/** The daemon's own HTTP API, reached through the gateway (`/api`). The shared workspace contract covers the story screens; this covers everything else. */
export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** The message a person should read out of any error body the gateway or the daemon sends. */
export async function errorMessage(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  const error = body?.error;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') return (error as { message: string }).message;
  return `The request failed (${response.status}).`;
}

export class Daemon {
  constructor(private readonly baseUrl = '', private readonly fetcher: Fetcher = (input, init) => fetch(input, init)) {}

  private async send(path: string, init?: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, init);
    } catch {
      throw new ApiError('AgileForge is not reachable. Is `virtualpod web` still running?', 0);
    }
    if (!response.ok) throw new ApiError(await errorMessage(response), response.status);
    return response.json();
  }

  async get<T>(path: string): Promise<T> {
    return ((await this.send(`/api${path}`)) as { data: T }).data;
  }

  async post<T = unknown>(path: string, body: unknown = {}): Promise<T> {
    return ((await this.send(`/api${path}`, json(body))) as { data: T }).data;
  }

  /** The gateway's own tools: command palette, folder browser, service restart. */
  tool<T>(path: string, body?: unknown): Promise<T> {
    return this.send(`/gw/${path}`, body === undefined ? undefined : json(body)) as Promise<T>;
  }

  project(id: string): ProjectApi {
    const at = (path: string) => `/projects/${encodeURIComponent(id)}${path ? `/${path}` : ''}`;
    return { id, get: (path) => this.get(at(path)), post: (path, body) => this.post(at(path), body), url: (path) => `${this.baseUrl}/api${at(path)}` };
  }
}

const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export interface ProjectApi {
  readonly id: string;
  get<T>(path: string): Promise<T>;
  post<T = unknown>(path: string, body?: unknown): Promise<T>;
  /** A plain link to a project resource (downloads). */
  url(path: string): string;
}
