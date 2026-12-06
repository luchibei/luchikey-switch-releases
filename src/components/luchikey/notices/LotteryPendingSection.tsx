import { useEffect, useId } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Gift } from "lucide-react";
import { RoundBadge } from "@/components/luchikey/kit";
import { totalDrawsAvailable } from "@/lib/api/relayLottery";
import { openLotteryPage } from "../lottery/lotteryIntent";
import {
  lotteryQueryKeys,
  useLotteryEnabled,
  useLotteryPools,
} from "../lottery/lotteryQueries";

/** 打开公告时奖池数据旧过这个时间就重新取一次 */
const POOLS_FRESH_MS = 60_000;

/**
 * 公告弹窗顶上的「待抽奖」：每个有次数的奖池一行（暂停的也列出来，后面注明），点一行先关掉
 * 公告，再打开抽奖页并定位到那个奖池。抽奖没开、奖池在加载或没取到、没有次数时不显示。
 */
export function LotteryPendingSection({
  onBeforeOpen,
}: {
  /** 点一行时先关掉公告弹窗 */
  onBeforeOpen: () => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const queryClient = useQueryClient();
  const { enabled } = useLotteryEnabled();
  const pools = useLotteryPools(enabled);
  const { dataUpdatedAt } = pools;

  // 打开时数据旧过 60 秒就刷新（只在挂载时看一次：弹窗每次打开都会重新挂载这一块）
  useEffect(() => {
    if (!enabled || dataUpdatedAt === 0) return;
    if (Date.now() - dataUpdatedAt > POOLS_FRESH_MS) {
      void queryClient.invalidateQueries({ queryKey: lotteryQueryKeys.pools });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在弹窗打开（挂载）时看一次
  }, [enabled]);

  if (!enabled || !pools.data || pools.isError) return null;
  const waiting = pools.data.filter((pool) => pool.available > 0);
  if (waiting.length === 0) return null;
  // 右上角的总数只算现在能抽的（和铃铛角标一致；能抽的排前面，暂停的排后面）
  const total = totalDrawsAvailable(waiting);
  const rows = [
    ...waiting.filter((p) => p.drawEnabled),
    ...waiting.filter((p) => !p.drawEnabled),
  ];

  return (
    <section
      aria-labelledby={titleId}
      data-testid="lk-notice-lottery"
      className="mb-3 flex flex-col gap-2 border-b border-[var(--lk-line)] pb-3"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3
          id={titleId}
          className="m-0 text-[13px] font-extrabold leading-5 text-[var(--lk-ink-1)]"
        >
          {t("luchikey.notices.draws.title")}
        </h3>
        {total > 0 && (
          <span className="lk-num text-[12.5px] font-bold text-[var(--lk-status-ok-fg)]">
            {t("luchikey.notices.draws.total", { count: total })}
          </span>
        )}
      </div>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {rows.map((pool) => (
          <li key={pool.id}>
            <button
              type="button"
              onClick={() => {
                onBeforeOpen();
                openLotteryPage(pool.id);
              }}
              className="lk-row flex w-full min-w-0 items-center gap-3 px-3.5 py-3 text-start hover:bg-[var(--lk-fill-hover)] motion-safe:transition-colors"
            >
              <RoundBadge
                icon={Gift}
                tone={pool.drawEnabled ? "green" : "slate"}
                size={32}
              />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-[13.5px] font-extrabold leading-5 text-[var(--lk-ink-1)]">
                  {pool.name}
                </span>
                <span className="lk-num text-[12px] leading-4 text-[var(--lk-ink-3)]">
                  {t(
                    pool.drawEnabled
                      ? "luchikey.notices.draws.row"
                      : "luchikey.notices.draws.rowPaused",
                    { count: pool.available },
                  )}
                </span>
              </span>
              <ChevronRight
                aria-hidden="true"
                className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-ink-3)]"
              />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
