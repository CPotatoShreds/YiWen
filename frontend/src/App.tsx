import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth";
import UserMenu from "./components/UserMenu";
import Login from "./pages/Login";
import Register from "./pages/Register";
import ForgotPassword from "./pages/ForgotPassword";
import Terms from "./pages/Terms";
import Privacy from "./pages/Privacy";
import { Levels, LevelDetail } from "./pages/Levels";
import { AdminLevels, EditLevel } from "./pages/admin/AdminLevels";
import "./levels.css";
import Home from "./pages/Home";
import Tutorial from "./pages/Tutorial";
import Me from "./pages/Me";
import Yiwenlu from "./pages/Yiwenlu";
import Settings from "./pages/Settings";
import Scenarios from "./pages/Scenarios";
import ScenarioDetail from "./pages/ScenarioDetail";
import ScenarioRosterDetail from "./pages/ScenarioRosterDetail";
import ScenarioBattle from "./pages/ScenarioBattle";
import ScenarioRecords from "./pages/ScenarioRecords";
import ChallengeRedirect from "./pages/ChallengeRedirect";
import ScenarioComposer from "./pages/ScenarioComposer";
import AdminLayout from "./components/AdminLayout";
import AdminDashboard from "./pages/admin/Dashboard";
import AdminUsers from "./pages/admin/AdminUsers";
import AdminAbilities from "./pages/admin/AdminAbilities";
import AdminTraffic from "./pages/admin/AdminTraffic";
import AdminScenarios from "./pages/admin/AdminScenarios";
import AdminScenarioNew from "./pages/admin/AdminScenarioNew";
import InkLandscape from "./components/InkLandscape";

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
  const { user, initializing } = useAuth();
  return (
    <Routes key={initializing ? "restoring" : user?.id ?? "visitor"}>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/terms" element={<Terms />} />
      <Route path="/privacy" element={<Privacy />} />
      <Route path="/" element={<Navigate to="/home" replace />} />
      <Route path="/home" element={<Home />} />
      <Route path="/tutorial" element={<Tutorial />} />
      <Route path="/me" element={<RequireAuth><Me /></RequireAuth>} />
      <Route path="/yiwenlu" element={<RequireAuth><Yiwenlu /></RequireAuth>} />
      <Route path="/yiwenlu/characters/:id" element={<RequireAuth><Yiwenlu kind="character" /></RequireAuth>} />
      <Route path="/yiwenlu/abilities/:id" element={<RequireAuth><Yiwenlu kind="ability" /></RequireAuth>} />
      {/* 旧地址兼容重定向 */}
      <Route path="/abilities" element={<Navigate to="/yiwenlu" replace />} />
      <Route path="/creator" element={<Navigate to="/yiwenlu" replace />} />
      <Route path="/levels" element={<RequireAuth><Levels /></RequireAuth>} />
      <Route path="/levels/:id" element={<RequireAuth><LevelDetail /></RequireAuth>} />
      <Route path="/levels/:levelId/battle" element={<RequireAuth><ScenarioBattle /></RequireAuth>} />
      <Route path="/scenarios" element={<Scenarios />} />
      <Route path="/scenarios/:slug" element={<ScenarioDetail />} />
      {/* 刻印奇人：与 /rosters/:rosterId 同枝。v7 静态段优先于动态段，故 new 不会被当成 rosterId */}
      <Route path="/scenarios/:slug/rosters/new" element={<RequireAuth><ScenarioComposer /></RequireAuth>} />
      <Route path="/scenarios/:scenarioSlug/rosters/:rosterId" element={<ScenarioRosterDetail />} />
      <Route path="/scenarios/:scenarioSlug/rosters/:rosterId/battle" element={<RequireAuth><ScenarioBattle /></RequireAuth>} />
      <Route path="/scenarios/:scenarioSlug/rosters/:rosterId/records" element={<RequireAuth><ScenarioRecords /></RequireAuth>} />
      {/* 旧单局归档路由已废弃：兼容跳转到记录阅读页 */}
      <Route path="/scenario-challenges/:id" element={<RequireAuth><ChallengeRedirect /></RequireAuth>} />
      <Route path="/settings" element={<RequireAuth><Settings /></RequireAuth>} />
      <Route path="/admin" element={<RequireAuth><RequireAdmin><AdminLayout /></RequireAdmin></RequireAuth>}>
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
          <UserMenu />
          <div className="eaves" aria-hidden="true" />
          <main className="container">
            <SessionRoutes />
          </main>
        </div>
      </BrowserRouter>
    </AuthProvider>
  );
}
