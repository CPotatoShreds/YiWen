import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api, withSessionLock } from "../api";
import { useAuth } from "../auth";

export default function ChangePassword() {
  const { endSession } = useAuth();
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/auth/me/password", { method: "PUT", body: JSON.stringify({ password, new_password: newPassword }) });
      await withSessionLock(async () => endSession());
      navigate("/login", { replace: true, state: { passwordChanged: true } });
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel">
    <h2 className="panel-title">修改密码</h2>
    <p className="muted">修改后，所有设备都需要重新登录。</p>
    <form onSubmit={submit} className="password-form">
      <label className="field">原密码<input className="input" type="password" autoComplete="current-password"
        required value={password} onChange={event => setPassword(event.target.value)} /></label>
      <label className="field">新密码<input className="input" type="password" autoComplete="new-password"
        required minLength={6} maxLength={64} value={newPassword} onChange={event => setNewPassword(event.target.value)} /></label>
      <button className="btn btn-primary" disabled={busy}>{busy ? "正在保存…" : "修改密码"}</button>
      {error && <p className="err" role="alert">{error}</p>}
    </form>
  </section>;
}
