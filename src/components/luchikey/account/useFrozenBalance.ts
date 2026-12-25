import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRelayAccount } from "./RelayAccountProvider";
import { useProfile } from "./accountQueries";
import { relayQueryKeys } from "./queries";

const FROZEN_EPSILON = 0.000001;

/**
 * 读取当前登录用户的冻结余额：
 * - 资料未取到、或资料 id 与当前登录用户 id 不一致时返回 null；
 * - 小于 0.000001 视作 0；
 * - 冻结金额从 > 0 变小时自动失效一次 dashboard，更新会员卡可用余额。
 */
export function useFrozenBalance({ poll = false }: { poll?: boolean } = {}):
  | number
  | null {
  const queryClient = useQueryClient();
  const { status } = useRelayAccount();
  const profile = useProfile({ pollWhileFrozen: poll });
  const data = profile.data;
  const userId = status?.user?.id;

  const frozen =
    data && (userId === undefined || data.id === userId)
      ? (data.frozenBalance ?? 0) < FROZEN_EPSILON
        ? 0
        : (data.frozenBalance ?? 0)
      : null;

  const prevFrozenRef = useRef<number | null>(null);

  useEffect(() => {
    const prev = prevFrozenRef.current;
    prevFrozenRef.current = frozen;
    if (prev !== null && prev > 0 && frozen !== null && frozen < prev) {
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.dashboard,
      });
    }
  }, [frozen, queryClient]);

  return frozen;
}
