import type { QueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { settingsApi } from "@/lib/api/settings";
import { reportFrontendError } from "@/lib/frontendLogger";
import { toast } from "@/lib/toast";
import type { Settings } from "@/types";
import { extractErrorMessage } from "@/utils/errorUtils";

let promptedThisSession = false;

/** 测试专用重置：避免同一进程内跨用例相互屏蔽。 */
export function resetAutostartPromptForTest(): void {
  promptedThisSession = false;
}

/**
 * 与后端 `AppSettings::should_prompt_autostart_for_local_routing` 保持同语义：
 * 尚未开启开机自启且未提示过时，在首次启用本地路由后引导一次开机自启。
 */
export function shouldPromptAutostartForLocalRouting(
  settings: Settings | null | undefined,
): boolean {
  return (
    settings != null &&
    settings.launchOnStartup !== true &&
    settings.localRoutingAutostartPrompted !== true
  );
}

async function persistAutostartPromptState(
  queryClient: QueryClient,
  patch: Partial<
    Pick<Settings, "launchOnStartup" | "localRoutingAutostartPrompted">
  >,
): Promise<void> {
  const latest = await settingsApi
    .get()
    .catch(() => queryClient.getQueryData<Settings>(["settings"]));
  if (!latest) return;
  const { webdavSync: _webdavSync, ...rest } = latest;
  await settingsApi.save({
    ...rest,
    ...patch,
  });
  await queryClient.invalidateQueries({ queryKey: ["settings"] });
}

/**
 * 首次开启本地路由后，若尚未开启开机自启且未曾提示过，弹出一次性可操作 Toast 引导开启开机自启。
 * 不会阻塞当前操作，也不打扰已经开启自启或已忽略过的用户。
 */
export async function maybePromptAutostartForLocalRouting(
  queryClient: QueryClient,
  t: TFunction,
  fallbackSettings?: Settings | null,
): Promise<boolean> {
  if (promptedThisSession) return false;
  // 在首个 await 前同步加锁，避免并发调用同时通过检查并弹出重复提示
  promptedThisSession = true;
  let settings: Settings | null | undefined;
  try {
    settings = await settingsApi
      .get()
      .catch(
        () =>
          fallbackSettings ?? queryClient.getQueryData<Settings>(["settings"]),
      );
  } catch {
    promptedThisSession = false;
    return false;
  }
  if (!shouldPromptAutostartForLocalRouting(settings)) {
    promptedThisSession = false;
    return false;
  }

  let settled = false;
  let enabling = false;

  const markDismissed = () => {
    if (settled) return;
    settled = true;
    void persistAutostartPromptState(queryClient, {
      localRoutingAutostartPrompted: true,
    }).catch((error) => {
      reportFrontendError(
        "[localRoutingAutostart] Failed to persist localRoutingAutostartPrompted",
        error,
      );
    });
  };

  // 超时自动消失不算用户已读：下次启用路由时仍会再提示一次，只有点「不再提示」才永久记录。
  const releaseSession = () => {
    if (!settled) promptedThisSession = false;
  };

  toast.info(
    t("luchikey.localRoutingNotice.autostartTitle", {
      defaultValue: "建议同时开启开机自启",
    }),
    {
      description: t("luchikey.localRoutingNotice.autostartDescription", {
        defaultValue:
          "已启用本地路由。开启开机自启后，电脑重启或意外关闭时可自动恢复本地代理，避免 CLI 断连。",
      }),
      duration: 15_000,
      closeButton: true,
      action: {
        label: t("luchikey.localRoutingNotice.autostartEnable", {
          defaultValue: "开启开机自启",
        }),
        onClick: () => {
          if (enabling) return;
          enabling = true;
          settled = true;
          void (async () => {
            try {
              await settingsApi.setAutoLaunch(true);
            } catch (error) {
              settled = false;
              promptedThisSession = false;
              enabling = false;
              toast.error(
                t("luchikey.localRoutingNotice.autostartFailed", {
                  detail:
                    extractErrorMessage(error) ||
                    t("common.unknown", { defaultValue: "未知错误" }),
                  defaultValue: "开启开机自启失败：{{detail}}",
                }),
                { closeButton: true },
              );
              return;
            }
            try {
              await persistAutostartPromptState(queryClient, {
                launchOnStartup: true,
                localRoutingAutostartPrompted: true,
              });
            } catch (persistError) {
              reportFrontendError(
                "[localRoutingAutostart] Failed to persist launchOnStartup after enabling autostart",
                persistError,
              );
              await queryClient
                .invalidateQueries({ queryKey: ["settings"] })
                .catch(() => undefined);
              toast.warning(
                t("luchikey.localRoutingNotice.autostartPersistFailed", {
                  defaultValue:
                    "系统开机自启已开启，但应用偏好保存失败，请稍后在设置中确认。",
                }),
                { closeButton: true },
              );
              return;
            } finally {
              enabling = false;
            }
            toast.success(
              t("luchikey.localRoutingNotice.autostartEnabled", {
                defaultValue: "已开启开机自启",
              }),
              { closeButton: true },
            );
          })();
        },
      },
      cancel: {
        label: t("luchikey.localRoutingNotice.autostartDismiss", {
          defaultValue: "不再提示",
        }),
        onClick: markDismissed,
      },
      onDismiss: releaseSession,
      onAutoClose: releaseSession,
    },
  );

  return true;
}
