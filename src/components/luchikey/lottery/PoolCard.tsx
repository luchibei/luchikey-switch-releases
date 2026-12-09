import { useId } from "react";
import { useTranslation } from "react-i18next";
import { QuotaBar, StatusPill } from "@/components/luchikey/kit";
import { isInvitePool, type LotteryPool } from "@/lib/api/relayLottery";
import { formatCount, formatUsd } from "@/lib/luchikey/format";
import { cn } from "@/lib/utils";
import { DrawRow } from "./DrawRow";
import type { DrawCount } from "./drawBatch";
import { InvitePanel } from "./InvitePanel";
import { PoolRules } from "./PoolRules";
import { PrizeGrid } from "./PrizeGrid";
import { poolRuleText } from "./lotteryText";
import type { DrawFailure, DrawProgress } from "./useLotteryDraw";

export interface PoolCardProps {
  pool: LotteryPool;
  /** 当前账号 id；取不到时不能抽 */
  userId: number | null;
  /** 正在抽这个奖池（null：没在抽） */
  progress: DrawProgress | null;
  /** 正在抽某个奖池（全页同一时间只跑一批） */
  busy: boolean;
  failure: DrawFailure | null;
  onDraw: (count: DrawCount) => void;
  onQueryPending: () => void;
  onContinueRemaining: () => void;
  onViewConfirmed: () => void;
  onDiscardPending: () => void;
  /** 「去充值」；网关关了充值时不传，卡片上就不放 */
  onTopUp?: () => void;
  /** 从别处跳过来定位到这个奖池：短暂高亮一圈 */
  highlighted?: boolean;
}

/** 卡片的 DOM id（从别处跳来时按它滚动定位） */
export function poolCardId(poolId: number): string {
  return `lk-lottery-pool-${poolId}`;
}

/**
 * 一个奖池：名字、状态、还能抽几次、怎么得到次数（累计方式带进度条，邀请方式带邀请链接）、
 * 次数选择和抽奖按钮、奖品和概率、规则。
 */
export function PoolCard(props: PoolCardProps) {
  const { pool } = props;
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const titleId = useId();
  const invite = isInvitePool(pool);
  // 受邀充值的奖池，好友充值也算：给充值入口（充值关了或已停止赠送就不给）
  const canTopUp =
    pool.grantEnabled && (!invite || pool.mode === "invite_recharge");

  return (
    <section
      id={poolCardId(pool.id)}
      aria-labelledby={titleId}
      data-testid={`lk-lottery-pool-${pool.id}`}
      data-highlighted={props.highlighted ? "true" : undefined}
      className={cn(
        "lk-row flex scroll-mt-4 flex-col gap-3.5 p-4 motion-safe:transition-shadow motion-safe:duration-500",
        props.highlighted && "shadow-[0_0_0_3px_var(--lk-link)]",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2
              id={titleId}
              tabIndex={-1}
              className="m-0 min-w-0 break-words text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)] focus:outline-none"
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
      <DrawRow
        pool={pool}
        userId={props.userId}
        progress={props.progress}
        busy={props.busy}
        failure={props.failure}
        onDraw={props.onDraw}
        onQueryPending={props.onQueryPending}
        onContinueRemaining={props.onContinueRemaining}
        onViewConfirmed={props.onViewConfirmed}
        onDiscardPending={props.onDiscardPending}
        onTopUp={canTopUp ? props.onTopUp : undefined}
      />
      {pool.debt > 0 && (
        <p className="m-0 text-[12px] leading-4 text-[var(--lk-status-warn-fg)]">
          {t("luchikey.lottery.debt", { count: pool.debt })}
        </p>
      )}
      <div className="flex flex-col gap-1.5">
        <PrizeGrid prizes={pool.prizes} />
        {pool.prizes.length > 0 && (
          <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
            {t("luchikey.lottery.oddsNote")}
          </p>
        )}
      </div>
      <PoolRules pool={pool} />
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
