import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  PillButton,
  SendCodeButton,
  StatusPill,
} from "@/components/luchikey/kit";
import { Switch } from "@/components/ui/switch";
import type { NotifyEmail } from "@/lib/api/relayProfile";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { RowNote } from "../parts";
import { EmailCodeEntry, useNotifyEmailCode } from "./EmailCodeEntry";
import { useEmailRemove, useEmailToggle } from "./useNotifyEmailActions";

/**
 * 列表里的一个通知邮箱：已验证 / 未验证；已验证的有开关（关掉是先不给它发，不删），
 * 没验证的就地发验证码、填码验证；「移除」先确认。
 */
export function NotifyEmailItem({
  entry,
  onRemovedFocus,
}: {
  entry: NotifyEmail;
  onRemovedFocus?: () => void;
}) {
  const { t } = useTranslation();
  const { busy, toggle } = useEmailToggle();
  const { removing, remove } = useEmailRemove();
  const [confirming, setConfirming] = useState(false);
  const itemRef = useRef<HTMLLIElement>(null);
  const switchRef = useRef<HTMLButtonElement>(null);
  const removeButtonRef = useRef<HTMLButtonElement>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const focusSwitchOnVerify = useRef(false);
  const wasVerified = useRef(entry.verified);
  const flow = useNotifyEmailCode((email) => {
    // 验证码框马上要卸掉：记住刚在列表内操作，等 Switch 挂上再把焦点交过去
    focusSwitchOnVerify.current =
      Boolean(
        itemRef.current &&
          document.activeElement &&
          itemRef.current.contains(document.activeElement),
      ) || document.activeElement === document.body;
    toast.success(t("luchikey.notify.emails.verifiedToast", { email }));
  });

  useEffect(() => {
    if (!wasVerified.current && entry.verified && focusSwitchOnVerify.current) {
      focusSwitchOnVerify.current = false;
      switchRef.current?.focus();
    }
    wasVerified.current = entry.verified;
  }, [entry.verified]);

  const confirmRemove = async () => {
    await remove(entry.email);
    if (mountedRef.current) setConfirming(false);
  };

  const switchDisabled = busy || removing;

  return (
    <li
      ref={itemRef}
      className="lk-shadow-hairline flex flex-col gap-2 rounded-[16px] bg-[var(--lk-page)] px-3 py-2.5"
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span
          className={cn(
            "min-w-0 flex-1 basis-[160px] break-all text-[13px] font-semibold leading-[18px]",
            entry.verified && entry.disabled
              ? "text-[var(--lk-ink-3)]"
              : "text-[var(--lk-ink-1)]",
          )}
        >
          {entry.email}
        </span>
        <StatusPill tone={entry.verified ? "ok" : "warn"} size="sm">
          {entry.verified
            ? t("luchikey.notify.emails.verified")
            : t("luchikey.notify.emails.unverified")}
        </StatusPill>
        {entry.verified ? (
          <Switch
            ref={switchRef}
            checked={!entry.disabled}
            aria-busy={switchDisabled || undefined}
            aria-disabled={switchDisabled || undefined}
            className={
              switchDisabled ? "cursor-not-allowed opacity-50" : undefined
            }
            aria-label={t("luchikey.notify.emails.toggleLabel", {
              email: entry.email,
            })}
            onCheckedChange={(on) => {
              if (switchDisabled) return;
              void toggle(entry.email, !on);
            }}
          />
        ) : (
          <SendCodeButton
            size="sm"
            disabled={removing || flow.verifying}
            onSend={() => flow.send(entry.email)}
            onError={flow.sendFailed}
          />
        )}
        <PillButton
          ref={removeButtonRef}
          variant="ghost"
          size="sm"
          icon={Trash2}
          disabled={removing}
          aria-label={t("luchikey.notify.emails.removeLabel", {
            email: entry.email,
          })}
          onClick={() => setConfirming(true)}
        >
          {t("luchikey.notify.emails.remove")}
        </PillButton>
      </div>
      {!entry.verified && flow.sentTo === null && (
        <RowNote>{t("luchikey.notify.emails.verifyHint")}</RowNote>
      )}
      {!entry.verified && <EmailCodeEntry flow={flow} />}
      <ConfirmDialog
        isOpen={confirming}
        title={t("luchikey.notify.emails.removeTitle")}
        message={t("luchikey.notify.emails.removeMessage", {
          email: entry.email,
        })}
        confirmText={t("luchikey.notify.emails.removeConfirm")}
        cancelText={t("luchikey.notify.emails.removeCancel")}
        pending={removing}
        onConfirm={() => void confirmRemove()}
        onCancel={() => setConfirming(false)}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (removeButtonRef.current?.isConnected) {
            removeButtonRef.current.focus();
          } else {
            onRemovedFocus?.();
          }
        }}
      />
    </li>
  );
}
