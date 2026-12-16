import { useQuery } from "@tanstack/react-query";
import { qqBotApi } from "@/lib/api/relayQqBot";
import {
  relayQueryKeys,
  retryTransient,
  useRelaySignedIn,
} from "../../account/queries";
import { relayPollInterval } from "../../account/supportQueries";

/** 绑定码显示着时，多久看一次群里有没有人认领 */
const QQ_CLAIM_POLL_MS = 5_000;

/**
 * `active` 时（调用方：绑定码在界面上、没过期、还没人认领）每 5 秒重查一次绑定状态，群里有人
 * 认领了，这里不用点「刷新」就能看到。和 `useQqBinding` 是同一个查询（同一个键，缓存共用），
 * 这里只多一个定时；窗口在后台时不查（`refetchIntervalInBackground: false`）。
 *
 * 出现认领后调用方就停掉它：要确认的是用户眼前正在核对的这一个身份，之后的变化点「刷新」再看。
 * `staleTime: Infinity`：这个观察者只管定时，开始轮询的那一刻不另查一次（生成绑定码后已经重查过）。
 */
export function useQqClaimPolling(active: boolean): void {
  const signedIn = useRelaySignedIn();
  useQuery({
    queryKey: relayQueryKeys.qqBinding,
    queryFn: () => qqBotApi.binding(),
    enabled: signedIn && active,
    staleTime: Infinity,
    refetchInterval: active ? relayPollInterval(QQ_CLAIM_POLL_MS) : false,
    refetchIntervalInBackground: false,
    retry: retryTransient,
  });
}
