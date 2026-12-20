import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

type Rgb = readonly [number, number, number];

function hexToRgb(hex: string): Rgb {
  const clean = hex.replace("#", "");
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(rgb: Rgb): number {
  const channels = rgb.map((raw) => {
    const value = raw / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(fg: string | Rgb, bg: string | Rgb): number {
  const l1 = relativeLuminance(typeof fg === "string" ? hexToRgb(fg) : fg);
  const l2 = relativeLuminance(typeof bg === "string" ? hexToRgb(bg) : bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Composites an `rgba(r, g, b, a)` layer over an opaque hex background in sRGB. */
function compositeRgbaOverHex(rgba: string, bgHex: string): Rgb {
  const match = rgba.match(
    /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)$/,
  );
  if (!match) {
    throw new Error(`Invalid rgba value: ${rgba}`);
  }
  const fg: Rgb = [Number(match[1]), Number(match[2]), Number(match[3])];
  const alpha = Number(match[4]);
  const bg = hexToRgb(bgHex);
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}

function cssBlock(css: string, selector: string): string {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`Missing CSS selector block: ${selector}`);
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}") depth -= 1;
    if (depth === 0) return css.slice(open + 1, i);
  }
  throw new Error(`Unclosed CSS selector block: ${selector}`);
}

function readToken(block: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = block.match(new RegExp(`${escaped}:\\s*([^;]+);`));
  if (!match) throw new Error(`Missing CSS variable ${name}`);
  return match[1].trim();
}

const repoRoot = resolve(__dirname, "../../..");

describe("Apple HIG invariants (Desktop Switch)", () => {
  const themeCss = readFileSync(
    resolve(repoRoot, "src/components/luchikey/theme.css"),
    "utf8",
  );
  const rootBlock = cssBlock(themeCss, ":root {");
  const darkBlock = cssBlock(themeCss, "\n.dark {");
  const lightPanelBlock = cssBlock(themeCss, ":root .lk-panel {");
  const darkPanelBlock = cssBlock(
    themeCss,
    ".dark .lk-panel,\n.dark [data-radix-popper-content-wrapper] {",
  );
  const darkDialogBlock = cssBlock(
    themeCss,
    '.dark :is([role="dialog"], [role="alertdialog"]) {',
  );
  const darkDialogPanelBlock = cssBlock(
    themeCss,
    '.dark :is([role="dialog"], [role="alertdialog"]) .lk-panel {',
  );

  it("prioritizes PingFang SC before Microsoft YaHei UI and supports prefers-contrast: more", () => {
    expect(themeCss.indexOf('"PingFang SC"')).toBeLessThan(
      themeCss.indexOf('"Microsoft YaHei UI"'),
    );
    expect(themeCss).toContain("@media (prefers-contrast: more)");
    expect(themeCss).toContain(".dark {");

    const indexCss = readFileSync(resolve(repoRoot, "src/index.css"), "utf8");
    expect(indexCss).toContain("@media (prefers-reduced-motion: reduce)");
    expect(indexCss).toContain("*:focus-visible");
  });

  it("maintains WCAG AA/AAA contrast on light and dark primary, panel, and dialog hover surfaces", () => {
    const lightInk3 = readToken(rootBlock, "--lk-ink-3");
    const lightPage = readToken(rootBlock, "--lk-page");
    const lightNavy = readToken(rootBlock, "--lk-navy");
    const lightNavyFg = readToken(rootBlock, "--lk-navy-fg");
    const lightPanelFill = readToken(lightPanelBlock, "--lk-fill");
    const lightPanelFillHover = readToken(lightPanelBlock, "--lk-fill-hover");

    expect(contrastRatio(lightInk3, lightPage)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightNavyFg, lightNavy)).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio(lightInk3, lightPanelFill)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightInk3, lightPanelFillHover)).toBeGreaterThanOrEqual(
      4.5,
    );

    const darkInk3 = readToken(darkBlock, "--lk-ink-3");
    const darkPage = readToken(darkBlock, "--lk-page");
    const darkPanel = readToken(darkBlock, "--lk-panel");
    const darkNavy = readToken(darkBlock, "--lk-navy");
    const darkNavyFg = readToken(darkBlock, "--lk-navy-fg");
    const darkPanelFill = readToken(darkPanelBlock, "--lk-fill");
    const darkPanelFillHover = readToken(darkPanelBlock, "--lk-fill-hover");
    const darkDialogRaisedHover = readToken(
      darkDialogBlock,
      "--lk-raised-hover",
    );
    const darkDialogPanelFillHover = readToken(
      darkDialogPanelBlock,
      "--lk-fill-hover",
    );

    expect(darkInk3).toBe("#a6b0ca");
    expect(contrastRatio(darkInk3, darkPage)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkInk3, darkPanel)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkInk3, darkPanelFill)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkInk3, darkPanelFillHover)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(
      contrastRatio(darkInk3, darkDialogRaisedHover),
    ).toBeGreaterThanOrEqual(4.9);
    expect(
      contrastRatio(darkInk3, darkDialogPanelFillHover),
    ).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkNavyFg, darkNavy)).toBeGreaterThanOrEqual(7.0);
  });

  it("prevents 1.00:1 surface collapse inside panels/popovers and prevents dark SegmentedSwitch elevation inversion", () => {
    // Light panel fills must step distinctly below --lk-panel (#f2f4fa)
    const lightPanel = readToken(rootBlock, "--lk-panel");
    const lightPanelFill = readToken(lightPanelBlock, "--lk-fill");
    const lightPanelFillHover = readToken(lightPanelBlock, "--lk-fill-hover");
    expect(lightPanelFill).not.toBe(lightPanel);
    expect(contrastRatio(lightPanelFill, lightPanel)).toBeGreaterThan(1.05);
    expect(contrastRatio(lightPanelFillHover, lightPanelFill)).toBeGreaterThan(
      1.05,
    );

    // Dark panel / popover fills must lift distinctly above --lk-panel (#1c2236)
    const darkPanel = readToken(darkBlock, "--lk-panel");
    const darkPanelFill = readToken(darkPanelBlock, "--lk-fill");
    const darkPanelFillHover = readToken(darkPanelBlock, "--lk-fill-hover");
    expect(relativeLuminance(hexToRgb(darkPanelFill))).toBeGreaterThan(
      relativeLuminance(hexToRgb(darkPanel)),
    );
    expect(contrastRatio(darkPanelFill, darkPanel)).toBeGreaterThan(1.1);
    expect(contrastRatio(darkPanelFillHover, darkPanelFill)).toBeGreaterThan(
      1.1,
    );

    // Dark SegmentedSwitch: recessed track (--lk-page) vs elevated active tab (--lk-fill-hover)
    expect(themeCss).toMatch(
      /\.dark \.lk-seg\s*\{\s*--lk-seg-track:\s*var\(--lk-page\);/,
    );
    expect(themeCss).toMatch(
      /\.dark \.lk-seg > button\[aria-pressed="true"\]\s*\{\s*background:\s*var\(--lk-fill-hover\);/,
    );
    const darkPage = readToken(darkBlock, "--lk-page");
    const darkFillHover = readToken(darkBlock, "--lk-fill-hover");
    const darkDialogFillHover = readToken(darkDialogBlock, "--lk-fill-hover");
    const darkInk1 = readToken(darkBlock, "--lk-ink-1");
    for (const activeBg of [
      darkFillHover,
      darkPanelFillHover,
      darkDialogFillHover,
    ]) {
      expect(relativeLuminance(hexToRgb(activeBg))).toBeGreaterThan(
        relativeLuminance(hexToRgb(darkPage)),
      );
      expect(contrastRatio(darkInk1, activeBg)).toBeGreaterThanOrEqual(7.0);
    }
  });

  it("meets WCAG 2.1 contrast thresholds for status dots, expired key badge, danger text, KeyCardFace, and MemberCard even over peak radial glow", () => {
    // Light status-ok-dot (#0f9656) on status-ok-bg (#ddf4ea), panel, page >= 3.0:1 (WCAG 1.4.11)
    const okDot = readToken(rootBlock, "--lk-status-ok-dot");
    const okBg = readToken(rootBlock, "--lk-status-ok-bg");
    const warnDot = readToken(rootBlock, "--lk-status-warn-dot");
    const lightPage = readToken(rootBlock, "--lk-page");
    const lightPanel = readToken(rootBlock, "--lk-panel");
    expect(okDot).toBe("#0f9656");
    expect(contrastRatio(okDot, okBg)).toBeGreaterThanOrEqual(3.25);
    expect(contrastRatio(okDot, lightPanel)).toBeGreaterThanOrEqual(3.4);
    expect(contrastRatio(okDot, lightPage)).toBeGreaterThanOrEqual(3.8);
    expect(warnDot).toBe("#b87410");
    expect(contrastRatio(warnDot, lightPage)).toBeGreaterThanOrEqual(3.4);
    expect(contrastRatio(warnDot, lightPanel)).toBeGreaterThanOrEqual(3.4);

    // Card-fixed expired badge (--lk-card-danger) must stay >= 5.7:1 in BOTH light and dark modes
    const cardDanger = readToken(rootBlock, "--lk-card-danger");
    expect(cardDanger).toBe("#c81e1e");
    expect(darkBlock).not.toContain("--lk-card-danger:");
    expect(contrastRatio("#ffffff", cardDanger)).toBeGreaterThanOrEqual(5.7);

    // Danger text (--lk-danger-fg) on light panel & dark dialog raised-hover >= 4.5:1
    const lightDangerFg = readToken(rootBlock, "--lk-danger-fg");
    const darkDangerFg = readToken(darkBlock, "--lk-danger-fg");
    const darkDialogRaisedHover = readToken(
      darkDialogBlock,
      "--lk-raised-hover",
    );
    expect(contrastRatio(lightDangerFg, lightPanel)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(
      contrastRatio(darkDangerFg, darkDialogRaisedHover),
    ).toBeGreaterThanOrEqual(4.5);

    // MemberCard text tokens over BOTH --lk-card-to AND peak top-right --lk-card-glow >= 4.5:1 AA
    const cardTo = readToken(rootBlock, "--lk-card-to");
    const cardGlow = readToken(rootBlock, "--lk-card-glow");
    const cardPeak = compositeRgbaOverHex(cardGlow, cardTo);
    for (const fgToken of [
      "--lk-card-ink",
      "--lk-card-ink-2",
      "--lk-card-ink-label",
      "--lk-card-ink-mono",
    ]) {
      const fg = readToken(rootBlock, fgToken);
      expect(contrastRatio(fg, cardTo), `${fgToken} on card-to`).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(
        contrastRatio(fg, cardPeak),
        `${fgToken} on card glow peak`,
      ).toBeGreaterThanOrEqual(4.5);
    }

    // All 4 KeyCardFace tones (claude, codex, gemini, default) over BOTH `to` AND peak glow >= 4.5:1 AA
    for (const tone of ["claude", "codex", "gemini", "default"] as const) {
      const to = readToken(rootBlock, `--lk-key-${tone}-to`);
      const glow = readToken(rootBlock, `--lk-key-${tone}-glow`);
      const ink = readToken(rootBlock, `--lk-key-${tone}-ink`);
      const peak = compositeRgbaOverHex(glow, to);
      expect(
        contrastRatio("#ffffff", to),
        `${tone} white on to`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio("#ffffff", peak),
        `${tone} white on glow peak`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(ink, to),
        `${tone} ink on to`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(ink, peak),
        `${tone} ink on glow peak`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});
