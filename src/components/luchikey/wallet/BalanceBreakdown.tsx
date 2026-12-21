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
import type { CheckinPolicyStatus } from "@/lib/api/relayCheckin";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import { roundAmount } from "@/lib/luchikey/payment";
import { cn } from "@/lib/utils";
import { useCheckinStatus, useRelayDashboard } from "../account/queries";
import { useFrozenBalance } from "../account/useFrozenBalance";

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
  /** 签到政策（仅在 activeTemporaryBalance > 0 时读取） */
  checkinPolicy?: CheckinPolicyStatus | null;
  locale: string;
}

interface CheckinLockState {
  spendable: number;
  locked: number;
  qualifyingPrincipal: number | null;
}

function positive(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function getCheckinLockState(
  stats: RelayDashboardStats,
  policy: CheckinPolicyStatus | null | undefined,
): CheckinLockState | null {
  if (!positive(stats.activeTemporaryBalance)) return null;
  if (
    !policy?.enforced ||
    !policy.hybridEnabled ||
    typeof policy.spendableCheckinBalance !== "number" ||
    !Number.isFinite(policy.spendableCheckinBalance)
  ) {
    return null;
  }
  const spendable = Math.max(
    0,
    Math.min(stats.activeTemporaryBalance, policy.spendableCheckinBalance),
  );
  if (spendable >= stats.activeTemporaryBalance) return null;
  const locked = Math.max(
    0,
    roundAmount(stats.activeTemporaryBalance - spendable, 2),
  );
  const qualifyingPrincipal =
    typeof policy.qualifyingPrincipalBalance === "number" &&
    Number.isFinite(policy.qualifyingPrincipalBalance)
      ? Math.max(0, policy.qualifyingPrincipalBalance)
      : null;
  return { spendable, locked, qualifyingPrincipal };
}

function bonusTile(
  t: TFunction,
  { stats, checkinPolicy, locale }: BreakdownInputs,
): BreakdownTile | null {
  if (!positive(stats.activeTemporaryBalance)) return null;
  const expires = stats.temporaryBalanceExpiresAt;
  const lock = getCheckinLockState(stats, checkinPolicy);
  const parts: string[] = [];
  if (lock) {
    parts.push(
      t("luchikey.walletBreakdown.bonusSpendableLocked", {
        spendable: formatUsd(lock.spendable, locale),
        locked: formatUsd(lock.locked, locale),
        defaultValue: `当前可用 ${formatUsd(lock.spendable, locale)} · 待解锁 ${formatUsd(lock.locked, locale)}`,
      }),
    );
  }
  if (expires) {
    parts.push(
      t("luchikey.walletBreakdown.bonusExpires", {
        date: formatDateTime(expires, locale),
      }),
    );
  }
  return {
    id: "bonus",
    icon: Gift,
    tone: "amber",
    label: t("luchikey.walletBreakdown.bonus"),
    value: formatUsd(stats.activeTemporaryBalance, locale),
    hint: parts.length > 0 ? parts.join(" · ") : undefined,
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
  const hybridActive = Boolean(
    inputs.checkinPolicy?.enforced && inputs.checkinPolicy?.hybridEnabled,
  );
  const locked = getCheckinLockState(inputs.stats, inputs.checkinPolicy);
  const permanent: BreakdownTile = {
    id: "permanent",
    icon: Wallet,
    tone: "green",
    label: t("luchikey.walletBreakdown.permanent"),
    value: formatUsd(inputs.stats.balance, inputs.locale),
    hint:
      locked || hybridActive
        ? t("luchikey.walletBreakdown.permanentHintHybrid", {
            defaultValue: "不含签到赠送；混合模式下需与充值本金按比例匹配使用",
          })
        : t("luchikey.walletBreakdown.permanentHint"),
  };
  const bonus = bonusTile(t, inputs);
  const extra = [...(bonus ? [bonus] : []), ...frozenTiles(t, inputs)];
  return extra.length === 0 ? [] : [permanent, ...extra];
}

function BalanceBreakdownView({
  stats,
  frozen,
  checkinPolicy,
  className,
}: {
  stats: RelayDashboardStats;
  frozen: number | null;
  checkinPolicy: CheckinPolicyStatus | null;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const headingId = useId();
  const tiles = breakdownTiles(t, { stats, frozen, checkinPolicy, locale });
  if (tiles.length === 0) return null;
  const lock = getCheckinLockState(stats, checkinPolicy);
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
      <ul
        className={cn(
          "m-0 grid list-none gap-2.5 p-0",
          tiles.length === 4
            ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4"
            : "grid-cols-[repeat(auto-fit,minmax(min(100%,185px),1fr))]",
        )}
      >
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
      {lock && (
        <p
          data-testid="lk-checkin-locked-hint"
          className="m-0 mt-2.5 flex items-start gap-1.5 rounded-[12px] bg-[var(--lk-status-warn-bg)] px-3 py-2 text-[12px] leading-[18px] text-[var(--lk-status-warn-fg)]"
        >
          <Lock
            aria-hidden="true"
            className="lk-icon mt-0.5 h-3.5 w-3.5 shrink-0"
          />
          <span>
            {lock.qualifyingPrincipal !== null
              ? t("luchikey.walletBreakdown.bonusLockedHint", {
                  principal: formatUsd(lock.qualifyingPrincipal, locale),
                  spendable: formatUsd(lock.spendable, locale),
                  locked: formatUsd(lock.locked, locale),
                  defaultValue: `符合条件的充值本金为 ${formatUsd(lock.qualifyingPrincipal, locale)}，当前签到赠送仅 ${formatUsd(lock.spendable, locale)} 可用，另有 ${formatUsd(lock.locked, locale)} 需充值本金解锁后方可使用。`,
                })
              : t("luchikey.walletBreakdown.bonusLockedHintNoPrincipal", {
                  spendable: formatUsd(lock.spendable, locale),
                  locked: formatUsd(lock.locked, locale),
                  defaultValue: `受混合额度匹配限制，当前签到赠送仅 ${formatUsd(lock.spendable, locale)} 可用，另有 ${formatUsd(lock.locked, locale)} 需充值本金解锁后方可使用。`,
                })}
          </span>
        </p>
      )}
    </section>
  );
}

function BalanceBreakdownWithCheckin({
  stats,
  frozen,
  className,
}: {
  stats: RelayDashboardStats;
  frozen: number | null;
  className?: string;
}) {
  const checkin = useCheckinStatus();
  return (
    <BalanceBreakdownView
      stats={stats}
      frozen={frozen}
      checkinPolicy={checkin.data?.policy ?? null}
      className={className}
    />
  );
}

export function BalanceBreakdown({ className }: { className?: string } = {}) {
  const { data: stats } = useRelayDashboard();
  const frozen = useFrozenBalance();
  if (!stats) return null;
  if (positive(stats.activeTemporaryBalance)) {
    return (
      <BalanceBreakdownWithCheckin
        stats={stats}
        frozen={frozen}
        className={className}
      />
    );
  }
  return (
    <BalanceBreakdownView
      stats={stats}
      frozen={frozen}
      checkinPolicy={null}
      className={className}
    />
  );
}
