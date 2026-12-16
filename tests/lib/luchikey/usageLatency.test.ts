import { describe, expect, it } from "vitest";
import {
  displayDurationMs,
  displayFirstMs,
  isMeasured,
} from "@/lib/luchikey/usageLatency";

describe("usageLatency", () => {
  it("prefers server timing when measured", () => {
    const log = {
      queueTiming: {
        measured: true,
        serverFirstTokenMs: null,
        serverDurationMs: 2500,
      },
      firstFrameMs: 400,
      firstTokenMs: 500,
      durationMs: 2000,
    };
    expect(isMeasured(log)).toBe(true);
    expect(displayFirstMs(log)).toBeNull();
    expect(displayDurationMs(log)).toBe(2500);
  });

  it("falls back to firstFrameMs > firstTokenMs and ignores negative values", () => {
    expect(
      displayFirstMs({
        queueTiming: null,
        firstFrameMs: 320,
        firstTokenMs: 600,
      }),
    ).toBe(320);
    expect(
      displayFirstMs({
        queueTiming: null,
        firstFrameMs: -10,
        firstTokenMs: 600,
      }),
    ).toBe(600);
    expect(
      displayDurationMs({
        queueTiming: null,
        durationMs: 1800,
      }),
    ).toBe(1800);
  });
});
