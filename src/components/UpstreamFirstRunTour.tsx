import { useEffect, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import { deferPopupsThisSession } from "@/components/luchikey/notices/noticeSession";
import {
  OnboardingTour,
  type TourChoice,
  type TourPage,
} from "@/components/OnboardingTour";
import {
  InitialAppChoices,
  InitialFeatureChoices,
  InitialModeChoices,
  useInitialSetupDraft,
} from "@/components/InitialSetupChoices";
import { APP_IDS } from "@/config/appSpecs";
import { settingsApi } from "@/lib/api";
import {
  currentChoices,
  saveSetupChoices,
  type SetupChoices,
} from "@/lib/initialSetup";
import {
  isTourPending,
  tourReplacesWhatsNew,
  useOnboardingTourRequest,
} from "@/lib/onboardingTour";
import { useSettingsQuery } from "@/lib/query";
import { toast } from "@/lib/toast";
import { markSeen } from "@/lib/version";
import type { Settings } from "@/types";
import { extractErrorMessage } from "@/utils/errorUtils";

export interface UpstreamFirstRunTourProps {
  /** 打开教程时把界面切到供应商页：要圈的侧栏、按钮、卡片都在这一页上 */
  onBeforeOpen?: () => void;
  /** 教程走到应用 / 用量 / 授权中心步骤时自动切过去，离开或结束时切回供应商页 */
  onNavigatePage?: (page: TourPage) => void;
  /** 教程里的勾选变了：侧栏只显示勾上的；不在选的时候给 null。要传稳定的函数 */
  onSetupPreview?: (preview: SetupChoices | null) => void;
}

export function UpstreamFirstRunTour({
  onBeforeOpen,
  onNavigatePage,
  onSetupPreview,
}: UpstreamFirstRunTourProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data: settings } = useSettingsQuery();
  // 点了就先关，不等保存回来
  const [closed, setClosed] = useState(false);
  const [replaying, setReplaying] = useState(false);

  const firstRunPending =
    !closed && settings != null && isTourPending(settings);
  const isOpen = firstRunPending || replaying;

  useEffect(() => {
    if (isOpen) {
      deferPopupsThisSession();
    }
  }, [isOpen]);

  // 选好往下走过的几步，和当时选的
  const [confirmedSteps, setConfirmedSteps] = useState<TourChoice[]>([]);
  const [confirmed, setConfirmed] = useState<Partial<SetupChoices>>({});
  // 关掉教程到保存完之间，侧栏先按要保存的显示
  const [saving, setSaving] = useState<SetupChoices | null>(null);
  // 全新安装没选应用就跳过了，在等检测结果（见 skip）
  const [skipWaiting, setSkipWaiting] = useState(false);
  const draft = useInitialSetupDraft(settings, firstRunPending || skipWaiting);
  // 和后端 `awaits_initial_setup` 一样看
  const freshInstall =
    !settings?.onboardingTourSeen &&
    !settings?.firstRunNoticeConfirmed &&
    !settings?.managedApps &&
    !settings?.disabledFeatures;

  const preview: SetupChoices | null =
    firstRunPending && draft.ready ? draft : saving;
  const previewKey = preview
    ? `${preview.apps.join()}|${preview.disabledFeatures.join()}`
    : null;
  useEffect(() => {
    onSetupPreview?.(
      preview
        ? { apps: preview.apps, disabledFeatures: preview.disabledFeatures }
        : null,
    );
    // draft 每次渲染都是新对象，内容变没变看 previewKey
  }, [onSetupPreview, previewKey]);

  const saveChoices = async (choices: SetupChoices) => {
    if (!settings) return;
    try {
      await saveSetupChoices(settings, choices);
    } finally {
      // 后端导入、同步过各应用的供应商、MCP、提示词，界面上的数据都要重读；中途失败时
      // 前面几项也已经生效，重读之后再试只会改剩下的
      await queryClient.invalidateQueries();
    }
  };

  const reportSaveError = (error: unknown) => {
    toast.error(t("tutorial.setup.failed"), {
      description: extractErrorMessage(error) || undefined,
    });
  };

  // 启动时会回到上次停留的页面（比如在设置里点了更新再重启），教程要圈的都在供应商页上。
  // 用 layout effect：赶在画出来之前切，不会先闪一下原来的页面
  useLayoutEffect(() => {
    if (firstRunPending) onBeforeOpen?.();
    // 只在弹出的那一刻切一次；onBeforeOpen 每次渲染都是新函数
  }, [firstRunPending]);

  // 手动重看是从设置 → 关于点的，也先回到供应商页
  useOnboardingTourRequest(() => {
    onBeforeOpen?.();
    setReplaying(true);
  });

  const acknowledgeFirstRun = async () => {
    // 刚保存过选择、导入过供应商：拿最新的设置来写，别用打开教程时的旧值盖回去
    const latest = queryClient.getQueryData<Settings>(["settings"]) ?? settings;
    if (!latest) return;
    try {
      const { webdavSync: _, ...rest } = latest;
      // 教程讲的就是当前界面，「界面改版了」弹窗一并记成已看过；更新摘要只替新装和
      // 3.x 升上来的用户记掉，4.x 老用户看完教程接着看摘要。
      // firstRunNoticeConfirmed 一起写，降级回旧版也不再弹欢迎框。
      const whatsNew = tourReplacesWhatsNew(latest)
        ? {
            whatsNewSeenVersion: markSeen(
              latest.whatsNewSeenVersion,
              await getVersion().catch(() => undefined),
            ),
          }
        : {};
      await settingsApi.save({
        ...rest,
        onboardingTourSeen: true,
        setupTourSeen: true,
        firstRunNoticeConfirmed: true,
        newLayoutNoticeConfirmed: true,
        ...whatsNew,
      });
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
    } catch (error) {
      console.error("Failed to save onboardingTourSeen:", error);
    }
  };

  const finish = async () => {
    try {
      await saveChoices(draft);
    } catch (error) {
      reportSaveError(error);
      throw error;
    }
    setClosed(true);
    await acknowledgeFirstRun();
  };

  const saveSkipped = async (apps?: SetupChoices["apps"]) => {
    // 设置里已经有名单的，没选到的保持原样；没有就是全部启用
    const defaults: SetupChoices = settings
      ? currentChoices(settings)
      : { apps: [...APP_IDS], disabledFeatures: [] };
    const choices = { ...defaults, ...(apps && { apps }), ...confirmed };
    setSaving(choices);
    try {
      await saveChoices(choices);
    } catch (error) {
      reportSaveError(error);
    } finally {
      setSaving(null);
    }
    await acknowledgeFirstRun();
  };

  const skip = () => {
    setClosed(true);
    if (freshInstall && !confirmed.apps) setSkipWaiting(true);
    else void saveSkipped();
  };

  // 检测可能还没跑完（刚打开就点了跳过）：等默认勾选定下来再保存
  useEffect(() => {
    if (!skipWaiting || !draft.defaultsSettled) return;
    setSkipWaiting(false);
    void saveSkipped(draft.defaultApps);
    // 只等这两个条件；saveSkipped、draft 每次渲染都是新的
  }, [skipWaiting, draft.defaultsSettled]);

  const handleClose = () => {
    setReplaying(false);
    if (firstRunPending) skip();
  };

  const confirmStep = (choice: TourChoice) => {
    setConfirmedSteps((steps) => [...new Set([...steps, choice])]);
    if (choice === "apps") {
      draft.confirmApps();
      setConfirmed((prev) => ({ ...prev, apps: draft.apps }));
    } else {
      setConfirmed((prev) => ({
        ...prev,
        disabledFeatures: draft.disabledFeatures,
      }));
    }
  };

  if (!isOpen) {
    return null;
  }

  return (
    <OnboardingTour
      open={isOpen}
      onClose={handleClose}
      onNavigatePage={onNavigatePage}
      // 还没保存：现在关着的页面进不去，刚取消勾选的也不用再讲
      disabledFeatures={
        firstRunPending
          ? [
              ...new Set([
                ...(settings?.disabledFeatures ?? []),
                ...draft.disabledFeatures,
              ]),
            ]
          : settings?.disabledFeatures
      }
      setup={
        firstRunPending
          ? {
              appsContent: <InitialAppChoices draft={draft} />,
              featuresContent: <InitialFeatureChoices draft={draft} />,
              modesContent: <InitialModeChoices draft={draft} />,
              // 老用户可能从侧栏隐藏过应用：至少要有一个会显示的，否则侧栏是空的
              canConfirmApps: draft.apps.some(
                (app) => settings?.visibleApps?.[app] !== false,
              ),
              confirmed: confirmedSteps,
              onConfirm: confirmStep,
              importsOnFinish: freshInstall,
              onFinish: finish,
            }
          : undefined
      }
    />
  );
}
