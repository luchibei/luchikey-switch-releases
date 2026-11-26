import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { maskEmail } from "@/components/luchikey/kit";
import { EDITION } from "@/config/edition";
import { isRelayError } from "@/lib/api/relayAccount";
import { openRelayStudio, type StudioTarget } from "@/lib/api/relayStudio";
import { settingsApi } from "@/lib/api/settings";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";

const COOLDOWN_MS = 2000;

export function studioTargetUrl(target: StudioTarget): string {
  return target === "image" ? EDITION.imageStudioUrl : EDITION.chatStudioUrl;
}

/** 工作台一键跳转：登录时走 Rust 换票码 + 2 秒防重击，未登录提示后支持裸开浏览器。 */
export function useOpenStudio() {
  const { t } = useTranslation();
  const { signedIn, status, openLogin, reportError } = useRelayAccount();
  const [openingTarget, setOpeningTarget] = useState<StudioTarget | null>(null);
  const lastOpenedAt = useRef<Record<StudioTarget, number>>({
    image: 0,
    chat: 0,
  });

  const openPlain = async (target: StudioTarget) => {
    try {
      await settingsApi.openExternal(studioTargetUrl(target));
    } catch (error) {
      toast.error(
        t("luchikey.studio.openFailed", {
          error: relayErrorMessage(t, error),
        }),
      );
    }
  };

  const open = async (target: StudioTarget) => {
    if (openingTarget === target) return;
    const now = Date.now();
    if (now - lastOpenedAt.current[target] < COOLDOWN_MS) return;

    if (!signedIn) {
      toast.info(t("luchikey.studio.needSignIn"), {
        action: {
          label: t("luchikey.nav.signIn"),
          onClick: () => openLogin(),
        },
      });
      return;
    }

    setOpeningTarget(target);
    try {
      const res = await openRelayStudio(target);
      lastOpenedAt.current[target] = Date.now();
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
            defaultValue: `${targetName} (${email})`,
          }),
        );
      } else {
        toast.info(t("luchikey.studio.openedPlain"));
      }
    } catch (error) {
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
      setOpeningTarget((prev) => (prev === target ? null : prev));
    }
  };

  return { openingTarget, open, openPlain, signedIn };
}
