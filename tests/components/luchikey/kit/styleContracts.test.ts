import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const LUCHIKEY = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "src",
  "components",
  "luchikey",
);
const read = (...parts: string[]) =>
  fs.readFileSync(path.join(LUCHIKEY, ...parts), "utf8");

/** 已经改用字体角色（随「界面密度」变）的套件部件：不再写死像素字号 */
const TOKENIZED_KIT_FILES = [
  "fieldStyles.ts",
  "PillButton.tsx",
  "SegmentedSwitch.tsx",
  "StatusPill.tsx",
  "DialogParts.tsx",
  "SheetHeader.tsx",
  "StatTile.tsx",
  "LineChart.tsx",
  "BarChart.tsx",
  "ChipGroup.tsx",
  "StatusStrip.tsx",
];

/** 取出某个 @media 块的正文（按花括号配对） */
function mediaBlock(css: string, query: string): string {
  const start = css.indexOf(`@media ${query}`);
  if (start < 0) return "";
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === "{") depth += 1;
    if (css[index] === "}") depth -= 1;
    if (depth === 0) return css.slice(open + 1, index);
  }
  return "";
}

describe("kit type tokens", () => {
  it.each(TOKENIZED_KIT_FILES)(
    "%s uses type roles, not fixed px sizes",
    (file) => {
      expect(read("kit", file)).not.toMatch(/text-\[\d+(?:\.\d+)?px\]/);
    },
  );
});

describe("kit.css contracts", () => {
  const css = read("kit", "kit.css");
  const forced = mediaBlock(css, "(forced-colors: active)");

  it("draws every pick-one choice and its selection in Windows contrast themes", () => {
    expect(forced).toMatch(
      /:root \.lk-choice \{\s*border: 1px solid ButtonText;/,
    );
    expect(forced).toContain(':root .lk-choice[aria-pressed="true"]');
    expect(forced).toContain(':root .lk-choice[aria-checked="true"]');
    expect(forced).toContain(":root .lk-choice[data-checked]");
    expect(forced).toContain(".peer:focus-visible + .lk-choice");
  });

  it("keeps the status cells' colour and height in Windows contrast themes", () => {
    expect(forced).toMatch(
      /\.lk-status-shape \{\s*forced-color-adjust: none;\s*border: 1px solid CanvasText;/,
    );
    expect(forced).toContain(".lk-chart-bar[data-active]");
  });

  it("has an outlined segmented tone and calm overlays under reduced motion", () => {
    expect(css).toContain(
      '.lk-seg[data-tone="outline"] > button[aria-pressed="true"]',
    );
    // 上游弹层（Radix 都带 data-state）在「减少动态效果」时只留淡入淡出
    const reduced = mediaBlock(css, "(prefers-reduced-motion: reduce)");
    expect(reduced).toContain("[data-state]");
    for (const name of [
      "--tw-enter-scale: 1 !important",
      "--tw-exit-scale: 1 !important",
      "--tw-enter-translate-x: 0 !important",
      "--tw-enter-translate-y: 0 !important",
      "--tw-exit-translate-x: 0 !important",
      "--tw-exit-translate-y: 0 !important",
    ]) {
      expect(reduced).toContain(name);
    }
  });
});

describe("theme.css contracts", () => {
  const css = read("theme.css");
  const darkStart = css.indexOf("\n.dark {");
  const light = css.slice(0, darkStart);
  const dark = css.slice(darkStart);

  it.each([
    "--lk-status-warn-cell",
    "--lk-medal-gold",
    "--lk-medal-silver",
    "--lk-medal-bronze",
    "--lk-control-off",
  ])("defines %s for both themes", (name) => {
    expect(light).toContain(`${name}:`);
    expect(dark).toContain(`${name}:`);
  });

  it("points the new-item dot at the info blue, never the healthy green", () => {
    expect(css).toContain("--lk-new-dot: var(--lk-status-info-dot);");
    expect(css).not.toMatch(/--lk-new-dot:\s*var\(--lk-status-ok-dot\)/);
  });

  it("strengthens lines and secondary text for Increase Contrast in both themes", () => {
    const more = mediaBlock(css, "(prefers-contrast: more)");
    expect(more).toMatch(/:root \{[^}]*--lk-ink-3: var\(--lk-ink-2\);/);
    expect(more).toMatch(/\.dark \{[^}]*--lk-ink-3: var\(--lk-ink-2\);/);
    // 写在 .dark 变量块后面，深浅两套都盖得住
    expect(css.indexOf("@media (prefers-contrast: more)")).toBeGreaterThan(
      darkStart,
    );
  });
});
