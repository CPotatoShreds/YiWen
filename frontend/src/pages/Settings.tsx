import PageShell from "../components/PageShell";
import ModelProfiles from "../components/ModelProfiles";
import ChangePassword from "../components/ChangePassword";
import DangerZone from "../components/DangerZone";
import { Link } from "react-router-dom";

export default function Settings() {
  return (
    <PageShell title="设置" back={{ to: "/home", label: "返回首页" }}>
      <div className="settings-workspace">
        <section className="settings-model">
          <ModelProfiles />
          <i className="ink-picture art-settings" aria-hidden="true" />
        </section>
        <div className="settings-account">
          <ChangePassword />
          <section className="panel settings-guide">
            <h2 className="panel-title">新手引导</h2>
            <Link className="btn btn-ghost" to="/onboarding?replay=1">重玩新手引导</Link>
          </section>
          <DangerZone />
        </div>
      </div>
    </PageShell>
  );
}
