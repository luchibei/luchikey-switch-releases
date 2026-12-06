import { useContext, useEffect, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import {
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import luchikeyLogo from "@/assets/icons/luchikey-logo.png";
import { IconCircleButton } from "@/components/luchikey/kit";
import {
  STRIP_CONTROLS_ATTR,
  TITLE_STRIP,
  WindowControlsContext,
} from "@/components/shell/AppPageHeader";
import { useOptionalTheme } from "@/components/theme-provider";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverTip } from "@/components/ui/hover-tip";
import { EDITION } from "@/config/edition";
import { useUpdate } from "@/contexts/UpdateContext";
import { DRAG_REGION_ATTR, DRAG_REGION_STYLE, isMac } from "@/lib/platform";
import {
  ariaShortcut,
  paletteShortcutLabel,
  shortcutLabel,
} from "../hub/useCommandPalette";
import { NoticeBell } from "../notices/NoticeBell";
import { TitleStatusDot } from "../status/HomeStatusRow";
import { StudioMenu } from "../studio/StudioMenu";
import { AccountMenu } from "./AccountMenu";
import { LanguageMenu } from "./LanguageMenu";

/** 左边留白；macOS 左上角是红绿灯（约 70px），标志往右让开 */
const START_PADDING = 16;
const MAC_TRAFFIC_LIGHTS_PADDING = 80;

/**
 * 只有 macOS 用原生拖拽 CSS（DRAG_REGION_STYLE），那里的按钮要标 no-drag 才点得动；
 * Windows 上不写任何 -webkit-app-region（WebView2 计算拖拽区域会持续占用 CPU，见 platform.ts）
 */
const NO_DRAG_STYLE: CSSProperties = isMac()
  ? ({ WebkitAppRegion: "no-drag" } as CSSProperties)
  : {};

interface TitleStripProps {
  /** 正在看设置：设置钮显示成藏青色 */
  inSettings: boolean;
  onOpenSettings: () => void;
  /** 打开「账号与安全」页（账号菜单里的一项） */
  onOpenAccount?: () => void;
  /** 打开「服务状态」页 */
  onOpenStatus?: () => void;
  /** 打开快捷搜索（Ctrl K）；不给时没有搜索钮 */
  onOpenSearch?: () => void;
  /** 「收起 / 展开钱包栏」（窗口窄、钱包栏已经自动收起时不给，按钮不出现） */
  walletToggle?: { collapsed: boolean; onToggle: () => void };
}

/**
 * 窗口顶上 44px 的标题条：左边标志 + LuchiKey，右边账号胶囊、圆形设置钮、一道分隔线、
 * 窗口按钮（只有应用内画窗口按钮时才有）。整条可以拖动窗口、双击最大化。
 */
export function TitleStrip({
  inSettings,
  onOpenSettings,
  onOpenAccount,
  onOpenStatus,
  onOpenSearch,
  walletToggle,
}: TitleStripProps) {
  const { t } = useTranslation();
  const windowControls = useContext(WindowControlsContext);
  const { hasUpdate } = useUpdate();
  const themeCtx = useOptionalTheme();
  const [systemDark, setSystemDark] = useState<boolean>(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-color-scheme: dark)")?.matches === true,
  );
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    setSystemDark(media.matches);
    const onChange = (event?: MediaQueryListEvent) => {
      setSystemDark(event?.matches ?? media.matches);
    };
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    }
    media.addListener?.(onChange);
    return () => media.removeListener?.(onChange);
  }, []);
  // 自绘窗口按钮时没有系统标题栏，标题条必须能拖（Linux 也强制带上，同 AppPageHeader）
  const dragAttr = windowControls
    ? { "data-tauri-drag-region": true }
    : DRAG_REGION_ATTR;
  const startPadding =
    isMac() && !windowControls ? MAC_TRAFFIC_LIGHTS_PADDING : START_PADDING;
  const settingsLabel = hasUpdate
    ? t("nav.settingsHasUpdate")
    : t("nav.settings");
  const resolvedDark =
    themeCtx != null &&
    (themeCtx.theme === "dark" || (themeCtx.theme === "system" && systemDark));
  const appearanceLabel = t("luchikey.nav.appearance");
  const appearanceIcon =
    themeCtx?.theme === "system" ? Monitor : resolvedDark ? Moon : Sun;
  const walletToggleLabel = walletToggle?.collapsed
    ? t("luchikey.nav.expandWallet")
    : t("luchikey.nav.collapseWallet");

  return (
    <header
      {...dragAttr}
      className="lk-on-window flex shrink-0 items-center justify-between gap-4"
      style={{
        height: TITLE_STRIP.height,
        paddingInlineStart: startPadding,
        // Windows 的窗口按钮贴着窗口右上角（同系统），Linux 的离 6；没有应用内按钮时留 6
        paddingInlineEnd: windowControls
          ? TITLE_STRIP.controlsInset
          : TITLE_STRIP.endPadding,
        ...(DRAG_REGION_STYLE as CSSProperties),
      }}
    >
      {/* 标志和名字不接收指针：按在上面也是在拖窗口 */}
      <span className="pointer-events-none flex shrink-0 items-center gap-2.5">
        <img
          src={luchikeyLogo}
          alt=""
          draggable={false}
          className="h-7 w-7 shrink-0 rounded-[8px] shadow-[0_1px_2px_rgba(14,27,66,0.25)]"
        />
        <span className="whitespace-nowrap text-[15px] font-extrabold tracking-[-0.01em] text-[var(--lk-ink-1)]">
          {EDITION.appName}
        </span>
        {walletToggle && (
          // 标志这一块不接收指针（按着能拖窗口），按钮自己要接
          <span
            className="pointer-events-auto ms-1 inline-flex"
            style={NO_DRAG_STYLE}
          >
            <HoverTip content={walletToggleLabel} disableHoverableContent>
              <IconCircleButton
                aria-label={walletToggleLabel}
                title=""
                aria-expanded={!walletToggle.collapsed}
                icon={walletToggle.collapsed ? PanelLeftOpen : PanelLeftClose}
                variant="ghost"
                size={32}
                onClick={walletToggle.onToggle}
              />
            </HoverTip>
          </span>
        )}
      </span>
      <div
        className="flex min-w-0 shrink items-center gap-1"
        style={NO_DRAG_STYLE}
      >
        {onOpenStatus && <TitleStatusDot onOpenStatus={onOpenStatus} />}
        <AccountMenu
          onOpenAccount={onOpenAccount}
          onOpenStatus={onOpenStatus}
        />
        <StudioMenu />
        {onOpenSearch && <SearchButton onOpenSearch={onOpenSearch} />}
        {/* 公告：未读的显示数字，点开看全部公告 */}
        <NoticeBell />
        <LanguageMenu className="hidden min-[1000px]:inline-flex" />
        {themeCtx && (
          <DropdownMenu>
            <HoverTip content={appearanceLabel} disableHoverableContent>
              <DropdownMenuTrigger asChild>
                <IconCircleButton
                  aria-label={appearanceLabel}
                  title=""
                  icon={appearanceIcon}
                  variant="white"
                />
              </DropdownMenuTrigger>
            </HoverTip>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup
                value={themeCtx.theme}
                onValueChange={(v) =>
                  themeCtx.setTheme(v as "system" | "light" | "dark")
                }
              >
                <DropdownMenuRadioItem value="system">
                  {t("settings.themeSystem")}
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="light">
                  {t("settings.themeLight")}
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="dark">
                  {t("settings.themeDark")}
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <span className="relative ms-1 inline-flex">
          <HoverTip
            content={`${settingsLabel} · ${shortcutLabel(",")}`}
            disableHoverableContent
          >
            <IconCircleButton
              aria-label={settingsLabel}
              aria-keyshortcuts={ariaShortcut(",")}
              title=""
              aria-current={inSettings ? "page" : undefined}
              icon={Settings}
              variant={inSettings ? "primary" : "white"}
              onClick={onOpenSettings}
            />
          </HoverTip>
          {hasUpdate && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -end-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-[color:var(--lk-window)] bg-success"
            />
          )}
        </span>
        {windowControls && (
          <>
            <span
              aria-hidden="true"
              className="mx-2 h-5 w-px shrink-0 bg-[var(--lk-line-strong)]"
            />
            <div {...STRIP_CONTROLS_ATTR} className="flex items-center gap-1">
              {windowControls}
            </div>
          </>
        )}
      </div>
    </header>
  );
}

/** 标题条的搜索钮（公告铃铛前面）：打开快捷搜索，提示里写着快捷键 */
function SearchButton({ onOpenSearch }: { onOpenSearch: () => void }) {
  const { t } = useTranslation();
  const label = t("luchikey.hub.searchButton", {
    shortcut: paletteShortcutLabel(),
  });
  return (
    <span className="ms-1 inline-flex">
      <HoverTip content={label} disableHoverableContent>
        <IconCircleButton
          aria-label={label}
          aria-haspopup="dialog"
          aria-keyshortcuts={isMac() ? "Meta+K" : "Control+K"}
          title=""
          icon={Search}
          variant="white"
          onClick={onOpenSearch}
        />
      </HoverTip>
    </span>
  );
}
