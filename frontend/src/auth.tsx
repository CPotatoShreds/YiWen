import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ApiError, api, clearApiCache, withSessionLock } from "./api";

export interface User {
  id: number;
  username: string;
  is_admin: boolean;
  onboarding_status: "pending" | "started" | "done";
}

interface AuthCtx {
  user: User | null;
  initializing: boolean;
  authError: string;
  login: (username: string, password: string) => Promise<void>;
  register: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  updateOnboarding: (action: "start" | "finish") => Promise<void>;
  refresh: () => Promise<void>;
  endSession: () => void;
}

const Ctx = createContext<AuthCtx>(null!);
const SESSION_SIGNAL = "ynfight-session-change";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [authError, setAuthError] = useState("");
  const version = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++version.current;
    try {
      const member = await api<User>("/auth/me", { cache: "no-store" });
      if (version.current === current) {
        setUser(member);
        setAuthError("");
      }
    } catch (error) {
      if (version.current !== current) return;
      if (error instanceof ApiError && error.status === 401) {
        setUser(null);
        setAuthError("");
      } else {
        setAuthError("暂时无法确认登录状态，请重试。");
      }
    } finally {
      if (version.current === current) setInitializing(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const changed = (event: StorageEvent) => {
      if (event.key !== SESSION_SIGNAL) return;
      clearApiCache();
      setUser(null);
      setInitializing(true);
      void refresh();
    };
    const cancelRestore = () => { version.current++; };
    window.addEventListener("storage", changed);
    return () => {
      cancelRestore();
      window.removeEventListener("storage", changed);
    };
  }, [refresh]);

  function announceChange() {
    localStorage.removeItem("quietLevels");
    localStorage.setItem(SESSION_SIGNAL, String(Date.now()) + ":" + crypto.getRandomValues(new Uint32Array(1))[0]);
  }

  function endSession() {
    version.current++;
    clearApiCache();
    setUser(null);
    setAuthError("");
    setInitializing(false);
    announceChange();
  }

  async function login(username: string, password: string) {
    await withSessionLock(() => api("/auth/login", { method: "POST", body: JSON.stringify({ username, password }) }));
    clearApiCache();
    await refresh();
    announceChange();
  }

  async function register(username: string, password: string) {
    const member = await withSessionLock(() => api<User>("/auth/register", { method: "POST", body: JSON.stringify({ username, password }) }));
    version.current++;
    clearApiCache();
    setUser(member);
    setAuthError("");
    setInitializing(false);
    announceChange();
  }

  async function logout() {
    try {
      await withSessionLock(() => api("/auth/logout", { method: "POST" }));
      endSession();
    } catch {
      setAuthError("退出登录失败，请重试。");
    }
  }

  async function updateOnboarding(action: "start" | "finish") {
    const member = await api<User>("/auth/me/onboarding", { method: "POST", body: JSON.stringify({ action }) });
    setUser(current => current?.id === member.id ? member : current);
  }

  return <Ctx.Provider value={{ user, initializing, authError, login, register, logout, updateOnboarding, refresh, endSession }}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);
