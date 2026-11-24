import type { ReactNode } from "react";
import { useRelayAccount } from "./RelayAccountProvider";

/**
 * 登录页盖着的时候先不渲染里面的东西（比如首次启动的说明弹窗，会挡在登录页上面），
 * 登录或点了「先不登录」之后再出现。
 */
export function AfterLogin({ children }: { children: ReactNode }) {
  const { loginOpen, loading } = useRelayAccount();
  return loading || loginOpen ? null : <>{children}</>;
}
