import { useRef, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { RotateCw, ShieldCheck } from "lucide-react";
import { PillButton, StatusPill } from "@/components/luchikey/kit";
import type { TotpStatus } from "@/lib/api/relayTotp";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { useTotpStatus } from "../account/accountQueries";
import { AccountRow, RowNote } from "./parts";
import { RegenerateCodesDialog } from "./twoFactor/RegenerateCodesDialog";
import { TwoFactorDisableDialog } from "./twoFactor/TwoFactorDisableDialog";
import { TwoFactorSetupDialog } from "./twoFactor/TwoFactorSetupDialog";

/** 恢复码剩这么多个以下时标黄 */
const LOW_RECOVERY_CODES = 2;

type TwoFactorDialog = "setup" | "disable" | "regenerate";
type OpenDialog = (
  dialog: TwoFactorDialog,
) => (event: MouseEvent<HTMLButtonElement>) => void;

/** 开启的日期（网关的时间认不出来时不显示） */
function formatEnabledDate(date: Date, locale: string): string | null {
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/**
 * 「登录与安全」里的两步验证：开着时显示开启日期、剩几个恢复码，可以重新生成恢复码或关闭；
 * 没开时可以开启；站点没开放这个功能时只说一句。
 *
 * 对话框放在这一行的最外层、不跟着状态分支走：开启以后状态刷新，「开启」那一支没了，
 * 对话框（停在恢复码上）不能跟着被卸载。每次打开都重新挂载，关掉就整个卸载（密钥、恢复码跟着没了）。
 */
export function TwoFactorRow() {
  const status = useTotpStatus();
  const [dialog, setDialog] = useState<TwoFactorDialog | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const changed = useRef(false);

  const open: OpenDialog = (next) => (event) => {
    opener.current = event.currentTarget;
    changed.current = false;
    setDialog(next);
  };

  const close = (didChange = false) => {
    changed.current = didChange;
    setDialog(null);
  };

  // 关掉以后焦点回到打开它的按钮。开了或关了两步验证时按钮换了一组，原来那个按钮不在了：
  // 焦点给这一行本身（读屏会念出新的状态），不让它掉到页面最上面
  const returnFocus = (event: Event) => {
    event.preventDefault();
    const back = opener.current;
    const target =
      !changed.current && back?.isConnected ? back : rowRef.current;
    target?.focus();
  };

  const dialogProps = { onClose: close, onCloseAutoFocus: returnFocus };

  return (
    <div
      ref={rowRef}
      tabIndex={-1}
      className="rounded-[var(--lk-radius-card)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
    >
      <TwoFactorRowView status={status} onOpen={open} />
      {dialog === "setup" && <TwoFactorSetupDialog {...dialogProps} />}
      {dialog === "disable" && <TwoFactorDisableDialog {...dialogProps} />}
      {dialog === "regenerate" && <RegenerateCodesDialog {...dialogProps} />}
    </div>
  );
}

function TwoFactorRowView({
  status,
  onOpen,
}: {
  status: ReturnType<typeof useTotpStatus>;
  onOpen: OpenDialog;
}) {
  const { t } = useTranslation();
  const data = status.data;
  const title = t("luchikey.twoFactor.title");

  if (!data) {
    return (
      <AccountRow
        icon={ShieldCheck}
        title={title}
        hint={
          status.isError
            ? t("luchikey.twoFactor.loadFailed", {
                reason: relayErrorMessage(t, status.error),
              })
            : t("luchikey.twoFactor.loading")
        }
        trailing={
          status.isError ? (
            <PillButton
              variant="outline"
              size="sm"
              icon={RotateCw}
              loading={status.isFetching}
              onClick={() => void status.refetch()}
            >
              {t("luchikey.twoFactor.retry")}
            </PillButton>
          ) : undefined
        }
      />
    );
  }
  if (data.enabled) return <EnabledRow status={data} onOpen={onOpen} />;
  if (!data.featureEnabled) {
    return (
      <AccountRow
        icon={ShieldCheck}
        title={title}
        hint={t("luchikey.twoFactor.featureOff")}
      />
    );
  }
  return (
    <AccountRow
      icon={ShieldCheck}
      title={title}
      hint={t("luchikey.twoFactor.hintOff")}
      trailing={
        <>
          <StatusPill tone="off">
            {t("luchikey.twoFactor.statusOff")}
          </StatusPill>
          <PillButton
            variant="soft"
            aria-label={t("luchikey.twoFactor.enableLabel")}
            onClick={onOpen("setup")}
          >
            {t("luchikey.twoFactor.enable")}
          </PillButton>
        </>
      }
    >
      <RowNote>{t("luchikey.twoFactor.staysSignedIn")}</RowNote>
    </AccountRow>
  );
}

/** 开着：开启日期、剩几个恢复码（2 个以下标黄，没有了建议重新生成），重新生成、关闭 */
function EnabledRow({
  status,
  onOpen,
}: {
  status: TotpStatus;
  onOpen: OpenDialog;
}) {
  const { t, i18n } = useTranslation();
  const remaining = status.recoveryCodesRemaining;
  const date = status.enabledAt
    ? formatEnabledDate(status.enabledAt, i18n.language)
    : null;

  return (
    <AccountRow
      icon={ShieldCheck}
      tone="green"
      title={t("luchikey.twoFactor.title")}
      hint={
        <>
          {date && (
            <>
              {t("luchikey.twoFactor.enabledOn", { date })}
              <span aria-hidden="true"> · </span>
            </>
          )}
          <span
            className={cn(
              remaining <= LOW_RECOVERY_CODES &&
                "font-semibold text-[var(--lk-status-warn-fg)]",
            )}
          >
            {remaining > 0
              ? t("luchikey.twoFactor.codesLeft", { n: remaining })
              : t("luchikey.twoFactor.codesNone")}
          </span>
        </>
      }
      trailing={
        <>
          <StatusPill tone="ok">{t("luchikey.twoFactor.statusOn")}</StatusPill>
          {status.featureEnabled && (
            <PillButton variant="outline" onClick={onOpen("regenerate")}>
              {t("luchikey.twoFactor.regenerateButton")}
            </PillButton>
          )}
          <PillButton
            variant="muted"
            aria-label={t("luchikey.twoFactor.disableLabel")}
            onClick={onOpen("disable")}
          >
            {t("luchikey.twoFactor.disableButton")}
          </PillButton>
        </>
      }
    >
      {/* 站点暂时关了这个功能：开着也不起作用，照实说 */}
      <RowNote>
        {status.featureEnabled
          ? t("luchikey.twoFactor.staysSignedIn")
          : t("luchikey.twoFactor.featurePaused")}
      </RowNote>
    </AccountRow>
  );
}
