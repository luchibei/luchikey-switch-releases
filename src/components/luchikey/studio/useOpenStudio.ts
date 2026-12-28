import { useContext, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { QueryClientContext } from "@tanstack/react-query";
import { maskEmail } from "@/components/luchikey/kit";
import { EDITION, mapEditionUrlForHost } from "@/config/edition";
import { isRelayError } from "@/lib/api/relayAccount";
import type { StudioTarget } from "@/lib/api/relayStudio";
import { settingsApi } from "@/lib/api/settings";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { lazyModule } from "../account/queries";

const loadRelayStudio = lazyModule(() => import("@/lib/api/relayStudio"));

const COOLDOWN_MS = 2000;

let launchEpoch = 0;
let openingTargets: Record<StudioTarget, boolean> = {
  image: false,
  chat: false,
};
const lastOpenedAt: Record<StudioTarget, number> = {
  image: 0,
  chat: 0,
};
const listeners = new Set<() => void>();

function setTargetOpening(target: StudioTarget, opening: boolean) {
  if (openingTargets[target] === opening) return;
  openingTargets = { ...openingTargets, [target]: opening };
  listeners.forEach((listener) => listener());
}

function subscribeOpening(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getOpeningSnapshot() {
  return openingTargets;
}

/** 测试隔离 / 切号重置：递增代次使在途换票回调失效并清空防抖状态 */
export function resetStudioLaunchState() {
  launchEpoch += 1;
  openingTargets = { image: false, chat: false };
  lastOpenedAt.image = 0;
  lastOpenedAt.chat = 0;
  listeners.forEach((listener) => listener());
}

export function studioTargetUrl(
  target: StudioTarget,
  relayHostOrUrl?: string | null,
): string {
  const base =
    target === "image" ? EDITION.imageStudioUrl : EDITION.chatStudioUrl;
  return mapEditionUrlForHost(base, relayHostOrUrl);
}

export function studioTargetHost(
  target: StudioTarget,
  relayHostOrUrl?: string | null,
): string {
  const raw = studioTargetUrl(target, relayHostOrUrl);
  try {
    return new URL(raw).host;
  } catch {
    return raw;
  }
}

/** 工作台一键跳转：登录时走 Rust 换票码 + 按目标独立的 2 秒防重击，未登录提示后支持裸开浏览器。 */
export function useOpenStudio() {
  const { t } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  const { signedIn, status, openLogin, reportError } = useRelayAccount();
  const opening = useSyncExternalStore(
    subscribeOpening,
    getOpeningSnapshot,
    getOpeningSnapshot,
  );
  const openingTarget: StudioTarget | null = opening.image
    ? "image"
    : opening.chat
      ? "chat"
      : null;

  const isOpening = (target: StudioTarget) => opening[target];

  const openPlain = async (target: StudioTarget) => {
    if (openingTargets[target]) return;
    const now = Date.now();
    if (now - lastOpenedAt[target] < COOLDOWN_MS) return;

    const requestEpoch = launchEpoch;
    setTargetOpening(target, true);
    try {
      await settingsApi.openExternal(
        studioTargetUrl(target, status?.effectiveOrigin ?? status?.host),
      );
      if (requestEpoch !== launchEpoch) return;
      lastOpenedAt[target] = Date.now();
    } catch (error) {
      if (requestEpoch !== launchEpoch) return;
      toast.error(
        t("luchikey.studio.openFailed", {
          error: relayErrorMessage(t, error),
        }),
      );
    } finally {
      if (requestEpoch === launchEpoch) {
        setTargetOpening(target, false);
      }
    }
  };

  const open = async (target: StudioTarget) => {
    if (openingTargets[target]) return;
    const now = Date.now();
    if (now - lastOpenedAt[target] < COOLDOWN_MS) return;

    if (!signedIn) {
      toast.info(t("luchikey.studio.needSignIn"), {
        action: {
          label: t("luchikey.nav.signIn"),
          onClick: () => openLogin(),
        },
      });
      return;
    }

    const requestEpoch = launchEpoch;
    const sessionTarget = queryClient
      ? captureProfileTarget(queryClient)
      : null;
    setTargetOpening(target, true);
    try {
      const { openRelayStudio } = await loadRelayStudio();
      const res = await openRelayStudio(target);
      if (
        requestEpoch !== launchEpoch ||
        (queryClient &&
          sessionTarget &&
          !isSameSessionTarget(queryClient, sessionTarget))
      ) {
        return;
      }
      lastOpenedAt[target] = Date.now();
      const targetName =
        target === "image"
          ? t("luchikey.studio.imageTitle")
          : t("luchikey.studio.chatTitle");
      if (res.outcome === "signedIn") {
        const email = status?.user?.email ? maskEmail(status.user.email) : "";
        toast.success(
          t("luchikey.studio.openedSignedIn", {
            target: targetName,
            email,
          }),
        );
      } else {
        toast.info(t("luchikey.studio.openedPlain"));
      }
    } catch (error) {
      if (
        requestEpoch !== launchEpoch ||
        (queryClient &&
          sessionTarget &&
          !isSameSessionTarget(queryClient, sessionTarget))
      ) {
        return;
      }
      if (
        isRelayError(error) &&
        (error.kind === "notSignedIn" || error.kind === "sessionExpired")
      ) {
        reportError(error);
        openLogin();
      } else {
        toast.error(
          t("luchikey.studio.openFailed", {
            error: relayErrorMessage(t, error),
          }),
        );
      }
    } finally {
      if (requestEpoch === launchEpoch) {
        setTargetOpening(target, false);
      }
    }
  };

  return { openingTarget, isOpening, open, openPlain, signedIn };
}
