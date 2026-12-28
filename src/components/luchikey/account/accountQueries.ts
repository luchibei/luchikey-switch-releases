import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  lazyModule,
  relayPollInterval,
  relayQueryKeys,
  retryTransient,
  useGatewaySettings,
  useRelaySignedIn,
} from "./queries";

const loadProfileApi = lazyModule(() => import("@/lib/api/relayProfile"));
const loadTotpApi = lazyModule(() => import("@/lib/api/relayTotp"));
const loadPasskeysApi = lazyModule(() => import("@/lib/api/relayPasskeys"));
const loadSecurityRecordsApi = lazyModule(
  () => import("@/lib/api/relaySecurityRecords"),
);
const loadQqBotApi = lazyModule(() => import("@/lib/api/relayQqBot"));

export {
  addPendingProfilePatch,
  applyProfile,
  captureProfileTarget,
  enqueueProfileWrite,
  isSameSessionTarget,
  isSameTarget,
  isStaleProfileTargetError,
  removePendingProfilePatch,
  replayPendingProfilePatches,
  type ProfilePatch,
  type ProfileWriteTarget,
} from "./profileWriteQueue";

/**
 * 账号与安全页（第 4 批）的查询：个人资料、两步验证状态、通行密钥列表。
 * 两步验证的密钥、二维码地址、恢复码不在这里（只在对话框的状态里）。
 */

/** 资料、两步验证状态多久算新鲜（改了的时候直接更新缓存或作废） */
const PROFILE_STALE_MS = 60_000;
const FROZEN_BALANCE_POLL_MS = 30_000;
const frozenProfilePollInterval = relayPollInterval(FROZEN_BALANCE_POLL_MS);

export function useProfile(options?: { pollWhileFrozen?: boolean }) {
  const signedIn = useRelaySignedIn();
  const pollWhileFrozen = options?.pollWhileFrozen === true;
  return useQuery({
    queryKey: relayQueryKeys.profile,
    queryFn: async () => (await loadProfileApi()).profileApi.get(),
    enabled: signedIn,
    staleTime: PROFILE_STALE_MS,
    retry: retryTransient,
    refetchInterval: pollWhileFrozen
      ? (query) =>
          (query.state.data?.frozenBalance ?? 0) > 0
            ? frozenProfilePollInterval(query)
            : false
      : undefined,
    refetchIntervalInBackground: pollWhileFrozen ? false : undefined,
  });
}

export function useTotpStatus() {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.totpStatus,
    queryFn: async () => (await loadTotpApi()).totpApi.status(),
    enabled: signedIn,
    staleTime: PROFILE_STALE_MS,
    retry: retryTransient,
  });
}

/** 通行密钥列表：站点开了通行密钥才查 */
export function usePasskeys() {
  const signedIn = useRelaySignedIn();
  const passkeyEnabled = useGatewaySettings(signedIn).data?.passkeyEnabled;
  return useQuery({
    queryKey: relayQueryKeys.passkeys,
    queryFn: async () => (await loadPasskeysApi()).passkeysApi.list(),
    enabled: signedIn && passkeyEnabled === true,
    staleTime: PROFILE_STALE_MS,
    retry: retryTransient,
  });
}

/** 安全记录：现在有没有受限制（网关没开审核处罚时也有回应，`enabled: false`） */
export function useSecuritySummary() {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.securitySummary,
    queryFn: async () =>
      (await loadSecurityRecordsApi()).securityRecordsApi.summary(),
    enabled: signedIn,
    staleTime: PROFILE_STALE_MS,
    retry: retryTransient,
  });
}

/** 安全记录的命中记录，一页 10 条 */
export function useSecurityEvents(page: number) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.securityEvents(page),
    queryFn: async () =>
      (await loadSecurityRecordsApi()).securityRecordsApi.events(page),
    enabled: signedIn,
    staleTime: PROFILE_STALE_MS,
    retry: retryTransient,
    placeholderData: keepPreviousData,
  });
}

/** QQ 群账号绑定的状态（绑定码只在界面上，不在这里） */
export function useQqBinding() {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.qqBinding,
    queryFn: async () => (await loadQqBotApi()).qqBotApi.binding(),
    enabled: signedIn,
    staleTime: PROFILE_STALE_MS,
    retry: retryTransient,
  });
}
