import { describe, expect, it } from "vitest";
import { formatUtcOffset, serverOffsetMinutes } from "@/lib/luchikey/serverDay";

describe("serverDay", () => {
  it("resolves IANA timezone offsets and falls back to utcOffset", () => {
    const ref = new Date("2026-01-15T12:00:00Z");
    expect(serverOffsetMinutes("Asia/Shanghai", undefined, ref)).toBe(480);
    expect(serverOffsetMinutes("Asia/Kolkata", undefined, ref)).toBe(330);
    expect(serverOffsetMinutes("Invalid/Zone", "+08:00", ref)).toBe(480);
    expect(serverOffsetMinutes("", "", ref)).toBeNull();
  });

  it("formats UTC offsets", () => {
    expect(formatUtcOffset(330)).toBe("UTC+5:30");
    expect(formatUtcOffset(-180)).toBe("UTC-3");
    expect(formatUtcOffset(0)).toBe("UTC");
  });
});
