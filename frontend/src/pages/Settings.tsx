import PageShell from "../components/PageShell";
import ModelProfiles from "../components/ModelProfiles";
import ChangePassword from "../components/ChangePassword";
import DangerZone from "../components/DangerZone";
import { useAuth } from "../auth";
import { useGuide } from "../guide/context";
import { chapters } from "../guide/script";

export default function Settings() {
  const { user } = useAuth();
  const { start } = useGuide();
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
            <p className="muted">分节重温使用示例，不消耗墨迹，也不改动你的记录。</p>
            {chapters.map(([title, id]) => {
              const locked = id === "volumes" && !user?.volumes_unlocked;
              return <button key={id} className="btn btn-ghost" disabled={locked} onClick={() => start(id)}>
                {title}{locked && " · 通过入世集前三篇解锁"}
              </button>;
            })}
          </section>
          <DangerZone />
        </div>
      </div>
    </PageShell>
  );
}
