import { useTranslation } from "react-i18next";
import { CalendarDays, Gauge, Wallet } from "lucide-react";
import { StatTile } from "@/components/luchikey/kit";
import type { Profile } from "@/lib/api/relayProfile";
import { formatCount, formatDate, formatUsd } from "@/lib/luchikey/format";
import { useRelayDashboard } from "../../account/queries";

/** 个人资料卡底部的三格概览：可用余额、并发上限、注册时间 */
export function ProfileStats({ profile }: { profile: Profile }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const dashboard = useRelayDashboard();

  const balanceValue = dashboard.data
    ? formatUsd(dashboard.data.availableBalance, locale)
    : "—";
  const balanceHint =
    dashboard.data && dashboard.data.activeTemporaryBalance > 0
      ? t("luchikey.profile.bonusIncluded", {
          amount: formatUsd(dashboard.data.activeTemporaryBalance, locale),
        })
      : undefined;

  const concurrencyValue =
    profile.concurrency > 0
      ? formatCount(profile.concurrency, locale)
      : t("luchikey.profile.concurrencyUnlimited");

  const memberSinceValue = profile.createdAt
    ? formatDate(profile.createdAt, locale)
    : "—";

  return (
    <ul
      aria-label={t("luchikey.profile.statsLabel")}
      className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2.5 p-0"
    >
      <li className="min-w-0">
        <StatTile
          icon={Wallet}
          tone="green"
          label={t("luchikey.profile.availableBalance")}
          value={balanceValue}
          hint={balanceHint}
          className="h-full"
        />
      </li>
      <li className="min-w-0">
        <StatTile
          icon={Gauge}
          tone="blue"
          label={t("luchikey.profile.concurrency")}
          value={concurrencyValue}
          hint={t("luchikey.profile.concurrencyHint")}
          className="h-full"
        />
      </li>
      <li className="min-w-0">
        <StatTile
          icon={CalendarDays}
          tone="slate"
          label={t("luchikey.profile.memberSince")}
          value={memberSinceValue}
          className="h-full"
        />
      </li>
    </ul>
  );
}
