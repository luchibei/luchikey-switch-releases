import { useId } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, Gift, RotateCw } from "lucide-react";
import {
  FormErrorAlert,
  PillButton,
  QuotaBar,
  StatusPill,
} from "@/components/luchikey/kit";
import { isInvitePool, type LotteryPool } from "@/lib/api/relayLottery";
import { formatCount, formatUsd } from "@/lib/luchikey/format";
import { InvitePanel } from "./InvitePanel";
import { PrizeGrid } from "./PrizeGrid";
import { poolRuleText } from "./lotteryText";
import type { DrawFailure } from "./useLotteryDraw";

export interface PoolCardProps {
  pool: LotteryPool;
  /** 正在抽这个奖池 */
  drawing: boolean;
  /** 正在抽别的奖池（同一时间只抽一次） */
  busy: boolean;
  /** 这个奖池有结果没确认的抽奖：按钮是「重试」，用原来的键 */
  pending: boolean;
  failure: DrawFailure | null;
  onDraw: () => void;
  /** 「去充值」；网关关了充值时不传，卡片上就不放 */
  onTopUp?: () => void;
}

/** 为什么现在抽不了（能抽时 null）：暂停、没有次数、没有能抽到的奖品 */
function blockedReason(pool: LotteryPool): string | null {
  if (!pool.drawEnabled) return "luchikey.lottery.paused";
  if (pool.available <= 0) return "luchikey.lottery.noTickets";
  if (!pool.prizes.some((prize) => prize.available)) {
    return "luchikey.lottery.noPrizes";
  }
  return null;
}

/**
 * 一个奖池：名字、状态、还能抽几次、怎么得到次数（累计方式带进度条，邀请方式带邀请链接）、
 * 抽奖按钮、奖品和概率。
 */
export function PoolCard(props: PoolCardProps) {
  const { pool } = props;
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const titleId = useId();
  const invite = isInvitePool(pool);
  // 受邀充值的奖池，好友充值也算：给充值入口（充值关了就不给）
  const canTopUp =
    props.onTopUp !== undefined && (!invite || pool.mode === "invite_recharge");

  return (
    <section
      aria-labelledby={titleId}
      data-testid={`lk-lottery-pool-${pool.id}`}
      className="lk-row flex flex-col gap-3.5 p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2
              id={titleId}
              className="m-0 min-w-0 break-words text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]"
            >
              {pool.name}
            </h2>
            {!pool.drawEnabled && (
              <StatusPill tone="warn" size="sm">
                {t("luchikey.lottery.paused")}
              </StatusPill>
            )}
            {!pool.grantEnabled && (
              <StatusPill tone="off" size="sm">
                {t("luchikey.lottery.grantStopped")}
              </StatusPill>
            )}
          </div>
          <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
            {poolRuleText(t, pool, locale)}
          </p>
        </div>
        <div className="flex flex-col items-end">
          <span className="text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
            {t("luchikey.lottery.available")}
          </span>
          <span
            data-testid="lk-lottery-available"
            className="lk-num text-[24px] font-extrabold leading-7 text-[var(--lk-ink-1)]"
          >
            {formatCount(pool.available, locale)}
          </span>
        </div>
      </div>
      <PoolProgress pool={pool} />
      {invite && <InvitePanel pool={pool} />}
      <DrawRow {...props} canTopUp={canTopUp} />
      {pool.debt > 0 && (
        <p className="m-0 text-[12px] leading-4 text-[var(--lk-status-warn-fg)]">
          {t("luchikey.lottery.debt", { count: pool.debt })}
        </p>
      )}
      <PrizeGrid prizes={pool.prizes} />
    </section>
  );
}

/** 累计方式：离下一次还差多少 */
function PoolProgress({ pool }: { pool: LotteryPool }) {
  const { t, i18n } = useTranslation();
  if (pool.mode !== "cumulative" || pool.threshold <= 0) return null;
  const locale = i18n.language;
  const percent = (pool.progress / pool.threshold) * 100;
  return (
    <QuotaBar
      percent={percent}
      label={t("luchikey.lottery.progress")}
      hint={`${formatUsd(pool.progress, locale)} / ${formatUsd(pool.threshold, locale)}`}
      ariaLabel={t("luchikey.lottery.progressAria", {
        progress: formatUsd(pool.progress, locale),
        threshold: formatUsd(pool.threshold, locale),
      })}
    />
  );
}

/** 抽奖按钮、去充值，以及为什么抽不了 / 上次出了什么错 */
function DrawRow({
  pool,
  drawing,
  busy,
  pending,
  failure,
  onDraw,
  onTopUp,
  canTopUp,
}: PoolCardProps & { canTopUp: boolean }) {
  const { t } = useTranslation();
  const blocked = blockedReason(pool);
  // 有没确认的抽奖时总能重试（次数可能已经扣了，看起来是 0）
  const disabled = busy || (!pending && blocked !== null);
  const label = drawing
    ? t("luchikey.lottery.drawing")
    : pending
      ? t("luchikey.lottery.retryDraw")
      : t("luchikey.lottery.draw");

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <PillButton
          size="lg"
          icon={pending ? RotateCw : Gift}
          loading={drawing}
          disabled={disabled}
          onClick={onDraw}
        >
          {label}
        </PillButton>
        {canTopUp && (
          <PillButton
            variant="link"
            trailingIcon={ArrowRight}
            onClick={onTopUp}
          >
            {t("luchikey.lottery.topUp")}
          </PillButton>
        )}
        {blocked && !pending && !drawing && (
          <span className="text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
            {t(blocked)}
          </span>
        )}
      </div>
      {failure && (
        <FormErrorAlert>
          {failure.retryable
            ? t("luchikey.lottery.retryHint", { error: failure.message })
            : failure.message}
        </FormErrorAlert>
      )}
      {pending && !failure && !drawing && (
        <p className="m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {t("luchikey.lottery.pendingHint")}
        </p>
      )}
    </div>
  );
}
