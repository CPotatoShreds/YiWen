import PageShell from "../components/PageShell";
import ModelProfiles from "../components/ModelProfiles";
import ChangePassword from "../components/ChangePassword";
import DangerZone from "../components/DangerZone";
import { CloudDivider } from "../components/Ornaments";
import { Link } from "react-router-dom";

export default function Settings() {
  return (
    <PageShell title="设置" subtitle="你的偏好与模型配置" back={{ to: "/home", label: "返回首页" }}>
      <ChangePassword />
      <ModelProfiles />
      <section className="level-section">
        <h2>新手引导</h2>
        <Link className="btn btn-ghost" to="/onboarding?replay=1">重玩新手引导</Link>
      </section>
      <CloudDivider />
      <DangerZone />
    </PageShell>
  );
}
