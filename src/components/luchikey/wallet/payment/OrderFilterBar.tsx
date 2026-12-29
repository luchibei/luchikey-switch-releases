import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, Search, X } from "lucide-react";
import {
  ChipGroup,
  FIELD_CLASS,
  IconCircleButton,
} from "@/components/luchikey/kit";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

/** 快捷胶囊筛选：全部、待支付、已完成 */
export const QUICK_ORDER_FILTERS = ["", "PENDING", "COMPLETED"] as const;

/** 更多状态下拉（与网页 UserOrdersView 一致） */
export const MORE_ORDER_FILTERS = [
  "PAID",
  "RECHARGING",
  "EXPIRED",
  "CANCELLED",
  "FAILED",
  "REFUND_REQUESTED",
  "REFUNDING",
  "REFUND_PENDING",
  "PARTIALLY_REFUNDED",
  "REFUNDED",
  "REFUND_FAILED",
] as const;

const ALL_ORDER_FILTERS = [
  ...QUICK_ORDER_FILTERS,
  ...MORE_ORDER_FILTERS,
] as const;

export type OrderFilter = (typeof ALL_ORDER_FILTERS)[number];

const FILTER_KEY = "luchikey-orders-filter";
const SELECT_CONTENT_CLASS = "rounded-2xl p-1 shadow-v7-lg";
const SELECT_ITEM_CLASS = "rounded-xl py-2";

export function readOrderFilter(): OrderFilter {
  try {
    const saved = localStorage.getItem(FILTER_KEY) ?? "";
    return (ALL_ORDER_FILTERS as readonly string[]).includes(saved)
      ? (saved as OrderFilter)
      : "";
  } catch {
    return "";
  }
}

export function saveOrderFilter(filter: OrderFilter): void {
  try {
    localStorage.setItem(FILTER_KEY, filter);
  } catch {
    // 记不住只是下次回到「全部」
  }
}

export function isMoreOrderFilter(filter: OrderFilter): boolean {
  return (MORE_ORDER_FILTERS as readonly string[]).includes(filter);
}

const ORDER_KEYWORD_PREFIX_RE =
  /^(?:(?:充值(?:订?单)?编?号|充值(?:訂?單)?編?號|订单编?号|訂單編?號|单号|單號|order(?:\s*(?:no\.?|number|id))?)\s*[:：]?\s*#?\s*|#\s*)/i;
const ORDER_KEYWORD_WRAPPER_RE =
  /^[`"'\u201c\u201d\u2018\u2019【】\[\]（）()]+|[`"'\u201c\u201d\u2018\u2019【】\[\]（）()]+$/g;
const ORDER_KEYWORD_TOKEN_RE =
  /^([A-Za-z0-9][A-Za-z0-9_-]{2,})[\s,，。；;'"”’】)\]]*$/;

export function cleanOrderSearchKeyword(raw: string): string {
  const text = String(raw ?? "")
    .replace(/[\u00a0\u200b-\u200d\ufeff\u3000]/g, " ")
    .trim();
  if (!text) return "";
  const stripped = text
    .replace(ORDER_KEYWORD_PREFIX_RE, "")
    .replace(ORDER_KEYWORD_WRAPPER_RE, "")
    .trim();
  const matched = ORDER_KEYWORD_TOKEN_RE.exec(stripped);
  return matched?.[1] ?? (stripped || text);
}

/** 我的订单顶部筛选行：三个快捷胶囊 + 「更多状态」下拉 + 按订单号搜索 + 右侧手动刷新按钮 */
export function OrderFilterBar({
  filter,
  onFilterChange,
  keyword = "",
  onKeywordChange,
  refreshing,
  onRefresh,
}: {
  filter: OrderFilter;
  onFilterChange: (next: OrderFilter) => void;
  keyword?: string;
  onKeywordChange?: (next: string) => void;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const moreActive = isMoreOrderFilter(filter);
  const searchInputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {/* 「全部」在筛选里是空串：胶囊上用 all 当值（React 的 key 不能是空串） */}
        <ChipGroup
          ariaLabel={t("luchikey.orders.filter")}
          size="md"
          value={moreActive ? null : filter || "all"}
          onChange={(next) =>
            onFilterChange(next === "all" ? "" : (next as OrderFilter))
          }
          options={QUICK_ORDER_FILTERS.map((value) => ({
            value: value || ("all" as const),
            label: t(`luchikey.orders.filters.${value || "all"}`),
          }))}
        />
        <Select
          value={moreActive ? filter : ""}
          onValueChange={(value) => onFilterChange(value as OrderFilter)}
        >
          <SelectTrigger
            aria-label={t("luchikey.orders.moreFilters")}
            className={cn(
              "h-8 w-auto min-w-[104px] rounded-full px-3.5 text-[12.5px] font-bold",
              moreActive
                ? "border-transparent bg-[var(--lk-navy)] text-[var(--lk-navy-fg)] hover:bg-[var(--lk-navy)]"
                : "border-[color:var(--lk-control-border)] bg-[var(--lk-page)] text-[var(--lk-ink-2)]",
            )}
          >
            <SelectValue placeholder={t("luchikey.orders.moreFilters")} />
          </SelectTrigger>
          <SelectContent className={SELECT_CONTENT_CLASS}>
            {MORE_ORDER_FILTERS.map((code) => (
              <SelectItem key={code} value={code} className={SELECT_ITEM_CLASS}>
                {t(`luchikey.coupons.orders.status.${code}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <IconCircleButton
          className="ms-auto"
          icon={RefreshCw}
          variant="soft"
          loading={refreshing}
          aria-label={t("luchikey.orders.refresh")}
          onClick={onRefresh}
        />
      </div>
      {onKeywordChange && (
        <div className="relative flex items-center">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute start-3 h-3.5 w-3.5 text-[var(--lk-ink-3)]"
          />
          <input
            ref={searchInputRef}
            type="search"
            value={keyword}
            onPaste={(event) => {
              const pasted = event.clipboardData?.getData("text") ?? "";
              const cleaned = cleanOrderSearchKeyword(pasted);
              if (cleaned && cleaned !== pasted) {
                event.preventDefault();
                onKeywordChange(cleaned);
              }
            }}
            onChange={(event) => onKeywordChange(event.target.value)}
            placeholder={t(
              "luchikey.walletMoney.ordersExtra.searchPlaceholder",
            )}
            aria-label={t("luchikey.walletMoney.ordersExtra.searchLabel")}
            className={cn(FIELD_CLASS, "h-8 w-full pe-8 ps-8 text-[12.5px]")}
          />
          {keyword && (
            <button
              type="button"
              aria-label={t("luchikey.walletMoney.ordersExtra.clearSearch")}
              onClick={() => {
                onKeywordChange("");
                searchInputRef.current?.focus();
              }}
              className="absolute end-2 inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill-hover)] hover:text-[var(--lk-ink-1)]"
            >
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
