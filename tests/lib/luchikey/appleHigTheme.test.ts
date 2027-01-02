import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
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
    expect(contrastRatio(lightInk3, lightPanelFill)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(
      contrastRatio(lightInk3, lightPanelFillHover),
    ).toBeGreaterThanOrEqual(4.5);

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
      expect(
        contrastRatio(fg, cardTo),
        `${fgToken} on card-to`,
      ).toBeGreaterThanOrEqual(4.5);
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

  it("enforces Cycle 2 visual & perf CSS invariants (dark segmented/ModeTabs, nested panels, action contrast, rail badge, disabled primary, CSS heartbeat)", () => {
    const indexCss = readFileSync(
      resolve(repoRoot, "src/index.css"),
      "utf8",
    ).replace(/\r\n/g, "\n");
    const kitCss = readFileSync(
      resolve(repoRoot, "src/components/luchikey/kit/kit.css"),
      "utf8",
    ).replace(/\r\n/g, "\n");
    const reskinCss = readFileSync(
      resolve(repoRoot, "src/components/luchikey/reskin.css"),
      "utf8",
    ).replace(/\r\n/g, "\n");
    const shellCss = readFileSync(
      resolve(repoRoot, "src/components/luchikey/shell/shell.css"),
      "utf8",
    ).replace(/\r\n/g, "\n");

    // P1-1: Dark SegmentedControl / ModeTabs overrides reskin.css specificity with recessed track & elevated thumb
    expect(reskinCss).toContain("var(--lk-seg-thumb, var(--lk-raised))");
    expect(themeCss).toContain(':root.dark[data-lk-shell="on"]');
    expect(themeCss).toContain("background-color: var(--lk-window);");
    expect(themeCss).toContain("box-shadow: inset 0 0 0 1px var(--lk-line);");
    const darkWindow = readToken(darkBlock, "--lk-window");
    const darkPage = readToken(darkBlock, "--lk-page");
    const darkSegThumb = readToken(darkBlock, "--lk-seg-thumb");
    const darkInk1 = readToken(darkBlock, "--lk-ink-1");
    expect(contrastRatio(darkSegThumb, darkWindow)).toBeGreaterThanOrEqual(1.5);
    expect(contrastRatio(darkSegThumb, darkPage)).toBeGreaterThanOrEqual(1.45);
    expect(contrastRatio(darkInk1, darkSegThumb)).toBeGreaterThanOrEqual(7.0);

    // P1-2: Rail active NavPill count badge uses explicit --lk-navy-fg & high-contrast opaque bg
    const shellRootBlock = cssBlock(
      shellCss,
      "/* ── 导航胶囊尾部的计数 ─────────────────────────────────────────── */\n:root {",
    );
    const shellDarkBlock = cssBlock(
      shellCss,
      "/* 深色下当前页的胶囊是浅色的，计数底换成淡淡的深色 */\n.dark {",
    );
    const lightRailCountBg = readToken(
      shellRootBlock,
      "--lk-nav-count-rail-current-bg",
    );
    const darkRailCountBg = readToken(
      shellDarkBlock,
      "--lk-nav-count-rail-current-bg",
    );
    const lightNavyFg = readToken(rootBlock, "--lk-navy-fg");
    const darkNavyFg = readToken(darkBlock, "--lk-navy-fg");
    expect(contrastRatio(lightNavyFg, lightRailCountBg)).toBeGreaterThanOrEqual(
      9.0,
    );
    expect(contrastRatio(darkNavyFg, darkRailCountBg)).toBeGreaterThanOrEqual(
      11.0,
    );
    expect(shellCss).toContain("color: var(--lk-navy-fg);");

    // P1-4: Base index.css --action-bg / --action-hover (used by tray error boundary) >= 4.5:1 AA in light & dark
    const indexLightBlock = cssBlock(
      indexCss,
      "  :root {\n    --bg-app: #ffffff;",
    );
    const indexDarkBlock = cssBlock(
      indexCss,
      "  .dark {\n    --bg-app: #1c1c1e;",
    );
    const lightActionBg = readToken(indexLightBlock, "--action-bg");
    const lightActionFg = readToken(indexLightBlock, "--action-fg");
    const lightActionHover = readToken(indexLightBlock, "--action-hover");
    const darkActionBg = readToken(indexDarkBlock, "--action-bg");
    const darkActionFg = readToken(indexDarkBlock, "--action-fg");
    const darkActionHover = readToken(indexDarkBlock, "--action-hover");
    expect(contrastRatio(lightActionFg, lightActionBg)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(
      contrastRatio(lightActionFg, lightActionHover),
    ).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkActionFg, darkActionBg)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(contrastRatio(darkActionFg, darkActionHover)).toBeGreaterThanOrEqual(
      4.5,
    );

    // P1-5: Zero-specificity :where(.lk-panel/.lk-row) + nested surface elevation without dark inversion
    expect(kitCss).toContain(":where(.lk-panel)");
    expect(kitCss).toContain(":where(.lk-row)");
    const darkNestedBlock = cssBlock(
      themeCss,
      ".dark :is(.lk-panel, .lk-row) :is(.lk-panel, .lk-row) {",
    );
    const darkNestedPanel2 = readToken(darkNestedBlock, "--lk-panel-2");
    const darkPanel = readToken(darkBlock, "--lk-panel");
    const darkPanel2 = readToken(darkBlock, "--lk-panel-2");
    const darkInk3 = readToken(darkBlock, "--lk-ink-3");
    expect(relativeLuminance(hexToRgb(darkNestedPanel2))).toBeGreaterThan(
      relativeLuminance(hexToRgb(darkPanel)),
    );
    expect(contrastRatio(darkNestedPanel2, darkPanel)).toBeGreaterThanOrEqual(
      1.1,
    );
    expect(contrastRatio(darkNestedPanel2, darkPanel2)).toBeGreaterThanOrEqual(
      1.14,
    );
    expect(contrastRatio(darkInk3, darkNestedPanel2)).toBeGreaterThanOrEqual(
      4.5,
    );

    // P2-10: Disabled primary PillButton solid tokens stay >= 3.5:1 in light & dark
    const lightDisBg = readToken(rootBlock, "--lk-navy-disabled-bg");
    const lightDisFg = readToken(rootBlock, "--lk-navy-disabled-fg");
    const darkDisBg = readToken(darkBlock, "--lk-navy-disabled-bg");
    const darkDisFg = readToken(darkBlock, "--lk-navy-disabled-fg");
    expect(contrastRatio(lightDisFg, lightDisBg)).toBeGreaterThanOrEqual(3.5);
    expect(contrastRatio(darkDisFg, darkDisBg)).toBeGreaterThanOrEqual(3.5);

    // R2: Pure CSS status heartbeat paused on inactive window and disabled on reduced motion
    expect(indexCss).toContain("@keyframes lk-status-heartbeat");
    expect(indexCss).not.toContain("data-status-heartbeat");
    expect(indexCss).toMatch(
      /html\[data-window-active="false"\]\s+\.status-heartbeat\s*\{\s*animation-play-state:\s*paused;/,
    );
    expect(indexCss).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.status-heartbeat\s*\{\s*animation:\s*none;/,
    );

    // UX-20: .glass / .glass-card disable backdrop-filter and fall back to opaque surfaces under prefers-reduced-transparency
    expect(indexCss).toContain("@media (prefers-reduced-transparency: reduce)");
    expect(indexCss).toMatch(
      /@media \(prefers-reduced-transparency: reduce\)[\s\S]*\.glass,\s*\.glass-card[\s\S]*backdrop-filter:\s*none;/,
    );
    expect(themeCss).toContain("@media (prefers-reduced-transparency: reduce)");
    expect(themeCss).toMatch(
      /@media \(prefers-reduced-transparency: reduce\)[\s\S]*\.glass,\s*\.glass-card[\s\S]*backdrop-filter:\s*none;/,
    );

    // B-10: Dark dialog nested .lk-panel lifts --lk-control-border to pass WCAG 1.4.11 >= 3:1 over #2c3554 and #232a42
    const darkDialogPanelBorder = readToken(
      darkDialogPanelBlock,
      "--lk-control-border",
    );
    const darkDialogPanelFill = readToken(darkDialogPanelBlock, "--lk-fill");
    const darkDialogPanelBg = readToken(darkDialogBlock, "--lk-panel");
    expect(darkDialogPanelBorder).toBe("#7c88ad");
    expect(
      contrastRatio(darkDialogPanelBorder, darkDialogPanelFill),
    ).toBeGreaterThanOrEqual(3.0);
    expect(
      contrastRatio(darkDialogPanelBorder, darkDialogPanelBg),
    ).toBeGreaterThanOrEqual(3.0);

    // A-09: LuchiKey shell reskins .annual-flow-btn to Style D navy-blue gradient, disables grain, pauses when inactive, and adds forced-colors border
    expect(reskinCss).toContain(':root[data-lk-shell="on"] .annual-flow-btn');
    expect(reskinCss).toContain("var(--lk-card-from)");
    expect(reskinCss).toContain("var(--lk-card-mid)");
    expect(reskinCss).toContain("var(--lk-card-to)");
    expect(reskinCss).toMatch(
      /:root\[data-lk-shell="on"\] \.annual-flow-btn-grain\s*\{[\s\S]*?display:\s*none;/,
    );
    expect(reskinCss).toMatch(
      /html\[data-window-active="false"\] \.annual-flow-btn-mesh-a[\s\S]*?animation-play-state:\s*paused;/,
    );
    expect(reskinCss).toMatch(
      /@media \(forced-colors: active\)[\s\S]*?:root\[data-lk-shell="on"\] \.annual-flow-btn[\s\S]*?border:\s*1px solid ButtonText;/,
    );

    // A-09: annualReport.css keeps upstream --ar-red intact, preserves Windows red close hover, and adds forced-colors rules
    const annualReportCss = readFileSync(
      resolve(repoRoot, "src/components/usage/annual-report/annualReport.css"),
      "utf8",
    ).replace(/\r\n/g, "\n");
    expect(annualReportCss).toContain("--ar-red: #e8412f;");
    expect(annualReportCss).toContain(":hover:not([data-window-close])");
    expect(annualReportCss).toContain("button[data-window-close]:hover");
    expect(annualReportCss).toContain("@media (forced-colors: active)");
  });

  it("forbids uncompiled Tailwind v3 opacity utilities on raw var(--*) or nonexistent *-bg tokens across src/", () => {
    const srcRoot = resolve(repoRoot, "src");
    const require = createRequire(import.meta.url);
    const tailwindConfig = require(
      resolve(repoRoot, "tailwind.config.cjs"),
    ) as {
      theme?: { extend?: { colors?: Record<string, unknown> } };
    };

    const collectRawVarTokens = (
      colors: Record<string, unknown>,
      prefix = "",
    ): string[] => {
      const tokens: string[] = [];
      for (const [key, value] of Object.entries(colors)) {
        const name =
          key === "DEFAULT" ? prefix : prefix ? `${prefix}-${key}` : key;
        if (typeof value === "string") {
          if (/^var\(--/.test(value.trim())) {
            tokens.push(name);
          }
        } else if (value && typeof value === "object") {
          tokens.push(
            ...collectRawVarTokens(value as Record<string, unknown>, name),
          );
        }
      }
      return tokens;
    };

    const rawVarTokens = collectRawVarTokens(
      tailwindConfig.theme?.extend?.colors ?? {},
    ).sort((a, b) => b.length - a.length);
    expect(rawVarTokens.length).toBeGreaterThan(20);

    const escapedTokens = rawVarTokens
      .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|");
    const colorPrefixes =
      "(?:bg|text|border|border-[trblxyse]|ring|divide|outline|fill|stroke|from|via|to|decoration|caret|accent|placeholder|shadow)";
    const rawVarTokenOpacityRe = new RegExp(
      `(?<![\\w-])${colorPrefixes}-(?:${escapedTokens})/(?:\\d+|\\[[^\\]]+\\])(?![\\w-])`,
      "g",
    );
    const arbitraryVarOpacityRe = /\[var\(--[^\]]+\)\]\/(?:\d+|\[[^\]]+\])/g;
    const nonexistentBgTokenRe = new RegExp(
      `(?<![\\w-])${colorPrefixes}-[a-z0-9-]+-bg/(?:\\d+|\\[[^\\]]+\\])(?![\\w-])`,
      "g",
    );
    const violations: string[] = [];

    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(fullPath);
        } else if (/\.(?:ts|tsx|css)$/.test(entry.name)) {
          const lines = readFileSync(fullPath, "utf8").split(/\r?\n/);
          lines.forEach((line, index) => {
            const matches = [
              ...(line.match(arbitraryVarOpacityRe) ?? []),
              ...(line.match(rawVarTokenOpacityRe) ?? []),
              ...(line.match(nonexistentBgTokenRe) ?? []),
            ];
            if (matches.length > 0) {
              violations.push(
                `${relative(repoRoot, fullPath)}:${index + 1}: ${matches.join(", ")}`,
              );
            }
          });
        }
      }
    };

    walk(srcRoot);
    expect(violations).toEqual([]);
  });
});
