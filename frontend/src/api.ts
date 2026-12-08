// API 客户端：Cookie 会话 + 统一错误处理 + 连接超时 + GET 网络失败重试 + GET 内存 SWR 缓存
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

// ── GET 客户端缓存（staleness-while-revalidate）──
// 读多写少的稳定数据做内存缓存：TTL 内命中直接返回；过期返回旧值并后台刷新；
// 无缓存时 in-flight 去重。进行中的推演由 SSE 实时驱动、管理端要实时，均豁免。
type CacheEntry = { data: unknown; at: number };
const cacheStore = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<unknown>>();
const refreshing = new Set<string>();

// 状态敏感的读路径用短 TTL：跨场进度随推演结果变化，短暂过期可接受且后台自愈
const CACHE_TTL_BY_PREFIX: [string, number][] = [["/scenarios", 10_000]];

function ttlFor(path: string): number {
  for (const [prefix, ttl] of CACHE_TTL_BY_PREFIX) {
    if (path.startsWith(prefix)) return ttl;
  }
  return CACHE_TTL_MS;
}

function cachePolicyFor(path: string): "cache" | "skip" {
  return /^\/scenarios(?:\/[^/?]+(?:\/rosters)?)?$/.test(path) ? "cache" : "skip";
}

// 变更请求成功后按前缀失效缓存：同一资源的 POST/DELETE 后，缓存数据已过期
const MUTATE_PREFIXES = [
  "/auth",
  "/creator",
  "/llm-profiles",
  "/scenarios",
];

function invalidateCache(): void {
  for (const key of cacheStore.keys()) {
    if (MUTATE_PREFIXES.some((p) => key.startsWith(p))) cacheStore.delete(key);
  }
}

let sessionGeneration = 0;

export function clearApiCache(): void {
  sessionGeneration++;
  cacheStore.clear();
  inflight.clear();
  refreshing.clear();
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
    cache: cachePolicyFor(path) === "skip" ? "no-store" : "default", ...opts, credentials: "include",
  });
  let response = await send();
  const allowRefresh = !/^\/auth\/(?:login|register|refresh|logout)(?:$|\?)/.test(path);
  if (response.status === 401 && allowRefresh && generation === sessionGeneration && !opts.signal?.aborted) {
    if (await tryRefreshSession() && generation === sessionGeneration && !opts.signal?.aborted) response = await send();
  }
  if (generation !== sessionGeneration && cachePolicyFor(path) === "skip") {
    await response.body?.cancel();
    throw new ApiError(0, "会话已变更");
  }
  return response;
}

async function rawFetch<T>(path: string, fetchOpts: RequestInit, connectTimeout: number, method: string): Promise<T> {  const maxAttempts = method === "GET" ? GET_RETRIES + 1 : 1;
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
      return res.json() as Promise<T>;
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

function scheduleRefetch(path: string): void {
  if (refreshing.has(path)) return;
  refreshing.add(path);
  const generation = sessionGeneration;
  rawFetch<unknown>(path, {}, CONNECT_TIMEOUT_MS, "GET")
    .then((data) => {
      if (data != null && generation === sessionGeneration) cacheStore.set(path, { data, at: Date.now() });
    })
    .catch(() => {
      // 静默：旧值继续可用，下轮再刷
    })
    .finally(() => { if (generation === sessionGeneration) refreshing.delete(path); });
}

export async function api<T>(path: string, opts: RequestInit & { timeout?: number } = {}): Promise<T> {
  const { timeout, ...fetchOpts } = opts;
  const connectTimeout = timeout ?? CONNECT_TIMEOUT_MS;
  const method = (fetchOpts.method || "GET").toUpperCase();

  if (method === "GET" && fetchOpts.cache !== "no-store" && cachePolicyFor(path) === "cache") {
    const hit = cacheStore.get(path);
    if (hit) {
      if (Date.now() - hit.at < ttlFor(path)) return hit.data as T; // TTL 内：直接命中
      scheduleRefetch(path); // 过期：旧值先用，后台刷新
      return hit.data as T;
    }
    const inFlight = inflight.get(path);
    if (inFlight) return inFlight as Promise<T>;
    const generation = sessionGeneration;
    const p = rawFetch<T>(path, fetchOpts, connectTimeout, method).then((data) => {
      if (data != null && generation === sessionGeneration) cacheStore.set(path, { data, at: Date.now() });
      return data;
    });
    inflight.set(path, p);
    try {
      return await p;
    } finally {
      if (inflight.get(path) === p) inflight.delete(path);
    }
  }

  const generation = sessionGeneration;
  const data = await rawFetch<T>(path, fetchOpts, connectTimeout, method);
  if (generation !== sessionGeneration && cachePolicyFor(path) === "skip") {
    throw new ApiError(0, "会话已变更");
  }
  if (method !== "GET") invalidateCache();
  return data;
}
