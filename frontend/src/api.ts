import { demoMember, rehearse } from "./guide/rehearsal";
import { queryClient } from "./queryClient";

// API 客户端：Cookie 会话、续签、超时重试与统一错误。
export const API_BASE = import.meta.env.VITE_API_BASE || "/api";

const CONNECT_TIMEOUT_MS = 15000;
const GET_RETRIES = 2;
const CACHE_TTL_MS = 30_000;

export class ApiError extends Error {
  public readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

// 状态敏感的读路径用短 TTL：跨场进度随推演结果变化，短暂过期可接受且后台自愈
const CACHE_TTL_BY_PREFIX: [string, number][] = [["/scenarios", 10_000], ["/levels", 10_000]];

function ttlFor(path: string): number {
  for (const [prefix, ttl] of CACHE_TTL_BY_PREFIX) {
    if (path.startsWith(prefix)) return ttl;
  }
  return CACHE_TTL_MS;
}

function cachePolicyFor(path: string): "cache" | "skip" {
  if (path.includes("?")) return "skip"; // 带查询参数的结果随条件变化，不缓存
  if (path.startsWith("/admin/")) return "skip"; // 管理工具要实时
  if (path.startsWith("/scenario-challenges/")) return "skip"; // 进行中推演与猜词状态，需实时
  if (path.includes("/inquiries")) return "skip";
  return "cache";
}

// 会话隔离计数：登录/登出/换账号后，上一会话的在途响应不得写回当前界面。
let sessionGeneration = 0;

export function clearApiCache(): void {
  sessionGeneration++;
  queryClient.clear();
}

function detailMessage(detail: unknown, status: number): string {
  if (typeof detail === "string") return detail;
  if (detail && typeof detail === "object" && !Array.isArray(detail)) {
    // AppError 信封：{detail: 文案, code: 错误码}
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

// 跨标签页/跨请求的会话操作串行化（续签、登录、登出避免互相踩踏）
export function withSessionLock<T>(action: () => Promise<T>): Promise<T> {
  if (!navigator.locks) return action();
  return navigator.locks.request("ynfight-auth", () => action()) as unknown as Promise<T>;
}

// ── 401 自动续签：access 过期时先调 /auth/refresh，成功则重放原请求 ──
let refreshingSession: Promise<boolean> | null = null;

function tryRefreshSession(): Promise<boolean> {
  if (!refreshingSession) {
    const generation = sessionGeneration;
    refreshingSession = withSessionLock(async () => {
      if (generation !== sessionGeneration) return false;
      const session = await fetch(`${API_BASE}/auth/me`, {
        credentials: "include", cache: "no-store", signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
      });
      if (session.ok) return true;
      if (session.status !== 401) throw new ApiError(session.status, "暂时无法确认登录状态");
      for (let attempt = 0; attempt < 4; attempt++) {
        const result = await fetch(`${API_BASE}/auth/refresh`, {
          method: "POST", credentials: "include", signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
        });
        if (result.ok) return true;
        if (result.status === 401) return false;
        if (result.status !== 409) throw new ApiError(result.status, "暂时无法续签，请稍后重试");
        await new Promise((resolve) => setTimeout(resolve, 180));
      }
      throw new ApiError(409, "正在恢复登录状态，请稍后重试");
    }).finally(() => { refreshingSession = null; });
  }
  return refreshingSession;
}

/** 原始 Response 读取（导出文件、SSE 等二进制/流式场景）；含 401 自动续签与会话隔离。 */
export async function fetchWithSession(path: string, opts: RequestInit): Promise<Response> {
  const generation = sessionGeneration;
  const send = () => fetch(`${API_BASE}${path}`, { cache: "no-store", ...opts, credentials: "include" });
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
  if (demoMember) {
    if (path === "/auth/me" && method === "GET") return demoMember as T;
    if (path.startsWith("/auth/")) throw new ApiError(403, "演示不连接账号服务");
  }
  if (rehearse && !path.startsWith("/auth/")) return rehearse(path, fetchOpts) as T;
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
      // 连接超时主动 abort：把浏览器原始 DOMException 换成可读文案
      if (error instanceof DOMException && error.name === "AbortError" && !fetchOpts.signal?.aborted) {
        throw new ApiError(0, "请求超时，请稍后重试");
      }
      throw error instanceof Error ? error : new Error(String(error));
    } finally {
      window.clearTimeout(timer);
    }
  }
  throw new Error("请求失败");
}

/** 无缓存直发（供 TanStack Query 的查询函数使用）；GET 失败按次数重试，写请求不自动重放。 */
export async function request<T>(path: string, opts: RequestInit & { timeout?: number } = {}): Promise<T> {
  const { timeout, ...fetchOpts } = opts;
  const method = (fetchOpts.method || "GET").toUpperCase();
  return rawFetch<T>(path, fetchOpts, timeout ?? CONNECT_TIMEOUT_MS, method);
}

/** 页面读写统一入口：GET 可走 Query 缓存，写请求完成后失效全部 API 查询。 */
export async function api<T>(path: string, opts: RequestInit & { timeout?: number } = {}): Promise<T> {
  const { timeout, ...fetchOpts } = opts;
  const connectTimeout = timeout ?? CONNECT_TIMEOUT_MS;
  const method = (fetchOpts.method || "GET").toUpperCase();

  if (method === "GET" && cachePolicyFor(path) === "cache") {
    return queryClient.fetchQuery<T>({
      queryKey: ["api", path],
      queryFn: ({ signal }) => rawFetch<T>(path, { ...fetchOpts, signal }, connectTimeout, method),
      staleTime: ttlFor(path),
    });
  }

  const generation = sessionGeneration;
  const data = await rawFetch<T>(path, fetchOpts, connectTimeout, method);
  if (generation !== sessionGeneration) {
    throw new ApiError(0, "会话已变更");
  }
  if (method !== "GET") {
    // 会话切换立即隔离旧用户数据，不在已退出的会话上触发受保护查询重取。
    if (path === "/auth/logout" || path === "/auth/login" || (path === "/auth/me" && method === "DELETE")) {
      clearApiCache();
    } else {
      await queryClient.invalidateQueries({ queryKey: ["api"] });
    }
  }
  return data;
}
