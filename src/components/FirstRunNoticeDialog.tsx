import { lazy, Suspense, useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import type { TourPage } from "@/components/OnboardingTour";
import { LUCHIKEY_SHELL_ENABLED } from "@/config/edition";
import { settingsApi } from "@/lib/api";
import type { SetupChoices } from "@/lib/initialSetup";
import { isTourPending, tourReplacesWhatsNew } from "@/lib/onboardingTour";
import { useSettingsQuery } from "@/lib/query";
import { markSeen } from "@/lib/version";
import type { Settings } from "@/types";

interface FirstRunNoticeDialogProps {
  /** 打开教程时把界面切到供应商页：要圈的侧栏、按钮、卡片都在这一页上 */
  onBeforeOpen?: () => void;
  /** 教程走到应用 / 用量 / 授权中心步骤时自动切过去，离开或结束时切回供应商页 */
  onNavigatePage?: (page: TourPage) => void;
  /** 教程里的勾选变了：侧栏只显示勾上的；不在选的时候给 null。要传稳定的函数 */
  onSetupPreview?: (preview: SetupChoices | null) => void;
  /** 临时停留在设置等辅助页面时暂缓自动落盘首次进入状态 */
  deferAutoAcknowledge?: boolean;
}

const LazyUpstreamFirstRunTour = !LUCHIKEY_SHELL_ENABLED
  ? lazy(() =>
      import("./UpstreamFirstRunTour").then((m) => ({
        default: m.UpstreamFirstRunTour,
      })),
    )
  : null;

/**
 * LuchiKey 外壳模式：使用首页 NewUserChecklist 引导，不自动弹出上游教程（无对应锚点且会拽离首页），
 * 仅在首次进入主界面时静默落盘首次启动标记与 Codex 新装自动本地路由标记。
 */
function LuchiKeyFirstRunAutoAcknowledge({
  deferAutoAcknowledge,
}: {
  deferAutoAcknowledge: boolean;
}) {
  const queryClient = useQueryClient();
  const { data: settings } = useSettingsQuery();
  const autoAcknowledgedRef = useRef(false);

  const firstRunPending = settings != null && isTourPending(settings);

  const acknowledgeFirstRun = useCallback(async () => {
    const latest = queryClient.getQueryData<Settings>(["settings"]) ?? settings;
    if (!latest) return;
    try {
      const { webdavSync: _, ...rest } = latest;
      const whatsNew = tourReplacesWhatsNew(latest)
        ? {
            whatsNewSeenVersion: markSeen(
              latest.whatsNewSeenVersion,
              await getVersion().catch(() => undefined),
            ),
          }
        : {};
      // LuchiKey 版新装用户（此前未确认过首次说明）同时记下待自动开启 Codex 本地路由，
      // 并把老用户一次性邀请记成已处理，避免新装用户闪现升级邀请弹窗。
      const freshInstallLocalRouting =
        latest.firstRunNoticeConfirmed !== true
          ? {
              codexAutoLocalRoutingPending: true,
              localRoutingNoticeConfirmed: true,
            }
          : {};
      await settingsApi.save({
        ...rest,
        onboardingTourSeen: true,
        setupTourSeen: true,
        firstRunNoticeConfirmed: true,
        newLayoutNoticeConfirmed: true,
        ...whatsNew,
        ...freshInstallLocalRouting,
      });
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
    } catch (error) {
      console.error("Failed to save onboardingTourSeen:", error);
    }
  }, [queryClient, settings]);

  useEffect(() => {
    if (
      deferAutoAcknowledge ||
      !firstRunPending ||
      autoAcknowledgedRef.current
    ) {
      return;
    }
    autoAcknowledgedRef.current = true;
    void acknowledgeFirstRun();
  }, [deferAutoAcknowledge, firstRunPending, acknowledgeFirstRun]);

  return null;
}

/**
 * 使用教程的宿主：没看过（见 `isTourPending`）时自动打开，跳过或看完都记下来，以后不再自动打开；关于页可以用 startOnboardingTour() 手动重看。
 * 不沿用 firstRunNoticeConfirmed：关过旧欢迎弹窗的老用户也要看一次教程。
 *
 * 自动打开时，教程的「应用」「共用功能」「连接模式」三步带上勾选，走到最后一步点主按钮才一起保存。
 * 中途跳过：选好往下走过的几步照样保存，其余按默认（应用全启用、功能全开）。老用户也一样选，
 * 区别只在保存（`saveSetupChoices`）：全新安装要等保存时才从各应用导入。
 */
export function FirstRunNoticeDialog({
  onBeforeOpen,
  onNavigatePage,
  onSetupPreview,
  deferAutoAcknowledge = false,
}: FirstRunNoticeDialogProps = {}) {
  if (LUCHIKEY_SHELL_ENABLED) {
    return (
      <LuchiKeyFirstRunAutoAcknowledge
        deferAutoAcknowledge={deferAutoAcknowledge}
      />
    );
  }
  if (!LazyUpstreamFirstRunTour) {
    return null;
  }
  return (
    <Suspense fallback={null}>
      <LazyUpstreamFirstRunTour
        onBeforeOpen={onBeforeOpen}
        onNavigatePage={onNavigatePage}
        onSetupPreview={onSetupPreview}
      />
    </Suspense>
  );
}
