import { useId } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Gift, Lock, PiggyBank, Wallet } from "lucide-react";
import {
  StatTile,
  type BadgeTone,
  type KitIcon,
} from "@/components/luchikey/kit";
import type { RelayDashboardStats } from "@/lib/api/relayAccount";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import { cn } from "@/lib/utils";
import { useProfile } from "../account/accountQueries";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useRelayDashboard } from "../account/queries";

/**
 * 钱包页大卡下面的「余额明细」：卡上只有可用余额，这里拆开说（和网页仪表盘的余额卡、顶栏悬停一致）：
 * - 永久余额 = 仪表盘的 balance（不含签到赠送）；
 * - 签到赠送 = activeTemporaryBalance，大于 0 才有，带到期时间；
 * - 冻结金额 = 账号资料的 frozen_balance，大于 0 才有；
 * - 总余额 = 可用余额 + 冻结金额（和网页顶栏一样），有冻结金额才有。
 * 只剩永久余额一格时它就等于卡上的可用余额，整块不显示。余额是旧数据时照常显示（卡上有断网图标）；
 * 账号资料没取到（或还是别的账号的）时冻结金额和总余额两格不显示，也不报错。
 */

interface BreakdownTile {
  id: "permanent" | "bonus" | "frozen" | "total";
  icon: KitIcon;
  tone: BadgeTone;
  label: string;
  value: string;
  hint?: string;
}

interface BreakdownInputs {
  stats: RelayDashboardStats;
  /** 冻结金额（美元）；资料没取到时 null */
  frozen: number | null;
  locale: string;
}

function positive(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function bonusTile(
  t: TFunction,
  { stats, locale }: BreakdownInputs,
): BreakdownTile | null {
  if (!positive(stats.activeTemporaryBalance)) return null;
  const expires = stats.temporaryBalanceExpiresAt;
  return {
    id: "bonus",
    icon: Gift,
    tone: "amber",
    label: t("luchikey.walletBreakdown.bonus"),
    value: formatUsd(stats.activeTemporaryBalance, locale),
    hint: expires
      ? t("luchikey.walletBreakdown.bonusExpires", {
          date: formatDateTime(expires, locale),
        })
      : undefined,
  };
}

function frozenTiles(
  t: TFunction,
  { stats, frozen, locale }: BreakdownInputs,
): BreakdownTile[] {
  if (!positive(frozen)) return [];
  return [
    {
      id: "frozen",
      icon: Lock,
      tone: "slate",
      label: t("luchikey.walletBreakdown.frozen"),
      value: formatUsd(frozen, locale),
      hint: t("luchikey.walletBreakdown.frozenHint"),
    },
    {
      id: "total",
      icon: PiggyBank,
      tone: "blue",
      label: t("luchikey.walletBreakdown.total"),
      value: formatUsd(stats.availableBalance + frozen, locale),
      hint: t("luchikey.walletBreakdown.totalHint"),
    },
  ];
}

/** 要显示的几格；只有永久余额一格时返回空数组（整块不显示） */
export function breakdownTiles(
  t: TFunction,
  inputs: BreakdownInputs,
): BreakdownTile[] {
  const permanent: BreakdownTile = {
    id: "permanent",
    icon: Wallet,
    tone: "green",
    label: t("luchikey.walletBreakdown.permanent"),
    value: formatUsd(inputs.stats.balance, inputs.locale),
    hint: t("luchikey.walletBreakdown.permanentHint"),
  };
  const bonus = bonusTile(t, inputs);
  const extra = [...(bonus ? [bonus] : []), ...frozenTiles(t, inputs)];
  return extra.length === 0 ? [] : [permanent, ...extra];
}

/** 冻结金额：只用这个账号自己的资料（刚换号、缓存还没清时不用别人的） */
function useFrozenBalance(): number | null {
  const { status } = useRelayAccount();
  const profile = useProfile();
  const userId = status?.user?.id;
  const data = profile.data;
  if (!data || userId === undefined || data.id !== userId) return null;
  return data.frozenBalance ?? 0;
}

export function BalanceBreakdown({ className }: { className?: string } = {}) {
  const { t, i18n } = useTranslation();
  const headingId = useId();
  const { data: stats } = useRelayDashboard();
  const frozen = useFrozenBalance();
  if (!stats) return null;
  const tiles = breakdownTiles(t, { stats, frozen, locale: i18n.language });
  if (tiles.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      className={cn("lk-panel p-3", className)}
    >
      <h2
        id={headingId}
        className="m-0 px-1 pb-2.5 text-[13px] font-bold leading-5 text-[var(--lk-ink-2)]"
      >
        {t("luchikey.walletBreakdown.title")}
      </h2>
      <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-2.5 p-0">
        {tiles.map((tile) => (
          <li key={tile.id} className="min-w-0">
            <StatTile
              icon={tile.icon}
              tone={tile.tone}
              label={tile.label}
              value={tile.value}
              hint={tile.hint}
              className="h-full"
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
