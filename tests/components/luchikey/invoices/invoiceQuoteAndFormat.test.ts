import { beforeAll, describe, expect, it } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { INVOICES_MESSAGES } from "@/i18n/luchikeyInvoices";
import { PARITY_MESSAGES } from "@/i18n/luchikeyParity";
import {
  InvoiceConfigSchema,
  InvoiceLinkedExternalOrderSchema,
  calcInvoiceQuote,
  type InvoiceConfig,
} from "@/lib/api/relayInvoices";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  formatFeeRefundNote,
  invoiceBlockedReasonText,
  isInvoiceBusinessRefusal,
  isValidTaxNo,
  normalizeInvoiceTitle,
  normalizeTaxNo,
  parsePastedInvoiceHeader,
} from "@/components/luchikey/invoices/invoiceFormat";
import { resolveInvoiceIdempotencyAttempt } from "@/components/luchikey/invoices/InvoiceApplyDialog";

const t = i18n.t.bind(i18n);

const DEFAULT_CONFIG: Pick<InvoiceConfig, "taxOptions"> = {
  taxOptions: [
    { label: "普票", feeRate: 0 },
    { label: "专票", feeRate: 5 },
  ],
};

function leafKeys(node: unknown, prefix = ""): string[] {
  if (!node || typeof node !== "object") return [prefix];
  return Object.entries(node as Record<string, unknown>)
    .flatMap(([k, v]) => leafKeys(v, prefix ? `${prefix}.${k}` : k))
    .sort();
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle(
    "zh",
    "translation",
    { luchikey: { ...INVOICES_MESSAGES.zh, ...PARITY_MESSAGES.zh } },
    true,
    true,
  );
});

describe("calcInvoiceQuote", () => {
  it("computes all 4 source × type combos accurately in integer cents", () => {
    const gwNormal = calcInvoiceQuote(
      "gateway",
      "normal",
      100,
      false,
      DEFAULT_CONFIG,
    );
    expect(gwNormal).toMatchObject({
      orderAmount: 100,
      amount: 100,
      fee: 0,
      feeRate: 0,
      includeFee: false,
      feePaymentMode: "free",
    });

    // gateway ignores includeFee=true
    const gwSpecial = calcInvoiceQuote(
      "gateway",
      "special",
      100,
      true,
      DEFAULT_CONFIG,
    );
    expect(gwSpecial).toMatchObject({
      orderAmount: 100,
      amount: 100,
      fee: 5,
      feeRate: 5,
      includeFee: false,
      feePaymentMode: "balance",
    });

    const shopNormalExcl = calcInvoiceQuote(
      "shop",
      "normal",
      100,
      false,
      DEFAULT_CONFIG,
    );
    expect(shopNormalExcl).toMatchObject({
      orderAmount: 100,
      amount: 100,
      fee: 7,
      feeRate: 7,
      includeFee: false,
      feePaymentMode: "direct",
    });

    const shopSpecialExcl = calcInvoiceQuote(
      "shop",
      "special",
      100,
      false,
      DEFAULT_CONFIG,
    );
    expect(shopSpecialExcl).toMatchObject({
      orderAmount: 100,
      amount: 100,
      fee: 10,
      feeRate: 10,
      includeFee: false,
      feePaymentMode: "direct",
    });
  });

  it("matches Go integer-cent gross-up rounding for shop include_fee=true", () => {
    // 10000 / 0.93 = 10752.688... -> 10753 cents = 107.53, fee = 7.53
    const shopNormalIncl = calcInvoiceQuote(
      "shop",
      "normal",
      100,
      true,
      DEFAULT_CONFIG,
    );
    expect(shopNormalIncl.orderAmount).toBe(100);
    expect(shopNormalIncl.amount).toBe(107.53);
    expect(shopNormalIncl.fee).toBe(7.53);
    expect(shopNormalIncl.includeFee).toBe(true);
    expect(
      Math.round((shopNormalIncl.orderAmount + shopNormalIncl.fee) * 100),
    ).toBe(Math.round(shopNormalIncl.amount * 100));

    // 10000 / 0.90 = 11111.111... -> 11111 cents = 111.11, fee = 11.11
    const shopSpecialIncl = calcInvoiceQuote(
      "shop",
      "special",
      100,
      true,
      DEFAULT_CONFIG,
    );
    expect(shopSpecialIncl.amount).toBe(111.11);
    expect(shopSpecialIncl.fee).toBe(11.11);
    expect(
      Math.round((shopSpecialIncl.orderAmount + shopSpecialIncl.fee) * 100),
    ).toBe(Math.round(shopSpecialIncl.amount * 100));

    // Property check across tricky penny values: DB invariant amount === orderAmount + fee
    for (const amount of [19.99, 20, 33.33, 49.95, 123.45, 999.99]) {
      for (const type of ["normal", "special"] as const) {
        const q = calcInvoiceQuote("shop", type, amount, true, DEFAULT_CONFIG);
        const rate = type === "special" ? 10 : 7;
        const orderCents = Math.round(amount * 100);
        const expectedAmountCents = Math.round(orderCents / (1 - rate / 100));
        expect(Math.round(q.amount * 100)).toBe(expectedAmountCents);
        expect(Math.round(q.fee * 100)).toBe(expectedAmountCents - orderCents);
        expect(Math.round((q.orderAmount + q.fee) * 100)).toBe(
          Math.round(q.amount * 100),
        );
      }
    }
  });
});

describe("tax_no normalization and validation", () => {
  it("normalizes whitespace, lowercase, full-width chars, labels, and multi-line billing cards", () => {
    expect(normalizeTaxNo(" 9243 1023 mak6m2x39b ")).toBe("92431023MAK6M2X39B");
    expect(normalizeTaxNo("９２４３１０２３ＭＡＫ６Ｍ２Ｘ３９Ｂ")).toBe(
      "92431023MAK6M2X39B",
    );
    expect(normalizeTaxNo("纳税人识别号：91440300MA5FX1234X")).toBe(
      "91440300MA5FX1234X",
    );
    expect(normalizeTaxNo("统一社会信用代码：【9144 0300 MA5F X123 4X】")).toBe(
      "91440300MA5FX1234X",
    );
    expect(normalizeTaxNo("Tax ID: #91440300MA5FX1234X")).toBe(
      "91440300MA5FX1234X",
    );
    expect(normalizeInvoiceTitle("发票抬头：深圳市路驰科技有限公司")).toBe(
      "深圳市路驰科技有限公司",
    );
    expect(
      parsePastedInvoiceHeader("Tinder Labs Inc.\n91440300MA5FX1234X"),
    ).toEqual({
      title: "Tinder Labs Inc.",
      taxNo: "91440300MA5FX1234X",
    });
    expect(
      parsePastedInvoiceHeader(
        [
          "名称：深圳市路驰科技有限公司",
          "纳税人识别号：9144 0300 MA5F X123 4X",
          "开户行：招商银行深圳科技园支行",
          "账号：7559 1234 5678 9010 1",
        ].join("\n"),
      ),
    ).toEqual({
      title: "深圳市路驰科技有限公司",
      taxNo: "91440300MA5FX1234X",
    });
  });

  it("enforces ^[0-9A-Z]{15,20}$ boundary lengths and charset", () => {
    expect(isValidTaxNo("92431023MAK6M2X39B")).toBe(true); // 18 chars
    expect(isValidTaxNo("123456789012345")).toBe(true); // 15 chars
    expect(isValidTaxNo("12345678901234567890")).toBe(true); // 20 chars
    expect(isValidTaxNo("12345678901234")).toBe(false); // 14 chars
    expect(isValidTaxNo("123456789012345678901")).toBe(false); // 21 chars
    expect(isValidTaxNo("92431023-MAK6M2X39B")).toBe(false); // hyphen rejected
    expect(isValidTaxNo("")).toBe(false);
  });
});

describe("invoice idempotency & error metadata interpolation", () => {
  it("reuses key for identical payload and rotates on change or business refusal", () => {
    let seq = 0;
    const makeKey = () => `uuid-${++seq}`;
    const first = resolveInvoiceIdempotencyAttempt(null, '{"a":1}', makeKey);
    expect(first.key).toBe("uuid-1");
    expect(
      resolveInvoiceIdempotencyAttempt(first, '{"a":1}', makeKey).key,
    ).toBe("uuid-1");
    expect(
      resolveInvoiceIdempotencyAttempt(first, '{"a":2}', makeKey).key,
    ).toBe("uuid-2");
    expect(
      isInvoiceBusinessRefusal({
        kind: "conflict",
        reason: "INVOICE_QUOTE_CHANGED",
        message: "changed",
      }),
    ).toBe(true);
    expect(
      isInvoiceBusinessRefusal({
        kind: "server",
        reason: "SHOP_BRIDGE_UNAVAILABLE",
        message: "down",
      }),
    ).toBe(true);
    expect(
      isInvoiceBusinessRefusal({ kind: "timeout", message: "timed out" }),
    ).toBe(false);
  });

  it("interpolates RelayError.metadata for invoice & payment reason codes", () => {
    expect(
      relayErrorMessage(t, {
        kind: "conflict",
        reason: "INVOICE_QUOTE_CHANGED",
        metadata: { amount: "107.53", fee: "7.53" },
        message: "quote changed",
      }),
    ).toContain("107.53");
    expect(
      relayErrorMessage(t, {
        kind: "conflict",
        reason: "INVOICE_ORDER_UNAVAILABLE",
        metadata: { order: "DJ2026122001" },
        message: "order unavailable",
      }),
    ).toContain("DJ2026122001");
    expect(
      relayErrorMessage(t, {
        kind: "invalidRequest",
        reason: "INVOICE_BALANCE_NOT_ENOUGH",
        metadata: { fee: "15.00" },
        message: "balance not enough",
      }),
    ).toContain("15.00");
    expect(
      relayErrorMessage(t, {
        kind: "invalidRequest",
        reason: "INVOICE_TEXT_TOO_LONG",
        metadata: { field: "title" },
        message: "too long",
      }),
    ).toContain("发票抬头");
    expect(
      relayErrorMessage(t, {
        kind: "invalidRequest",
        reason: "INVOICE_TEXT_TOO_LONG",
        metadata: { field: "item_name" },
        message: "too long",
      }),
    ).toContain("开票类目");
    expect(
      relayErrorMessage(t, {
        kind: "conflict",
        reason: "INVOICE_INVALID_STATUS",
        metadata: { status: "awaiting_fee_payment" },
        message: "invalid status",
      }),
    ).toContain("待支付手续费");
    expect(
      relayErrorMessage(t, {
        kind: "conflict",
        reason: "INVOICE_ORDER_UNAVAILABLE",
        metadata: { order: "ORD-1", reason: "before_start" },
        message: "order unavailable",
      }),
    ).not.toContain("before_start");
    expect(
      relayErrorMessage(t, {
        kind: "invalidRequest",
        reason: "INVALID_AMOUNT",
        metadata: { min: "20", max: "500", currency: "CNY" },
        message: "invalid amount",
      }),
    ).toBe("金额需在 ¥20 至 ¥500 之间");
    expect(
      relayErrorMessage(t, {
        kind: "conflict",
        reason: "ORDER_INVOICED",
        metadata: { invoice_no: "INV20261220ABCD" },
        message: "invoiced",
      }),
    ).toContain("INV20261220ABCD");
  });

  it("sanitizes internal lock_release_pending markers and localizes English fee refund notes", () => {
    expect(
      formatFeeRefundNote(t, "[lock_release_pending:invoice_cancelled]"),
    ).toBe("");
    expect(
      formatFeeRefundNote(
        t,
        "[lock_release_pending:invoice_cancelled] auto refund failed: timeout",
      ),
    ).toBe("自动退款失败，已转人工处理");
    expect(formatFeeRefundNote(t, "balance fee refunded")).toBe(
      "手续费已退回账户余额",
    );
  });

  it("maps live payment, refund, coupon, ticket, shop, and checkin reason codes", () => {
    const codes = [
      "PAYMENT_METHOD_CURRENCY_CONFLICT",
      "PAYMENT_SUBTYPE_REQUIRED",
      "PAYMENT_PROVIDER_UNAVAILABLE",
      "PAYMENT_TYPE_NOT_SUPPORTED",
      "PAYMENT_ORDER_NOT_FOUND",
      "REFUND_DISABLED",
      "REFUND_AMOUNT_EXCEEDED",
      "COUPON_REQUEST_CHANGED",
      "BINANCE_COUPON_UNSUPPORTED",
      "OKX_COUPON_UNSUPPORTED",
      "SHOP_BRIDGE_NOT_CONFIGURED",
      "SUPPORT_TICKET_STATUS_INVALID",
      "CHECKIN_ALREADY_COMPLETED",
      "CHECKIN_UNAVAILABLE",
      "CHECKIN_INACTIVITY_RESET",
    ];
    for (const reason of codes) {
      const msg = relayErrorMessage(t, {
        kind: "invalidRequest",
        reason,
        message: "raw",
      });
      expect(msg, reason).not.toBe("填写的内容有误，请检查后重试");
      expect(msg, reason).not.toMatch(/^luchikey\./);
    }
  });

  it("parses order_title on linked shop external orders", () => {
    const parsed = InvoiceLinkedExternalOrderSchema.parse({
      order_no: "SHOP-99",
      amount: 120,
      currency: "CNY",
      order_title: "GPT Plus 月卡",
    });
    expect(parsed.orderNo).toBe("SHOP-99");
    expect(parsed.summary).toBe("GPT Plus 月卡");
  });

  it("parses shop_end_at on InvoiceConfigSchema and maps paid_at_after_cutoff plus missing blocked codes", () => {
    const parsed = InvoiceConfigSchema.parse({
      start_at: "2026-12-19T22:27:00+08:00",
      shop_start_at: "2026-12-20T00:00:00+08:00",
      shop_end_at: "2027-01-01T00:00:00+08:00",
      entities: ["测试主体"],
      types: ["normal"],
      tax_options: [{ label: "普票", fee_rate: 0 }],
      min_amount: 20,
      items: ["技术服务费"],
      cycle_text: "2–3 个工作日",
      notice: "",
    });
    expect(parsed.shopEndAt).toBe("2027-01-01T00:00:00+08:00");

    const withoutEnd = InvoiceConfigSchema.parse({
      start_at: "2026-12-19T22:27:00+08:00",
      shop_start_at: "2026-12-20T00:00:00+08:00",
      entities: ["测试主体"],
      types: ["normal"],
      tax_options: [],
      min_amount: 20,
      items: [],
      cycle_text: "",
      notice: "",
    });
    expect(withoutEnd.shopEndAt).toBeUndefined();

    expect(invoiceBlockedReasonText(t, "paid_at_after_cutoff")).toContain(
      "截止日期",
    );
    expect(invoiceBlockedReasonText(t, "order_ownership")).toContain(
      "当前账号",
    );
    expect(invoiceBlockedReasonText(t, "shop_user_disabled")).toContain("停用");
    expect(invoiceBlockedReasonText(t, "invalid_order_no")).toContain("订单号");
    expect(invoiceBlockedReasonText(t, "invalid_amount")).toContain("金额");
  });

  it("keeps zh, zh-TW, and en key sets identical in new i18n bundles", () => {
    expect(leafKeys(INVOICES_MESSAGES["zh-TW"])).toEqual(
      leafKeys(INVOICES_MESSAGES.zh),
    );
    expect(leafKeys(INVOICES_MESSAGES.en)).toEqual(
      leafKeys(INVOICES_MESSAGES.zh),
    );
    expect(leafKeys(PARITY_MESSAGES["zh-TW"])).toEqual(
      leafKeys(PARITY_MESSAGES.zh),
    );
    expect(leafKeys(PARITY_MESSAGES.en)).toEqual(leafKeys(PARITY_MESSAGES.zh));
  });
});
