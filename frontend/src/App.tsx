import { lazy, Suspense } from "react";
import { BrowserRouter, MemoryRouter, Routes, Route, Navigate, Outlet, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth";
import AppFrame from "./components/AppFrame";
import { ConfirmProvider } from "./components/ConfirmProvider";
import AdminLayout from "./components/AdminLayout";
import "./levels.css";

const InkStyleReview = import.meta.env.DEV ? lazy(() => import("./pages/InkStyleReview")) : null;
const CoverPreview = import.meta.env.DEV ? lazy(() => import("./pages/CoverPreview")) : null;
const MarkPreview = import.meta.env.DEV ? lazy(() => import("./pages/MarkPreview")) : null;
const GuideDemo = import.meta.env.DEV ? lazy(() => import("./guide/DemoPage")) : null;
const Login = lazy(() => import("./pages/Login"));
const Register = lazy(() => import("./pages/Register"));
const ForgotPassword = lazy(() => import("./pages/ForgotPassword"));
const Terms = lazy(() => import("./pages/Terms"));
const Privacy = lazy(() => import("./pages/Privacy"));
const Home = lazy(() => import("./pages/Home"));
const Me = lazy(() => import("./pages/Me"));
const Yiwenlu = lazy(() => import("./pages/Yiwenlu"));
import { demo } from "./guide/demo";
import { GuideProvider } from "./guide/Guide";
const Settings = lazy(() => import("./pages/Settings"));
const Levels = lazy(() => import("./pages/Levels").then((module) => ({ default: module.Levels })));
const Scenarios = lazy(() => import("./pages/Scenarios"));
const ScenarioDetail = lazy(() => import("./pages/ScenarioDetail"));
const ChallengeDeck = lazy(() => import("./pages/ScenarioRosterDetail"));
const ScenarioBattle = lazy(() => import("./pages/ScenarioBattle"));
const ScenarioRecords = lazy(() => import("./pages/ScenarioRecords"));
const ScenarioComposer = lazy(() => import("./pages/ScenarioComposer"));
const ChallengeRedirect = lazy(() => import("./pages/ChallengeRedirect"));
const AdminDashboard = lazy(() => import("./pages/admin/Dashboard"));
const AdminUsers = lazy(() => import("./pages/admin/AdminUsers"));
const AdminAbilities = lazy(() => import("./pages/admin/AdminAbilities"));
const AdminTraffic = lazy(() => import("./pages/admin/AdminTraffic"));
const AdminScenarios = lazy(() => import("./pages/admin/AdminScenarios"));
const AdminScenarioNew = lazy(() => import("./pages/admin/AdminScenarioNew"));
const AdminLevels = lazy(() => import("./pages/admin/AdminLevels").then((module) => ({ default: module.AdminLevels })));
const EditLevel = lazy(() => import("./pages/admin/AdminLevels").then((module) => ({ default: module.EditLevel })));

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
  return (
    <Routes key={user?.id ?? "visitor"}>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/terms" element={<Terms />} />
      <Route path="/privacy" element={<Privacy />} />
      <Route element={<RequireAuth><Outlet /></RequireAuth>}>
        <Route path="/" element={<Navigate to="/home" replace />} />
        <Route path="/home" element={<Home />} />
        <Route path="/me/records" element={<ScenarioRecords />} />
        <Route path="/me" element={<Me />} />
        <Route path="/yiwenlu" element={<Yiwenlu />} />
        <Route path="/yiwenlu/characters/:id" element={<Yiwenlu kind="character" />} />
        <Route path="/yiwenlu/abilities/:id" element={<Yiwenlu kind="ability" />} />
        {/* 旧地址兼容重定向 */}
        <Route path="/abilities" element={<Navigate to="/yiwenlu" replace />} />
        <Route path="/creator" element={<Navigate to="/yiwenlu" replace />} />
        <Route path="/levels" element={<Levels />} />
        <Route path="/levels/:levelId" element={<ChallengeDeck />} />
        <Route path="/levels/:levelId/battle" element={<ScenarioBattle />} />
        <Route path="/levels/:levelId/records" element={<ScenarioRecords />} />
        <Route element={user?.volumes_unlocked ? <Outlet /> : <Navigate to="/home" replace />}>
        <Route path="/scenarios" element={<Scenarios />} />
        <Route path="/scenarios/:slug" element={<ScenarioDetail />} />
        {/* 刻印奇人：与 /rosters/:rosterId 同枝。v7 静态段优先于动态段，故 new 不会被当成 rosterId */}
        <Route path="/scenarios/:slug/rosters/new" element={<ScenarioComposer />} />
        <Route path="/scenarios/:scenarioSlug/rosters/:rosterId" element={<ChallengeDeck />} />
        <Route path="/scenarios/:scenarioSlug/rosters/:rosterId/battle" element={<ScenarioBattle />} />
        <Route path="/scenarios/:scenarioSlug/rosters/:rosterId/records" element={<ScenarioRecords />} />
        </Route>
        {/* 旧单局归档路由已废弃：兼容跳转到记录阅读页 */}
        <Route path="/scenario-challenges/:id" element={<ChallengeRedirect />} />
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
      </Route>
      <Route path="*" element={<Navigate to="/home" replace />} />
    </Routes>
  );
}

export default function App() {
  if (MarkPreview && location.pathname === "/mark-preview") {
    return <BrowserRouter><Suspense fallback={<AppLoading />}><MarkPreview /></Suspense></BrowserRouter>;
  }
  if (CoverPreview && location.pathname === "/cover-preview") {
    return <BrowserRouter><Suspense fallback={<AppLoading />}><CoverPreview /></Suspense></BrowserRouter>;
  }
  if (InkStyleReview && location.pathname === "/ink-style-review") {
    return <MemoryRouter><Suspense fallback={<AppLoading />}><InkStyleReview /></Suspense></MemoryRouter>;
  }
  if (GuideDemo && location.pathname === "/guide-preview") {
    return <Suspense fallback={<AppLoading />}><GuideDemo /></Suspense>;
  }
  const Router = demo ? MemoryRouter : BrowserRouter;
  return (
    <AuthProvider>
      <Router initialEntries={demo ? [demo.path] : undefined}>
        <ConfirmProvider>
          <GuideProvider><AppFrame>
            <Suspense fallback={<AppLoading />}>
              <SessionRoutes />
            </Suspense>
          </AppFrame></GuideProvider>
        </ConfirmProvider>
      </Router>
    </AuthProvider>
  );
}
