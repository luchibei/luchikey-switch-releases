import { useQuery } from "@tanstack/react-query";
import {
  lazyModule,
  relayQueryKeys,
  retryTransient,
  useRelaySignedIn,
} from "./queries";

const loadPricingApi = lazyModule(() => import("@/lib/api/relayPricing"));

const PRICING_STALE_MS = 10 * 60_000;

export function useModelPricing(enabled = true) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.pricing,
    queryFn: async () => (await loadPricingApi()).pricingApi.list(),
    enabled: signedIn && enabled,
    staleTime: PRICING_STALE_MS,
    retry: retryTransient,
  });
}

export function useModelPlaza(enabled = false) {
  return useQuery({
    queryKey: relayQueryKeys.pricingPlaza,
    queryFn: async () => (await loadPricingApi()).pricingApi.plaza(),
    enabled,
    staleTime: PRICING_STALE_MS,
    retry: retryTransient,
  });
}

export function usePricingDescription(enabled = false) {
  return useQuery({
    queryKey: relayQueryKeys.pricingPlaza,
    queryFn: async () => (await loadPricingApi()).pricingApi.plaza(),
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
    queryFn: async () => (await loadPricingApi()).pricingApi.groupRates(),
    enabled: signedIn && enabled,
    staleTime: PRICING_STALE_MS,
    retry: retryTransient,
  });
}
