import { NavLink, Outlet } from "react-router-dom";
import "./AdminLayout.css";
import PageShell from "./PageShell";
import { BarChart3Icon, BookIcon, ScrollIcon, TargetIcon, UsersIcon } from "./icons";

const links = [
  { to: "/admin", label: "总览", icon: TargetIcon, end: true },
  { to: "/admin/users", label: "异闻师", icon: UsersIcon },
  { to: "/admin/levels", label: "入世集管理", icon: TargetIcon },
  { to: "/admin/scenarios", label: "小天下集", icon: ScrollIcon },
  { to: "/admin/abilities", label: "奇术", icon: BookIcon },
  { to: "/admin/traffic", label: "流量", icon: BarChart3Icon },
];

export default function AdminLayout() {
  return (
    <PageShell
      width="wide"
      title="后台案牍"
      back={{ to: "/home", label: "返回首页" }}
    >
      <div className="admin-desk">
        <nav className="admin-subnav" aria-label="后台导航">
          {links.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} className={({ isActive }) => isActive ? "is-active" : ""}>
              <Icon size={15} /> {label}
            </NavLink>
          ))}
          <i className="ink-picture art-admin" aria-hidden="true" />
        </nav>
        <div className="admin-paper"><Outlet /></div>
      </div>
    </PageShell>
  );
}
