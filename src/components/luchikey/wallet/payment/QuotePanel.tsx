import { useTranslation } from "react-i18next";
import type { CouponQuote } from "@/lib/api/relayCoupons";
import { formatUsd } from "@/lib/luchikey/format";
import {
  formatPayAmount,
  formatRate,
  type TopUpQuote,
} from "@/lib/luchikey/payment";
import { cn } from "@/lib/utils";

const AMOUNT_EPSILON = 1e-9;

function positiveDelta(a: number, b: number): number {
  const diff = a - b;
  return diff > AMOUNT_EPSILON ? diff : 0;
}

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
    ...(quote.discount > AMOUNT_EPSILON
      ? [
          {
            id: "discount",
            label: t("luchikey.pay.discount", { percent: quote.percent }),
            value: `−${money(quote.discount)}`,
          },
        ]
      : []),
    ...(quote.feeWaived
      ? [
          {
            id: "feeWaived",
            label: t("luchikey.pay.feeWaived", {
              defaultValue: "手续费（已达标免除）",
            }),
            value: money(0),
          },
        ]
      : quote.feeRate.max > AMOUNT_EPSILON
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
    ...(quote.mode === "bonus" && quote.bonus > AMOUNT_EPSILON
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
      {!quote.feeWaived &&
        quote.feeWaiverMin !== undefined &&
        quote.feeWaiverMin > 0 &&
        quote.feeRate.max > AMOUNT_EPSILON && (
          <p className="lk-num m-0 px-1 text-[12px] leading-4 text-[var(--lk-ink-3)]">
            {t("luchikey.pay.feeWaiverHint", {
              min: formatPayAmount(quote.feeWaiverMin, quote.currency, locale),
              defaultValue: `单笔满 ${formatPayAmount(quote.feeWaiverMin, quote.currency, locale)} 免手续费`,
            })}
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
  const fee = positiveDelta(quote.payAmount, quote.payBase);
  const tierBonus = positiveDelta(quote.bonusAmount, quote.couponBonus);
  const optional = (show: boolean, row: QuoteRow): QuoteRow[] =>
    show ? [row] : [];
  const rows: QuoteRow[] = [
    {
      id: "original",
      label: t("luchikey.coupons.quote.original"),
      value: money(quote.originalAmount),
    },
    ...optional(quote.discountAmount > AMOUNT_EPSILON, {
      id: "discount",
      label: t("luchikey.coupons.quote.discount"),
      value: `−${money(quote.discountAmount)}`,
    }),
    ...optional(fee > AMOUNT_EPSILON, {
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
    ...optional(tierBonus > AMOUNT_EPSILON, {
      id: "tierBonus",
      label: t("luchikey.coupons.quote.tierBonus"),
      value: `+${formatUsd(tierBonus, locale)}`,
    }),
    ...optional(quote.couponBonus > AMOUNT_EPSILON, {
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
