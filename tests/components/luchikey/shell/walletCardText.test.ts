import { beforeAll, describe, expect, it } from "vitest";
import i18n from "i18next";
import { cardSubline } from "@/components/luchikey/shell/walletCardText";
import { EDITION_MESSAGES } from "@/i18n/brand";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("walletCardText", () => {
  it("prioritizes frozen wording over bonusLine when frozen > 0", () => {
    const t = i18n.getFixedT("zh");
    expect(
      cardSubline(t, {
        frozen: 1.2,
        bonusLine: "其中签到赠送 $3.50",
        locale: "zh-CN",
      }),
    ).toBe("冻结中 $1.20，任务结束后结算");
  });

  it("returns bonusLine when frozen is 0 or null", () => {
    const t = i18n.getFixedT("zh");
    expect(
      cardSubline(t, {
        frozen: 0,
        bonusLine: "其中签到赠送 $3.50",
        locale: "zh-CN",
      }),
    ).toBe("其中签到赠送 $3.50");
    expect(
      cardSubline(t, {
        frozen: null,
        bonusLine: "其中签到赠送 $3.50",
        locale: "zh-CN",
      }),
    ).toBe("其中签到赠送 $3.50");
  });
});
