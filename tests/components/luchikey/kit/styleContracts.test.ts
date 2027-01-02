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
    expect(forced).toContain(".lk-progressbar");
    expect(forced).toContain(".lk-progressbar-fill");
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

  it("defines WCAG control border, card-fixed alert chips, unified control radius, and motion tokens", () => {
    expect(light).toContain("--lk-control-border: #7e88a3;");
    expect(dark).toContain("--lk-control-border: #6d789c;");
    expect(css).toContain("--border-strong: var(--lk-control-border);");
    expect(light).toContain("--lk-ui-radius-control: 12px;");
    expect(light).toContain("--lk-ease-out: cubic-bezier(0.2, 0, 0, 1);");
    expect(light).toContain("--lk-dur-fast: 140ms;");
    expect(light).toContain("--lk-dur-base: 200ms;");

    // 会员卡提示胶囊使用不随 .dark 变暗的卡面安全 token
    for (const token of [
      "--lk-card-warn-bg",
      "--lk-card-warn-fg",
      "--lk-card-danger-bg",
      "--lk-card-danger-fg",
      "--lk-card-neutral-bg",
      "--lk-card-neutral-fg",
    ]) {
      expect(light).toContain(`${token}:`);
      expect(dark).not.toContain(`${token}:`);
    }
  });
});

describe("A2/A3/A6/B3 shell, reskin, studio and field contracts", () => {
  const shellCss = read("shell", "shell.css");
  const reskinCss = read("reskin.css");
  const kitCss = read("kit", "kit.css");
  const fieldStyles = read("kit", "fieldStyles.ts");
  const studioMenu = read("studio", "StudioMenu.tsx");

  it("A2: keeps MemberCard subscription meter visible at default 650px height and hides only <= 619px", () => {
    const under659 = mediaBlock(shellCss, "(max-height: 659px)");
    const under619 = mediaBlock(shellCss, "(max-height: 619px)");
    expect(under659).not.toContain("[data-lk-card-meter]");
    expect(under619).toContain("[data-lk-card-meter]");
    expect(under619).toContain("display: none");
  });

  it("A3: eliminates content-layer glass blur, low-contrast purple focus ring, and lifts input borders", () => {
    expect(reskinCss).toMatch(
      /:root\[data-lk-shell="on"\] \.lk-sheet \.glass \{[\s\S]*?backdrop-filter:\s*none;/,
    );
    expect(reskinCss).toContain("--lk-control-border");
    expect(reskinCss).toContain(
      ':root[data-lk-shell="on"] .lk-sheet .rounded-panel.bg-subtle',
    );
    expect(reskinCss).toContain("--lk-reskin-field-bg: var(--lk-page);");
    expect(reskinCss).toContain(':root[data-lk-shell="on"]:not(.dark)');
    expect(reskinCss).toContain(':root[data-lk-shell="on"].dark');
    expect(fieldStyles).toContain(
      "border border-[color:var(--lk-control-border)]",
    );
    expect(fieldStyles).toContain("rounded-[12px]");
    expect(fieldStyles).toContain("h-[calc(var(--h-control)_+_4px)]");
    expect(studioMenu).not.toContain("focus-visible:outline-none");
    expect(studioMenu).not.toContain("focus-visible:ring-[color-mix");
  });

  it("A6: aligns AppPageHeader and SheetHeader geometry with a single bottom divider and reskins HelpTip", () => {
    expect(reskinCss).toContain("--lk-reskin-header-height: 80px;");
    expect(reskinCss).toContain(
      "--lk-reskin-title-size: calc(var(--fs-page) + 4px);",
    );
    expect(reskinCss).toContain("padding-inline: 30px;");
    expect(reskinCss).toContain("border-bottom-color: var(--lk-line);");
    expect(reskinCss).toMatch(
      /\[data-radix-popper-content-wrapper\] > \.bg-surface \{[\s\S]*?border-radius:\s*14px;[\s\S]*?box-shadow:\s*var\(--lk-shadow-raised\);/,
    );
    expect(shellCss).toContain("min-height: 80px;");
    expect(shellCss).not.toContain(".lk-sheet-header::after");
    expect(shellCss).toContain(".lk-ticker-slot");
    expect(shellCss).toContain("grid-template-rows: 0fr;");
    expect(shellCss).toContain("grid-template-rows: 1fr;");
    expect(shellCss).toContain("transition: grid-template-rows 160ms");
  });

  it("B3 + v1.0.72: defines GPU transform+width SegmentedSwitch thumb (no static will-change), GPU QuotaBar transform, Copy morph, and 150ms PageLoading anti-flash delay", () => {
    expect(kitCss).toContain(".lk-seg-thumb");
    const thumbRule = kitCss.match(/\.lk-seg-thumb\s*\{[^}]*\}/)?.[0] ?? "";
    expect(thumbRule).not.toContain("will-change");
    const motionOk = mediaBlock(
      kitCss,
      "(prefers-reduced-motion: no-preference)",
    );
    expect(motionOk).toContain('.lk-seg-thumb[data-ready="true"]');
    expect(motionOk).toMatch(
      /\.lk-seg-thumb\[data-ready="true"\][\s\S]*?transform var\(--lk-dur-base[\s\S]*?width var\(--lk-dur-base/,
    );
    expect(motionOk).toContain("transition: transform 300ms var(--lk-ease-out");
    expect(motionOk).not.toContain("transition: width 300ms");
    expect(kitCss).toContain('.lk-copy-btn[data-copied="true"]');
    expect(kitCss).toContain("background-color: var(--lk-status-ok-bg);");
    expect(motionOk).toContain("160ms cubic-bezier(0.34, 1.56, 0.64, 1)");
    expect(shellCss).toContain("@keyframes lk-loading-reveal");
    expect(shellCss).toContain(
      '.lk-sheet [data-lk-page-stage] > div > [role="status"]:only-child',
    );
  });

  it("v1.0.77 (A-7 & forced-colors): reinforces soft pills, avoids surface collapse on 4 surfaces, and marks all custom choices & progressbars", () => {
    const pillButton = read("kit", "PillButton.tsx");
    const themeCss = read("theme.css");
    expect(pillButton).toContain(
      "shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--lk-soft-fg)_14%,transparent)]",
    );
    expect(themeCss).toMatch(
      /\.dark :is\(\[role="dialog"\], \[role="alertdialog"\]\)\s*\{[^}]*--lk-soft:\s*#2c385f;/,
    );

    // A-7: 4 处高风险浅/深表面不再使用 soft 导致 1.01-1.15:1 表面塌陷
    expect(read("home", "LocalRoutingTipBanner.tsx")).not.toContain(
      'variant="soft"',
    );
    expect(read("RelaySetupDialog.tsx")).not.toContain('variant="soft"');
    expect(read("lottery", "InvitePanel.tsx")).not.toContain('variant="soft"');
    const shopOrders = read("wallet", "payment", "ShopOrdersTab.tsx");
    const goToShopIdx = shopOrders.indexOf("luchikey.shopOrders.goToShop");
    expect(goToShopIdx).toBeGreaterThan(-1);
    expect(
      shopOrders.slice(Math.max(0, goToShopIdx - 220), goToShopIdx),
    ).toContain('variant="white"');

    // Windows forced-colors:active — 4 组自定义单选/切换均带 lk-choice，3 处进度条均带 lk-progressbar + lk-progressbar-fill
    const checkoutDialog = read(
      "wallet",
      "subscriptions",
      "SubscriptionCheckoutDialog.tsx",
    );
    expect(
      checkoutDialog.match(/\blk-choice\b/g)?.length,
    ).toBeGreaterThanOrEqual(2);
    expect(checkoutDialog).toContain("<MethodBadge method={key} size={20} />");
    expect(
      read("invoices", "InvoiceApplyDialog.tsx").match(/\blk-choice\b/g)
        ?.length,
    ).toBeGreaterThanOrEqual(2);
    expect(read("keys", "UseElsewhereDialog.tsx")).toContain("lk-choice");
    expect(read("notices", "NoticeList.tsx")).toContain("lk-choice");

    for (const rel of [
      ["wallet", "affiliateSections.tsx"],
      ["status", "V2BootstrapBanner.tsx"],
      ["kit", "MemberCardParts.tsx"],
    ] as const) {
      const src = read(...rel);
      expect(src, rel.join("/")).toContain("lk-progressbar");
      expect(src, rel.join("/")).toContain("lk-progressbar-fill");
    }
  });

  it("C-04: removes redundant box-shadow transitions, keeps fullWidth SegmentedSwitch thumb transform-only, and animates KeyBulkBar on GPU", () => {
    const motionOk = mediaBlock(
      kitCss,
      "(prefers-reduced-motion: no-preference)",
    );
    expect(motionOk).toMatch(
      /\.lk-seg\[data-full-width="true"\] > \.lk-seg-thumb\[data-ready="true"\]\s*\{\s*transition:\s*transform var\(--lk-dur-base/,
    );
    expect(motionOk).not.toContain("box-shadow");

    for (const rel of [
      ["kit", "PillButton.tsx"],
      ["kit", "IconCircleButton.tsx"],
      ["kit", "ChipGroup.tsx"],
      ["shell", "NavPill.tsx"],
    ] as const) {
      const src = read(...rel);
      expect(src, rel.join("/")).not.toContain("box-shadow,transform");
    }

    const bulkBar = read("keys", "KeyBulkBar.tsx");
    expect(bulkBar).toContain("motion-safe:animate-in");
    expect(bulkBar).toContain("motion-safe:fade-in-0");
    expect(bulkBar).toContain("motion-safe:slide-in-from-bottom-2");
  });
});
