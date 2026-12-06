import { useTranslation } from "react-i18next";
import type { CouponQuote } from "@/lib/api/relayCoupons";
import { formatUsd } from "@/lib/luchikey/format";
import {
  formatPayAmount,
  formatRate,
  type TopUpQuote,
} from "@/lib/luchikey/payment";
import { cn } from "@/lib/utils";

interface QuoteRow {
  id: string;
  label: string;
  value: string;
  strong?: boolean;
}

/** 实付（含手续费）、优惠、到账：几个渠道费率不同时手续费是一个范围（本机按充值档位算） */
export function QuotePanel({
  quote,
  locale,
  multiplier,
}: {
  quote: TopUpQuote;
  locale: string;
  multiplier?: number;
}) {
  const { t } = useTranslation();
  const money = (value: number) =>
    formatPayAmount(value, quote.currency, locale);
  const range = (low: number, high: number) =>
    low === high ? money(low) : `${money(low)} – ${money(high)}`;
  const hasFeeRange = quote.feeRate.min !== quote.feeRate.max;
  const rows: QuoteRow[] = [
    ...(quote.discount > 0
      ? [
          {
            id: "discount",
            label: t("luchikey.pay.discount", { percent: quote.percent }),
            value: `−${money(quote.discount)}`,
          },
        ]
      : []),
    ...(quote.feeRate.max > 0
      ? [
          {
            id: "fee",
            label: hasFeeRange
              ? t("luchikey.pay.feeWithRange", {
                  min: formatRate(quote.feeRate.min),
                  max: formatRate(quote.feeRate.max),
                })
              : t("luchikey.pay.feeWithRate", {
                  rate: formatRate(quote.feeRate.max),
                }),
            value: range(quote.fee.min, quote.fee.max),
          },
        ]
      : []),
    {
      id: "total",
      label: hasFeeRange
        ? t("luchikey.pay.estimatedTotal")
        : t("luchikey.pay.total"),
      value: range(quote.total.min, quote.total.max),
      strong: true,
    },
    ...(quote.mode === "bonus" && quote.bonus > 0
      ? [
          {
            id: "bonus",
            label: t("luchikey.pay.bonus", { percent: quote.percent }),
            value: `+${formatUsd(quote.bonus, locale)}`,
          },
        ]
      : []),
    {
      id: "credited",
      label: t("luchikey.pay.credited"),
      value: formatUsd(quote.credited, locale),
      strong: true,
    },
  ];
  const showRate = multiplier !== undefined && multiplier > 0;
  return (
    <div className="flex flex-col gap-1.5">
      <QuoteRows rows={rows} />
      {showRate && (
        <p className="lk-num m-0 px-1 text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {t("luchikey.pay.rateLine", {
            currency: quote.currency,
            usd: String(Math.round(multiplier * 10_000) / 10_000),
          })}
        </p>
      )}
      {hasFeeRange && (
        <p className="m-0 px-1 text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {t("luchikey.pay.feeRangeHint")}
        </p>
      )}
    </div>
  );
}

/** 用券时的明细：全部按网关的试算（减免、手续费、实付、阶梯赠送、券加赠、到账） */
export function CouponQuotePanel({
  quote,
  locale,
}: {
  quote: CouponQuote;
  locale: string;
}) {
  const { t } = useTranslation();
  const money = (value: number) =>
    formatPayAmount(value, quote.currency, locale);
  const fee = Math.max(0, quote.payAmount - quote.payBase);
  const tierBonus = Math.max(0, quote.bonusAmount - quote.couponBonus);
  const optional = (show: boolean, row: QuoteRow): QuoteRow[] =>
    show ? [row] : [];
  const rows: QuoteRow[] = [
    {
      id: "original",
      label: t("luchikey.coupons.quote.original"),
      value: money(quote.originalAmount),
    },
    ...optional(quote.discountAmount > 0, {
      id: "discount",
      label: t("luchikey.coupons.quote.discount"),
      value: `−${money(quote.discountAmount)}`,
    }),
    ...optional(fee > 0, {
      id: "fee",
      label: t("luchikey.coupons.quote.fee"),
      value: money(fee),
    }),
    {
      id: "total",
      label: t("luchikey.coupons.quote.total"),
      value: money(quote.payAmount),
      strong: true,
    },
    ...optional(tierBonus > 0, {
      id: "tierBonus",
      label: t("luchikey.coupons.quote.tierBonus"),
      value: `+${formatUsd(tierBonus, locale)}`,
    }),
    ...optional(quote.couponBonus > 0, {
      id: "couponBonus",
      label: t("luchikey.coupons.quote.couponBonus"),
      value: `+${formatUsd(quote.couponBonus, locale)}`,
    }),
    {
      id: "credited",
      label: t("luchikey.coupons.quote.credited"),
      value: formatUsd(quote.credited, locale),
      strong: true,
    },
  ];
  return <QuoteRows rows={rows} testId="lk-coupon-quote" />;
}

function QuoteRows({ rows, testId }: { rows: QuoteRow[]; testId?: string }) {
  return (
    <dl
      data-testid={testId}
      className="lk-panel m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 px-4 py-3"
    >
      {rows.map((row) => (
        <div key={row.id} className="contents">
          <dt className="text-[12.5px] leading-5 text-[var(--lk-ink-3)]">
            {row.label}
          </dt>
          <dd
            className={cn(
              "lk-num m-0 text-end text-[13px] leading-5",
              row.strong
                ? "font-extrabold text-[var(--lk-ink-1)]"
                : "text-[var(--lk-ink-2)]",
            )}
          >
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
