import { Link, useLocation } from "react-router-dom";
import PageShell from "../components/PageShell";

export default function ForgotPassword() {
  const location = useLocation();
  return <PageShell title="忘记密码" width="read">
    <section className="level-section">
      <p>请联系管理员，提供你的用户名，由管理员核验身份后重置密码。</p>
      <Link className="btn btn-primary" to="/login" state={location.state}>返回登录</Link>
    </section>
  </PageShell>;
}
