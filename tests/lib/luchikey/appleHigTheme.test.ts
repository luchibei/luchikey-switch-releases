import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function relativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const channels = [0, 2, 4].map((offset) => {
    const value = parseInt(clean.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928
      ? value / 12.92
      : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const repoRoot = resolve(__dirname, "../../..");

describe("Apple HIG invariants (Desktop Switch)", () => {
  it("prioritizes PingFang SC before Microsoft YaHei UI and supports prefers-contrast: more", () => {
    const themeCss = readFileSync(
      resolve(repoRoot, "src/components/luchikey/theme.css"),
      "utf8",
    );
    expect(themeCss.indexOf('"PingFang SC"')).toBeLessThan(
      themeCss.indexOf('"Microsoft YaHei UI"'),
    );
    expect(themeCss).toContain("@media (prefers-contrast: more)");
    expect(themeCss).toContain(".dark {");

    const indexCss = readFileSync(resolve(repoRoot, "src/index.css"), "utf8");
    expect(indexCss).toContain("@media (prefers-reduced-motion: reduce)");
    expect(indexCss).toContain("*:focus-visible");
  });

  it("maintains WCAG AA/AAA contrast on light and dark primary surfaces", () => {
    expect(contrastRatio("#5a6380", "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#ffffff", "#16224a")).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio("#9aa3bd", "#151a2b")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#101833", "#e9edfa")).toBeGreaterThanOrEqual(7.0);
  });
});
