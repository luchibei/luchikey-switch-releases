import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { History, Search, X } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FIELD_CLASS,
  FormErrorAlert,
  isImeComposing,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  COUPON_USAGE_STATUSES,
  type CouponUsage,
  type CouponUsageStatus,
} from "@/lib/api/relayCoupons";
import { cn } from "@/lib/utils";
import { ContactSupportLink } from "../../support/contact/ContactSupportLink";
import { OrderDetailDialog } from "../payment/OrderDetailDialog";
import { couponErrorText } from "./couponText";
import { useCouponUsage } from "./couponQueries";
import { CouponUsageRow } from "./CouponUsageRow";
import { isInvalidFilterError, parseUsageSearch } from "./couponUsageText";
import { useCouponOrderActions } from "./useCouponOrderActions";
import { useReturnFocusToOpener } from "./useReturnFocus";

/** 停下来多久再搜（毫秒） */
const SEARCH_DEBOUNCE_MS = 300;
const ALL_STATUS_VALUE = "__all__";
const SELECT_CONTENT_CLASS = "rounded-2xl p-1 shadow-v7-lg";
const SELECT_ITEM_CLASS = "rounded-xl py-2";

/**
 * 优惠券使用记录（核销流水）：每次用券下单记一笔——占用、取消退回、付款核销；按状态筛选、
 * 按券 ID 或订单 ID 搜索；点订单号打开那一笔订单（详情叠在这个对话框上面，关掉就回到列表）。
 */
export function CouponUsageDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-[600px]"
        data-testid="lk-coupon-usage-dialog"
      >
        <DialogHeading
          icon={History}
          tone="amber"
          title={t("luchikey.coupons.usage.title")}
          description={t("luchikey.coupons.usage.subtitle")}
        />
        {open && <UsageBody onClose={() => onOpenChange(false)} />}
        <DialogActions>
          <PillButton variant="muted" onClick={() => onOpenChange(false)}>
            {t("common.close")}
          </PillButton>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

/** 停下来 300ms 才把合法的搜索词交出去；不合法的不交（列表保持上次的结果） */
function useAppliedSearch(input: string) {
  const parsed = parseUsageSearch(input);
  const [applied, setApplied] = useState("");
  const next = parsed.ok ? parsed.value : null;
  useEffect(() => {
    if (next === null) return;
    const timer = window.setTimeout(() => setApplied(next), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [next]);
  return { applied, invalid: !parsed.ok, setApplied };
}

function UsageBody({ onClose }: { onClose: () => void }) {
  const [status, setStatus] = useState<CouponUsageStatus | null>(null);
  const [input, setInput] = useState("");
  const search = useAppliedSearch(input);
  const [orderId, setOrderId] = useState<number | null>(null);
  // 记录行的「订单 #」：订单对话框关掉后焦点回到那一行的按钮（不落到对话框外框上）
  const orderOpener = useReturnFocusToOpener();
  const usage = useCouponUsage({
    status,
    search: search.applied,
    enabled: true,
  });
  const items = useMemo(() => uniqueByOrder(usage.data?.pages), [usage.data]);
  const total = usage.data?.pages[0]?.total ?? 0;
  const filtered = status !== null || search.applied !== "";
  const resetFilters = () => {
    setStatus(null);
    setInput("");
    search.setApplied("");
  };
  // 网关说筛选不对（400 COUPON_INVALID）：复位成全部
  const invalidFilter = usage.isError && isInvalidFilterError(usage.error);
  useEffect(() => {
    if (invalidFilter) {
      setStatus(null);
      setInput("");
      search.setApplied("");
    }
    // setApplied 是 setState，稳定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invalidFilter]);
  const orderActions = useCouponOrderActions(() => {
    setOrderId(null);
    onClose();
  });

  return (
    <div className="flex max-h-[min(60vh,520px)] flex-col gap-3 overflow-y-auto px-7 py-2">
      <UsageToolbar
        input={input}
        onInputChange={setInput}
        invalidSearch={search.invalid}
        status={status}
        onStatusChange={setStatus}
        total={usage.data ? total : null}
      />
      <UsageList
        usage={usage}
        items={items}
        filtered={filtered}
        onClearFilters={resetFilters}
        onOpenOrder={(id) => {
          orderOpener.remember();
          setOrderId(id);
        }}
      />
      <OrderDetailDialog
        orderId={orderId}
        onCloseAutoFocus={orderOpener.onCloseAutoFocus}
        onOpenChange={(next) => {
          if (!next) setOrderId(null);
        }}
        onResume={orderActions.onResume}
        onOpenOrders={orderActions.onOpenOrders}
      />
    </div>
  );
}

interface ToolbarProps {
  input: string;
  onInputChange: (value: string) => void;
  invalidSearch: boolean;
  status: CouponUsageStatus | null;
  onStatusChange: (status: CouponUsageStatus | null) => void;
  /** 共几条（还没取到时 null） */
  total: number | null;
}

/** 搜索框、状态下拉、共几条 */
function UsageToolbar(props: ToolbarProps) {
  const { t } = useTranslation();
  const statusId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <UsageSearchBox
          value={props.input}
          onChange={props.onInputChange}
          invalid={props.invalidSearch}
        />
        <label htmlFor={statusId} className="sr-only">
          {t("luchikey.coupons.usage.statusLabel")}
        </label>
        <Select
          value={props.status ?? ALL_STATUS_VALUE}
          onValueChange={(next) =>
            props.onStatusChange(
              next === ALL_STATUS_VALUE ? null : (next as CouponUsageStatus),
            )
          }
        >
          <SelectTrigger
            id={statusId}
            className={cn(FIELD_CLASS, "h-9 w-auto min-w-[116px] gap-2")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={SELECT_CONTENT_CLASS}>
            <SelectItem value={ALL_STATUS_VALUE} className={SELECT_ITEM_CLASS}>
              {t("luchikey.coupons.usage.status.all")}
            </SelectItem>
            {COUPON_USAGE_STATUSES.map((value) => (
              <SelectItem
                key={value}
                value={value}
                className={SELECT_ITEM_CLASS}
              >
                {t(`luchikey.coupons.usage.status.${value}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p
          aria-live="polite"
          className="lk-num m-0 ms-auto text-[12px] leading-4 text-[var(--lk-ink-3)]"
        >
          {props.total !== null
            ? t("luchikey.coupons.usage.total", { count: props.total })
            : null}
        </p>
      </div>
      {props.invalidSearch && (
        <p
          role="status"
          className="m-0 text-[12px] leading-4 text-[var(--lk-status-warn-fg)]"
        >
          {t("luchikey.coupons.usage.badSearch")}
        </p>
      )}
    </div>
  );
}

function UsageSearchBox({
  value,
  onChange,
  invalid,
}: {
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div role="search" className="relative min-w-[180px] flex-[1_1_200px]">
      <label htmlFor={id} className="sr-only">
        {t("luchikey.coupons.usage.searchLabel")}
      </label>
      <Search
        aria-hidden="true"
        className="lk-icon pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--lk-ink-3)]"
      />
      <input
        id={id}
        type="search"
        inputMode="numeric"
        value={value}
        aria-invalid={invalid || undefined}
        placeholder={t("luchikey.coupons.usage.searchPlaceholder")}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // Esc 先清空搜索；空了再交给对话框（关掉）
          if (isImeComposing(event)) return;
          if (event.key === "Escape" && value) {
            event.stopPropagation();
            onChange("");
          }
        }}
        className={cn(
          FIELD_CLASS,
          "h-9 w-full border pe-9 ps-9 outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)] [&::-webkit-search-cancel-button]:hidden",
        )}
      />
      {value && (
        <button
          type="button"
          aria-label={t("luchikey.coupons.usage.clearSearch")}
          onClick={() => onChange("")}
          className="absolute end-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill-hover)] hover:text-[var(--lk-ink-1)]"
        >
          <X aria-hidden="true" className="lk-icon h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

type UsageQuery = ReturnType<typeof useCouponUsage>;

/** 加载中 / 失败 / 空 / 列表（换筛选时先留着上一份、变淡）/ 加载更多 */
function UsageList({
  usage,
  items,
  filtered,
  onClearFilters,
  onOpenOrder,
}: {
  usage: UsageQuery;
  items: readonly CouponUsage[];
  filtered: boolean;
  onClearFilters: () => void;
  onOpenOrder: (orderId: number) => void;
}) {
  const { t } = useTranslation();
  if (usage.isError && items.length === 0) {
    return (
      <UsageLoadError
        error={usage.error}
        retrying={usage.isFetching}
        onRetry={() => void usage.refetch()}
      />
    );
  }
  // 还没取到数据就算加载中（包括登录状态还没确认、查询还没开始的那一下），不先闪「没有记录」
  if (usage.isPending) {
    return (
      <div aria-hidden="true" className="flex flex-col gap-2">
        {[0, 1, 2].map((index) => (
          <div
            key={index}
            className="h-[64px] rounded-[18px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
          />
        ))}
      </div>
    );
  }
  if (items.length === 0) {
    return <UsageEmpty filtered={filtered} onClearFilters={onClearFilters} />;
  }
  return (
    <>
      <ul
        aria-busy={usage.isPlaceholderData || undefined}
        className={cn(
          "m-0 flex list-none flex-col gap-2 p-0 motion-safe:transition-opacity",
          usage.isPlaceholderData && "opacity-60",
        )}
      >
        {items.map((item) => (
          <CouponUsageRow
            key={item.orderId}
            usage={item}
            onOpenOrder={onOpenOrder}
          />
        ))}
      </ul>
      {usage.isError && (
        <UsageLoadError
          error={usage.error}
          retrying={usage.isFetchingNextPage || usage.isFetching}
          onRetry={() =>
            void (usage.isFetchNextPageError
              ? usage.fetchNextPage()
              : usage.refetch())
          }
        />
      )}
      {usage.hasNextPage && !usage.isError && (
        <PillButton
          variant="link"
          className="self-center"
          loading={usage.isFetchingNextPage}
          onClick={() => void usage.fetchNextPage()}
        >
          {t("luchikey.coupons.usage.more")}
        </PillButton>
      )}
    </>
  );
}

function UsageEmpty({
  filtered,
  onClearFilters,
}: {
  filtered: boolean;
  onClearFilters: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-1.5 py-6 text-center">
      <p className="m-0 text-[13.5px] font-bold text-[var(--lk-ink-2)]">
        {t(
          filtered
            ? "luchikey.coupons.usage.noMatch"
            : "luchikey.coupons.usage.empty",
        )}
      </p>
      {filtered ? (
        <PillButton size="sm" variant="link" onClick={onClearFilters}>
          {t("luchikey.coupons.usage.clearFilters")}
        </PillButton>
      ) : (
        <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
          {t("luchikey.coupons.usage.emptyHint")}
        </p>
      )}
    </div>
  );
}

function UsageLoadError({
  error,
  retrying,
  onRetry,
}: {
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const text = t("luchikey.coupons.usage.loadFailed", {
    error: couponErrorText(t, error),
  });
  return (
    <div className="flex flex-col gap-1.5">
      <FormErrorAlert>{text}</FormErrorAlert>
      <div className="flex flex-wrap items-center gap-3">
        <PillButton
          size="sm"
          variant="outline"
          loading={retrying}
          onClick={onRetry}
        >
          {t("common.retry")}
        </PillButton>
        <ContactSupportLink
          topic={t("luchikey.coupons.usage.title")}
          detail={text}
        />
      </div>
    </div>
  );
}

/** 翻页时列表会动（新下了单）：按订单 id 去重，保持先来的顺序 */
function uniqueByOrder(
  pages: ReadonlyArray<{ items: CouponUsage[] }> | undefined,
): CouponUsage[] {
  const seen = new Set<number>();
  return (pages ?? [])
    .flatMap((page) => page.items)
    .filter((item) => {
      if (seen.has(item.orderId)) return false;
      seen.add(item.orderId);
      return true;
    });
}
