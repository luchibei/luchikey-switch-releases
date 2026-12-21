import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import { deferPopupsThisSession } from "@/components/luchikey/notices/noticeSession";
import type { TourPage } from "@/components/OnboardingTour";
import { LUCHIKEY_SHELL_ENABLED } from "@/config/edition";

const OnboardingTour = lazy(() =>
  import("@/components/OnboardingTour").then((m) => ({
    default: m.OnboardingTour,
  })),
);
import { useSettingsQuery } from "@/lib/query";
import { settingsApi } from "@/lib/api";
import { markSeen } from "@/lib/version";
import {
  tourReplacesWhatsNew,
  useOnboardingTourRequest,
} from "@/lib/onboardingTour";

interface FirstRunNoticeDialogProps {
  /** 手动重看前把界面切到供应商页：要圈的侧栏、按钮、卡片都在这一页上 */
  onBeforeOpen?: () => void;
  /** 教程走到应用 / 用量 / 授权中心步骤时自动切过去，离开或结束时切回供应商页 */
  onNavigatePage?: (page: TourPage) => void;
  /** 临时停留在设置等辅助页面时暂缓自动落盘首次进入状态 */
  deferAutoAcknowledge?: boolean;
}

/**
 * 使用教程的宿主：settings.json 里 onboardingTourSeen 不是 true 时自动打开，
 * 跳过或看完都写成 true，以后不再自动打开；关于页可以用 startOnboardingTour() 手动重看。
 * 不沿用 firstRunNoticeConfirmed：关过旧欢迎弹窗的老用户也要看一次教程。
 * LuchiKey 外壳模式使用首页 NewUserChecklist 引导：不自动弹出上游教程（无对应锚点且会拽离首页），
 * 仅在首次进入主界面时静默落盘首次启动标记与 Codex 新装自动本地路由标记。
 */
export function FirstRunNoticeDialog({
  onBeforeOpen,
  onNavigatePage,
  deferAutoAcknowledge = false,
}: FirstRunNoticeDialogProps = {}) {
  const queryClient = useQueryClient();
  const { data: settings } = useSettingsQuery();
  // 点了就先关，不等保存回来
  const [closed, setClosed] = useState(false);
  const [replaying, setReplaying] = useState(false);
  const autoAcknowledgedRef = useRef(false);

  const firstRunPending =
    !closed && settings != null && settings.onboardingTourSeen !== true;
  const suppressAutoTour = LUCHIKEY_SHELL_ENABLED;
  const isOpen = suppressAutoTour ? replaying : firstRunPending || replaying;

  useEffect(() => {
    if (isOpen) {
      deferPopupsThisSession();
    }
  }, [isOpen]);

  // 手动重看（从设置 → 关于）时先回到供应商页；首次启动本来就停在供应商页，
  // 而且设置是异步读到的，那时再切页面会把用户刚点开的页面拽回去
  useOnboardingTourRequest(() => {
    if (suppressAutoTour) return;
    onBeforeOpen?.();
    setReplaying(true);
  });

  const acknowledgeFirstRun = useCallback(async () => {
    setClosed(true);
    if (!settings) return;
    try {
      const { webdavSync: _, ...rest } = settings;
      // 教程讲的就是当前界面，「界面改版了」弹窗一并记成已看过；更新摘要只替新装和
      // 3.x 升上来的用户记掉，4.x 老用户看完教程接着看摘要。
      // firstRunNoticeConfirmed 一起写，降级回旧版也不再弹欢迎框。
      // LuchiKey 版新装用户（此前未确认过首次说明）同时记下待自动开启 Codex 本地路由，
      // 并把老用户一次性邀请记成已处理，避免新装用户闪现升级邀请弹窗。
      const whatsNew = tourReplacesWhatsNew(settings)
        ? {
            whatsNewSeenVersion: markSeen(
              settings.whatsNewSeenVersion,
              await getVersion().catch(() => undefined),
            ),
          }
        : {};
      const freshInstallLocalRouting =
        LUCHIKEY_SHELL_ENABLED && settings.firstRunNoticeConfirmed !== true
          ? {
              codexAutoLocalRoutingPending: true,
              localRoutingNoticeConfirmed: true,
            }
          : {};
      await settingsApi.save({
        ...rest,
        onboardingTourSeen: true,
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
      !suppressAutoTour ||
      deferAutoAcknowledge ||
      !firstRunPending ||
      autoAcknowledgedRef.current
    ) {
      return;
    }
    autoAcknowledgedRef.current = true;
    void acknowledgeFirstRun();
  }, [
    suppressAutoTour,
    deferAutoAcknowledge,
    firstRunPending,
    acknowledgeFirstRun,
  ]);

  const handleClose = () => {
    setReplaying(false);
    if (firstRunPending) void acknowledgeFirstRun();
  };

  if (!isOpen) {
    return null;
  }

  return (
    <Suspense fallback={null}>
      <OnboardingTour
        open={isOpen}
        onClose={handleClose}
        onNavigatePage={onNavigatePage}
      />
    </Suspense>
  );
}
