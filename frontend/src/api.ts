import { queryClient } from "./queryClient";

// API 客户端：Cookie 会话、统一错误、超时及 GET 网络失败重试。
export const API_BASE = import.meta.env.VITE_API_BASE || "/api";

const CONNECT_TIMEOUT_MS = 15000;
const GET_RETRIES = 2;

export class ApiError extends Error {
  public readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

let sessionGeneration = 0;

export function clearApiCache(): void {
  sessionGeneration++;
  queryClient.clear();
}

function detailMessage(detail: unknown, status: number): string {
  if (typeof detail === "string") return detail;
  if (detail && typeof detail === "object" && !Array.isArray(detail)) {
    // AppError 信封：{detail: 文案, code: 错误码}（code 供后续按码分支，此处只取文案）
    const envelope = detail as { detail?: unknown };
    if (typeof envelope.detail === "string") return envelope.detail;
  }
  if (Array.isArray(detail)) {
    return detail
      .map((item) => {
        if (item && typeof item === "object" && "msg" in item && typeof item.msg === "string") return item.msg;
        return String(item);
      })
      .join("；");
  }
  return detail == null ? `HTTP ${status}` : String(detail);
}

// ── 401 自动续签：access 过期时先调 /auth/refresh（refresh cookie 限路径自动携带），成功则重放原请求 ──
let refreshingSession: Promise<boolean> | null = null;

export function withSessionLock<T>(action: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request("ynfight-auth", action) : action();
}

function tryRefreshSession(): Promise<boolean> {
  if (!refreshingSession) {
    const generation = sessionGeneration;
    refreshingSession = withSessionLock(async () => {
      if (generation !== sessionGeneration) return false;
      const session = await fetch(`${API_BASE}/auth/me`, { credentials: "include", cache: "no-store",
        signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) });
      if (session.ok) return true;
      if (session.status !== 401) throw new ApiError(session.status, "暂时无法确认登录状态");
      for (let attempt = 0; attempt < 4; attempt++) {
        const result = await fetch(`${API_BASE}/auth/refresh`, { method: "POST", credentials: "include",
          signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) });
        if (result.ok) return true;
        if (result.status === 401) return false;
        if (result.status !== 409) throw new ApiError(result.status, "暂时无法续签，请稍后重试");
        await new Promise(resolve => setTimeout(resolve, 180));
      }
      throw new ApiError(409, "正在恢复登录状态，请稍后重试");
    }).finally(() => { refreshingSession = null; });
  }
  return refreshingSession;
}

export async function fetchWithSession(path: string, opts: RequestInit): Promise<Response> {
  const generation = sessionGeneration;
  const send = () => fetch(`${API_BASE}${path}`, {
    cache: "no-store", ...opts, credentials: "include",
  });
  let response = await send();
  const allowRefresh = !/^\/auth\/(?:login|register|refresh|logout)(?:$|\?)/.test(path);
  if (response.status === 401 && allowRefresh && generation === sessionGeneration && !opts.signal?.aborted) {
    if (await tryRefreshSession() && generation === sessionGeneration && !opts.signal?.aborted) response = await send();
  }
  if (generation !== sessionGeneration) {
    await response.body?.cancel();
    throw new ApiError(0, "会话已变更");
  }
  return response;
}

async function rawFetch<T>(path: string, fetchOpts: RequestInit, connectTimeout: number, method: string): Promise<T> {
  const maxAttempts = method === "GET" ? GET_RETRIES + 1 : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), connectTimeout);
    try {
      const headers = new Headers(fetchOpts.headers);
      if (fetchOpts.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
      const signal = fetchOpts.signal ? AbortSignal.any([fetchOpts.signal, ctrl.signal]) : ctrl.signal;
      const res = await fetchWithSession(path, { ...fetchOpts, headers, signal });
      if (!res.ok) {
        let detail: unknown;
        try {
          detail = (await res.json()).detail;
        } catch {
          detail = undefined;
        }
        throw new ApiError(res.status, detailMessage(detail, res.status));
      }
      if (res.status === 204 || res.status === 205) return null as T;
      return await res.json() as T;
    } catch (error) {
      const retryable = method === "GET" && attempt < maxAttempts - 1 && !fetchOpts.signal?.aborted && !(error instanceof ApiError);
      if (retryable) {
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
        continue;
      }
      // 连接超时主动 abort：把浏览器原始 DOMException 换成可读文案，不把 "signal is aborted" 抛给界面
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new ApiError(0, "请求超时，请稍后重试");
      }
      throw error instanceof Error ? error : new Error(String(error));
    } finally {
      window.clearTimeout(timer);
    }
  }
  throw new Error("请求失败");
}

export async function api<T>(path: string, opts: RequestInit & { timeout?: number } = {}): Promise<T> {
  const { timeout, ...fetchOpts } = opts;
  const connectTimeout = timeout ?? CONNECT_TIMEOUT_MS;
  const method = (fetchOpts.method || "GET").toUpperCase();

  const generation = sessionGeneration;
  const data = await rawFetch<T>(path, fetchOpts, connectTimeout, method);
  if (generation !== sessionGeneration) {
    throw new ApiError(0, "会话已变更");
  }
  if (method !== "GET" && /^\/(?:admin|creator)\/scenarios(?:\/|$)|^\/scenario-rosters\/[^/]+\/challenges$/.test(path)) {
    const affected = { queryKey: ["scenarios"] };
    await queryClient.cancelQueries(affected);
    void queryClient.invalidateQueries(affected);
  }
  return data;
}
