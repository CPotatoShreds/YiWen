import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth";
import { returnTo } from "../nav";
import { InkMountains, Lantern, SealStamp, SwordsmanScene } from "../components/Ornaments";
import { EyeIcon, EyeOffIcon } from "../components/icons";

/** 登录页：居中卡片 + 明确层级 + 密码可见切换 + 错误提示 + 条款微文案。 */
export default function Login() {
  const { login } = useAuth();
  const nav = useNavigate();
  const location = useLocation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await login(username.trim(), password);
      // 回到被拦下的那一处；没有来处才落到首页。用 replace，避免后退键又回到登录页
      nav(returnTo(location.state) ?? "/home", { replace: true });
    } catch (e2: any) {
      setErr(e2?.message || "登录失败，请稍后重试");
      setBusy(false); // 登录失败保持表单可用；成功后不再恢复（页面即将跳转）
    }
  }

  return (
    <div className="auth">
      {/* 书坊正门：月牙侠客 + 远山 + 两盏灯笼 */}
      <div className="auth__scene" aria-hidden="true">
        <SwordsmanScene className="scene-moon" />
        <InkMountains className="scene-mountains" />
      </div>
      <div className="auth__lanterns" aria-hidden="true">
        <span className="lantern lantern--l">
          <Lantern size={34} />
        </span>
        <span className="lantern lantern--r">
          <Lantern size={30} />
        </span>
      </div>
      <div className="auth__card rise">
        <div className="auth__brand">
          <span className="brand__mark">
            <SealStamp char="异" size={40} />
          </span>
          <h1>异闻录</h1>
        </div>
        <p className="auth__sub">登录，继续你的行迹</p>

        {err && (
          <div className="auth-alert" role="alert">
            {err}
          </div>
        )}

        {location.state?.passwordChanged && <p role="status">密码已修改，请重新登录。</p>}
        <form onSubmit={submit} noValidate>
          <div className="field">
            <label htmlFor="login-username">用户名</label>
            <input
              id="login-username"
              className="input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="你的名号"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
            />
          </div>

          <div className="field">
            <div className="field-label-row">
              <label htmlFor="login-password">密码</label>
              <Link className="field-link" to="/forgot-password" state={location.state}>
                忘记密码？
              </Link>
            </div>
            <div className="input-wrap">
              <input
                id="login-password"
                className="input"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="至少 6 位"
                autoComplete="current-password"
              />
              <button
                type="button"
                className="input-trail"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
              >
                {showPassword ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
              </button>
            </div>
          </div>

          <button className="btn btn-primary btn-block" disabled={busy || !username || !password}>
            {busy ? "登台中…" : "登录"}
          </button>
        </form>

        <p className="auth__foot">
          还没有账号？<Link to="/register" state={location.state}>立即注册</Link>
        </p>
        <p className="auth-legal">
          登录即表示同意
          <Link to="/terms" target="_blank">《用户协议》</Link>
          与
          <Link to="/privacy" target="_blank">《隐私政策》</Link>
        </p>
      </div>
    </div>
  );
}
