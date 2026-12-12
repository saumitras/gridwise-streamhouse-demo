// API client for the FastAPI backend (server/platform.py).
// A 404, a non-JSON answer (SPA fallback) or a network error turns into ApiError so pages can show
// a clean "not available yet" state, and react-query keeps polling so the page comes alive once the endpoint exists.

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
  get notAvailable() {
    return this.status === 404 || this.status === 405 || this.status === 501 || this.status === 0 || this.status === 415;
  }
}

export async function api<T = any>(path: string, opts?: RequestInit): Promise<T> {
  let r: Response;
  try {
    r = await fetch(path, opts);
  } catch (e) {
    throw new ApiError(0, `Backend unreachable: ${(e as Error).message}`);
  }
  if (!r.ok) {
    let msg = r.statusText;
    try {
      const t = await r.text();
      try {
        const j = JSON.parse(t);
        msg = typeof j.detail === "string" ? j.detail : t;
      } catch {
        msg = t.slice(0, 200) || msg;
      }
    } catch { /* ignore */ }
    throw new ApiError(r.status, msg);
  }
  const ct = r.headers.get("content-type") || "";
  if (!ct.includes("json")) throw new ApiError(415, "Not a JSON endpoint (yet)");
  return r.json();
}

const json = (method: string, body?: unknown): RequestInit => ({
  method, headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}),
});
export const post = <T = any>(path: string, body?: unknown) => api<T>(path, json("POST", body));
export const put = <T = any>(path: string, body?: unknown) => api<T>(path, json("PUT", body));
export const postForm = <T = any>(path: string, fd: FormData) => api<T>(path, { method: "POST", body: fd });

/** Append ?tenant= (and other params) to a path. Empty values are dropped. */
export function withParams(path: string, params: Record<string, string | number | undefined | null>) {
  const q = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "");
  if (!q.length) return path;
  const sep = path.includes("?") ? "&" : "?";
  return path + sep + q.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
}

export const isNotAvailable = (e: unknown) => e instanceof ApiError && e.notAvailable;
