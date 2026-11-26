import type { QueryClient } from "@tanstack/react-query";
import type { NotifyEmail, Profile } from "@/lib/api/relayProfile";
import {
  applyProfile,
  captureProfileTarget,
  currentProfileUserId,
  removePendingProfilePatch,
  replayPendingProfilePatches,
  type ProfilePatch,
  type ProfileWriteTarget,
} from "../../account/accountQueries";
import { relayQueryKeys } from "../../account/queries";

/*
 * 余额提醒这一节怎么改缓存里的资料：开关先拨过去（乐观），失败了只拨回那一项；改成功了但网关的
 * 回应认不出来时，先按这次改的内容补上再重新查（改已经成功了，界面不该跳回旧值）。
 * 所有写回都会核对当前仍属于发起时的同一账号、同一次登录，避免换账号后脏写；并发写时会重放排队中的补丁。
 */

export type { ProfilePatch };

type BalanceNotify = Profile["balanceNotify"];

export function withNotify(patch: Partial<BalanceNotify>): ProfilePatch {
  return (profile) => ({
    ...profile,
    balanceNotify: { ...profile.balanceNotify, ...patch },
  });
}

/** 邮箱不分大小写、不算两头的空格（网关也是这样认的） */
export function sameEmail(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function withEmails(
  update: (emails: readonly NotifyEmail[]) => NotifyEmail[],
): ProfilePatch {
  return (profile) =>
    withNotify({ extraEmails: update(profile.balanceNotify.extraEmails) })(
      profile,
    );
}

export function withEmailDisabled(
  email: string,
  disabled: boolean,
): ProfilePatch {
  return withEmails((emails) =>
    emails.map((entry) =>
      sameEmail(entry.email, email) ? { ...entry, disabled } : entry,
    ),
  );
}

export function withoutEmail(email: string): ProfilePatch {
  return withEmails((emails) =>
    emails.filter((entry) => !sameEmail(entry.email, email)),
  );
}

/** 验证成功：已经在列表里的标成已验证；新的加在最后，默认开着（和网关一样） */
export function withVerifiedEmail(email: string): ProfilePatch {
  return withEmails((emails) =>
    emails.some((entry) => sameEmail(entry.email, email))
      ? emails.map((entry) =>
          sameEmail(entry.email, email) ? { ...entry, verified: true } : entry,
        )
      : [...emails, { email, disabled: false, verified: true }],
  );
}

/** 马上改缓存里的资料（仅当前仍为发起请求的账号时）；缓存里还没有资料或已换号时不动 */
export function patchCachedProfile(
  queryClient: QueryClient,
  patch: ProfilePatch,
  target?: ProfileWriteTarget,
): void {
  const effectiveTarget = target ?? captureProfileTarget(queryClient);
  if (
    effectiveTarget.userId === null ||
    currentProfileUserId(queryClient) !== effectiveTarget.userId
  ) {
    return;
  }
  queryClient.setQueryData<Profile>(relayQueryKeys.profile, (current) => {
    if (!current || current.id !== effectiveTarget.userId) return current;
    return patch(current);
  });
}

/** 乐观更新之前：停掉进行中的资料查询，免得它带着旧值回来盖掉刚拨过去的开关 */
export function stopProfileRefetch(queryClient: QueryClient): Promise<void> {
  return queryClient.cancelQueries({ queryKey: relayQueryKeys.profile });
}

/**
 * 改成功之后：校验仍属于同账号；网关回了整份资料就换上，认不出来时先按 `patch` 补上并刷新。
 */
export function applyProfileChange(
  queryClient: QueryClient,
  updated: Profile | null,
  patch: ProfilePatch,
  target?: ProfileWriteTarget,
  pendingId: number | null = null,
): void {
  const effectiveTarget = target ?? captureProfileTarget(queryClient);
  removePendingProfilePatch(queryClient, pendingId);
  if (!updated) patchCachedProfile(queryClient, patch, effectiveTarget);
  applyProfile(queryClient, updated, effectiveTarget);
  if (!updated) replayPendingProfilePatches(queryClient, effectiveTarget);
}

/** 乐观更新失败回滚：去掉已失效的待定补丁，仅在同账号时拨回并重放仍在排队的其他改动 */
export function rollbackProfileChange(
  queryClient: QueryClient,
  rollbackPatch: ProfilePatch,
  target: ProfileWriteTarget,
  pendingId: number | null = null,
): void {
  removePendingProfilePatch(queryClient, pendingId);
  patchCachedProfile(queryClient, rollbackPatch, target);
  replayPendingProfilePatches(queryClient, target);
}
