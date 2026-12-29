import { lazy, Suspense, useEffect } from "react";
import { SHELL_ROOT_SELECTOR } from "../shell/shellRoot";
import {
  useRelayAccount,
  useRelayTransientState,
} from "./RelayAccountProvider";

const LoginScreen = lazy(() =>
  import("../login/LoginScreen").then((m) => ({ default: m.LoginScreen })),
);

/**
 * 要登录时把登录页整窗盖在主界面上面（主界面照常挂着，登录后直接露出来）。
 * 层级低于弹窗：登录页开着时从浏览器点进来的导入链接，确认框照样显示在最上面。
 */
export function LoginOverlay({ onOpenProxy }: { onOpenProxy?: () => void }) {
  const { loading } = useRelayAccount();
  const { loginOpen } = useRelayTransientState();
  const covering = loading || loginOpen;

  // 盖住主界面的时候让整个外壳（标题条、钱包栏、白纸）不接收焦点和点击，Tab 不会跑到
  // 登录页后面去。找不到外壳标记时退回到内容区的上一层
  useEffect(() => {
    if (!covering) return;
    const shell =
      document.querySelector<HTMLElement>(SHELL_ROOT_SELECTOR) ??
      document.getElementById("content-area")?.parentElement;
    if (!shell) return;
    shell.inert = true;
    return () => {
      shell.inert = false;
    };
  }, [covering]);

  // 还在读本机记住的登录（很快）：先盖一层底色，免得主界面闪一下又换成登录页
  if (loading) {
    return (
      <div
        className="fixed inset-0 z-30 bg-[var(--lk-window)]"
        data-testid="luchikey-login-loading"
      />
    );
  }
  if (!loginOpen) return null;
  return (
    <div className="fixed inset-0 z-30" data-lk-login-overlay="">
      <Suspense fallback={<div className="h-screen bg-[var(--lk-window)]" />}>
        <LoginScreen onOpenProxy={onOpenProxy} />
      </Suspense>
    </div>
  );
}
