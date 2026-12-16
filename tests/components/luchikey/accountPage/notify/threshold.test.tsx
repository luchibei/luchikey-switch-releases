import { describe, expect, it } from "vitest";
import type { Profile } from "@/lib/api/relayProfile";
import {
  effectiveThreshold,
  parseThreshold,
  sameAmount,
  thresholdText,
} from "@/components/luchikey/accountPage/notify/threshold";

function notify(
  patch: Partial<Profile["balanceNotify"]> = {},
): Profile["balanceNotify"] {
  return {
    enabled: true,
    thresholdType: "fixed",
    threshold: null,
    extraEmails: [],
    ...patch,
  };
}

describe("parseThreshold", () => {
  it.each([
    ["", { kind: "empty" }],
    ["   ", { kind: "empty" }],
    ["5", { kind: "value", value: 5 }],
    ["2.50", { kind: "value", value: 2.5 }],
    [".5", { kind: "value", value: 0.5 }],
    ["12.", { kind: "value", value: 12 }],
    ["0", { kind: "value", value: 0 }],
    ["100000", { kind: "value", value: 100000 }],
    // 框前面已经有 $，再打一个也认
    ["$8", { kind: "value", value: 8 }],
    // 中文输入法打出的全角数字和句号
    ["１２。５", { kind: "value", value: 12.5 }],
    ["１２．５", { kind: "value", value: 12.5 }],
  ])("reads %j", (text, expected) => {
    expect(parseThreshold(text)).toEqual(expected);
  });

  it.each([
    ["1.234", "decimals"],
    ["-1", "negative"],
    ["－2.5", "negative"],
    ["100000.01", "tooLarge"],
    ["abc", "format"],
    ["1,000", "format"],
    ["1e3", "format"],
    ["-", "format"],
    ["1.2.3", "format"],
  ])("rejects %j", (text, problem) => {
    expect(parseThreshold(text)).toEqual({ kind: "invalid", problem });
  });
});

describe("thresholdText and sameAmount", () => {
  it("writes the saved amount without float noise", () => {
    expect(thresholdText(null)).toBe("");
    expect(thresholdText(12.5)).toBe("12.5");
    expect(thresholdText(0.1 + 0.2)).toBe("0.3");
    expect(thresholdText(8)).toBe("8");
  });

  it("compares amounts to the cent", () => {
    expect(sameAmount(0.1 + 0.2, 0.3)).toBe(true);
    expect(sameAmount(8, 8.0)).toBe(true);
    expect(sameAmount(8, 8.01)).toBe(false);
  });
});

describe("effectiveThreshold", () => {
  it("uses the user's amount, else the site default", () => {
    expect(effectiveThreshold(notify(), 5, 0, null)).toBe(5);
    expect(effectiveThreshold(notify({ threshold: 8 }), 5, 0, null)).toBe(8);
  });

  it("follows a valid draft and ignores a broken one", () => {
    const saved = notify({ threshold: 8 });
    expect(effectiveThreshold(saved, 5, 0, "12")).toBe(12);
    // 空着、填 0：用站点默认值
    expect(effectiveThreshold(saved, 5, 0, "")).toBe(5);
    expect(effectiveThreshold(saved, 5, 0, "0")).toBe(5);
    // 打错了：先按保存着的说
    expect(effectiveThreshold(saved, 5, 0, "abc")).toBe(8);
  });

  it("turns an administrator's percentage into dollars like the gateway", () => {
    const percent = notify({ thresholdType: "percentage", threshold: 10 });
    expect(effectiveThreshold(percent, 5, 200, null)).toBe(20);
    // 还没充过值：网关直接把这个数当美元
    expect(effectiveThreshold(percent, 5, 0, null)).toBe(10);
    // 没设自己的比例：站点默认值也按百分比算
    expect(
      effectiveThreshold(notify({ thresholdType: "percentage" }), 5, 200, null),
    ).toBe(10);
    // 草稿不影响只读的百分比
    expect(effectiveThreshold(percent, 5, 200, "99")).toBe(20);
  });
});
