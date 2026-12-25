import {
  keepPreviousData,
  useQuery,
  type QueryClient,
} from "@tanstack/react-query";
import type { RelayAccountStatus } from "@/lib/api/relayAccount";
import { passkeysApi } from "@/lib/api/relayPasskeys";
import { profileApi, type Profile } from "@/lib/api/relayProfile";
import { qqBotApi } from "@/lib/api/relayQqBot";
import { securityRecordsApi } from "@/lib/api/relaySecurityRecords";
import { totpApi } from "@/lib/api/relayTotp";
import {
  relayPollInterval,
  relayQueryKeys,
  retryTransient,
  useGatewaySettings,
  useRelaySignedIn,
} from "./queries";

/**
 * 账号与安全页（第 4 批）的查询：个人资料、两步验证状态、通行密钥列表。
 * 两步验证的密钥、二维码地址、恢复码不在这里（只在对话框的状态里）。
 */

/** 资料、两步验证状态多久算新鲜（改了的时候直接更新缓存或作废） */
const PROFILE_STALE_MS = 60_000;
const FROZEN_BALANCE_POLL_MS = 30_000;
const frozenProfilePollInterval = relayPollInterval(FROZEN_BALANCE_POLL_MS);

export type ProfilePatch = (profile: Profile) => Profile;

export interface ProfileWriteTarget {
  userId: number | null;
  epoch: number;
}

interface PendingPatch {
  id: number;
  target: ProfileWriteTarget;
  patch: ProfilePatch;
}

interface ProfileWriteState {
  queue: Promise<void>;
  inFlightCount: number;
  epoch: number;
  nextId: number;
  pending: PendingPatch[];
}

const writeStates = new WeakMap<QueryClient, ProfileWriteState>();

function getWriteState(queryClient: QueryClient): ProfileWriteState {
  let state = writeStates.get(queryClient);
  if (!state) {
    state = {
      queue: Promise.resolve(),
      inFlightCount: 0,
      epoch: 0,
      nextId: 1,
      pending: [],
    };
    writeStates.set(queryClient, state);
  }
  return state;
}

/** 退出登录或切换账号时清空本实例上未落地的乐观补丁，并使在途写回失效 */
export function clearPendingProfileWrites(queryClient: QueryClient): void {
  const state = getWriteState(queryClient);
  state.epoch += 1;
  state.pending = [];
}

/** 当前仍登录的用户编号（未登录返回 null；status 未就绪时回退读缓存资料的 id） */
export function currentProfileUserId(queryClient: QueryClient): number | null {
  const status = queryClient.getQueryData<RelayAccountStatus>(
    relayQueryKeys.status,
  );
  if (status && !status.signedIn) return null;
  return (
    status?.user?.id ??
    queryClient.getQueryData<Profile>(relayQueryKeys.profile)?.id ??
    null
  );
}

/** 在发起异步写资料前捕获归属快照（账号 id 与会话代数） */
export function captureProfileTarget(
  queryClient: QueryClient,
): ProfileWriteTarget {
  return {
    userId: currentProfileUserId(queryClient),
    epoch: getWriteState(queryClient).epoch,
  };
}

export class StaleProfileTargetError extends Error {
  constructor() {
    super("Stale profile write target");
    this.name = "StaleProfileTargetError";
  }
}

export function isStaleProfileTargetError(error: unknown): boolean {
  return error instanceof StaleProfileTargetError;
}

export function isSameTarget(
  queryClient: QueryClient,
  target: ProfileWriteTarget,
  profileId?: number,
): boolean {
  const state = getWriteState(queryClient);
  if (state.epoch !== target.epoch) return false;
  if (target.userId === null) return false;
  const currentId = currentProfileUserId(queryClient);
  if (currentId !== target.userId) return false;
  return profileId === undefined || profileId === target.userId;
}

/** 校验异步请求发起时的账号/会话代次是否仍有效；当测试环境未注入账号身份（userId 为 null）时仅校验代次未递增 */
export function isSameSessionTarget(
  queryClient: QueryClient,
  target: ProfileWriteTarget,
): boolean {
  if (target.userId !== null) return isSameTarget(queryClient, target);
  return (
    getWriteState(queryClient).epoch === target.epoch &&
    currentProfileUserId(queryClient) === null
  );
}

/** 串行执行对同一账号资料的写请求（避免网关无行锁丢更新与客户端旧快照覆盖） */
export function enqueueProfileWrite<T>(
  queryClient: QueryClient,
  task: () => Promise<T>,
  target?: ProfileWriteTarget,
): Promise<T> {
  const state = getWriteState(queryClient);
  const wait = state.inFlightCount > 0 ? state.queue : null;
  state.inFlightCount += 1;
  const run = (async () => {
    if (wait) await wait;
    if (target && !isSameTarget(queryClient, target)) {
      throw new StaleProfileTargetError();
    }
    return await task();
  })();
  state.queue = run.then(
    () => {
      state.inFlightCount = Math.max(0, state.inFlightCount - 1);
    },
    () => {
      state.inFlightCount = Math.max(0, state.inFlightCount - 1);
    },
  );
  return run;
}

/** 登记一个还未收到服务端确认的乐观补丁，供在途先到的其他写请求重放保留 */
export function addPendingProfilePatch(
  queryClient: QueryClient,
  target: ProfileWriteTarget,
  patch: ProfilePatch,
): number | null {
  if (!isSameTarget(queryClient, target)) return null;
  const state = getWriteState(queryClient);
  const id = state.nextId++;
  state.pending.push({ id, target, patch });
  return id;
}

export function removePendingProfilePatch(
  queryClient: QueryClient,
  id: number | null,
): void {
  if (id === null) return;
  const state = getWriteState(queryClient);
  state.pending = state.pending.filter((item) => item.id !== id);
}

/** 将同账号、同会话代数里仍在排队中的乐观补丁重放一遍 */
export function replayPendingProfilePatches(
  queryClient: QueryClient,
  target: ProfileWriteTarget,
): void {
  if (!isSameTarget(queryClient, target)) return;
  const state = getWriteState(queryClient);
  const patches = state.pending.filter(
    (item) =>
      item.target.epoch === state.epoch && item.target.userId === target.userId,
  );
  if (patches.length === 0) return;
  queryClient.setQueryData<Profile>(relayQueryKeys.profile, (current) => {
    if (!current || current.id !== target.userId) return current;
    return patches.reduce((next, item) => item.patch(next), current);
  });
}

export function useProfile(options?: { pollWhileFrozen?: boolean }) {
  const signedIn = useRelaySignedIn();
  const pollWhileFrozen = options?.pollWhileFrozen === true;
  return useQuery({
    queryKey: relayQueryKeys.profile,
    queryFn: () => profileApi.get(),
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

/**
 * 改资料、通知邮箱之后：校验仍属于同一账号与同一登录代数后再换上缓存；
 * 若期间还有其他写请求在排队，重放它们的乐观补丁，免得先回来的快照拨回去。
 */
export function applyProfile(
  queryClient: QueryClient,
  profile: Profile | null,
  target?: ProfileWriteTarget,
): void {
  const effectiveTarget = target ?? captureProfileTarget(queryClient);
  if (profile) {
    if (!isSameTarget(queryClient, effectiveTarget, profile.id)) return;
    queryClient.setQueryData(relayQueryKeys.profile, profile);
    replayPendingProfilePatches(queryClient, effectiveTarget);
  } else if (isSameTarget(queryClient, effectiveTarget)) {
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.profile });
  }
}

export function useTotpStatus() {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.totpStatus,
    queryFn: () => totpApi.status(),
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
    queryFn: () => passkeysApi.list(),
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
    queryFn: () => securityRecordsApi.summary(),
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
    queryFn: () => securityRecordsApi.events(page),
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
    queryFn: () => qqBotApi.binding(),
    enabled: signedIn,
    staleTime: PROFILE_STALE_MS,
    retry: retryTransient,
  });
}
