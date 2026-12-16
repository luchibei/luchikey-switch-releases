import { useQuery } from "@tanstack/react-query";
import { platformQuotasApi } from "@/lib/api/relayPlatformQuotas";
import { subscriptionsApi } from "@/lib/api/relaySubscriptions";
import {
  relayQueryKeys,
  retryTransient,
  usePublicSettings,
  useRelaySignedIn,
} from "./queries";
import { relayPollInterval } from "./supportQueries";

const SUBSCRIPTIONS_STALE_MS = 60_000;
const SUBSCRIPTIONS_POLL_MS = 5 * 60_000;

export function useSubscriptions() {
  const signedIn = useRelaySignedIn();
  const settings = usePublicSettings();
  const enabled = signedIn && Boolean(settings.data?.subscriptionEnabled);

  return useQuery({
    queryKey: relayQueryKeys.subscriptions,
    queryFn: () => subscriptionsApi.list(),
    enabled,
    staleTime: SUBSCRIPTIONS_STALE_MS,
    refetchInterval: relayPollInterval(SUBSCRIPTIONS_POLL_MS),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: retryTransient,
  });
}

export function usePlatformQuotas() {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.platformQuotas,
    queryFn: () => platformQuotasApi.list(),
    enabled: signedIn,
    staleTime: SUBSCRIPTIONS_STALE_MS,
    retry: retryTransient,
  });
}
