import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const stylesheet = document.createElement("style");
stylesheet.textContent = readFileSync(
  resolve(__dirname, "../../src/tray-panel/tray-panel.css"),
  "utf8",
);
const root = document.documentElement;
const originalClassName = root.className;
const originalGlass = root.dataset.glass;
const originalLayout = root.dataset.layout;
let canvas: HTMLDivElement;

beforeAll(() => document.head.append(stylesheet));
afterAll(() => stylesheet.remove());
afterEach(() => {
  canvas.remove();
  root.className = originalClassName;
  if (originalGlass === undefined) delete root.dataset.glass;
  else root.dataset.glass = originalGlass;
  if (originalLayout === undefined) delete root.dataset.layout;
  else root.dataset.layout = originalLayout;
});

function cardFor(
  platform: "windows" | "macos" | "linux",
  dark: boolean,
  glass = platform === "macos" ? "native" : "frosted",
) {
  root.classList.toggle("dark", dark);
  root.dataset.glass = glass;
  root.dataset.layout = platform === "macos" ? "floating" : "joined";
  canvas = document.createElement("div");
  canvas.dataset.platform = platform;
  const card = document.createElement("div");
  card.className = "tp-card";
  canvas.append(card);
  document.body.append(canvas);
  return getComputedStyle(card);
}

describe("TrayPanel backgrounds stay scoped to each platform", () => {
  it.each([false, true])("keeps Windows cards opaque (dark=%s)", (dark) => {
    const style = cardFor("windows", dark);
    expect(style.backgroundColor).toBe(
      dark ? "rgb(28, 34, 54)" : "rgb(243, 245, 251)",
    );
    expect(getComputedStyle(root).backgroundColor).toBe("rgba(0, 0, 0, 0)");
  });

  it.each([false, true])(
    "keeps the Linux canvas and cards opaque (dark=%s)",
    (dark) => {
      const style = cardFor("linux", dark);
      expect(style.backgroundColor).toBe(
        dark ? "rgb(28, 34, 54)" : "rgb(243, 245, 251)",
      );
      expect(getComputedStyle(canvas).backgroundColor).toBe(
        style.backgroundColor,
      );
    },
  );

  it.each([false, true])(
    "uses a translucent LuchiKey tint over compositor blur on Wayland (dark=%s)",
    (dark) => {
      const style = cardFor("linux", dark, "wayland-blur");
      expect(style.backgroundColor).toBe(
        dark ? "rgba(28, 34, 54, 0.92)" : "rgba(243, 245, 251, 0.94)",
      );
      expect(style.getPropertyValue("backdrop-filter")).not.toContain("blur(");
      expect(getComputedStyle(canvas).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    },
  );

  it.each([false, true])(
    "preserves the macOS overlay on native glass with >=5.1:1 reverse-polarity opacity (dark=%s)",
    (dark) => {
      const style = cardFor("macos", dark);
      expect(style.backgroundColor).toBe(
        dark ? "rgba(28, 34, 54, 0.92)" : "rgba(243, 245, 251, 0.94)",
      );
      expect(style.boxShadow).toContain("0 6px 16px");
      expect(getComputedStyle(root).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    },
  );

  it("aligns root tokens with LuchiKey dark surfaces and covers joined layout under reduced transparency", () => {
    const css = stylesheet.textContent ?? "";
    expect(css).toContain("--background: 226.2 31.7% 16.1%;");
    expect(css).toContain("--popover: 226.5 30.7% 19.8%;");
    const reducedBlock = css.match(
      /@media\s*\(prefers-reduced-transparency:\s*reduce\)\s*\{[\s\S]*?\n\}/,
    );
    expect(reducedBlock).not.toBeNull();
    expect(reducedBlock?.[0]).toContain('[data-layout="joined"] .tp-card');
    expect(reducedBlock?.[0]).toContain(
      'html.dark[data-layout="joined"] .tp-card',
    );
    const forcedColorsBlock = css.match(
      /@media\s*\(forced-colors:\s*active\)\s*\{[\s\S]*?\n\}/,
    );
    expect(forcedColorsBlock).not.toBeNull();
    expect(forcedColorsBlock?.[0]).toContain(
      '[data-testid="tray-luchikey-sub-track"]',
    );
    expect(forcedColorsBlock?.[0]).toContain(
      '[data-testid="tray-luchikey-sub-bar"]',
    );
    expect(forcedColorsBlock?.[0]).toContain(
      '[role="tab"][aria-selected="true"]',
    );
    expect(forcedColorsBlock?.[0]).toContain(
      '[data-tray-segmented] button[aria-pressed="true"]',
    );
    expect(forcedColorsBlock?.[0]).toContain(
      '[data-app-row][data-active="true"]',
    );
    expect(forcedColorsBlock?.[0]).toContain("outline: 2px solid Highlight;");
  });
});

describe("TrayPanel & UsageTab translucent glass WCAG AA / 1.4.11 contracts (A-8)", () => {
  const trayPanelTsx = readFileSync(
    resolve(__dirname, "../../src/tray-panel/TrayPanel.tsx"),
    "utf8",
  );
  const usageTabTsx = readFileSync(
    resolve(__dirname, "../../src/tray-panel/UsageTab.tsx"),
    "utf8",
  );

  it("avoids sub-AA translucent glass foreground/fill classes in TrayPanel and UsageTab", () => {
    // 1a: UsageTab balance uses emerald-800 (>= 5.66:1 on light glass card), never emerald-700
    expect(usageTabTsx).not.toContain("text-emerald-700");
    expect(usageTabTsx).toContain("text-emerald-800");

    // 1b: Dark error & exhausted labels use --danger-text (#fca5a5), never dark:text-red-400
    expect(trayPanelTsx).not.toContain("dark:text-red-400");
    expect(usageTabTsx).not.toContain("dark:text-red-400");
    expect(trayPanelTsx).toContain("dark:text-[var(--danger-text)]");
    expect(usageTabTsx).toContain("dark:text-[var(--danger-text)]");

    // 1c: Dark active/direct highlights use --direct-text (#9db4ff), never dark:text-blue-400
    expect(trayPanelTsx).not.toContain("dark:text-blue-400");
    expect(trayPanelTsx).toContain("dark:text-[var(--direct-text)]");

    // 1d: Unselected Config/Usage tab aligns with UsageTab's text-foreground/75
    expect(trayPanelTsx).toContain(
      '"text-foreground/75 hover:text-foreground"',
    );

    // 1e: QuotaMeter dark fills use red-400/#6f95ff (>= 4.2:1 on dark glass track), never opaque red-500/blue-500
    expect(trayPanelTsx).not.toMatch(/dark:bg-red-500(?![/\w-])/);
    expect(trayPanelTsx).not.toMatch(/dark:bg-blue-500(?![/\w-])/);
    expect(trayPanelTsx).toContain("bg-red-600 dark:bg-red-400");
    expect(trayPanelTsx).toContain("bg-blue-600 dark:bg-[#6f95ff]");
    expect(usageTabTsx).toContain("bg-blue-600 dark:bg-[#6f95ff]");
    // B-10: Tray refresh button expands 20px icon hit target to 28px via before:-inset-1 and marks Segmented for forced-colors
    expect(usageTabTsx).toContain("before:absolute before:-inset-1");
    expect(usageTabTsx).toContain('data-tray-segmented=""');
    expect(trayPanelTsx).toContain('data-active={active ? "true" : undefined}');
    expect(trayPanelTsx).toContain('data-testid="tray-sub-search-clear"');

    // 1f: Tray panel imports shared bundled @font-face and keeps >=5.1:1 muted-foreground contrast tokens
    const trayEntryCss = readFileSync(
      resolve(__dirname, "../../src/tray-panel/tray-entry.css"),
      "utf8",
    );
    expect(trayEntryCss).toContain('@import "../styles/lk-fonts.css"');
    expect(trayEntryCss).toContain("--muted-foreground: 225.8 19% 38%;");
    expect(trayEntryCss).toContain("--muted-foreground: 223.3 28% 76%;");
    expect(stylesheet.textContent ?? "").toContain(
      "--tp-chart-accent: #0369a1;",
    );
  });
});
