import { useContext, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { QueryClientContext } from "@tanstack/react-query";
import {
  Check,
  ChevronDown,
  Globe,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
} from "lucide-react";
import luchikeyLogo from "@/assets/icons/luchikey-logo.png";
import { IconCircleButton } from "@/components/luchikey/kit";
import {
  STRIP_CONTROLS_ATTR,
  TITLE_STRIP,
  WindowControlsContext,
} from "@/components/shell/AppPageHeader";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EDITION, RELAY_ORIGINS } from "@/config/edition";
import { HoverTip } from "@/components/ui/hover-tip";
import { useUpdate } from "@/contexts/UpdateContext";
import { relayAccountApi } from "@/lib/api/relayAccount";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { isMac } from "@/lib/platform";
import { toast } from "@/lib/toast";
import {
  ariaShortcut,
  paletteShortcutLabel,
  shortcutLabel,
} from "../hub/useCommandPalette";
import { DRAG_REGION_ATTR, DRAG_REGION_STYLE } from "@/lib/platform";
import { relayQueryKeys } from "../account/queries";
import { useOptionalRelayAccount } from "../account/RelayAccountProvider";
import { formatMirrorDomain } from "../home/toolQuickActions";
import { NoticeBell } from "../notices/NoticeBell";
import { TitleStatusDot } from "../status/HomeStatusRow";
import { StudioMenu } from "../studio/StudioMenu";
import { AccountMenu } from "./AccountMenu";
import { AppearanceMenu } from "./AppearanceMenu";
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
  const queryClient = useContext(QueryClientContext);
  const { hasUpdate, isDismissed } = useUpdate();
  const showUpdateDot = hasUpdate && !isDismissed;
  const relayAccount = useOptionalRelayAccount();
  const signedIn = Boolean(relayAccount?.signedIn);
  const status = relayAccount?.status;
  const mirrorDomain = formatMirrorDomain(
    status?.effectiveOrigin ?? status?.host,
  );
  const availableOrigins =
    status?.availableOrigins && status.availableOrigins.length > 0
      ? status.availableOrigins
      : RELAY_ORIGINS;
  const preferredOrigin = status?.preferredOrigin ?? null;
  const [switchingMirror, setSwitchingMirror] = useState(false);
  const switchingMirrorRef = useRef(false);

  const handleSelectMirror = async (target: string | null) => {
    if (switchingMirrorRef.current || switchingMirror) return;
    if ((target ?? null) === preferredOrigin) return;
    switchingMirrorRef.current = true;
    setSwitchingMirror(true);
    try {
      const nextStatus = await relayAccountApi.setPreferredOrigin(target);
      queryClient?.setQueryData(relayQueryKeys.status, nextStatus);
      void queryClient?.invalidateQueries({ queryKey: relayQueryKeys.status });
      const nextLabel =
        formatMirrorDomain(nextStatus.effectiveOrigin ?? target ?? "")
          ?.display ??
        target ??
        "";
      toast.success(
        target
          ? t("luchikey.shell.mirrorSwitchedTo", { host: nextLabel })
          : t("luchikey.shell.mirrorSwitchedAuto"),
      );
    } catch (err) {
      toast.error(
        t("luchikey.shell.mirrorSwitchFailed", {
          error: relayErrorMessage(t, err),
        }),
      );
    } finally {
      switchingMirrorRef.current = false;
      setSwitchingMirror(false);
    }
  };
  // 自绘窗口按钮时没有系统标题栏，标题条必须能拖（Linux 也强制带上，同 AppPageHeader）
  const dragAttr = windowControls
    ? { "data-tauri-drag-region": true }
    : DRAG_REGION_ATTR;
  const startPadding =
    isMac() && !windowControls ? MAC_TRAFFIC_LIGHTS_PADDING : START_PADDING;
  const settingsLabel = showUpdateDot
    ? t("nav.settingsHasUpdate")
    : t("nav.settings");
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
        {mirrorDomain && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-testid="lk-title-mirror-badge"
                data-origin={mirrorDomain.full}
                disabled={switchingMirror}
                title={t("luchikey.shell.mirrorOriginTip", {
                  host: mirrorDomain.full,
                })}
                aria-label={t("luchikey.shell.mirrorSwitchAria", {
                  host: mirrorDomain.full,
                })}
                className="hidden h-7 max-w-[152px] shrink-0 items-center gap-1 rounded-full bg-[var(--lk-fill)] px-2.5 text-[11.5px] font-semibold text-[var(--lk-ink-2)] motion-safe:transition-colors hover:bg-[var(--lk-line)]/50 hover:text-[var(--lk-ink-1)] disabled:opacity-50 min-[960px]:inline-flex"
              >
                <Globe
                  aria-hidden="true"
                  className="h-3 w-3 shrink-0 text-[var(--lk-ink-3)]"
                />
                <span className="truncate">{mirrorDomain.display}</span>
                <ChevronDown
                  aria-hidden="true"
                  className="h-3 w-3 shrink-0 opacity-70"
                />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[220px]">
              <DropdownMenuItem
                data-testid="lk-mirror-option-auto"
                onSelect={() => void handleSelectMirror(null)}
                className="justify-between gap-2 text-[12px]"
              >
                <span>{t("luchikey.shell.mirrorAutoOption")}</span>
                {!preferredOrigin && (
                  <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {availableOrigins.map((origin) => {
                const parsed = formatMirrorDomain(origin);
                const selected = preferredOrigin === origin;
                return (
                  <DropdownMenuItem
                    key={origin}
                    data-testid={`lk-mirror-option-${parsed?.display ?? origin}`}
                    onSelect={() => void handleSelectMirror(origin)}
                    className="justify-between gap-2 text-[12px]"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-medium">
                        {parsed?.display ?? origin}
                      </span>
                      <span className="truncate font-mono text-[10.5px] text-[var(--lk-ink-3)]">
                        {parsed?.full ?? origin}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      {selected && (
                        <>
                          <span className="rounded bg-[var(--lk-fill)] px-1 py-0.5 text-[10px] leading-none text-[var(--lk-ink-3)]">
                            {t("luchikey.shell.mirrorPinnedHint")}
                          </span>
                          <Check
                            className="h-3.5 w-3.5 shrink-0"
                            aria-hidden="true"
                          />
                        </>
                      )}
                    </span>
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <AccountMenu
          onOpenAccount={onOpenAccount}
          onOpenStatus={onOpenStatus}
        />
        <StudioMenu />
        {onOpenSearch && <SearchButton onOpenSearch={onOpenSearch} />}
        {/* 公告：未读的显示数字，点开看全部公告 */}
        <NoticeBell />
        <LanguageMenu
          className={signedIn ? "hidden min-[1000px]:inline-flex" : undefined}
        />
        <AppearanceMenu />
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
          {showUpdateDot && (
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
