import { useQuery } from "@tanstack/react-query";
import {
  lazyModule,
  relayPollInterval,
  relayQueryKeys,
  retryTransient,
  usePublicSettings,
  useRelaySignedIn,
} from "./queries";

const loadSubscriptionsApi = lazyModule(
  () => import("@/lib/api/relaySubscriptions"),
);
const loadPlatformQuotasApi = lazyModule(
  () => import("@/lib/api/relayPlatformQuotas"),
);

const SUBSCRIPTIONS_STALE_MS = 60_000;
const SUBSCRIPTIONS_POLL_MS = 5 * 60_000;

export interface SubscriptionsOptions {
  /** 仅常驻单点（WalletCard）开启定时轮询，其余页面共享缓存。 */
  poll?: boolean;
}

export function useSubscriptions({ poll = false }: SubscriptionsOptions = {}) {
  const signedIn = useRelaySignedIn();
  const settings = usePublicSettings();
  const enabled = signedIn && Boolean(settings.data?.subscriptionEnabled);

  return useQuery({
    queryKey: relayQueryKeys.subscriptions,
    queryFn: async () => (await loadSubscriptionsApi()).subscriptionsApi.list(),
    enabled,
    staleTime: SUBSCRIPTIONS_STALE_MS,
    refetchInterval: poll ? relayPollInterval(SUBSCRIPTIONS_POLL_MS) : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: retryTransient,
  });
}

export function usePlatformQuotas() {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.platformQuotas,
    queryFn: async () =>
      (await loadPlatformQuotasApi()).platformQuotasApi.list(),
    enabled: signedIn,
    staleTime: SUBSCRIPTIONS_STALE_MS,
    retry: retryTransient,
  });
}
