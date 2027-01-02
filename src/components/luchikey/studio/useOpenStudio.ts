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
import {
  getOpeningSnapshot,
  getStudioLaunchEpoch,
  isStudioTargetInCooldown,
  isStudioTargetOpening,
  markStudioTargetOpened,
  resetStudioLaunchState,
  setTargetOpening,
  subscribeOpening,
} from "./studioLaunchState";

export { resetStudioLaunchState };

const loadRelayStudio = lazyModule(() => import("@/lib/api/relayStudio"));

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
    if (isStudioTargetOpening(target)) return;
    if (isStudioTargetInCooldown(target)) return;

    const requestEpoch = getStudioLaunchEpoch();
    setTargetOpening(target, true);
    try {
      await settingsApi.openExternal(
        studioTargetUrl(target, status?.effectiveOrigin ?? status?.host),
      );
      if (requestEpoch !== getStudioLaunchEpoch()) return;
      markStudioTargetOpened(target);
    } catch (error) {
      if (requestEpoch !== getStudioLaunchEpoch()) return;
      toast.error(
        t("luchikey.studio.openFailed", {
          error: relayErrorMessage(t, error),
        }),
      );
    } finally {
      if (requestEpoch === getStudioLaunchEpoch()) {
        setTargetOpening(target, false);
      }
    }
  };

  const open = async (target: StudioTarget) => {
    if (isStudioTargetOpening(target)) return;
    if (isStudioTargetInCooldown(target)) return;

    if (!signedIn) {
      toast.info(t("luchikey.studio.needSignIn"), {
        action: {
          label: t("luchikey.nav.signIn"),
          onClick: () => openLogin(),
        },
      });
      return;
    }

    const requestEpoch = getStudioLaunchEpoch();
    const sessionTarget = queryClient
      ? captureProfileTarget(queryClient)
      : null;
    setTargetOpening(target, true);
    try {
      const { openRelayStudio } = await loadRelayStudio();
      const res = await openRelayStudio(target);
      if (
        requestEpoch !== getStudioLaunchEpoch() ||
        (queryClient &&
          sessionTarget &&
          !isSameSessionTarget(queryClient, sessionTarget))
      ) {
        return;
      }
      markStudioTargetOpened(target);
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
        requestEpoch !== getStudioLaunchEpoch() ||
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
      if (requestEpoch === getStudioLaunchEpoch()) {
        setTargetOpening(target, false);
      }
    }
  };

  return { openingTarget, isOpening, open, openPlain, signedIn };
}
