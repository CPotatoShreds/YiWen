import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "../auth";
import { GearIcon, LogoutIcon, ShieldIcon, UserRoundIcon } from "./icons";

/** 右上角悬浮用户入口：头像字+名号按钮，Radix DropdownMenu 负责展开、键盘与焦点归还。 */
export default function UserMenu() {
  const { user, initializing, authError, logout } = useAuth();
  const location = useLocation();
  if (initializing || ["/login", "/register"].includes(location.pathname)) return null;
  if (!user) return <div className="user-menu">
    <Link className="btn btn-ghost" to="/login" state={{ from: location }}>登录</Link>
  </div>;
  return (
    <div className="user-menu">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button type="button" className="user-menu__trigger" aria-label="打开账号菜单">
            <span className="user-menu__avatar" aria-hidden="true">
              {user.username.slice(0, 1)}
            </span>
            <span className="user-menu__name">{user.username}</span>
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content className="user-menu__panel" align="end" sideOffset={8}>
          <DropdownMenu.Label className="user-menu__identity">
            <span className="user-menu__avatar user-menu__avatar--lg" aria-hidden="true">
              {user.username.slice(0, 1)}
            </span>
            <span className="user-menu__who">
              <strong>{user.username}</strong>
              <span>{user.is_admin ? "管理员" : "异闻师"}</span>
            </span>
          </DropdownMenu.Label>
          <DropdownMenu.Item asChild className="user-menu__item">
            <Link to="/me"><UserRoundIcon size={15} /> 用户信息</Link>
          </DropdownMenu.Item>
          <DropdownMenu.Item asChild className="user-menu__item">
            <Link to="/settings"><GearIcon size={15} /> 设置</Link>
          </DropdownMenu.Item>
          {user.is_admin && (
            <DropdownMenu.Item asChild className="user-menu__item">
              <Link to="/admin"><ShieldIcon size={15} /> 管理</Link>
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item
            className="user-menu__item user-menu__item--quit"
            onSelect={() => void logout()}
          >
            <LogoutIcon size={15} /> 退出登录
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      {authError && <p className="err" role="alert">{authError}</p>}
    </div>
  );
}
