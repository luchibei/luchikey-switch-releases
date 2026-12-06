import { beforeAll, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { BonusNoticeCard } from "@/components/luchikey/wallet/payment/BonusNoticeCard";
import {
  CouponQuotePanel,
  QuotePanel,
} from "@/components/luchikey/wallet/payment/QuotePanel";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("BonusNoticeCard", () => {
  it("applies shrink-0 on outer container so flex parents do not clip notice text", () => {
    render(<BonusNoticeCard notice="本周充值满 100 送 5%" />);
    const note = screen.getByRole("note");
    expect(note.className).toContain("shrink-0");
  });
});

describe("QuotePanel & CouponQuotePanel", () => {
  it("suppresses floating-point noise below AMOUNT_EPSILON so ¥0.00 / +$0.00 are never shown", () => {
    render(
      <>
        <QuotePanel
          locale="zh-CN"
          quote={{
            currency: "CNY",
            payBase: 100,
            base: 100,
            mode: "bonus",
            percent: 5,
            discount: 1e-13,
            bonus: 1e-13,
            feeRate: { min: 0, max: 1e-13 },
            fee: { min: 0, max: 1e-13 },
            total: { min: 100, max: 100 },
            credited: 100,
          }}
        />
        <CouponQuotePanel
          locale="zh-CN"
          quote={{
            couponId: 1,
            name: "TEST",
            currency: "CNY",
            originalAmount: 100,
            discountAmount: 1e-13,
            payBase: 100,
            payAmount: 100 + 1e-13,
            feeRate: 0,
            bonusAmount: 1e-13,
            couponBonus: 0,
            credited: 100,
          }}
        />
      </>,
    );

    expect(screen.queryByText(/^[−+]?[¥$]0\.00$/)).not.toBeInTheDocument();
  });
});
