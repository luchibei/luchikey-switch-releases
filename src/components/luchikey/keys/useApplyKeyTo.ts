import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import type {
  RelayAccountStatus,
  RelayApiKey,
  RelayGroup,
} from "@/lib/api/relayAccount";
import type { RelayAppId } from "@/config/edition";
import { toast } from "@/lib/toast";
import {
  codexAllowsImageGeneration,
  relayBaseUrlFor,
} from "@/lib/luchikey/keyTools";
import { extractErrorMessage } from "@/utils/errorUtils";
import { relayQueryKeys, usePublicSettings } from "../account/queries";
import { useApplyRelayKey } from "../useRelayActions";

/** 正在给哪把 Key 配置哪个工具（那一行的「用于…」转圈） */
export interface ApplyingKey {
  id: number;
  app: RelayAppId;
}

/**
 * Key 行的「用于…」：把这把 Key 写进一个工具的配置并切到中转站。各工具的成败由
 * useApplyRelayKey 提示；这里只兜住意料之外的错（比如调用本身抛出来）。
 * 一次只配一个：两次写配置交错时，工具最后用的是哪把 Key 要看哪次先写完，界面上的转圈也会
 * 对不上。所以配置进行中整页的「用于…」都禁用，这里再挡一道。
 */
export function useApplyKeyTo(groups: readonly RelayGroup[]) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const applyKey = useApplyRelayKey();
  const publicSettings = usePublicSettings().data;
  const [applying, setApplying] = useState<ApplyingKey | null>(null);
  const running = useRef(false);

  const applyKeyTo = async (key: RelayApiKey, app: RelayAppId) => {
    if (running.current) return;
    running.current = true;
    setApplying({ id: key.id, app });
    try {
      const accountOrigin = queryClient.getQueryData<RelayAccountStatus>(
        relayQueryKeys.status,
      )?.effectiveOrigin;
      await applyKey({
        apiKey: key.key,
        apps: [app],
        baseUrl: relayBaseUrlFor(key, groups, accountOrigin),
        codexAllowImageGeneration:
          app === "codex"
            ? codexAllowsImageGeneration(
                key,
                groups,
                publicSettings
                  ? {
                      enabled: publicSettings.codexImageFallbackEnabled,
                      groupName: publicSettings.codexImageFallbackGroupName,
                      price: publicSettings.codexImageFallbackPrice,
                    }
                  : undefined,
              )
            : undefined,
      });
    } catch (error) {
      toast.error(
        t("luchikey.setup.failed", {
          app: APP_DISPLAY_NAME[app],
          error: extractErrorMessage(error) || String(error),
        }),
      );
    } finally {
      running.current = false;
      setApplying(null);
    }
  };

  return { applying, applyKeyTo };
}
