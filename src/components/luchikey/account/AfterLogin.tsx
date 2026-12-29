import type { ReactNode } from "react";
import {
  useRelayAccount,
  useRelayTransientState,
} from "./RelayAccountProvider";

/**
 * 登录页盖着或临时收起（检查代理 / 看看价格）时先不渲染里面的东西（比如首次启动的说明弹窗），
 * 登录或点了「先不登录」之后再出现。
 */
export function AfterLogin({ children }: { children: ReactNode }) {
  const { loading, loginTemporarilyClosed } = useRelayAccount();
  const { loginOpen } = useRelayTransientState();
  return loading || loginOpen || loginTemporarilyClosed ? null : (
    <>{children}</>
  );
}
