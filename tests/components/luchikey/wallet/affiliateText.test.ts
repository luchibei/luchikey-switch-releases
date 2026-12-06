import { describe, expect, it } from "vitest";
import { formatJoinedAt } from "@/components/luchikey/wallet/affiliateText";

describe("formatJoinedAt", () => {
  it("formats valid ISO timestamp to minute precision using Intl", () => {
    const iso = "2026-12-01T14:05:00Z";
    const expected = new Intl.DateTimeFormat("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(Date.parse(iso));
    expect(formatJoinedAt(iso, "zh-CN")).toBe(expected);
  });

  it("returns invalid strings as-is", () => {
    expect(formatJoinedAt("not-a-date", "zh-CN")).toBe("not-a-date");
  });
});
