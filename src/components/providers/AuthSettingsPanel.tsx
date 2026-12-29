import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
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

const EXIT_CLEANUP_DELAY_MS = 280;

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
  // 缓存最近一次 target 至 FullScreenPanel 260ms 退场滑出结束，避免关窗时瞬间变白屏滑出
  const [lastTarget, setLastTarget] = useState<AuthCenterTarget | null>(target);
  if (target !== null && target !== lastTarget) {
    setLastTarget(target);
  }

  useEffect(() => {
    if (target !== null) return;
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setLastTarget(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setLastTarget(null);
    }, EXIT_CLEANUP_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [target]);

  useEffect(() => {
    if (preload) {
      void preloadAuthCenterPanel();
    }
  }, [preload]);

  const activeTarget = target ?? lastTarget;

  return (
    <FullScreenPanel
      isOpen={isOpen}
      title={t("nav.auth")}
      onClose={onClose}
      motionPreset="slide-from-right"
    >
      {activeTarget ? (
        <Suspense
          fallback={
            <div className="flex min-h-[200px] items-center justify-center text-fg-3">
              <Loader2
                aria-hidden="true"
                className="h-5 w-5 motion-safe:animate-spin"
              />
            </div>
          }
        >
          <AuthCenterPanel authScrollTarget={activeTarget} />
        </Suspense>
      ) : null}
    </FullScreenPanel>
  );
}
