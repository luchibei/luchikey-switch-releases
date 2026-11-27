import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  profileApi,
  type Profile,
  type ProfileUpdate,
} from "@/lib/api/relayProfile";
import {
  applyProfile,
  captureProfileTarget,
  enqueueProfileWrite,
  type ProfileWriteTarget,
} from "../../account/accountQueries";
import { patchCachedProfile } from "../notify/profileCache";

/**
 * 改资料（用户名、头像）。所有资料写入排队串行执行，并在写回前核对仍为发起时的同一账号；
 * 网关回了整份资料就直接换上，认不出来时按 `expected` 补上再重新查一次。出错照样抛出，由调用方提示。
 *
 * @returns `save(update, expected, capturedTarget?)`：`update` 发给网关，`expected` 是改完后资料里应有的样子
 */
export function useProfileSave() {
  const queryClient = useQueryClient();
  return useCallback(
    async (
      update: ProfileUpdate,
      expected: Partial<Profile>,
      capturedTarget?: ProfileWriteTarget,
    ) => {
      const target = capturedTarget ?? captureProfileTarget(queryClient);
      await enqueueProfileWrite(
        queryClient,
        async () => {
          const saved = await profileApi.update(update);
          if (!saved) {
            patchCachedProfile(
              queryClient,
              (current) => ({ ...current, ...expected }),
              target,
            );
          }
          applyProfile(queryClient, saved, target);
        },
        target,
      );
    },
    [queryClient],
  );
}
