import { useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { QueryClientContext } from "@tanstack/react-query";
import { KeyRound, LogOut, MonitorSmartphone, Unplug } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  PillButton,
  RoundBadge,
  type KitIcon,
} from "@/components/luchikey/kit";
import { isRelayError, relayAccountApi } from "@/lib/api/relayAccount";
import {
  isSignedOutError,
  relayErrorMessage,
} from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useRelayAccountActions } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { AccountSection } from "./parts";
import { attempt } from "./profile/dialogState";

/** 按钮文字用危险色 */
const DANGER_BUTTON_CLASS =
  "text-[var(--lk-danger-fg)] hover:bg-[var(--lk-danger-bg)]";

interface Effect {
  icon: KitIcon;
  key: string;
  /** 不受影响的那一条用绿字：让人放心 */
  reassuring?: boolean;
}

const EFFECTS: readonly Effect[] = [
  { icon: MonitorSmartphone, key: "luchikey.sessions.effects.web" },
  { icon: Unplug, key: "luchikey.sessions.effects.mcp" },
  { icon: KeyRound, key: "luchikey.sessions.effects.keys", reassuring: true },
];

/**
 * 页面最下面的危险操作：退出所有设备。网页控制台、别的电脑和这个应用都要重新登录，MCP / IDE
 * 的授权也收回；API Key 不受影响。先确认，成功后回到登录页（邮箱预先填好）。
 * 网关没有列出登录设备的接口，所以这里没有设备列表。
 */
export function SessionsSection({ email }: { email: string }) {
  const { t } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  const { endSession, reportError } = useRelayAccountActions();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // 确认按钮要等下一次渲染才变灰：连点在那之前也只发一次
  const inFlight = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const revoke = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    const target = queryClient ? captureProfileTarget(queryClient) : null;
    const result = await attempt(() => relayAccountApi.revokeAllSessions());
    inFlight.current = false;
    if (
      !mountedRef.current ||
      (queryClient && target && !isSameSessionTarget(queryClient, target))
    ) {
      return;
    }
    setPending(false);
    setConfirming(false);
    if (!result.ok) {
      // 登录已经失效：界面回到未登录（交给 reportError），不再另外弹一句
      if (!isSignedOutError(result.error)) {
        const partial =
          isRelayError(result.error) && result.error.kind === "server";
        toast.error(
          t(
            partial
              ? "luchikey.sessions.failedPartial"
              : "luchikey.sessions.failed",
            {
              error: relayErrorMessage(t, result.error),
            },
          ),
        );
      }
      reportError(result.error);
      return;
    }
    if (result.value.signedOut) {
      await endSession({ kind: "signedOutEverywhere", email });
    } else {
      toast.success(t("luchikey.sessions.done"));
    }
  };

  return (
    <AccountSection
      id="lk-account-sessions"
      title={t("luchikey.sessions.title")}
      description={t("luchikey.sessions.hint")}
    >
      <div className="lk-row flex flex-wrap items-center gap-x-3 gap-y-3 py-3 pe-4 ps-2.5">
        <RoundBadge
          icon={LogOut}
          tone="danger"
          size={40}
          className="self-start"
        />
        <ul className="m-0 flex min-w-0 flex-1 basis-[240px] list-none flex-col gap-1.5 p-0">
          {EFFECTS.map((effect) => (
            <EffectLine key={effect.key} effect={effect} />
          ))}
        </ul>
        <PillButton
          ref={triggerRef}
          variant="outline"
          icon={LogOut}
          className={DANGER_BUTTON_CLASS}
          onClick={() => setConfirming(true)}
        >
          {t("luchikey.sessions.button")}
        </PillButton>
      </div>
      <ConfirmDialog
        isOpen={confirming}
        title={t("luchikey.sessions.confirmTitle")}
        message={t("luchikey.sessions.confirmMessage")}
        confirmText={t("luchikey.sessions.confirm")}
        cancelText={t("luchikey.sessions.cancel")}
        variant="destructive"
        pending={pending}
        onConfirm={() => void revoke()}
        onCancel={() => setConfirming(false)}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          triggerRef.current?.focus();
        }}
      />
    </AccountSection>
  );
}

function EffectLine({ effect }: { effect: Effect }) {
  const { t } = useTranslation();
  const Icon = effect.icon;
  return (
    <li
      className={cn(
        "flex items-start gap-2 text-[12.5px] leading-[18px]",
        effect.reassuring
          ? "font-semibold text-[var(--lk-status-ok-fg)]"
          : "text-[var(--lk-ink-2)]",
      )}
    >
      <Icon aria-hidden="true" className="lk-icon mt-px h-4 w-4 shrink-0" />
      <span className="min-w-0">{t(effect.key)}</span>
    </li>
  );
}
