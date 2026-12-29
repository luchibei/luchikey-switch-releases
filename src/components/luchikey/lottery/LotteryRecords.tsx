import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, RotateCw } from "lucide-react";
import {
  FIELD_CLASS,
  FormErrorAlert,
  IconCircleButton,
  PillButton,
  RoundBadge,
} from "@/components/luchikey/kit";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { LotteryDraw, LotteryPool } from "@/lib/api/relayLottery";
import { formatCount, formatDateTime } from "@/lib/luchikey/format";
import { cn } from "@/lib/utils";
import { PRIZE_ICON, PRIZE_TONE } from "./PrizeGrid";
import { useLotteryRecords } from "./lotteryQueries";
import { lotteryErrorMessage, prizeValueText } from "./lotteryText";

const SKELETON_ROWS = [0, 1, 2];
const ALL_POOLS_VALUE = "0";
const SELECT_CONTENT_CLASS = "rounded-2xl p-1 shadow-v7-lg";
const SELECT_ITEM_CLASS = "rounded-xl py-2";

/**
 * 中奖记录：每页 10 条，可按奖池筛选；点一条看详情（文字奖品的内容在那里复制）。
 * `quietErrors`：抽奖没开时网关可能连这条路由都没有，取不到就不显示这一块。
 */
export function LotteryRecords({
  pools,
  quietErrors = false,
  onOpen,
}: {
  pools: readonly LotteryPool[];
  quietErrors?: boolean;
  onOpen: (draw: LotteryDraw) => void;
}) {
  const { t, i18n } = useTranslation();
  const headingId = useId();
  const filterId = useId();
  const [poolId, setPoolId] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const effectivePoolId =
    pools.length > 1 &&
    poolId !== null &&
    pools.some((pool) => pool.id === poolId)
      ? poolId
      : null;
  const effectivePage = poolId !== null && effectivePoolId === null ? 1 : page;
  const records = useLotteryRecords(effectivePage, effectivePoolId, true);
  const data = records.data;
  const pages = Math.max(1, data?.pages ?? 1);
  const confirmedPage = Math.min(pages, Math.max(1, data?.page ?? 1));

  // 奖池列表缩减或下线后，清理失效筛选并回到第 1 页
  useEffect(() => {
    if (poolId !== null && effectivePoolId === null) {
      setPoolId(null);
      setPage(1);
    }
  }, [poolId, effectivePoolId]);

  // 换了筛选或记录变少了：回到还存在的那一页
  useEffect(() => {
    if (data && page > pages) setPage(pages);
  }, [data, page, pages]);

  const handlePageChange = (nextPage: number) => {
    if (nextPage === page) {
      void records.refetch();
    } else {
      setPage(nextPage);
    }
  };

  if (quietErrors && records.isError && !data) return null;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2
            id={headingId}
            className="m-0 text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]"
          >
            {t("luchikey.lottery.records")}
          </h2>
          {data && data.total > 0 && (
            <span className="lk-num text-[12.5px] text-[var(--lk-ink-3)]">
              {t("luchikey.lottery.recordCount", {
                count: data.total,
                total: formatCount(data.total, i18n.language),
              })}
            </span>
          )}
        </div>
        {pools.length > 1 && (
          <div className="flex items-center gap-2">
            <label
              htmlFor={filterId}
              className="text-[12.5px] text-[var(--lk-ink-3)]"
            >
              {t("luchikey.lottery.filterPool")}
            </label>
            <Select
              value={
                effectivePoolId !== null
                  ? String(effectivePoolId)
                  : ALL_POOLS_VALUE
              }
              onValueChange={(raw) => {
                const next = Number(raw);
                setPoolId(next > 0 ? next : null);
                setPage(1);
              }}
            >
              <SelectTrigger
                id={filterId}
                className={cn(
                  FIELD_CLASS,
                  "h-9 w-auto min-w-[128px] max-w-[220px] gap-2 text-[13px]",
                )}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                <SelectItem
                  value={ALL_POOLS_VALUE}
                  className={SELECT_ITEM_CLASS}
                >
                  {t("luchikey.lottery.allPools")}
                </SelectItem>
                {pools.map((pool) => (
                  <SelectItem
                    key={pool.id}
                    value={String(pool.id)}
                    className={SELECT_ITEM_CLASS}
                  >
                    {pool.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
      <RecordsBody records={records} onOpen={onOpen} />
      {data && data.total > 0 && pages > 1 && (
        <Pager
          page={confirmedPage}
          pages={pages}
          disabled={records.isFetching}
          onChange={handlePageChange}
        />
      )}
    </section>
  );
}

type RecordsQuery = ReturnType<typeof useLotteryRecords>;

function RecordsBody({
  records,
  onOpen,
}: {
  records: RecordsQuery;
  onOpen: (draw: LotteryDraw) => void;
}) {
  const { t } = useTranslation();
  const items = records.data?.items ?? [];
  const failed = records.isError && (
    <div className="flex flex-wrap items-center gap-3">
      <FormErrorAlert>
        {t("luchikey.lottery.recordsFailed", {
          error: lotteryErrorMessage(t, records.error),
        })}
      </FormErrorAlert>
      <PillButton
        variant="outline"
        icon={RotateCw}
        loading={records.isFetching}
        onClick={() => void records.refetch()}
      >
        {t("luchikey.lottery.retry")}
      </PillButton>
    </div>
  );
  if (!records.data) {
    return (
      failed || (
        <div aria-hidden="true" className="flex flex-col gap-1.5">
          {SKELETON_ROWS.map((index) => (
            <div
              key={index}
              className="h-[58px] rounded-[var(--lk-radius-card)] bg-[var(--lk-fill)] motion-safe:animate-pulse"
            />
          ))}
        </div>
      )
    );
  }
  return (
    <>
      {failed}
      {items.length === 0 ? (
        <p className="lk-row m-0 px-4 py-5 text-center text-[13px] leading-5 text-[var(--lk-ink-3)]">
          {t("luchikey.lottery.noRecords")}
        </p>
      ) : (
        <ul
          className={cn(
            "m-0 flex list-none flex-col gap-1.5 p-0",
            records.isPlaceholderData && "opacity-60",
          )}
        >
          {items.map((draw) => (
            <RecordRow key={draw.id} draw={draw} onOpen={onOpen} />
          ))}
        </ul>
      )}
    </>
  );
}

function RecordRow({
  draw,
  onOpen,
}: {
  draw: LotteryDraw;
  onOpen: (draw: LotteryDraw) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { prize } = draw;
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(draw)}
        className="lk-row flex w-full items-center gap-3 py-2.5 pe-3 ps-3 text-start hover:bg-[var(--lk-fill)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)]"
      >
        <RoundBadge
          icon={PRIZE_ICON[prize.kind]}
          tone={PRIZE_TONE[prize.kind]}
          size={36}
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]">
            {prize.name}
          </span>
          <span className="truncate text-[12px] leading-4 text-[var(--lk-ink-3)]">
            <span className="lk-num">
              {formatDateTime(draw.createdAt, locale)}
            </span>
            {prize.poolName && ` · ${prize.poolName}`}
          </span>
        </span>
        <span className="lk-num shrink-0 text-[13.5px] font-extrabold leading-5 text-[var(--lk-ink-2)]">
          {prize.kind === "balance"
            ? `+${prizeValueText(t, prize, locale)}`
            : prizeValueText(t, prize, locale)}
        </span>
        <ChevronRight
          aria-hidden="true"
          className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-ink-3)]"
        />
      </button>
    </li>
  );
}

function Pager({
  page,
  pages,
  disabled = false,
  onChange,
}: {
  page: number;
  pages: number;
  disabled?: boolean;
  onChange: (page: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <nav
      aria-label={t("luchikey.lottery.pager")}
      className="flex items-center justify-center gap-3"
    >
      <IconCircleButton
        icon={ChevronLeft}
        aria-label={t("luchikey.lottery.previous")}
        disabled={disabled || page <= 1}
        onClick={() => onChange(page - 1)}
      />
      <span className="lk-num text-[12.5px] text-[var(--lk-ink-2)]">
        {t("luchikey.lottery.pageOf", { page, pages })}
      </span>
      <IconCircleButton
        icon={ChevronRight}
        aria-label={t("luchikey.lottery.next")}
        disabled={disabled || page >= pages}
        onClick={() => onChange(page + 1)}
      />
    </nav>
  );
}
