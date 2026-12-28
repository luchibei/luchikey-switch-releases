import { lazy, Suspense, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { FullScreenPanel } from "@/components/common/FullScreenPanel";
import type { AuthCenterTarget } from "@/lib/api";

let authCenterPanelPromise: Promise<{
  default: typeof import("@/components/settings/AuthCenterPanel").AuthCenterPanel;
}> | null = null;

function preloadAuthCenterPanel() {
  authCenterPanelPromise ??= import(
    "@/components/settings/AuthCenterPanel"
  ).then((m) => ({
    default: m.AuthCenterPanel,
  }));
  return authCenterPanelPromise;
}

const AuthCenterPanel = lazy(preloadAuthCenterPanel);

interface AuthSettingsPanelProps {
  target: AuthCenterTarget | null;
  onClose: () => void;
  /** 仅在无外部跳转（点击官方预设将内嵌打开）时由调用方按需预热 */
  preload?: boolean;
}

export function AuthSettingsPanel({
  target,
  onClose,
  preload = false,
}: AuthSettingsPanelProps) {
  const { t } = useTranslation();
  const isOpen = target !== null;

  useEffect(() => {
    if (preload) {
      void preloadAuthCenterPanel();
    }
  }, [preload]);

  return (
    <FullScreenPanel
      isOpen={isOpen}
      title={t("nav.auth")}
      onClose={onClose}
      motionPreset="slide-from-right"
    >
      {target ? (
        <Suspense fallback={null}>
          <AuthCenterPanel authScrollTarget={target} />
        </Suspense>
      ) : null}
    </FullScreenPanel>
  );
}
