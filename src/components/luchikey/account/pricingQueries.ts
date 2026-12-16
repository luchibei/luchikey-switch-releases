import { useQuery } from "@tanstack/react-query";
import { pricingApi } from "@/lib/api/relayPricing";
import { relayQueryKeys, retryTransient, useRelaySignedIn } from "./queries";

const PRICING_STALE_MS = 10 * 60_000;

export function useModelPricing(enabled = true) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.pricing,
    queryFn: () => pricingApi.list(),
    enabled: signedIn && enabled,
    staleTime: PRICING_STALE_MS,
    retry: retryTransient,
  });
}

export function useModelPlaza(enabled = false) {
  return useQuery({
    queryKey: relayQueryKeys.pricingPlaza,
    queryFn: () => pricingApi.plaza(),
    enabled,
    staleTime: PRICING_STALE_MS,
    retry: retryTransient,
  });
}

export function usePricingDescription(enabled = false) {
  return useQuery({
    queryKey: relayQueryKeys.pricingPlaza,
    queryFn: () => pricingApi.plaza(),
    enabled,
    select: (d) => d.description.trim(),
    staleTime: PRICING_STALE_MS,
    retry: false,
  });
}

export function useGroupRates(enabled = true) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.groupRates,
    queryFn: () => pricingApi.groupRates(),
    enabled: signedIn && enabled,
    staleTime: PRICING_STALE_MS,
    retry: retryTransient,
  });
}
