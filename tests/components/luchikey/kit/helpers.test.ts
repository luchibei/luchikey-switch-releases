import { describe, expect, it } from "vitest";
import {
  clampPercent,
  keyToneForPlatform,
  maskEmail,
} from "@/components/luchikey/kit";

describe("maskEmail", () => {
  it("keeps the first two characters and the domain", () => {
    expect(maskEmail("smoke@example.com")).toBe("sm•••@example.com");
    expect(maskEmail("  Smoke@Example.com ")).toBe("Sm•••@Example.com");
  });

  it("keeps only one character of a very short local part", () => {
    expect(maskEmail("ab@x.io")).toBe("a•••@x.io");
    expect(maskEmail("a@x.io")).toBe("a•••@x.io");
    expect(maskEmail("@x.io")).toBe("•••@x.io");
  });

  it("masks text without an @ as a whole and returns empty for empty input", () => {
    expect(maskEmail("noatsign")).toBe("no•••");
    expect(maskEmail("")).toBe("");
    expect(maskEmail("   ")).toBe("");
  });

  it("splits at the last @ and does not cut characters in half", () => {
    expect(maskEmail("a@b@c.com")).toBe("a@•••@c.com");
    expect(maskEmail("小明同学@example.com")).toBe("小明•••@example.com");
    expect(maskEmail("😀😀😀@x.io")).toBe("😀😀•••@x.io");
  });
});

describe("keyToneForPlatform", () => {
  it("maps the three tool platforms to their card colours", () => {
    expect(keyToneForPlatform("anthropic")).toBe("claude");
    expect(keyToneForPlatform("openai")).toBe("codex");
    expect(keyToneForPlatform("gemini")).toBe("gemini");
  });

  it("ignores case and surrounding spaces", () => {
    expect(keyToneForPlatform(" Anthropic ")).toBe("claude");
    expect(keyToneForPlatform("OPENAI")).toBe("codex");
  });

  it("falls back to the default navy card", () => {
    expect(keyToneForPlatform("antigravity")).toBe("default");
    expect(keyToneForPlatform("")).toBe("default");
    expect(keyToneForPlatform(undefined)).toBe("default");
    expect(keyToneForPlatform(null)).toBe("default");
    // 原型上的属性名不能被当成命中
    expect(keyToneForPlatform("constructor")).toBe("default");
    expect(keyToneForPlatform("__proto__")).toBe("default");
  });
});

describe("clampPercent", () => {
  it("clamps to 0–100", () => {
    expect(clampPercent(64)).toBe(64);
    expect(clampPercent(140)).toBe(100);
    expect(clampPercent(-5)).toBe(0);
  });

  it("treats NaN and infinity as 0", () => {
    expect(clampPercent(Number.NaN)).toBe(0);
    expect(clampPercent(Number.POSITIVE_INFINITY)).toBe(0);
  });
});
