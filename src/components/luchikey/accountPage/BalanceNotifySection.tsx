import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { RotateCw } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import type { Profile } from "@/lib/api/relayProfile";
import { formatUsd } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useGatewaySettings } from "../account/queries";
import { appWarningThreshold } from "../home/lowBalance";
import { NotifyEmailsRow } from "./notify/NotifyEmailsRow";
import { NotifySwitchRow } from "./notify/NotifySwitchRow";
import { AccountSection, RowNote } from "./parts";

/**
 * 余额不足提醒（第 4 批）：总开关（乐观更新）、提醒金额、收提醒的邮箱（最多 3 个，都要验证）。
 * 站点总开关（公开设置 `balance_low_notify_enabled`）关着时网关谁都不发，这里只说一句、不给开关，
 * 并说明应用里仍按多少金额提示（应用里的提示不跟邮件开关走）；站点默认的提醒金额也来自公开设置。
 */
export function BalanceNotifySection({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  return (
    <AccountSection
      id="lk-account-notify"
      title={t("luchikey.notify.title")}
      description={t("luchikey.notify.description")}
    >
      <NotifyContent profile={profile} />
    </AccountSection>
  );
}

function NotifyContent({ profile }: { profile: Profile }) {
  const { t, i18n } = useTranslation();
  const settings = useGatewaySettings();
  const data = settings.data;

  if (data?.balanceLowNotifyEnabled) {
    return (
      <>
        <NotifySwitchRow
          profile={profile}
          siteDefault={data.balanceLowNotifyThreshold}
        />
        <NotifyEmailsRow profile={profile} />
        <RowNote>{t("luchikey.notify.unsubscribeNote")}</RowNote>
      </>
    );
  }
  if (data) {
    // 站点不发邮件，但应用里仍按站点默认金额（没有就 1 美元）提示，见 lowBalance.ts
    const amount = formatUsd(
      appWarningThreshold(data.balanceLowNotifyThreshold),
      i18n.language,
    );
    return (
      <SectionLine>{t("luchikey.notify.siteOff", { amount })}</SectionLine>
    );
  }
  // 公开设置没取到：不能说「站点没开」（可能只是断网），说原因、给重试
  if (settings.isError) {
    return (
      <SectionLine
        role="alert"
        action={
          <PillButton
            variant="outline"
            size="sm"
            icon={RotateCw}
            loading={settings.isFetching}
            onClick={() => void settings.refetch()}
          >
            {t("luchikey.notify.retry")}
          </PillButton>
        }
      >
        {t("luchikey.notify.settingsFailed", {
          reason: relayErrorMessage(t, settings.error),
        })}
      </SectionLine>
    );
  }
  return (
    <SectionLine role="status">{t("luchikey.notify.loading")}</SectionLine>
  );
}

/** 这一节只有一句话的时候（站点没开、还在读、没读到） */
function SectionLine({
  children,
  action,
  role,
}: {
  children: ReactNode;
  action?: ReactNode;
  role?: "status" | "alert";
}) {
  return (
    <div
      role={role}
      className="lk-row flex flex-wrap items-center gap-3 px-4 py-3"
    >
      <p className="m-0 min-w-0 flex-1 text-[13px] leading-[19px] text-[var(--lk-ink-2)]">
        {children}
      </p>
      {action}
    </div>
  );
}
