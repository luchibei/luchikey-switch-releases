import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import {
  billingSizeText,
  breakdownText,
  contentRejected,
  isImageUsage,
  sizeSourceText,
  unitPrice,
} from "@/lib/luchikey/usageImage";

const fakeT = ((key: string, opts?: Record<string, unknown>) =>
  opts?.size ? `${key}:${String(opts.size)}` : key) as unknown as TFunction;

describe("usageImage", () => {
  it("detects image usage excluding token/video billing", () => {
    expect(isImageUsage({ imageCount: 2, billingMode: "image" })).toBe(true);
    expect(isImageUsage({ imageCount: 2, billingMode: "token" })).toBe(false);
    expect(isImageUsage({ imageCount: 0, billingMode: "image" })).toBe(false);
  });

  it("formats billingSize, sizeSource, breakdown, unitPrice and contentRejected", () => {
    expect(billingSizeText(fakeT, { imageSize: "2K" })).toBe("2K");
    expect(billingSizeText(fakeT, { imageSize: "mixed" })).toBe(
      "luchikey.usageDetail.image.mixed",
    );
    expect(billingSizeText(fakeT, { imageSize: null })).toBe(
      "luchikey.usageDetail.image.notRecorded",
    );
    expect(billingSizeText(fakeT, { imageSize: "512x512" })).toBe(
      "luchikey.usageDetail.image.legacySize:512x512",
    );
    expect(
      sizeSourceText(fakeT, { imageSizeSource: "output", imageSize: "2K" }),
    ).toBe("luchikey.usageDetail.image.sources.output");
    expect(
      breakdownText({ imageSizeBreakdown: { "1K": 2, "2K": 1, "4K": 0 } }),
    ).toBe("1K × 2, 2K × 1");
    expect(unitPrice({ totalCost: 0.12, imageCount: 2 })).toBeCloseTo(0.06);
    expect(contentRejected({ imageSizeSource: "content_rejected" })).toBe(true);
  });
});
