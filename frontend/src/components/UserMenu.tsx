import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "../auth";
import { GearIcon, LogoutIcon, ShieldIcon, UserRoundIcon } from "./icons";

/** 右上角悬浮用户入口：头像字+名号按钮，展开纸面下拉（信息 / 设置 / 后台 / 退出）。 */
export default function UserMenu() {
  const { user, initializing, authError, logout } = useAuth();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const focusLast = useRef(false);

  useEffect(() => {
    if (!open) return;
    const items = rootRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    if (items?.length) items[focusLast.current ? items.length - 1 : 0].focus();
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    const { key } = event;
    if (key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (!open) {
      if (event.target === triggerRef.current && (key === "ArrowDown" || key === "ArrowUp")) {
        event.preventDefault();
        focusLast.current = key === "ArrowUp";
        setOpen(true);
      }
      return;
    }
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    const current = items.indexOf(document.activeElement as HTMLElement);
    let index: number;
    switch (key) {
      case "Home": index = 0; break;
      case "End": index = items.length - 1; break;
      case "ArrowDown": index = (current + 1) % items.length; break;
      case "ArrowUp": index = current <= 0 ? items.length - 1 : current - 1; break;
      default: return;
    }
    event.preventDefault();
    items[index]?.focus();
  }

  if (initializing || ["/login", "/register"].includes(location.pathname)) return null;
  if (!user) return <div className="user-menu">
    <Link className="btn btn-ghost" to="/login" state={{ from: location }}>登录</Link>
  </div>;
  return (
    <div className="user-menu" ref={rootRef} onKeyDown={moveFocus}>
      <button
        ref={triggerRef}
        type="button"
        className={"user-menu__trigger" + (open ? " is-open" : "")}
        onClick={() => { focusLast.current = false; setOpen(value => !value); }}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <span className="user-menu__avatar" aria-hidden="true">
          {user.username.slice(0, 1)}
        </span>
        <span className="user-menu__name">{user.username}</span>
      </button>
      {authError && <p className="err" role="alert">{authError}</p>}
      {open && (
        <div className="user-menu__panel" role="menu" onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
        }}>
          <div className="user-menu__identity">
            <span className="user-menu__avatar user-menu__avatar--lg" aria-hidden="true">
              {user.username.slice(0, 1)}
            </span>
            <div className="user-menu__who">
              <strong>{user.username}</strong>
              <span>{user.is_admin ? "管理员" : "异闻师"}</span>
            </div>
          </div>
          <Link role="menuitem" tabIndex={-1} className="user-menu__item" to="/me" onClick={() => setOpen(false)}>
            <UserRoundIcon size={15} /> 用户信息
          </Link>
          <Link role="menuitem" tabIndex={-1} className="user-menu__item" to="/settings" onClick={() => setOpen(false)}>
            <GearIcon size={15} /> 设置
          </Link>
          {user.is_admin && (
            <Link role="menuitem" tabIndex={-1} className="user-menu__item" to="/admin" onClick={() => setOpen(false)}>
              <ShieldIcon size={15} /> 管理
            </Link>
          )}
          <button
            role="menuitem"
            tabIndex={-1}
            type="button"
            className="user-menu__item user-menu__item--quit"
            onClick={() => {
              setOpen(false);
              void logout();
            }}
          >
            <LogoutIcon size={15} /> 退出登录
          </button>
        </div>
      )}
    </div>
  );
}
