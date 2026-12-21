import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  TRAFFIC_PAGE_SIZE,
  trafficApi,
  type TrafficPeriod,
} from "@/lib/api/relayTraffic";
import {
  relayQueryKeys,
  retryTransient,
  useRelaySignedIn,
} from "../account/queries";

const TRAFFIC_STALE_MS = 60_000;

export function useTrafficSummary(params: {
  period: TrafficPeriod;
  date: string;
  apiKeyId: number | null;
}) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: [
      ...relayQueryKeys.accountUsage,
      "traffic",
      "summary",
      params,
    ] as const,
    queryFn: () =>
      trafficApi.report({
        period: params.period,
        date: params.date || undefined,
        apiKeyId: params.apiKeyId,
        view: "summary",
        pageSize: TRAFFIC_PAGE_SIZE,
      }),
    enabled: signedIn,
    staleTime: TRAFFIC_STALE_MS,
    refetchOnWindowFocus: false,
    placeholderData: signedIn ? keepPreviousData : undefined,
    retry: retryTransient,
  });
}

export function useTrafficDetails(params: {
  period: TrafficPeriod;
  date: string;
  apiKeyId: number | null;
  cursor: string | null;
}) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: [
      ...relayQueryKeys.accountUsage,
      "traffic",
      "details",
      params,
    ] as const,
    queryFn: () =>
      trafficApi.report({
        period: params.period,
        date: params.date || undefined,
        apiKeyId: params.apiKeyId,
        view: "details",
        cursor: params.cursor,
        pageSize: TRAFFIC_PAGE_SIZE,
      }),
    enabled: signedIn,
    staleTime: TRAFFIC_STALE_MS,
    refetchOnWindowFocus: false,
    placeholderData: signedIn ? keepPreviousData : undefined,
    retry: retryTransient,
  });
}

export function useTrafficKeys(query: string, enabled = true) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: [...relayQueryKeys.accountUsage, "traffic-keys", query] as const,
    queryFn: () => trafficApi.keys(query),
    enabled: enabled && signedIn,
    staleTime: TRAFFIC_STALE_MS,
    refetchOnWindowFocus: false,
    retry: retryTransient,
  });
}
