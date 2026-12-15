import { lazy, Suspense, useEffect, useRef } from "react";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider, useAuth } from "./auth";
import { queryClient } from "./queryClient";
import UserMenu from "./components/UserMenu";
import Login from "./pages/Login";
import Register from "./pages/Register";
import "./levels.css";
import Home from "./pages/Home";
import Onboarding, { OnboardingLayout } from "./pages/Onboarding";
import InkLandscape from "./components/InkLandscape";

const ForgotPassword = lazy(() => import("./pages/ForgotPassword"));
const Terms = lazy(() => import("./pages/Terms"));
const Privacy = lazy(() => import("./pages/Privacy"));
const Me = lazy(() => import("./pages/Me"));
const Yiwenlu = lazy(() => import("./pages/Yiwenlu"));
const Settings = lazy(() => import("./pages/Settings"));
const GuessLayout = lazy(() => import("./components/GuessLayout"));
const Levels = lazy(() => import("./pages/Levels").then(module => ({ default: module.Levels })));
const Scenarios = lazy(() => import("./pages/Scenarios"));
const ScenarioDetail = lazy(() => import("./pages/ScenarioDetail"));
const ChallengeDeck = lazy(() => import("./pages/ScenarioRosterDetail"));
const ScenarioBattle = lazy(() => import("./pages/ScenarioBattle"));
const ScenarioRecords = lazy(() => import("./pages/ScenarioRecords"));
const ScenarioComposer = lazy(() => import("./pages/ScenarioComposer"));
const AdminLayout = lazy(() => import("./components/AdminLayout"));
const AdminDashboard = lazy(() => import("./pages/admin/Dashboard"));
const AdminUsers = lazy(() => import("./pages/admin/AdminUsers"));
const AdminAbilities = lazy(() => import("./pages/admin/AdminAbilities"));
const AdminTraffic = lazy(() => import("./pages/admin/AdminTraffic"));
const AdminScenarios = lazy(() => import("./pages/admin/AdminScenarios"));
const AdminScenarioNew = lazy(() => import("./pages/admin/AdminScenarioNew"));
const AdminLevels = lazy(() => import("./pages/admin/AdminLevels").then(module => ({ default: module.AdminLevels })));
const EditLevel = lazy(() => import("./pages/admin/AdminLevels").then(module => ({ default: module.EditLevel })));

/** 会话恢复中的占位。不可 return null —— 那会让刷新后出现一瞬白屏。 */
function AppLoading() {
  return (
    <div className="app-loading" role="status" aria-busy="true" aria-label="载入中">
      <span className="skeleton app-loading__bar" />
    </div>
  );
}

function RequireAuth({ children }: { children: React.ReactElement }) {
  const { user, initializing, authError, refresh } = useAuth();
  const location = useLocation();
  if (initializing) return <AppLoading />;
  if (authError && !user) return <div className="app-loading" role="alert">
    <p>{authError}</p><button className="btn btn-ghost" onClick={() => void refresh()}>重试</button>
  </div>;
  // 记住来处：深链（分享、书签）不能被「请先登录」这一跳吃掉
  return user ? children : <Navigate to="/login" replace state={{ from: location }} />;
}

function RequireAdmin({ children }: { children: React.ReactElement }) {
  const { user, initializing } = useAuth();
  if (initializing) return <AppLoading />;
  // 未登录的情况由外层 RequireAuth 拦下并带上 returnTo，这里只处理「已登录但非管理员」
  return user?.is_admin ? children : <Navigate to="/home" replace />;
}

function SessionRoutes() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const previousPath = useRef(pathname);
  useEffect(() => {
    if (pathname === previousPath.current) return;
    // 名册与卷面之间的焦点由异闻录自己管理。
    const withinBook = previousPath.current.startsWith("/yiwenlu") && pathname.startsWith("/yiwenlu");
    previousPath.current = pathname;
    if (withinBook) return;
    document.getElementById("main-content")?.focus({ preventScroll: true });
  }, [pathname]);
  return (
    <Routes key={user?.id ?? "visitor"}>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/terms" element={<Terms />} />
      <Route path="/privacy" element={<Privacy />} />
      <Route element={<RequireAuth><OnboardingLayout /></RequireAuth>}>
        <Route path="/" element={<Navigate to="/home" replace />} />
        <Route path="/home" element={<Home />} />
        <Route path="/onboarding" element={<Onboarding />} />
        <Route path="/me" element={<Me />} />
        <Route path="/yiwenlu" element={<Yiwenlu />} />
        <Route path="/yiwenlu/characters/:id" element={<Yiwenlu kind="character" />} />
        <Route path="/yiwenlu/abilities/:id" element={<Yiwenlu kind="ability" />} />
        <Route path="/levels" element={<Levels />} />
        <Route element={<GuessLayout />}>
          <Route path="/levels/:levelId" element={<ChallengeDeck />} />
          <Route path="/levels/:levelId/records" element={<ScenarioRecords />} />
          <Route path="/levels/:levelId/battle" element={<ScenarioBattle />} />
        </Route>
        <Route path="/scenarios" element={<Scenarios />} />
        <Route path="/scenarios/:slug" element={<ScenarioDetail />} />
        {/* 刻印奇人：与 /rosters/:rosterId 同枝。v7 静态段优先于动态段，故 new 不会被当成 rosterId */}
        <Route path="/scenarios/:slug/rosters/new" element={<ScenarioComposer />} />
        <Route element={<GuessLayout />}>
          <Route path="/scenarios/:scenarioSlug/rosters/:rosterId" element={<ChallengeDeck />} />
          <Route path="/scenarios/:scenarioSlug/rosters/:rosterId/battle" element={<ScenarioBattle />} />
          <Route path="/scenarios/:scenarioSlug/rosters/:rosterId/records" element={<ScenarioRecords />} />
        </Route>
        <Route path="/settings" element={<Settings />} />
        <Route path="/admin" element={<RequireAdmin><AdminLayout /></RequireAdmin>}>
          <Route index element={<AdminDashboard />} />
          <Route path="users" element={<AdminUsers />} />
          <Route path="abilities" element={<AdminAbilities />} />
          <Route path="traffic" element={<AdminTraffic />} />
          <Route path="levels" element={<AdminLevels />} />
          <Route path="levels/new" element={<EditLevel />} />
          <Route path="levels/:id" element={<EditLevel />} />
          <Route path="scenarios" element={<AdminScenarios />} />
          {/* 立卷：静态段优先于任何动态段，与 /scenarios/:slug/rosters/new 同一条规矩 */}
          <Route path="scenarios/new" element={<AdminScenarioNew />} />
        </Route>
        <Route path="*" element={<Navigate to="/home" replace />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <div className="app">
          {/* 全站底景：整站一张宣纸，路由切换不重挂（画稿是模块级单例） */}
          <InkLandscape />
          <a className="skip-link" href="#main-content">跳到正文</a>
          <UserMenu />
          <div className="eaves" aria-hidden="true" />
          <main className="container" id="main-content" tabIndex={-1}>
            <QueryClientProvider client={queryClient}>
              <Suspense fallback={<AppLoading />}>
                <SessionRoutes />
              </Suspense>
            </QueryClientProvider>
          </main>
        </div>
      </BrowserRouter>
    </AuthProvider>
  );
}
