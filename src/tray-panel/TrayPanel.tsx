import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Feather,
  Home,
  KeyRound,
  Loader2,
  LogIn,
  Plus,
  Power,
  RefreshCw,
  Search,
  Settings,
  Wallet,
  X,
} from "lucide-react";
import { AppGlyph } from "@/components/shell/AppGlyph";
import { ProviderIcon } from "@/components/ProviderIcon";
import luchikeyLogo from "@/assets/icons/luchikey-logo.png";
import { QuotaMeter } from "@/components/quota/QuotaMeter";
import { computeQuotaPace, type QuotaPace } from "@/components/quota/quotaPace";
import {
  isLanguage,
  languageFromLocale,
  syncDocumentLanguage,
} from "@/i18n/languages";
import { cn } from "@/lib/utils";
import { reportFrontendError } from "@/lib/frontendLogger";
import { isRelayError, relayAccountApi } from "@/lib/api/relayAccount";
import { formatUsd } from "@/lib/luchikey/format";
import { primarySubscriptionMeter } from "@/lib/luchikey/subscription";
import { isImeComposing } from "@/utils/domUtils";
import {
  extractErrorMessage,
  formatLocalSwitchError,
} from "@/utils/errorUtils";
import type { AppMode } from "@/types/proxy";
import {
  CHANGED_EVENT,
  GLASS_EVENT,
  HIDE_EVENT,
  SHOW_EVENT,
  trayPanelApi,
  type CardRect,
  type PanelApp,
  type PanelLuchikey,
  type PanelPlacement,
  type PanelQuota,
  type PanelRow,
  type PanelTexts,
  type TrayPanelState,
} from "./api";
import { aimingAt, type Point } from "./menuAim";
import { usePanelTheme } from "./usePanelTheme";

const LANGUAGE_KEY = "language";

type TrayI18nHandle = {
  isInitialized?: boolean;
  language?: string;
  resolvedLanguage?: string;
  t: (
    key: string,
    options?: { defaultValue: string; group?: string; percent?: number },
  ) => string;
  on?: (event: string, listener: () => void) => void;
  off?: (event: string, listener: () => void) => void;
};

let loadedI18n: TrayI18nHandle | null = null;
let trayI18nPromise: Promise<void> | null = null;

async function ensureTrayI18n(): Promise<void> {
  if (!trayI18nPromise) {
    trayI18nPromise = (async () => {
      const mod = await import("@/i18n");
      const { i18nReady, syncLanguageFromSettings } = mod;
      await i18nReady;
      loadedI18n = (mod.default as TrayI18nHandle | undefined) ?? null;
      try {
        const stored = window.localStorage.getItem(LANGUAGE_KEY);
        const target = isLanguage(stored)
          ? stored
          : languageFromLocale(navigator.language ?? "");
        await syncLanguageFromSettings(target);
      } catch {
        // 读不到沿用当前语言
      }
    })().catch((error) => {
      trayI18nPromise = null;
      throw error;
    });
  }
  await trayI18nPromise;
}

const LazyUsageTab = lazy(async () => {
  const [, { UsageTab }] = await Promise.all([
    ensureTrayI18n(),
    import("./UsageTab"),
  ]);
  return { default: UsageTab };
});

type Tab = "config" | "usage";
const TAB_KEY = "cc-switch-tray-tab";
/** 使用固定画布时，窗口在一次弹出里的最大高度 */
const CANVAS_MAX_HEIGHT = 760;
/**
 * 主面板最高可以撑满画布：应用行带着额度条，几个应用就能超过 620，
 * 屏幕放得下时不该让最后一行藏在滚动区里（#10034）。屏幕更矮时仍按可用高度收。
 */
const MAIN_MAX_HEIGHT = CANVAS_MAX_HEIGHT;
/** 分开摆时窗口四周留的透明边距，给卡片的阴影（系统窗口阴影已关掉） */
const SHADOW_MARGIN = 16;
const SUB_MAX_HEIGHT = 480;
/** 悬停多久展开子面板；已经展开时换应用不等，只有鼠标正朝子面板移动才暂缓 */
const HOVER_OPEN_MS = 50;
/** 正朝子面板移动时隔这么久再看一次：鼠标停下了或偏离了就切换 */
const AIM_RECHECK_MS = 120;
/**
 * 冷开（还没有上次的内容）时最多等数据这么久：平时几十毫秒就到，首帧就是完整内容；
 * 库被长事务占着（启动期的会话用量导入）时等满就不再等，先出头部和底栏，「退出」不能等它。
 */
const COLD_DATA_WAIT_MS = 100;
/** 鼠标停在主面板里不是应用行的项上（`hovered` 的取值） */
const OTHER_ITEM = "";

const ROW_HOVER = "hover:bg-black/[0.06] dark:hover:bg-white/[0.08]";
const FOCUS_RING = "outline-none focus-visible:ring-2 focus-visible:ring-ring";

function readTab(): Tab {
  try {
    return window.localStorage.getItem(TAB_KEY) === "usage"
      ? "usage"
      : "config";
  } catch {
    return "config";
  }
}

function syncLanguage() {
  try {
    const language = window.localStorage.getItem(LANGUAGE_KEY);
    if (!isLanguage(language)) return;
    syncDocumentLanguage(language);
    if (loadedI18n?.isInitialized && language !== loadedI18n.language) {
      void import("@/i18n")
        .then(({ syncLanguageFromSettings }) =>
          syncLanguageFromSettings(language),
        )
        .catch((error) => {
          reportFrontendError("TrayPanel.changeLanguage", error);
        });
    }
  } catch {
    // 读不到沿用当前语言
  }
}

function reportTrayInvokeError(op: string) {
  return (error: unknown) => {
    reportFrontendError(`TrayPanel.${op}`, error);
  };
}

/** 分开摆时窗口的纵向范围（相对贴图标那条边）。 */
function floatingCanvas(p: PanelPlacement, maxHeight = CANVAS_MAX_HEIGHT) {
  return p.edge === "top"
    ? { top: 0, bottom: Math.min(p.boundsBottom, maxHeight) }
    : { top: Math.max(p.boundsTop, -maxHeight), bottom: 0 };
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

// ─── 额度 ────────────────────────────────────────────────────────────────────

/**
 * 还有多久重置，写短：最多两级（天+小时、小时+分、分），零的那级不写；
 * 不足一分钟按一分钟算，已经过了的不写。
 */
export function formatResetIn(
  iso: string,
  now: Date,
  texts: PanelTexts,
): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime()) || at <= now) return null;
  const totalMinutes = Math.max(
    1,
    Math.floor((at.getTime() - now.getTime()) / 60_000),
  );
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const unit = (template: string, n: number) =>
    template.replace("{n}", String(n));
  const parts =
    days > 0
      ? [
          unit(texts.durationDays, days),
          hours > 0 && unit(texts.durationHours, hours),
        ]
      : hours > 0
        ? [
            unit(texts.durationHours, hours),
            minutes > 0 && unit(texts.durationMinutes, minutes),
          ]
        : [unit(texts.durationMinutes, minutes)];
  return texts.resetsIn.replace(
    "{when}",
    parts.filter(Boolean).join(texts.durationSep),
  );
}

/**
 * 紧凑重置倒计时（如 `1d7h`、`4h47m`、`12m`，与主界面 `countdownStr` 风格一致），
 * 统一列宽、避免挤压进度条；完整本地化文案仍通过 `formatResetIn` 挂在 `title` 上。
 */
export function formatResetCompact(iso: string, now: Date): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime()) || at <= now) return null;
  const totalMinutes = Math.max(
    1,
    Math.floor((at.getTime() - now.getTime()) / 60_000),
  );
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}d${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

function quotaHasReset(
  quota: PanelQuota | null | undefined,
  now: Date,
): boolean {
  if (!quota) return false;
  return quota.lines.some(
    (line) => line.resetsAt && formatResetCompact(line.resetsAt, now),
  );
}

/**
 * 短档名列宽：同一块面板里的各应用 / 各账号共用一个宽度，进度条才对得齐；
 * 按其中最长的短档名放宽（Antigravity 的「Gemini 7d」、Kimi 的「Mo total」），至少 50px。
 * `ch` 按额度网格的字号算，多留 1ch 给粗体。
 */
function shortLabelWidth(quotas: Array<PanelQuota | null | undefined>): string {
  const longest = Math.max(
    0,
    ...quotas.flatMap(
      (quota) => quota?.lines.map((line) => line.shortLabel?.length ?? 0) ?? [],
    ),
  );
  return `max(50px, ${longest + 1}ch)`;
}

/** 进度条画多长：「已用」显示时画已用的部分，同主界面额度条。 */
function barPercent(left: number, showsUsed: boolean | undefined): number {
  return Math.max(showsUsed ? 100 - left : left, 2);
}

/** 托盘面板悬停提示里的进度对比说明 */
function formatTrayPaceHint(
  texts: PanelTexts,
  pace: QuotaPace | null,
): string | null {
  if (!pace) return null;
  const template =
    pace.status === "fast"
      ? (texts.paceFast ?? texts.paceAhead)
      : pace.status === "ahead"
        ? texts.paceAhead
        : pace.status === "behind"
          ? texts.paceBehind
          : texts.paceOnPace;
  if (!template) return null;
  return template
    .replace("{elapsed}", String(pace.elapsedRounded))
    .replace("{diff}", String(Math.abs(pace.deltaPercent)));
}

/** 单行余额（含 0 / 欠费）收进标题行右侧纵向居中展示，省去一整行高度。 */
function singleInlineBalance(quota: PanelQuota | null) {
  if (!quota || quota.note || (quota.resetCredits ?? 0) > 0) return null;
  if (quota.lines.length !== 1) return null;
  const line = quota.lines[0];
  if (line.left != null || !line.emphasis) return null;
  return line;
}

function ResetCreditsBadge({
  count,
  texts,
}: {
  count: number;
  texts: PanelTexts;
}) {
  return (
    <span
      title={texts.resetCredits.replace("{count}", String(count))}
      className="shrink-0 rounded bg-black/[0.06] px-1.5 py-px text-[10.5px] font-medium tabular-nums text-muted-foreground dark:bg-white/[0.1]"
    >
      ↻×{count}
    </span>
  );
}

/** 只给未预警时的数值上绿色（「余额 82.10 CNY」里的金额），和主界面 `TONE_TEXT.normal` 同色。 */
function EmphasizedText({
  text,
  emphasis,
  warn = false,
}: {
  text: string;
  emphasis: string | null;
  warn?: boolean;
}) {
  const at = !warn && emphasis ? text.lastIndexOf(emphasis) : -1;
  if (!emphasis || at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <span className="text-green-800 dark:text-green-400">{emphasis}</span>
      {text.slice(at + emphasis.length)}
    </>
  );
}

/** 托盘面板保持打开时每 30 秒刷新一次当前时刻，跨过重置点后自动隐藏过期倒计时与时间进度线 */
function usePanelClock(active: boolean) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, [active]);
}

function QuotaBlock({
  quota,
  texts,
  now,
  compact = false,
  inlineResetCredits = false,
  reserveResetCol = false,
  labelWidth = "50px",
}: {
  quota: PanelQuota;
  texts: PanelTexts;
  now: Date;
  /** 子面板里：间距更紧 */
  compact?: boolean;
  /** 重置次数已内联到标题行，不再单独占一行 */
  inlineResetCredits?: boolean;
  /** 同面板有其它应用带重置时间时，无重置时间的块也保留第四列让进度条对齐 */
  reserveResetCol?: boolean;
  /** 短档名列宽（`shortLabelWidth`），同一面板共用 */
  labelWidth?: string;
}) {
  const showResetCredits =
    !inlineResetCredits && quota.resetCredits != null && quota.resetCredits > 0;
  if (quota.lines.length === 0 && !quota.note && !showResetCredits) {
    return null;
  }
  const nowMs = now.getTime();
  const display = quota.showsUsed ? "used" : "left";
  // 每档都显示，同主界面卡片（Antigravity 有 4–5 档，截断会丢掉周限）；面板超高时滚动
  const lines = quota.lines.map((line) => {
    const pace = quota.hidePace
      ? null
      : computeQuotaPace({
          left: line.left,
          resetsAt: line.resetsAt,
          windowMs:
            line.windowSeconds != null && line.windowSeconds > 0
              ? line.windowSeconds * 1000
              : null,
          now: nowMs,
          queriedAt: quota.queriedAt,
          display,
        });
    const when = line.resetsAt
      ? formatResetIn(line.resetsAt, now, texts)
      : null;
    const paceHint = formatTrayPaceHint(texts, pace);
    const barTitle = [when, paceHint].filter(Boolean).join(" · ") || undefined;
    return {
      ...line,
      pace,
      barTitle,
      when,
      whenCompact: line.resetsAt
        ? formatResetCompact(line.resetsAt, now)
        : null,
    };
  });
  const allCompactTiers =
    lines.length > 0 &&
    lines.every((line) => line.shortLabel && line.left != null);
  const hasWhen = lines.some((line) => line.when);
  const showResetCol = hasWhen || reserveResetCol;

  if (allCompactTiers) {
    return (
      <div
        data-quota-grid={showResetCol ? "4col" : "3col"}
        className={cn(
          // 字号同短档名，`labelWidth` 里的 ch 才按它算
          "grid items-center gap-x-2 gap-y-1 text-[11.5px]",
          compact ? "mt-1" : "mt-1.5",
        )}
        style={{
          gridTemplateColumns: `${labelWidth} minmax(1.5rem,1fr) 34px${
            showResetCol ? " 60px" : ""
          }`,
        }}
      >
        {lines.map((line, index) => {
          const left = line.left ?? 0;
          const displayPct = Math.round(quota.showsUsed ? 100 - left : left);
          return (
            <div key={index} className="contents">
              <span
                title={line.text}
                className={cn(
                  "truncate text-[11.5px] font-medium",
                  line.warn
                    ? "text-amber-800 dark:text-amber-400"
                    : "text-muted-foreground",
                )}
              >
                {line.shortLabel}
              </span>
              <QuotaMeter
                className="tp-quota"
                percent={barPercent(left, quota.showsUsed)}
                fillClassName={
                  left <= 0
                    ? "bg-red-600 dark:bg-red-400"
                    : line.warn
                      ? "bg-amber-700 dark:bg-amber-500"
                      : "bg-blue-600 dark:bg-[#6f95ff]"
                }
                trackClassName="bg-black/10 dark:bg-white/10"
                pace={line.pace}
                display={display}
                tone={left <= 0 ? "danger" : line.warn ? "warning" : "normal"}
                variant="tray"
                title={line.barTitle}
              />
              <span
                className={cn(
                  "text-right text-[11.5px] font-medium tabular-nums",
                  line.warn
                    ? "text-amber-800 dark:text-amber-400"
                    : "text-foreground/80",
                )}
              >
                {displayPct}%
              </span>
              {showResetCol && (
                <span
                  title={line.barTitle ?? line.when ?? undefined}
                  className="justify-self-end whitespace-nowrap font-mono text-[12px] tabular-nums text-muted-foreground"
                >
                  {line.whenCompact ? `↻${line.whenCompact}` : ""}
                </span>
              )}
            </div>
          );
        })}
        {showResetCredits && (
          <span className="col-span-full text-[11px] text-muted-foreground">
            {texts.resetCredits.replace("{count}", String(quota.resetCredits))}
          </span>
        )}
        {quota.note && (
          <span className="col-span-full text-[11px] text-amber-800 dark:text-amber-400">
            {quota.note}
          </span>
        )}
      </div>
    );
  }

  // 非标准档位（余额、自定义脚本、无短档名数据）：沿用原三列排版
  return (
    <div
      className={cn(
        "grid items-center gap-x-2 gap-y-1",
        hasWhen
          ? "grid-cols-[minmax(0,auto)_minmax(1.5rem,1fr)_auto]"
          : "grid-cols-[minmax(0,auto)_minmax(1.5rem,1fr)]",
        compact ? "mt-1" : "mt-1.5",
      )}
    >
      {lines.map((line, index) => {
        return (
          <div key={index} className="contents">
            <span
              title={line.text}
              className={cn(
                "min-w-0 truncate whitespace-nowrap text-[11.5px] tabular-nums",
                line.warn
                  ? "text-amber-800 dark:text-amber-400"
                  : "text-muted-foreground",
              )}
            >
              <EmphasizedText
                text={line.text}
                emphasis={line.emphasis}
                warn={line.warn}
              />
            </span>
            {line.left == null ? (
              <span />
            ) : (
              <QuotaMeter
                className="tp-quota"
                percent={barPercent(line.left, quota.showsUsed)}
                fillClassName={
                  line.left <= 0
                    ? "bg-red-600 dark:bg-red-400"
                    : line.warn
                      ? "bg-amber-700 dark:bg-amber-500"
                      : "bg-blue-600 dark:bg-blue-400"
                }
                trackClassName="bg-black/10 dark:bg-white/10"
                pace={line.pace}
                display={display}
                tone={
                  line.left <= 0 ? "danger" : line.warn ? "warning" : "normal"
                }
                variant="tray"
                title={line.barTitle}
              />
            )}
            {hasWhen && (
              <span
                title={line.barTitle ?? line.when ?? undefined}
                className="justify-self-end whitespace-nowrap font-mono text-[12px] tabular-nums text-muted-foreground"
              >
                {line.whenCompact ? `↻${line.whenCompact}` : line.when}
              </span>
            )}
          </div>
        );
      })}
      {showResetCredits && (
        <span className="col-span-full text-[11px] text-muted-foreground">
          {texts.resetCredits.replace("{count}", String(quota.resetCredits))}
        </span>
      )}
      {quota.note && (
        <span className="col-span-full text-[11px] text-amber-800 dark:text-amber-400">
          {quota.note}
        </span>
      )}
    </div>
  );
}

/**
 * 单行文字，放不下就省略结尾。同一邮箱的几个账号只有 workspace 名称不同，带名称时反过来
 * 先省略前面的卡片名和邮箱；名称自己就放不下时，也给前面留一点宽度。
 */
function RowText({
  text,
  workspace,
  className,
}: {
  text: string;
  workspace?: string | null;
  className?: string;
}) {
  const split = workspace ? text.lastIndexOf(` · ${workspace}`) : -1;
  if (split < 0) {
    return <span className={cn("truncate", className)}>{text}</span>;
  }
  return (
    <span title={text} className={cn(className, "flex min-w-0")}>
      <span className="truncate">{text.slice(0, split)}</span>
      <span className="max-w-[calc(100%-1.5rem)] shrink-0 truncate whitespace-pre">
        {text.slice(split)}
      </span>
    </span>
  );
}

// ─── 主面板的应用行 ───────────────────────────────────────────────────────────

// 模式名用主界面的模式色（与 ModeTabs 的 MODE_TONE.text 同一组 token），一眼分出直连 / 路由 / 聚合。
const MODE_TEXT: Record<AppMode, string> = {
  direct: "text-direct-text",
  route: "text-route-text",
  stack: "text-stack-text",
};

function extractRowProviderId(rowId: string, app: string): string | undefined {
  for (const prefix of [
    `prov:${app}:`,
    `nav:needs:${app}:`,
    `info:${app}:blocked:`,
    `nav:app:${app}:card:`,
  ]) {
    if (rowId.startsWith(prefix) && rowId.length > prefix.length) {
      return rowId.slice(prefix.length);
    }
  }
  return undefined;
}

function AppRow({
  app,
  texts,
  now,
  active,
  side,
  reserveResetCol,
  labelWidth,
  retryingQuota,
  retryQuotaLabel,
  onRetryQuota,
  onHover,
  onLeave,
  onOpen,
}: {
  app: PanelApp;
  texts: PanelTexts;
  now: Date;
  active: boolean;
  side: "left" | "right";
  reserveResetCol: boolean;
  labelWidth: string;
  retryingQuota?: boolean;
  retryQuotaLabel?: string;
  onRetryQuota?: (appId?: string, providerId?: string) => void;
  onHover: () => void;
  onLeave: () => void;
  onOpen: () => void;
}) {
  const Chevron = side === "left" ? ChevronLeft : ChevronRight;
  const balanceLine = singleInlineBalance(app.quota);
  const resetCredits =
    app.quota?.resetCredits != null && app.quota.resetCredits > 0
      ? app.quota.resetCredits
      : null;
  const quotaFailed = Boolean(
    app.quota && app.quota.lines.length === 0 && app.quota.note,
  );

  const rowButton = (
    <button
      type="button"
      data-app-row={app.app}
      data-active={active ? "true" : undefined}
      data-nav="app"
      onMouseEnter={onHover}
      onMouseLeave={onLeave}
      onClick={onOpen}
      className={cn(
        // 图标 | 名称 | 右侧（余额 + 箭头，纵向居中）；多档额度另起一行铺到箭头下方
        "grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 rounded-[10px] px-2.5 py-2 text-left motion-safe:transition-[background-color,transform] motion-safe:duration-100 motion-safe:enabled:active:scale-[0.985]",
        FOCUS_RING,
        active ? "bg-blue-500/[0.10]" : ROW_HOVER,
      )}
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-black/[0.05] dark:bg-white/[0.08]">
        <AppGlyph app={app.app} size={20} badgeClassName="bg-background" />
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-1.5">
          <span
            className={cn(
              "truncate text-[13.5px] font-semibold",
              active && "text-blue-700 dark:text-[var(--direct-text)]",
            )}
          >
            {app.name}
          </span>
          {app.attention && (
            <span className="shrink-0 rounded bg-amber-500/15 px-1 text-[10px] font-medium text-amber-800 dark:text-amber-400">
              {app.attention}
            </span>
          )}
          {resetCredits != null && (
            <ResetCreditsBadge count={resetCredits} texts={texts} />
          )}
        </span>
        <span
          className={cn(
            "text-xs text-muted-foreground",
            app.currentWorkspace ? "flex whitespace-pre" : "block truncate",
          )}
        >
          {app.addId ? (
            app.addText
          ) : (
            <>
              {app.currentWorkspace ? (
                <RowText
                  text={`${app.current} · ${app.currentWorkspace}`}
                  workspace={app.currentWorkspace}
                />
              ) : (
                app.current
              )}
              {app.current && app.mode && " · "}
              {app.mode && (
                <span className={cn("font-medium", MODE_TEXT[app.modeKind])}>
                  {app.mode}
                </span>
              )}
            </>
          )}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1.5">
        {balanceLine && (
          <span
            title={balanceLine.text}
            className={cn(
              "whitespace-nowrap text-[12px] font-medium tabular-nums",
              balanceLine.warn
                ? "text-amber-800 dark:text-amber-400"
                : "text-green-800 dark:text-green-400",
            )}
          >
            {balanceLine.emphasis}
          </span>
        )}
        {app.addId ? (
          <Plus className="h-4 w-4 shrink-0 text-muted-foreground" />
        ) : (
          <Chevron className="h-4 w-4 shrink-0 text-muted-foreground" />
        )}
      </span>
      {app.quota && !balanceLine && (
        <span className="col-span-2 col-start-2 min-w-0">
          <QuotaBlock
            quota={app.quota}
            now={now}
            texts={texts}
            inlineResetCredits
            reserveResetCol={reserveResetCol}
            labelWidth={labelWidth}
          />
        </span>
      )}
    </button>
  );

  if (!quotaFailed || !onRetryQuota) return rowButton;
  return (
    <div className="flex flex-col">
      {rowButton}
      <div className="flex justify-end px-2.5 pb-1">
        <button
          type="button"
          data-nav="quota-retry"
          data-testid={`tray-quota-retry-${app.app}`}
          disabled={retryingQuota}
          onClick={() => onRetryQuota?.(app.app)}
          className={cn(
            "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-amber-800 hover:bg-amber-500/15 disabled:opacity-50 dark:text-amber-400",
            FOCUS_RING,
          )}
        >
          <RefreshCw
            className={cn(
              "h-3 w-3",
              retryingQuota && "motion-safe:animate-spin",
            )}
          />
          <span>{retryQuotaLabel ?? texts.retry ?? "Retry"}</span>
        </button>
      </div>
    </div>
  );
}

// ─── 子面板 ───────────────────────────────────────────────────────────────────

function matches(row: PanelRow, query: string) {
  const haystack = [row.text, row.provider?.name, row.provider?.hint]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(query);
}

function SubRow({
  row,
  appId,
  texts,
  now,
  reserveResetCol,
  labelWidth,
  checkedText,
  retryingQuota,
  retryQuotaLabel,
  pendingActionId,
  onRetryQuota,
  onAction,
}: {
  row: PanelRow;
  appId: string;
  texts: PanelTexts;
  now: Date;
  reserveResetCol: boolean;
  labelWidth: string;
  checkedText: string | null;
  retryingQuota?: boolean;
  retryQuotaLabel?: string;
  pendingActionId?: string | null;
  onRetryQuota?: (appId?: string, providerId?: string) => void;
  onAction: (id: string) => void;
}) {
  if (row.kind === "separator") {
    return (
      <div className="mx-2 my-1 h-px bg-black/[0.08] dark:bg-white/[0.08]" />
    );
  }
  if (row.kind === "label") {
    return (
      <div className="px-3 py-1 text-[11px] text-muted-foreground">
        {row.text}
      </div>
    );
  }
  const provider = row.provider;
  // workspace 名称可能正好是卡片名里邮箱的一段（me@acme.com 的 acme），带上分隔符再比
  const hintInText = provider?.workspace
    ? ` · ${provider.hint}`
    : provider?.hint;
  const hint =
    provider?.hint && hintInText && !row.text.includes(hintInText)
      ? provider.hint
      : null;
  const inUse = row.checked && provider != null;
  const balanceLine = singleInlineBalance(provider?.quota ?? null);
  const resetCredits =
    provider?.quota?.resetCredits != null && provider.quota.resetCredits > 0
      ? provider.quota.resetCredits
      : null;
  const hasRightCol = inUse || balanceLine != null;
  const hasQuotaBlock = provider?.quota != null && !balanceLine;
  const quotaFailed = Boolean(
    provider?.quota && provider.quota.lines.length === 0 && provider.quota.note,
  );

  const isRowPending = pendingActionId === row.id;
  const isRowDisabled = !row.enabled || pendingActionId != null;

  const rowButton = (
    <button
      type="button"
      data-nav="sub"
      disabled={isRowDisabled}
      aria-busy={isRowPending || undefined}
      onClick={() => onAction(row.id)}
      className={cn(
        // 图标 | 名称 | 右侧（余额 / 使用中，纵向居中）；多档额度另起一行铺到右边缘
        "grid w-full gap-x-2.5 rounded-lg px-2.5 py-1.5 text-left motion-safe:transition-[background-color,transform] motion-safe:duration-100 motion-safe:enabled:active:scale-[0.985]",
        hasRightCol
          ? "grid-cols-[auto_minmax(0,1fr)_auto]"
          : "grid-cols-[auto_minmax(0,1fr)]",
        "items-center",
        FOCUS_RING,
        !isRowDisabled ? ROW_HOVER : "cursor-default opacity-55",
      )}
    >
      <span className="flex h-6 w-6 shrink-0 items-center justify-center">
        {isRowPending ? (
          <Loader2
            aria-hidden="true"
            className="h-4 w-4 text-blue-700 motion-safe:animate-spin dark:text-[var(--direct-text)]"
          />
        ) : row.checked ? (
          <Check
            className="h-4 w-4 text-blue-700 dark:text-[var(--direct-text)]"
            strokeWidth={2.5}
          />
        ) : provider ? (
          <ProviderIcon
            icon={provider.icon ?? undefined}
            name={provider.name}
            color={provider.iconColor ?? undefined}
            size={18}
          />
        ) : null}
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-1.5">
          <RowText
            text={row.text}
            workspace={provider?.workspace}
            className="text-[13px] font-medium"
          />
          {resetCredits != null && (
            <ResetCreditsBadge count={resetCredits} texts={texts} />
          )}
        </span>
        {hint && (
          <RowText
            text={hint}
            workspace={provider?.workspace}
            className="block text-[11px] text-muted-foreground"
          />
        )}
      </span>
      {hasRightCol && (
        <span className="flex shrink-0 items-center gap-1.5">
          {balanceLine && (
            <span
              title={balanceLine.text}
              className={cn(
                "whitespace-nowrap text-[11.5px] font-medium tabular-nums",
                balanceLine.warn
                  ? "text-amber-800 dark:text-amber-400"
                  : "text-green-800 dark:text-green-400",
              )}
            >
              {balanceLine.emphasis}
            </span>
          )}
          {inUse && (
            <span className="text-[11px] font-medium text-blue-700 dark:text-[var(--direct-text)]">
              {checkedText ?? texts.inUse}
            </span>
          )}
        </span>
      )}
      {hasQuotaBlock && provider?.quota && (
        <span className="min-w-0 [grid-column:2/-1]">
          <QuotaBlock
            quota={provider.quota}
            now={now}
            texts={texts}
            compact
            inlineResetCredits
            reserveResetCol={reserveResetCol}
            labelWidth={labelWidth}
          />
        </span>
      )}
    </button>
  );

  if (!quotaFailed || !onRetryQuota) return rowButton;
  return (
    <div className="flex flex-col">
      {rowButton}
      <div className="flex justify-end px-2.5 pb-1">
        <button
          type="button"
          data-nav="sub"
          data-testid={`tray-sub-quota-retry-${row.id}`}
          disabled={retryingQuota}
          onClick={() =>
            onRetryQuota?.(appId, extractRowProviderId(row.id, appId))
          }
          className={cn(
            "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-amber-800 hover:bg-amber-500/15 disabled:opacity-50 dark:text-amber-400",
            FOCUS_RING,
          )}
        >
          <RefreshCw
            className={cn(
              "h-3 w-3",
              retryingQuota && "motion-safe:animate-spin",
            )}
          />
          <span>{retryQuotaLabel ?? texts.retry ?? "Retry"}</span>
        </button>
      </div>
    </div>
  );
}

function SubPanel({
  app,
  texts,
  now,
  query,
  onQuery,
  retryingQuota,
  retryQuotaLabel,
  pendingActionId,
  onRetryQuota,
  onAction,
  searchRef,
}: {
  app: PanelApp;
  texts: PanelTexts;
  now: Date;
  query: string;
  onQuery: (value: string) => void;
  retryingQuota?: boolean;
  retryQuotaLabel?: string;
  pendingActionId?: string | null;
  onRetryQuota?: (appId?: string, providerId?: string) => void;
  onAction: (id: string) => void;
  searchRef: React.RefObject<HTMLInputElement>;
}) {
  const needle = query.trim().toLowerCase();
  // 额度说明已经写在主面板的应用行下面
  const rows = app.rows.filter((row) => !row.id.endsWith(":quota"));
  const shown = needle
    ? rows.filter((row) => row.kind === "provider" && matches(row, needle))
    : rows;
  const providerCount = rows.filter((row) => row.kind === "provider").length;
  const subHasReset = shown.some((row) =>
    quotaHasReset(row.provider?.quota, now),
  );
  const subLabelWidth = shortLabelWidth(
    shown.map((row) => row.provider?.quota),
  );

  return (
    <>
      <div className="shrink-0 px-4 pb-2 pt-3">
        <div className="truncate text-[14px] font-semibold">{app.name}</div>
        <div className="truncate text-xs text-muted-foreground">
          {app.header ?? texts.switchProvider}
        </div>
      </div>
      {providerCount > 4 && (
        <div className="shrink-0 px-3 pb-2">
          <label className="flex items-center gap-2 rounded-lg bg-black/[0.05] px-2.5 py-1.5 focus-within:ring-2 focus-within:ring-ring dark:bg-white/[0.08]">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => onQuery(event.target.value)}
              placeholder={texts.searchPlaceholder}
              className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
              autoCorrect="off"
              autoCapitalize="off"
            />
            {query.length > 0 && (
              <button
                type="button"
                data-testid="tray-sub-search-clear"
                aria-label={texts.close || "Clear"}
                onClick={() => {
                  onQuery("");
                  searchRef.current?.focus();
                }}
                className={cn(
                  "flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-black/[0.08] hover:text-foreground dark:hover:bg-white/[0.12]",
                  FOCUS_RING,
                )}
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </label>
        </div>
      )}
      <div className="tp-scroll min-h-0 flex-1 px-1.5 pb-1.5">
        {shown.length === 0 ? (
          <div className="px-3 py-4 text-center text-xs text-muted-foreground">
            {texts.noMatch}
          </div>
        ) : (
          shown.map((row, index) => (
            <SubRow
              key={`${row.id}-${index}`}
              row={row}
              appId={app.app}
              now={now}
              texts={texts}
              reserveResetCol={subHasReset}
              labelWidth={subLabelWidth}
              checkedText={app.checkedText}
              retryingQuota={retryingQuota}
              retryQuotaLabel={retryQuotaLabel}
              pendingActionId={pendingActionId}
              onRetryQuota={onRetryQuota}
              onAction={onAction}
            />
          ))
        )}
      </div>
    </>
  );
}

function FooterButton({
  icon,
  text,
  title,
  disabled,
  loading,
  onClick,
  className,
}: {
  icon: React.ReactNode;
  text: string;
  title?: string;
  disabled?: boolean;
  loading?: boolean;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      data-nav="footer"
      title={title}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      onClick={onClick}
      className={cn(
        "flex min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] motion-safe:transition-[background-color,transform] motion-safe:duration-100 motion-safe:enabled:active:scale-[0.985]",
        FOCUS_RING,
        disabled || loading ? "cursor-default opacity-55" : ROW_HOVER,
        className,
      )}
    >
      <span className="flex h-5 w-5 shrink-0 items-center justify-center text-muted-foreground">
        {loading ? (
          <Loader2
            aria-hidden="true"
            className="h-4 w-4 motion-safe:animate-spin"
          />
        ) : (
          icon
        )}
      </span>
      <span className="truncate">{text}</span>
    </button>
  );
}

function getFallbackPanelTexts(texts?: PanelTexts | null) {
  const lang = (
    typeof document !== "undefined" ? document.documentElement.lang : ""
  ).toLowerCase();
  const isTw = lang.startsWith("zh-tw") || lang.startsWith("zh-hant");
  const isZh = lang.startsWith("zh");
  return {
    tabsLabel:
      texts?.tabsLabel ||
      (isTw ? "系統匣面板分頁" : isZh ? "托盘面板标签页" : "Tray panel tabs"),
    close: texts?.close || (isTw ? "關閉" : isZh ? "关闭" : "Close"),
    retry: texts?.retry || (isTw ? "重試" : isZh ? "重试" : "Retry"),
    loadFailed:
      texts?.loadFailed ||
      (isTw
        ? "讀取系統匣面板資料失敗"
        : isZh
          ? "读取托盘面板数据失败"
          : "Failed to load tray panel data"),
    actionFailed:
      texts?.actionFailed ||
      (isTw
        ? "操作執行失敗，請重試"
        : isZh
          ? "操作执行失败，请重试"
          : "Action failed, please retry"),
  };
}

// ─── 面板 ─────────────────────────────────────────────────────────────────────

export function TrayPanel() {
  const [nativePlacement, setPlacement] = useState<PanelPlacement | null>(null);
  const [panelVisible, setPanelVisible] = useState(false);
  const [glassUpdate, setGlassUpdate] = useState<Pick<
    PanelPlacement,
    "seq" | "glass"
  > | null>(null);
  const glass =
    glassUpdate && glassUpdate.seq === nativePlacement?.seq
      ? glassUpdate.glass
      : nativePlacement?.glass;
  const layout = nativePlacement?.layout;
  const [pixelRatio, setPixelRatio] = useState(window.devicePixelRatio || 1);
  // 将 CSS 像素换算为原生窗口逻辑像素，适配文本和 WebKit 缩放。
  const coordinateScale =
    nativePlacement &&
    (nativePlacement.platform === "windows" ||
      nativePlacement.platform === "linux")
      ? pixelRatio / nativePlacement.scaleFactor
      : 1;
  const placement = useMemo(
    () =>
      nativePlacement && {
        ...nativePlacement,
        boundsTop: nativePlacement.boundsTop / coordinateScale,
        boundsBottom: nativePlacement.boundsBottom / coordinateScale,
        mainWidth: nativePlacement.mainWidth / coordinateScale,
        subWidth: nativePlacement.subWidth / coordinateScale,
        gap: nativePlacement.gap / coordinateScale,
        radius: nativePlacement.radius / coordinateScale,
      },
    [nativePlacement, coordinateScale],
  );
  const [state, setState] = useState<TrayPanelState | null>(null);
  const [isLoadingState, setIsLoadingState] = useState(true);
  const [storedTab, setTab] = useState<Tab>(readTab);
  // 用量统计功能关着（设置 → 通用）：没有「用量」页，标签条也不用显示
  const usageTabOn = state?.usageEnabled !== false;
  const tab: Tab = usageTabOn ? storedTab : "config";
  const [openApp, setOpenApp] = useState<string | null>(null);
  /** 子面板是从另一个应用换过来的（不是刚展开）：内容做一次很短的淡入 */
  const [swapped, setSwapped] = useState(false);
  const [query, setQuery] = useState("");
  /** 读取错误与变更操作错误严格分离：关闭读取错误仅收起横幅，冷启动无数据时保留显式重试入口 */
  const [readError, setReadError] = useState<string | null>(null);
  const [readErrorDismissed, setReadErrorDismissed] = useState(false);
  const [actionError, setActionError] = useState<{
    message: string;
    retryActionId: string;
  } | null>(null);
  const [retryingQuota, setRetryingQuota] = useState(false);
  const [relaySessionExpired, setRelaySessionExpired] = useState(false);
  const relaySessionExpiredRef = useRef(false);
  relaySessionExpiredRef.current = relaySessionExpired;
  const errorTimerRef = useRef<number | undefined>();
  const [shownCount, setShownCount] = useState(0);
  const [languageTick, setLanguageTick] = useState(0);
  const theme = usePanelTheme(shownCount);
  const queryClient = useQueryClient();

  const mainRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  const subFocusTimer = useRef<number | undefined>(undefined);
  /** 最近几次鼠标位置，判断是不是正朝子面板移动 */
  const trail = useRef<Point[]>([]);
  /** 上次因为「正朝子面板移动」而暂缓切换时的鼠标位置 */
  const aimedAt = useRef<Point | null>(null);
  const hovered = useRef<string | null>(null);
  const lastState = useRef("");
  const layoutFrame = useRef<number | undefined>(undefined);
  const lastLayout = useRef("");
  const placementRef = useRef(placement);
  placementRef.current = placement;
  const openAppRef = useRef(openApp);
  openAppRef.current = openApp;
  /** 已经开始处理的最新一次弹出（`seq`） */
  const shownSeq = useRef(0);
  /** 显示/隐藏代数：begin() 异步等待期间若收到 HIDE_EVENT/blur，不把 panelVisible 写回 true */
  const visibilityGenRef = useRef(0);
  /** 单调递增的读取请求序号：忽略乱序迟到的旧响应，防止把新快照回退为旧值 */
  const refreshSeqRef = useRef(0);
  const prevAccountLabelRef = useRef<string | null>(null);
  const prevAccountBalanceRef = useRef<number | null | undefined>(undefined);
  const [relayAccountEpoch, setRelayAccountEpoch] = useState(0);
  const relayAccountEpochRef = useRef(0);
  const [pendingActionId, setPendingActionId] = useState<string | null>(null);
  const pendingActionRef = useRef<string | null>(null);
  const [confirmingUpdate, setConfirmingUpdate] = useState(false);
  const markHidden = useCallback(() => {
    visibilityGenRef.current += 1;
    setPanelVisible(false);
    setConfirmingUpdate(false);
  }, []);

  useEffect(() => {
    const update = () => setPixelRatio(window.devicePixelRatio || 1);
    // 跨屏时 DPR 可能晚于显示事件更新，固定画布也不一定触发 resize。
    // 每次 DPR 变化后重新订阅，才能继续检测下一次跨屏或 WebView 缩放。
    const media = window.matchMedia?.(`(resolution: ${pixelRatio}dppx)`);
    media?.addEventListener("change", update);
    window.addEventListener("resize", update);
    update();
    return () => {
      media?.removeEventListener("change", update);
      window.removeEventListener("resize", update);
    };
  }, [pixelRatio]);

  const load = useCallback(
    async (options?: { invalidateRelay?: boolean }) => {
      const seq = ++refreshSeqRef.current;
      const startVisGen = visibilityGenRef.current;
      const startAccountEpoch = relayAccountEpochRef.current;
      setIsLoadingState(true);
      try {
        const next = await trayPanelApi.state();
        if (
          seq !== refreshSeqRef.current ||
          startVisGen !== visibilityGenRef.current ||
          startAccountEpoch !== relayAccountEpochRef.current
        ) {
          return;
        }
        const prevLabel = prevAccountLabelRef.current;
        const prevBalance = prevAccountBalanceRef.current;
        const nextLabel = next.luchikey?.signedIn
          ? (next.luchikey.accountLabel ?? "")
          : null;
        const nextBalance = next.luchikey?.signedIn
          ? (next.luchikey.balance ?? null)
          : null;
        prevAccountLabelRef.current = nextLabel;
        prevAccountBalanceRef.current = nextBalance;

        const labelChanged = prevLabel !== null && prevLabel !== nextLabel;
        const balanceChanged =
          prevLabel !== null &&
          prevBalance !== undefined &&
          prevBalance !== nextBalance;

        if (nextLabel === null) {
          setRelaySessionExpired(false);
          if (prevLabel !== null) {
            relayAccountEpochRef.current += 1;
            setRelayAccountEpoch(relayAccountEpochRef.current);
          }
          queryClient.removeQueries({ queryKey: ["tray-panel-relay-status"] });
          queryClient.removeQueries({
            queryKey: ["tray-panel-relay-dashboard"],
          });
          queryClient.removeQueries({
            queryKey: ["tray-panel-relay-subscriptions"],
          });
        } else if (labelChanged) {
          // 账号已切换：先移除旧账号缓存并递增代次，随后 setState 会按新 key 拉取新账号数据，不再误重拉旧账号
          setRelaySessionExpired(false);
          relayAccountEpochRef.current += 1;
          setRelayAccountEpoch(relayAccountEpochRef.current);
          queryClient.removeQueries({ queryKey: ["tray-panel-relay-status"] });
          queryClient.removeQueries({
            queryKey: ["tray-panel-relay-dashboard"],
          });
          queryClient.removeQueries({
            queryKey: ["tray-panel-relay-subscriptions"],
          });
        } else if (
          prevLabel !== null &&
          (options?.invalidateRelay ||
            (balanceChanged && !relaySessionExpiredRef.current))
        ) {
          if (options?.invalidateRelay) {
            setRelaySessionExpired(false);
          }
          void queryClient.invalidateQueries({
            queryKey: ["tray-panel-relay-status"],
          });
          void queryClient.invalidateQueries({
            queryKey: ["tray-panel-relay-dashboard"],
          });
          void queryClient.invalidateQueries({
            queryKey: ["tray-panel-relay-subscriptions"],
          });
        }
        // 收到有效成功响应即解除读取错误（必须在快照相等提前返回之前执行，避免同值刷新后旧错误残留）
        setReadError(null);
        setReadErrorDismissed(false);
        // 额度刷新会连着通知好几次，内容没变就不重新渲染
        const key = JSON.stringify(next);
        if (key === lastState.current) return;
        lastState.current = key;
        setState(next);
      } catch (error) {
        if (
          seq !== refreshSeqRef.current ||
          startVisGen !== visibilityGenRef.current ||
          startAccountEpoch !== relayAccountEpochRef.current
        ) {
          return;
        }
        reportFrontendError("TrayPanel.load", error);
        const fallback = getFallbackPanelTexts(placementRef.current?.texts);
        setReadError(extractErrorMessage(error) || fallback.loadFailed);
        setReadErrorDismissed(false);
      } finally {
        if (seq === refreshSeqRef.current) {
          setIsLoadingState(false);
        }
      }
    },
    [queryClient],
  );

  // 每次弹出：收起子面板、清空搜索，数据另取，热开不让排版等它——取数要读库，启动期的
  // 会话用量导入可能占着库好几秒，等它就是点了没反应。热开先按上次的内容排版显示，
  // 数据到了再更新；冷开最多等 `COLD_DATA_WAIT_MS`。
  // 设置（币种、趋势图样式）也重新读：面板窗口只隐藏不销毁，主窗口改了设置这边收不到。
  const begin = useCallback(
    async (next: PanelPlacement) => {
      // 窗口刚建好时挂载取回的方位可能晚于、也旧于后来的弹出事件：过期的不用，
      // 否则按旧 seq 回报的尺寸会被后端丢掉，Windows 上面板就不显示了。
      if (next.seq <= shownSeq.current) return;
      shownSeq.current = next.seq;
      const visGen = ++visibilityGenRef.current;
      setPanelVisible(true);
      try {
        const stored = window.localStorage.getItem(LANGUAGE_KEY);
        // 配置页文案来自后端，页面语言在这里跟主窗口存的语言对齐；
        // 还没存过语言（首次安装）时和后端托盘文案一样按系统区域选
        const targetLang = isLanguage(stored)
          ? stored
          : languageFromLocale(navigator.language ?? "");
        syncDocumentLanguage(targetLang);
        if (
          stored &&
          (readTab() === "usage" || Boolean(loadedI18n?.isInitialized))
        ) {
          void import("@/i18n").then(({ syncLanguageFromSettings }) =>
            syncLanguageFromSettings(stored),
          );
        }
      } catch {
        // 读不到沿用当前语言
      }
      setOpenApp(null);
      setQuery("");
      setConfirmingUpdate(false);
      const cold = !lastState.current;
      // 热开尊重 TanStack Query staleTime（30s/60s），仅在曾触发 401 软过期时强制重验；账号切换与余额变化仍由 load() 自动刷新
      const loading = load({ invalidateRelay: relaySessionExpiredRef.current });
      void queryClient.invalidateQueries({ queryKey: ["settings"] });
      // 反馈行（切换后的「重启生效」）收起即算看过（后端 `mark_feedback_seen`）：沿用上次
      // 内容时先去掉。缓存键跟着换，收起之后才记下的（还没看过）等数据回来照样显示。
      if (lastState.current) {
        const previous = JSON.parse(lastState.current) as TrayPanelState;
        if (previous.feedback) {
          const cleared = { ...previous, feedback: null };
          lastState.current = JSON.stringify(cleared);
          setState(cleared);
        }
      }
      if (cold) {
        await Promise.race([
          loading,
          new Promise((resolve) =>
            window.setTimeout(resolve, COLD_DATA_WAIT_MS),
          ),
        ]);
        // 等的时候又弹出了一次或窗口已隐藏：按最新状态处理，不把 panelVisible 写回 true
        if (
          shownSeq.current !== next.seq ||
          visibilityGenRef.current !== visGen
        ) {
          return;
        }
      }
      lastLayout.current = "";
      setShownCount((count) => count + 1);
      setPixelRatio(window.devicePixelRatio || 1);
      setPlacement(next);
      if (visibilityGenRef.current === visGen) {
        setPanelVisible(true);
      }
    },
    [load, queryClient],
  );

  // 配置页使用后端下发文本与极简本地字典，不再急切加载主界面 i18n 词包；仅懒加载 UsageTab 时按需初始化
  const luchikeySignedIn = Boolean(state?.luchikey?.signedIn);

  const relayStatusQuery = useQuery({
    queryKey: ["tray-panel-relay-status", relayAccountEpoch],
    queryFn: async () =>
      typeof relayAccountApi.status === "function"
        ? relayAccountApi.status()
        : null,
    // 冷开阶段与 trayPanelApi.state() 并行发起，打破 3 跳串行门控；已登出时由 state?.luchikey?.signedIn 立即关闭
    enabled: panelVisible && (state === null || luchikeySignedIn),
    staleTime: 30_000,
    retry: false,
  });
  const relayStatusError = relayStatusQuery.isError
    ? relayStatusQuery.error
    : null;
  const relayStatusReady =
    !luchikeySignedIn ||
    (!relayStatusQuery.isError &&
      (relayStatusQuery.data !== undefined || !relayStatusQuery.isPending));
  const relayUserId = relayStatusQuery.data?.user?.id ?? null;
  const relayOrigin =
    relayStatusQuery.data?.effectiveOrigin ??
    relayStatusQuery.data?.host ??
    null;

  useEffect(() => {
    if (
      relayStatusError &&
      classifyTrayRelayError(relayStatusError) === "sessionExpired"
    ) {
      setRelaySessionExpired(true);
    }
  }, [relayStatusError]);

  const handleRetryRelayStatus = useCallback(() => {
    setRelaySessionExpired(false);
    void relayStatusQuery.refetch();
  }, [relayStatusQuery]);

  const handleRetryQuota = useCallback(
    (appId?: string, providerId?: string) => {
      if (retryingQuota) return;
      setRetryingQuota(true);
      lastState.current = "";
      void invoke("tray_panel_retry_quota", {
        app: appId ?? null,
        providerId: providerId ?? null,
      })
        .catch(reportTrayInvokeError("tray_panel_retry_quota"))
        .then(() => load({ invalidateRelay: false }))
        .finally(() => {
          setRetryingQuota(false);
        });
    },
    [load, retryingQuota],
  );

  useEffect(() => {
    let disposed = false;
    const offs: Array<() => void> = [];
    syncLanguage();
    const onLanguageChanged = () => setLanguageTick((v) => v + 1);
    const activeI18n = loadedI18n;
    activeI18n?.on?.("languageChanged", onLanguageChanged);
    const onStorage = (event: StorageEvent) => {
      if (event.key === LANGUAGE_KEY) {
        syncLanguage();
        setLanguageTick((v) => v + 1);
      }
    };
    const onBlur = () => markHidden();
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") markHidden();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);
    const safeUnlisten = (off: () => void) => {
      try {
        off();
      } catch {
        // 忽略事件解绑异常
      }
    };
    const registerListener = async (
      subscribe: () => Promise<() => void>,
    ): Promise<void> => {
      const off = await subscribe();
      if (disposed) {
        safeUnlisten(off);
        return;
      }
      offs.push(off);
    };
    void (async () => {
      await Promise.all([
        registerListener(() =>
          listen<Pick<PanelPlacement, "seq" | "glass">>(
            GLASS_EVENT,
            ({ payload }) =>
              setGlassUpdate((current) =>
                current && current.seq > payload.seq ? current : payload,
              ),
          ),
        ),
        registerListener(() =>
          listen<PanelPlacement>(SHOW_EVENT, (event) => {
            void begin(event.payload);
          }),
        ),
        registerListener(() =>
          listen(HIDE_EVENT, () => {
            markHidden();
          }),
        ),
        registerListener(() =>
          listen(CHANGED_EVENT, () => {
            void load({ invalidateRelay: false });
          }),
        ),
      ]);
      if (disposed) return;
      // 第一次弹出时窗口是新建的，事件可能早于这里开始监听
      const pending = await trayPanelApi.placement();
      if (pending && !disposed) void begin(pending);
    })().catch(reportTrayInvokeError("initListeners"));
    return () => {
      disposed = true;
      window.clearTimeout(hoverTimer.current);
      window.clearTimeout(errorTimerRef.current);
      if (scrollRafRef.current !== undefined) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
      activeI18n?.off?.("languageChanged", onLanguageChanged);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      offs.splice(0).forEach(safeUnlisten);
    };
  }, [begin, load, markHidden, queryClient]);

  useLayoutEffect(() => {
    if (!glass || !layout) return;
    document.documentElement.dataset.glass = glass;
    document.documentElement.dataset.layout = layout;
  }, [glass, layout]);

  const apps = state?.apps ?? [];
  const openEntry =
    tab === "config"
      ? apps.find((app) => app.app === openApp && !app.addId)
      : undefined;
  const now = new Date();
  const mainLabelWidth = shortLabelWidth(apps.map((entry) => entry.quota));
  const mainHasReset = apps.some((app) => quotaHasReset(app.quota, now));
  usePanelClock(
    panelVisible &&
      tab === "config" &&
      (mainHasReset ||
        Boolean(
          openEntry?.rows.some((row) =>
            quotaHasReset(row.provider?.quota, now),
          ),
        )),
  );

  /**
   * 量出两块卡片的高度，算好它们在窗口里的位置，回报给后端摆窗口和玻璃。
   * 直接改 DOM 样式（不经 state），量和摆在同一帧里完成。
   */
  const relayout = useCallback(() => {
    const p = placementRef.current;
    const main = mainRef.current;
    if (!p || !main) return;
    const sub = subRef.current;
    const floating = p.layout === "floating";
    const windowsJoined = p.platform === "windows" && !floating;
    const fixedCanvas = floating || windowsJoined;

    const mainHeight = main.getBoundingClientRect().height;
    if (sub) {
      // 两栏以主面板的高度为准，供应商列表在子面板内部滚动。
      // 底部弹出时不能让子面板撑高主面板，否则应用行会移到鼠标下面，反复触发切换。
      sub.style.height = floating ? "" : `${mainHeight}px`;
    }
    const subHeight = sub ? sub.getBoundingClientRect().height : 0;

    const mainTop = p.edge === "top" ? 0 : -mainHeight;
    let subX = p.side === "left" ? 0 : p.mainWidth + p.gap;
    let subTop = mainTop;
    let top: number;
    let bottom: number;
    let mainX: number;
    let width: number;
    if (fixedCanvas) {
      // macOS 和 Windows 在这次弹出期间固定窗口范围，不让展开 / 切换子面板
      // 触发 WebView resize。Windows 的原生窗口区域只露出实际的卡片，其余区域可点击穿透。
      const canvas = floatingCanvas(p, CANVAS_MAX_HEIGHT / coordinateScale);
      top = canvas.top;
      bottom = canvas.bottom;
      mainX = p.side === "left" ? p.subWidth + p.gap : 0;
      width = p.mainWidth + p.gap + p.subWidth;
      if (sub && floating) {
        // 子面板顶边对齐展开的那一行
        const row = openApp
          ? main.querySelector<HTMLElement>(`[data-app-row="${openApp}"]`)
          : null;
        const rowOffset = row
          ? row.getBoundingClientRect().top - main.getBoundingClientRect().top
          : 0;
        subTop = clamp(mainTop + rowOffset - 6, top, bottom - subHeight);
      }
    } else {
      // 两栏（整窗一块背景）：窗口跟着卡片走，不留空
      top = mainTop;
      bottom = mainTop + mainHeight;
      mainX = sub && p.side === "left" ? p.subWidth + p.gap : 0;
      width = sub ? p.mainWidth + p.gap + p.subWidth : p.mainWidth;
    }
    if (floating) {
      top -= SHADOW_MARGIN;
      bottom += SHADOW_MARGIN;
      mainX += SHADOW_MARGIN;
      subX += SHADOW_MARGIN;
      width += SHADOW_MARGIN * 2;
    }

    main.style.left = `${mainX}px`;
    main.style.top = `${mainTop - top}px`;
    const cards: CardRect[] = [
      { x: mainX, y: mainTop - top, width: p.mainWidth, height: mainHeight },
    ];
    if (sub) {
      sub.style.left = `${subX}px`;
      sub.style.top = `${subTop - top}px`;
      cards.push({
        x: subX,
        y: subTop - top,
        width: p.subWidth,
        height: subHeight,
      });
    }

    const layout = {
      seq: p.seq,
      width: width * coordinateScale,
      height: Math.ceil((bottom - top) * coordinateScale),
      offsetX: mainX * coordinateScale,
      offsetY: top * coordinateScale,
      cards: cards.map((card) => ({
        x: card.x * coordinateScale,
        y: card.y * coordinateScale,
        width: card.width * coordinateScale,
        height: card.height * coordinateScale,
      })),
      dark: theme.explicit,
    };
    const key = JSON.stringify(layout);
    if (key === lastLayout.current) return;
    const firstLayout = lastLayout.current === "";
    lastLayout.current = key;
    if (layoutFrame.current !== undefined) {
      window.cancelAnimationFrame(layoutFrame.current);
    }
    layoutFrame.current = undefined;
    if (windowsJoined && !firstLayout) {
      // 先让新列表绘制到固定画布，再扩展原生可见区域，避免先露出未绘制的底色。
      layoutFrame.current = window.requestAnimationFrame(() => {
        layoutFrame.current = window.requestAnimationFrame(() => {
          layoutFrame.current = undefined;
          void Promise.resolve(trayPanelApi.layout(layout)).catch(
            reportTrayInvokeError("layout"),
          );
        });
      });
    } else {
      void Promise.resolve(trayPanelApi.layout(layout)).catch(
        reportTrayInvokeError("layout"),
      );
    }
  }, [openApp, theme.explicit, coordinateScale]);

  useEffect(
    () => () => {
      if (layoutFrame.current !== undefined) {
        window.cancelAnimationFrame(layoutFrame.current);
      }
    },
    [],
  );

  const scrollRafRef = useRef<number | undefined>(undefined);
  const handleScroll = useCallback(() => {
    const p = placementRef.current;
    if (!p || p.layout !== "floating" || !openAppRef.current) return;
    if (scrollRafRef.current !== undefined) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = undefined;
      relayout();
    });
  }, [relayout]);

  useLayoutEffect(() => {
    relayout();
  }, [
    relayout,
    placement,
    state,
    isLoadingState,
    tab,
    openEntry,
    panelVisible,
    readError,
    readErrorDismissed,
    actionError,
    query,
    confirmingUpdate,
  ]);

  useEffect(() => {
    if (!state?.update && confirmingUpdate) {
      setConfirmingUpdate(false);
    }
  }, [state?.update, confirmingUpdate]);

  useEffect(() => {
    const observer = new ResizeObserver(() => relayout());
    if (mainRef.current) observer.observe(mainRef.current);
    if (subRef.current) observer.observe(subRef.current);
    return () => observer.disconnect();
  }, [relayout, openEntry, placement]);

  const action = useCallback((id: string) => {
    if (pendingActionRef.current !== null) return;
    pendingActionRef.current = id;
    setPendingActionId(id);
    window.clearTimeout(errorTimerRef.current);
    void Promise.resolve(trayPanelApi.action(id))
      .then(() => {
        setActionError(null);
      })
      .catch((error) => {
        reportTrayInvokeError("action")(error);
        const fallback = getFallbackPanelTexts(placementRef.current?.texts);
        const t = loadedI18n?.isInitialized
          ? (key: string, opts?: Record<string, unknown>) =>
              loadedI18n!.t(
                key,
                opts as {
                  defaultValue: string;
                  group?: string;
                  percent?: number;
                },
              )
          : undefined;
        setActionError({
          message:
            formatLocalSwitchError(error, t) ||
            extractErrorMessage(error) ||
            fallback.actionFailed,
          retryActionId: id,
        });
        window.clearTimeout(errorTimerRef.current);
        errorTimerRef.current = window.setTimeout(() => {
          setActionError(null);
        }, 8000);
      })
      .finally(() => {
        pendingActionRef.current = null;
        setPendingActionId(null);
      });
  }, []);

  const openSub = useCallback((app: PanelApp | null) => {
    window.clearTimeout(hoverTimer.current);
    window.clearTimeout(subFocusTimer.current);
    const next = app && !app.addId ? app.app : null;
    const previous = openAppRef.current;
    setSwapped(previous !== null && next !== null && previous !== next);
    setOpenApp(next);
    setQuery("");
  }, []);

  useEffect(() => {
    const onMove = (event: MouseEvent) => {
      const points = trail.current;
      points.push({ x: event.clientX, y: event.clientY });
      if (points.length > 3) points.shift();
    };
    window.addEventListener("mousemove", onMove);
    return () => window.removeEventListener("mousemove", onMove);
  }, []);

  /**
   * 子面板开着时换到另一个应用（`null`＝移到了主面板里别的项上，收起子面板）：
   * 鼠标正斜着朝子面板移动（途经别的行）就先不换，隔一会儿再看；鼠标停下了、
   * 偏离了，或本来就是竖着移，立即切换。
   */
  const switchTo = (app: PanelApp | null) => {
    if (hovered.current !== (app?.app ?? OTHER_ITEM)) return;
    const points = trail.current;
    const current = points[points.length - 1];
    const sub = subRef.current?.getBoundingClientRect();
    const side = placementRef.current?.side ?? "right";
    const stopped =
      aimedAt.current !== null &&
      current !== undefined &&
      aimedAt.current.x === current.x &&
      aimedAt.current.y === current.y;
    if (
      !stopped &&
      sub &&
      points.length >= 2 &&
      aimingAt(points[0], current, sub, side)
    ) {
      aimedAt.current = current;
      hoverTimer.current = window.setTimeout(
        () => switchToRef.current(app),
        AIM_RECHECK_MS,
      );
      return;
    }
    aimedAt.current = null;
    openSub(app);
  };
  const switchToRef = useRef(switchTo);
  switchToRef.current = switchTo;

  const hoverApp = (app: PanelApp) => {
    window.clearTimeout(hoverTimer.current);
    hovered.current = app.app;
    aimedAt.current = null;
    if (openApp === app.app) return;
    if (openApp) {
      switchTo(app);
      return;
    }
    hoverTimer.current = window.setTimeout(() => openSub(app), HOVER_OPEN_MS);
  };

  // 和原生菜单一样：移到主面板里别的项（标签、设置、底部按钮）上就收起子面板；
  // 移出整个面板不收，手滑出去再回来不用重新展开
  const hoverOtherItem = (event: React.MouseEvent) => {
    if (!openApp || hovered.current === OTHER_ITEM) return;
    if (!(event.target as HTMLElement).closest("[data-other-item]")) return;
    window.clearTimeout(hoverTimer.current);
    hovered.current = OTHER_ITEM;
    aimedAt.current = null;
    switchTo(null);
  };

  const leaveApp = () => {
    window.clearTimeout(hoverTimer.current);
    hovered.current = null;
  };

  const changeTab = (next: Tab) => {
    setTab(next);
    setOpenApp(null);
    try {
      window.localStorage.setItem(TAB_KEY, next);
    } catch {
      // 记不住也不影响使用
    }
  };

  // 键盘：Esc 逐级退出；← → 收起 / 展开子面板；↑ ↓ 在行之间移动
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inInput = target?.tagName === "INPUT";
      if (event.key === "Escape") {
        if (isImeComposing(event)) return;
        event.preventDefault();
        if (query) setQuery("");
        else if (openApp) {
          const row = mainRef.current?.querySelector<HTMLElement>(
            `[data-app-row="${openApp}"]`,
          );
          openSub(null);
          row?.focus();
        } else {
          markHidden();
          void Promise.resolve(trayPanelApi.hide()).catch(
            reportTrayInvokeError("hide"),
          );
        }
        return;
      }
      if (inInput && event.key === "Enter" && !isImeComposing(event)) {
        const first = subRef.current?.querySelector<HTMLElement>(
          "[data-nav]:not([disabled])",
        );
        if (first) {
          event.preventDefault();
          first.click();
        }
        return;
      }
      if (inInput && (event.key !== "ArrowDown" || isImeComposing(event))) {
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const scope = target?.closest(".tp-card") ?? mainRef.current;
        const items = Array.from(
          scope?.querySelectorAll<HTMLElement>("[data-nav]:not([disabled])") ??
            [],
        );
        if (items.length === 0) return;
        event.preventDefault();
        const index = items.indexOf(target as HTMLElement);
        const step = event.key === "ArrowDown" ? 1 : -1;
        const next =
          index < 0
            ? step > 0
              ? 0
              : items.length - 1
            : (index + step + items.length) % items.length;
        items[next]?.focus();
        return;
      }
      const forward =
        placementRef.current?.side === "left" ? "ArrowLeft" : "ArrowRight";
      const back = forward === "ArrowLeft" ? "ArrowRight" : "ArrowLeft";
      if (event.key === forward && target?.dataset.appRow) {
        const app = apps.find((entry) => entry.app === target.dataset.appRow);
        if (app && !app.addId) {
          event.preventDefault();
          openSub(app);
          window.clearTimeout(subFocusTimer.current);
          subFocusTimer.current = window.setTimeout(() => {
            const first =
              searchRef.current ??
              subRef.current?.querySelector<HTMLElement>(
                "[data-nav]:not([disabled])",
              );
            first?.focus();
          }, 0);
        }
      } else if (
        event.key === back &&
        openApp &&
        subRef.current?.contains(target)
      ) {
        event.preventDefault();
        const row = mainRef.current?.querySelector<HTMLElement>(
          `[data-app-row="${openApp}"]`,
        );
        openSub(null);
        row?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [apps, markHidden, openApp, openSub, query]);

  useEffect(
    () => () => {
      window.clearTimeout(subFocusTimer.current);
    },
    [],
  );

  const radius = placement?.radius ?? 12;
  const joined = placement?.layout === "joined";
  const cornerStyle = (card: "main" | "sub"): CSSProperties => {
    if (!joined || !openEntry) return { borderRadius: radius };
    const mainOnLeft = placement?.side !== "left";
    const leftCard = mainOnLeft ? card === "main" : card === "sub";
    return {
      borderRadius: leftCard
        ? `${radius}px 0 0 ${radius}px`
        : `0 ${radius}px ${radius}px 0`,
    };
  };

  const mainMaxHeight = useMemo(() => {
    if (!placement) return MAIN_MAX_HEIGHT / coordinateScale;
    const room =
      placement.edge === "top" ? placement.boundsBottom : -placement.boundsTop;
    return Math.max(0, Math.min(MAIN_MAX_HEIGHT / coordinateScale, room));
  }, [placement, coordinateScale]);
  const subMaxHeight = useMemo(() => {
    if (!placement) return SUB_MAX_HEIGHT / coordinateScale;
    const room =
      placement.layout === "floating"
        ? floatingCanvas(placement).bottom - floatingCanvas(placement).top
        : placement.boundsBottom - placement.boundsTop;
    return Math.max(0, Math.min(SUB_MAX_HEIGHT / coordinateScale, room));
  }, [placement, coordinateScale]);

  if (!placement) return null;
  const { texts } = placement;
  const fallbackTexts = getFallbackPanelTexts(texts);

  return (
    <div
      className="relative h-full w-full"
      data-platform={placement.platform}
      onMouseDown={(event) => {
        // 点到两块卡片之外的透明处：先收起子面板，再点一次收起面板
        if (event.target !== event.currentTarget) return;
        if (openApp) openSub(null);
        else {
          markHidden();
          void Promise.resolve(trayPanelApi.hide()).catch(
            reportTrayInvokeError("hide"),
          );
        }
      }}
    >
      <div
        ref={mainRef}
        className="tp-card"
        onMouseOver={hoverOtherItem}
        style={{
          width: placement.mainWidth,
          maxHeight: mainMaxHeight,
          ...cornerStyle("main"),
        }}
      >
        <div
          data-other-item
          className="flex shrink-0 items-center gap-2 px-4 pb-2 pt-3"
        >
          <img
            src={luchikeyLogo}
            alt=""
            draggable={false}
            className="h-5 w-5 shrink-0 rounded-md"
          />
          <span className="text-[15px] font-semibold">LuchiKey</span>
          <button
            type="button"
            title={texts.settings}
            aria-label={texts.settings}
            onClick={() => action("nav:settings:general")}
            className={cn(
              "ms-auto flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground",
              FOCUS_RING,
              ROW_HOVER,
            )}
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>

        <div
          data-other-item
          className={cn("shrink-0 px-3 pb-2", !usageTabOn && "hidden")}
        >
          <div
            role="tablist"
            aria-label={fallbackTexts.tabsLabel}
            onKeyDown={(event) => {
              let nextTab: Tab | null = null;
              if (event.key === "Home") {
                nextTab = "config";
              } else if (event.key === "End") {
                nextTab = "usage";
              } else if (
                event.key === "ArrowLeft" ||
                event.key === "ArrowRight"
              ) {
                nextTab = tab === "config" ? "usage" : "config";
              }
              if (!nextTab) return;
              event.preventDefault();
              changeTab(nextTab);
              const tabs =
                event.currentTarget.querySelectorAll<HTMLElement>(
                  '[role="tab"]',
                );
              tabs[nextTab === "config" ? 0 : 1]?.focus();
            }}
            className="relative grid grid-cols-2 rounded-lg bg-black/[0.06] p-0.5 dark:bg-white/[0.08]"
          >
            <span
              aria-hidden="true"
              className="tp-seg-thumb pointer-events-none absolute bottom-0.5 left-0.5 top-0.5 w-[calc(50%-2px)] rounded-md bg-white shadow-sm ring-1 ring-black/[0.08] motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out dark:bg-white/[0.16] dark:ring-white/[0.14]"
              style={{
                transform:
                  tab === "usage"
                    ? "translate3d(100%, 0, 0)"
                    : "translate3d(0, 0, 0)",
              }}
            />
            {(["config", "usage"] as const).map((value) => (
              <button
                key={value}
                id={`tray-tab-${value}`}
                type="button"
                role="tab"
                aria-selected={tab === value}
                aria-controls={`tray-panel-${value}`}
                tabIndex={tab === value ? 0 : -1}
                onClick={() => changeTab(value)}
                className={cn(
                  "relative z-[1] rounded-md py-1 text-xs font-medium motion-safe:transition-colors",
                  FOCUS_RING,
                  tab === value
                    ? "text-foreground"
                    : "text-foreground/75 hover:text-foreground",
                )}
              >
                {value === "config" ? texts.configTab : texts.usageTab}
              </button>
            ))}
          </div>
        </div>

        <div
          id={`tray-panel-${tab}`}
          role={usageTabOn ? "tabpanel" : undefined}
          aria-labelledby={usageTabOn ? `tray-tab-${tab}` : undefined}
          className="tp-scroll min-h-0 flex-1"
          onScroll={handleScroll}
        >
          {actionError && (
            <div
              role="alert"
              data-testid="tray-panel-error"
              className="mx-2.5 mb-1.5 flex items-start justify-between gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-xs text-red-700 dark:text-[var(--danger-text)]"
            >
              <span className="min-w-0 flex-1 break-words">
                {actionError.message}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  data-nav="error"
                  data-testid="tray-panel-error-retry"
                  onClick={() => action(actionError.retryActionId)}
                  className={cn(
                    "rounded px-1.5 py-0.5 text-[11px] font-medium hover:bg-black/10 dark:hover:bg-white/10",
                    FOCUS_RING,
                  )}
                >
                  {fallbackTexts.retry}
                </button>
                <button
                  type="button"
                  data-nav="error"
                  onClick={() => setActionError(null)}
                  aria-label={fallbackTexts.close}
                  className={cn(
                    "shrink-0 rounded p-0.5 hover:bg-black/10 dark:hover:bg-white/10",
                    FOCUS_RING,
                  )}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
          {readError && !readErrorDismissed && (
            <div
              role="alert"
              data-testid={
                actionError ? "tray-panel-read-error" : "tray-panel-error"
              }
              className="mx-2.5 mb-1.5 flex items-start justify-between gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-xs text-red-700 dark:text-[var(--danger-text)]"
            >
              <span className="min-w-0 flex-1 break-words">{readError}</span>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  data-nav="error"
                  onClick={() => setReadErrorDismissed(true)}
                  aria-label={fallbackTexts.close}
                  className={cn(
                    "shrink-0 rounded p-0.5 hover:bg-black/10 dark:hover:bg-white/10",
                    FOCUS_RING,
                  )}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
          {tab === "config" ? (
            <div className="flex flex-col gap-0.5 px-1.5 pb-1.5">
              {/* 仅在读取进行中显示加载动画；冷启失败（含关闭横幅后）保留显式空态/重试按钮，避免死转圈 */}
              {!state &&
                (isLoadingState ? (
                  <div
                    className="flex justify-center py-6"
                    data-testid="tray-panel-loading"
                  >
                    <Loader2 className="h-4 w-4 motion-safe:animate-spin text-muted-foreground" />
                  </div>
                ) : (
                  <div
                    className="flex flex-col items-center justify-center gap-2 py-4"
                    data-testid="tray-panel-empty-fallback"
                  >
                    {readError && readErrorDismissed && (
                      <span className="px-3 text-center text-xs text-muted-foreground">
                        {fallbackTexts.loadFailed}
                      </span>
                    )}
                    <button
                      type="button"
                      data-nav="error"
                      data-testid="tray-panel-retry-load"
                      onClick={() => void load()}
                      className={cn(
                        "rounded-md bg-white px-3 py-1 text-xs font-medium text-foreground shadow-sm hover:bg-white/90 dark:bg-white/[0.16] dark:hover:bg-white/[0.24]",
                        FOCUS_RING,
                      )}
                    >
                      {fallbackTexts.retry}
                    </button>
                  </div>
                ))}
              {state?.update && (
                <div className="flex flex-col gap-1" data-other-item>
                  <button
                    key={state.update.id}
                    type="button"
                    data-nav="update"
                    data-other-item
                    title={state.updateRoutingHint ?? undefined}
                    disabled={pendingActionId !== null}
                    aria-busy={
                      pendingActionId === state.update.id ||
                      pendingActionId === "app_update:install:wait" ||
                      pendingActionId === "app_update:install:now" ||
                      undefined
                    }
                    onClick={() => {
                      if ((state.activeConnections ?? 0) > 0) {
                        setConfirmingUpdate((prev) => !prev);
                      } else {
                        action(state.update!.id);
                      }
                    }}
                    className={cn(
                      "flex items-start gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-blue-700 dark:text-[var(--direct-text)]",
                      FOCUS_RING,
                      pendingActionId !== null
                        ? "cursor-default opacity-55"
                        : ROW_HOVER,
                    )}
                  >
                    {pendingActionId === state.update.id ||
                    pendingActionId === "app_update:install:wait" ||
                    pendingActionId === "app_update:install:now" ? (
                      <Loader2
                        aria-hidden="true"
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 motion-safe:animate-spin"
                      />
                    ) : (
                      <Download className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block">{state.update.text}</span>
                      {state.updateRoutingHint && (
                        <span className="mt-0.5 block text-[11px] font-normal text-amber-800 dark:text-amber-400">
                          {state.updateRoutingHint}
                        </span>
                      )}
                    </span>
                  </button>
                  {confirmingUpdate && (state.activeConnections ?? 0) > 0 && (
                    <div
                      role="region"
                      data-testid="tray-update-confirm"
                      className="mx-1 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2 text-[11.5px] text-foreground"
                    >
                      <p className="m-0 font-medium text-amber-900 dark:text-amber-300">
                        {trayFallbackTexts(
                          document.documentElement.lang || "en",
                        ).updateConfirmTitle(state.activeConnections ?? 1)}
                      </p>
                      <div className="mt-2 flex flex-col gap-1">
                        <button
                          type="button"
                          data-nav="update"
                          data-testid="tray-update-confirm-wait"
                          disabled={pendingActionId !== null}
                          onClick={() => {
                            setConfirmingUpdate(false);
                            action("app_update:install:wait");
                          }}
                          className={cn(
                            "rounded-md bg-blue-600 px-2 py-1 text-left text-[11.5px] font-medium text-white hover:bg-blue-700 disabled:opacity-55",
                            FOCUS_RING,
                          )}
                        >
                          {
                            trayFallbackTexts(
                              document.documentElement.lang || "en",
                            ).updateConfirmWait
                          }
                        </button>
                        <div className="flex gap-1">
                          <button
                            type="button"
                            data-nav="update"
                            data-testid="tray-update-confirm-now"
                            disabled={pendingActionId !== null}
                            onClick={() => {
                              setConfirmingUpdate(false);
                              action("app_update:install:now");
                            }}
                            className={cn(
                              "flex-1 rounded-md bg-black/[0.08] px-2 py-1 text-center text-[11.5px] font-medium hover:bg-black/[0.12] disabled:opacity-55 dark:bg-white/[0.12] dark:hover:bg-white/[0.18]",
                              FOCUS_RING,
                            )}
                          >
                            {
                              trayFallbackTexts(
                                document.documentElement.lang || "en",
                              ).updateConfirmNow
                            }
                          </button>
                          <button
                            type="button"
                            data-nav="update"
                            disabled={pendingActionId !== null}
                            onClick={() => setConfirmingUpdate(false)}
                            className={cn(
                              "rounded-md px-2 py-1 text-[11.5px] text-muted-foreground hover:bg-black/[0.06] disabled:opacity-55 dark:hover:bg-white/[0.08]",
                              FOCUS_RING,
                            )}
                          >
                            {fallbackTexts.close}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
              {state?.problems.map((problem) => (
                <button
                  key={problem.id}
                  type="button"
                  data-nav="problem"
                  data-other-item
                  disabled={pendingActionId !== null}
                  onClick={() => action(problem.id)}
                  className={cn(
                    "flex items-start gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-amber-800 dark:text-amber-400",
                    FOCUS_RING,
                    pendingActionId !== null
                      ? "cursor-default opacity-55"
                      : ROW_HOVER,
                  )}
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{problem.text}</span>
                </button>
              ))}
              {state?.feedback && (
                <div className="px-2.5 py-1 text-[11.5px] text-muted-foreground">
                  {state.feedback}
                </div>
              )}
              {state?.luchikey && (
                <LuchikeyTrayCard
                  luchikey={state.luchikey}
                  visible={panelVisible}
                  relayUserId={relayUserId}
                  relayOrigin={relayOrigin}
                  relayStatusReady={relayStatusReady}
                  relayStatusError={relayStatusError}
                  relaySessionExpired={relaySessionExpired}
                  onRelaySessionExpired={() => setRelaySessionExpired(true)}
                  onRetryRelayStatus={handleRetryRelayStatus}
                  languageTick={languageTick}
                  onAction={action}
                />
              )}
              {apps.map((app) => (
                <AppRow
                  key={app.app}
                  app={app}
                  now={now}
                  texts={texts}
                  active={openEntry?.app === app.app}
                  side={placement.side}
                  reserveResetCol={mainHasReset}
                  labelWidth={mainLabelWidth}
                  retryingQuota={retryingQuota}
                  retryQuotaLabel={translateTrayKey(
                    "luchikey.shell.tray.retryQuota",
                    {
                      defaultValue: trayFallbackTexts(
                        document.documentElement.lang || "en",
                      ).retryQuota,
                    },
                  )}
                  onRetryQuota={handleRetryQuota}
                  onHover={() => hoverApp(app)}
                  onLeave={leaveApp}
                  onOpen={() =>
                    app.addId
                      ? action(app.addId)
                      : openSub(openApp === app.app ? null : app)
                  }
                />
              ))}
            </div>
          ) : (
            <Suspense
              fallback={
                <div className="flex h-40 items-center justify-center text-muted-foreground">
                  <Loader2 className="h-4 w-4 motion-safe:animate-spin" />
                </div>
              }
            >
              <LazyUsageTab
                refreshKey={shownCount}
                visible={panelVisible && tab === "usage"}
                luchikeySignedIn={Boolean(state?.luchikey?.signedIn)}
                luchikeyAccountLabel={state?.luchikey?.accountLabel ?? null}
                luchikeyUserId={relayUserId}
                luchikeyOrigin={relayOrigin}
                relayStatusReady={relayStatusReady}
                relayStatusError={relayStatusError}
                relaySessionExpired={relaySessionExpired}
                onRelaySessionExpired={() => setRelaySessionExpired(true)}
                onRetryRelayStatus={handleRetryRelayStatus}
                onAction={action}
              />
            </Suspense>
          )}
        </div>

        <div
          data-other-item
          className="shrink-0 border-t border-black/[0.08] px-1.5 py-1.5 dark:border-white/[0.08]"
        >
          {/* 开关要显示当前是否开着，数据到了再出 */}
          {state && (
            <button
              type="button"
              data-nav="footer"
              role="switch"
              aria-checked={state.lightweight}
              disabled={pendingActionId !== null}
              aria-busy={pendingActionId === "lightweight_mode" || undefined}
              onClick={() => action("lightweight_mode")}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px]",
                FOCUS_RING,
                pendingActionId !== null
                  ? "cursor-default opacity-55"
                  : ROW_HOVER,
              )}
            >
              <span className="flex h-5 w-5 shrink-0 items-center justify-center text-muted-foreground">
                {pendingActionId === "lightweight_mode" ? (
                  <Loader2
                    aria-hidden="true"
                    className="h-4 w-4 motion-safe:animate-spin"
                  />
                ) : (
                  <Feather className="h-4 w-4" />
                )}
              </span>
              <span className="flex-1">{texts.lightweightMode}</span>
              <span
                aria-hidden="true"
                className={cn(
                  "tp-switch-track relative h-[18px] w-8 shrink-0 rounded-full border motion-safe:transition-colors",
                  state.lightweight
                    ? "border-blue-600 bg-blue-600 dark:border-[#3f6fea] dark:bg-[#3f6fea]"
                    : "border-[#747e9b] bg-[#747e9b] dark:border-[#838daa] dark:bg-[#838daa]",
                )}
              >
                <span
                  className={cn(
                    "tp-switch-thumb absolute left-[1px] top-[1px] h-[14px] w-[14px] rounded-full bg-white shadow motion-safe:transition-transform",
                    state.lightweight ? "translate-x-[14px]" : "translate-x-0",
                  )}
                />
              </span>
            </button>
          )}
          <div className="flex">
            <FooterButton
              className="flex-1"
              icon={<ExternalLink className="h-4 w-4" />}
              text={texts.openMain}
              disabled={pendingActionId !== null}
              loading={pendingActionId === "show_main"}
              onClick={() => action("show_main")}
            />
            <FooterButton
              icon={<Power className="h-4 w-4" />}
              text={texts.quit}
              title={state?.quitHint ?? undefined}
              disabled={pendingActionId !== null}
              loading={pendingActionId === "quit"}
              onClick={() => action("quit")}
            />
          </div>
        </div>
      </div>

      {openEntry && (
        <div
          ref={subRef}
          className="tp-card tp-sub"
          data-side={placement.side}
          data-swap={swapped || undefined}
          onMouseEnter={() => window.clearTimeout(hoverTimer.current)}
          style={{
            width: placement.subWidth,
            maxHeight: joined ? mainMaxHeight : subMaxHeight,
            ...cornerStyle("sub"),
          }}
        >
          <SubPanel
            key={openEntry.app}
            app={openEntry}
            now={now}
            texts={texts}
            query={query}
            onQuery={setQuery}
            retryingQuota={retryingQuota}
            retryQuotaLabel={translateTrayKey(
              "luchikey.shell.tray.retryQuota",
              {
                defaultValue: trayFallbackTexts(
                  document.documentElement.lang || "en",
                ).retryQuota,
              },
            )}
            pendingActionId={pendingActionId}
            onRetryQuota={handleRetryQuota}
            onAction={action}
            searchRef={searchRef}
          />
        </div>
      )}
    </div>
  );
}

type TrayRelayErrorKind = "sessionExpired" | "credentialStoreBusy" | "generic";

function classifyTrayRelayError(error: unknown): TrayRelayErrorKind {
  if (isRelayError(error)) {
    if (error.kind === "sessionExpired" || error.status === 401) {
      return "sessionExpired";
    }
    if (error.reason === "credential_store_transient") {
      return "credentialStoreBusy";
    }
  }
  return "generic";
}

function quickLinkIcon(id: string) {
  if (id.endsWith(":lkKeys")) return KeyRound;
  if (id.endsWith(":lkWallet")) return Wallet;
  if (id.endsWith(":lkStatus")) return Activity;
  return Home;
}

function subscriptionBarColor(remainingPercent: number): string {
  if (remainingPercent <= 0) return "bg-red-600 dark:bg-red-400";
  if (remainingPercent <= 20) return "bg-amber-700 dark:bg-amber-500";
  return "bg-blue-600 dark:bg-[#6f95ff]";
}

function trayFallbackTexts(locale: string) {
  const lower = locale.toLowerCase();
  const isTw = lower.startsWith("zh-tw") || lower.startsWith("zh-hant");
  const isZh = lower.startsWith("zh");
  return {
    todayCost: isTw ? "今日花費" : isZh ? "今日花费" : "Today's spend",
    subscriptionLeft: (group: string, percent: number) =>
      isTw
        ? `${group} 剩 ${percent}%`
        : isZh
          ? `${group} 剩 ${percent}%`
          : `${group} ${percent}% left`,
    subscriptionExhausted: (group: string) =>
      isTw
        ? `${group} 已用完`
        : isZh
          ? `${group} 已用完`
          : `${group} exhausted`,
    relayLoadFailed: isTw
      ? "中轉站資料載入失敗"
      : isZh
        ? "中转站数据加载失败"
        : "Failed to load relay stats",
    credentialStoreBusy: isTw
      ? "系統憑證庫暫時忙碌，請稍後重試"
      : isZh
        ? "系统凭据库暂时忙，请稍后重试"
        : "Keychain busy, please retry",
    sessionExpired: isTw
      ? "登入已過期"
      : isZh
        ? "登录已过期"
        : "Session expired",
    reSignIn: isTw ? "重新登入" : isZh ? "重新登录" : "Sign in",
    retry: isTw ? "重試" : isZh ? "重试" : "Retry",
    retryQuota: isTw
      ? "重試查詢額度"
      : isZh
        ? "重试查询额度"
        : "Retry quota check",
    updateConfirmTitle: (count: number) =>
      isTw
        ? `目前有 ${count} 個活躍對話，直接重啟將中斷連線`
        : isZh
          ? `当前有 ${count} 个活跃对话，直接重启将中断连接`
          : `${count} active chat(s) running; restarting now will interrupt them`,
    updateConfirmWait: isTw
      ? "等待目前對話完成後自動重啟"
      : isZh
        ? "等待当前对话完成后自动重启"
        : "Wait for active chats, then restart",
    updateConfirmNow: isTw ? "立即重啟" : isZh ? "立即重启" : "Restart now",
  };
}

function translateTrayKey(
  key: string,
  options: { defaultValue: string; group?: string; percent?: number },
): string {
  if (!loadedI18n?.isInitialized) return options.defaultValue;
  return loadedI18n.t(key, options);
}

/** 托盘面板顶部的 LuchiKey 账号余额、今日花费/订阅余量与快捷导航卡（遵循 Apple HIG 紧凑层级） */
function LuchikeyTrayCard({
  luchikey,
  visible,
  relayUserId,
  relayOrigin,
  relayStatusReady,
  relayStatusError,
  relaySessionExpired,
  onRelaySessionExpired,
  onRetryRelayStatus,
  languageTick,
  onAction,
}: {
  luchikey: PanelLuchikey;
  visible: boolean;
  relayUserId: number | null;
  relayOrigin: string | null;
  relayStatusReady: boolean;
  relayStatusError: unknown;
  relaySessionExpired: boolean;
  onRelaySessionExpired: () => void;
  onRetryRelayStatus: () => void;
  languageTick: number;
  onAction: (id: string) => void;
}) {
  // 通过父级 languageTick 感知语言与词包就绪变化，避免在 i18n 异步加载前调用 useTranslation() 造成 Hooks 顺序不一致
  void languageTick;
  const docLang =
    typeof document !== "undefined" ? document.documentElement.lang : "";
  const locale = loadedI18n?.isInitialized
    ? loadedI18n.resolvedLanguage || loadedI18n.language || docLang || "en"
    : docLang || "en";
  const fallback = trayFallbackTexts(locale);
  const cacheIdentity =
    relayUserId !== null ? `u:${relayUserId}` : (luchikey.accountLabel ?? "");
  const cacheOrigin = relayOrigin ?? "";
  const needDashboard =
    visible &&
    luchikey.signedIn &&
    relayStatusReady &&
    !relaySessionExpired &&
    luchikey.todayCost == null;
  const needSubscriptions =
    visible &&
    luchikey.signedIn &&
    relayStatusReady &&
    !relaySessionExpired &&
    luchikey.subscriptionRemainingPercent == null;
  const dashboardQuery = useQuery({
    queryKey: ["tray-panel-relay-dashboard", cacheIdentity, cacheOrigin],
    queryFn: () => relayAccountApi.dashboard(),
    enabled: needDashboard,
    staleTime: 60_000,
    retry: false,
  });
  const subscriptionsQuery = useQuery({
    queryKey: ["tray-panel-relay-subscriptions", cacheIdentity, cacheOrigin],
    // 托盘专用只读命令（避免经由被 ipc_guard 拦截的通用 relay_call）
    queryFn: () => trayPanelApi.relaySubscriptionsSummary(),
    enabled: needSubscriptions,
    staleTime: 60_000,
    retry: false,
  });

  const activeError =
    relayStatusError ??
    (dashboardQuery.isError ? dashboardQuery.error : null) ??
    (subscriptionsQuery.isError ? subscriptionsQuery.error : null);
  const errorKind: TrayRelayErrorKind | null = relaySessionExpired
    ? "sessionExpired"
    : activeError
      ? classifyTrayRelayError(activeError)
      : null;

  useEffect(() => {
    if (
      activeError &&
      classifyTrayRelayError(activeError) === "sessionExpired"
    ) {
      onRelaySessionExpired();
    }
  }, [activeError, onRelaySessionExpired]);

  const handleRetryRelay = () => {
    onRetryRelayStatus();
    if (dashboardQuery.isError) void dashboardQuery.refetch();
    if (subscriptionsQuery.isError) void subscriptionsQuery.refetch();
  };

  const balanceValue =
    luchikey.balance ?? dashboardQuery.data?.availableBalance ?? null;
  const balanceText =
    luchikey.signedIn && balanceValue !== null
      ? formatUsd(balanceValue, locale)
      : null;
  const todayCost =
    luchikey.todayCost ?? dashboardQuery.data?.todayActualCost ?? null;
  const subMeter = useMemo(() => {
    if (
      luchikey.subscriptionLabel &&
      luchikey.subscriptionRemainingPercent != null
    ) {
      const remainingPercent = Math.max(
        0,
        Math.min(100, Math.round(luchikey.subscriptionRemainingPercent)),
      );
      return {
        groupName: luchikey.subscriptionLabel,
        remainingPercent,
        usedPercent: 100 - remainingPercent,
      };
    }
    return subscriptionsQuery.data
      ? primarySubscriptionMeter(subscriptionsQuery.data)
      : null;
  }, [
    luchikey.subscriptionLabel,
    luchikey.subscriptionRemainingPercent,
    subscriptionsQuery.data,
  ]);

  const subExhausted = Boolean(subMeter && subMeter.remainingPercent <= 0);
  const relayErrorMessage =
    errorKind === "sessionExpired"
      ? translateTrayKey("luchikey.shell.tray.sessionExpired", {
          defaultValue: fallback.sessionExpired,
        })
      : errorKind === "credentialStoreBusy"
        ? translateTrayKey("luchikey.shell.tray.credentialStoreBusy", {
            defaultValue: fallback.credentialStoreBusy,
          })
        : translateTrayKey("luchikey.shell.tray.relayLoadFailed", {
            defaultValue: fallback.relayLoadFailed,
          });

  return (
    <div
      data-testid="tray-luchikey-card"
      className="mx-1 mb-1 rounded-xl bg-black/[0.035] p-2 ring-1 ring-inset ring-black/[0.06] dark:bg-white/[0.055] dark:ring-white/[0.08]"
    >
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <img
            src={luchikeyLogo}
            alt=""
            draggable={false}
            className="h-4 w-4 shrink-0 rounded-[4px]"
          />
          <span className="truncate text-[12px] font-semibold text-foreground">
            {luchikey.accountLabel || "LuchiKey"}
          </span>
        </div>
        {balanceText && (
          <span
            data-testid="tray-luchikey-balance"
            className="shrink-0 text-[12px] font-bold tabular-nums text-emerald-800 dark:text-emerald-400"
          >
            {balanceText}
          </span>
        )}
      </div>
      {luchikey.signedIn && (todayCost !== null || subMeter) && (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-0.5 text-[11px] text-muted-foreground">
          {todayCost !== null && (
            <span
              data-testid="tray-luchikey-today-cost"
              className="tabular-nums"
            >
              {`${translateTrayKey("luchikey.shell.tray.todayCost", { defaultValue: fallback.todayCost })} ${formatUsd(todayCost, locale)}`}
            </span>
          )}
          {subMeter && (
            <span
              data-testid="tray-luchikey-sub-meter"
              className="inline-flex min-w-0 items-center gap-1.5"
            >
              <span
                className={cn(
                  "truncate tabular-nums",
                  subExhausted &&
                    "font-medium text-red-700 dark:text-[var(--danger-text)]",
                )}
              >
                {subExhausted
                  ? translateTrayKey(
                      "luchikey.shell.tray.subscriptionExhausted",
                      {
                        group: subMeter.groupName,
                        defaultValue: fallback.subscriptionExhausted(
                          subMeter.groupName,
                        ),
                      },
                    )
                  : translateTrayKey("luchikey.shell.tray.subscriptionLeft", {
                      group: subMeter.groupName,
                      percent: subMeter.remainingPercent,
                      defaultValue: fallback.subscriptionLeft(
                        subMeter.groupName,
                        subMeter.remainingPercent,
                      ),
                    })}
              </span>
              <span
                data-testid="tray-luchikey-sub-track"
                data-exhausted={subExhausted ? "true" : undefined}
                className={cn(
                  "h-1.5 w-10 shrink-0 overflow-hidden rounded-full",
                  subExhausted
                    ? "bg-red-500/25 ring-1 ring-inset ring-red-500/50 dark:bg-red-500/30 dark:ring-red-400/50"
                    : "bg-black/10 dark:bg-white/15",
                )}
              >
                <span
                  data-testid="tray-luchikey-sub-bar"
                  data-exhausted={subExhausted ? "true" : undefined}
                  className={cn(
                    "block h-full rounded-full",
                    !subExhausted && "min-w-[3px]",
                    subscriptionBarColor(subMeter.remainingPercent),
                  )}
                  style={{
                    width: subExhausted
                      ? "100%"
                      : `${subMeter.remainingPercent}%`,
                  }}
                />
              </span>
            </span>
          )}
        </div>
      )}
      {luchikey.signedIn && errorKind && (
        <div
          role="status"
          data-testid="tray-luchikey-relay-error"
          data-error-kind={errorKind}
          className="mt-1.5 flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-800 dark:text-amber-300"
        >
          <span className="flex min-w-0 items-center gap-1">
            <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{relayErrorMessage}</span>
          </span>
          {errorKind === "sessionExpired" ? (
            <button
              type="button"
              data-nav="luchikey"
              data-other-item
              data-testid="tray-relay-relogin"
              onClick={() => onAction("nav:page:lkHome")}
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-md bg-white/80 px-1.5 py-0.5 text-[10.5px] font-semibold text-foreground shadow-sm hover:bg-white dark:bg-white/[0.14] dark:hover:bg-white/[0.22]",
                FOCUS_RING,
              )}
            >
              <LogIn className="h-3 w-3" aria-hidden="true" />
              <span>
                {translateTrayKey("luchikey.shell.tray.reSignIn", {
                  defaultValue: fallback.reSignIn,
                })}
              </span>
            </button>
          ) : (
            <button
              type="button"
              data-nav="luchikey"
              data-other-item
              data-testid="tray-relay-retry"
              onClick={handleRetryRelay}
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-md bg-white/80 px-1.5 py-0.5 text-[10.5px] font-semibold text-foreground shadow-sm hover:bg-white dark:bg-white/[0.14] dark:hover:bg-white/[0.22]",
                FOCUS_RING,
              )}
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              <span>
                {translateTrayKey("luchikey.shell.tray.retry", {
                  defaultValue: fallback.retry,
                })}
              </span>
            </button>
          )}
        </div>
      )}
      {luchikey.quickLinks.length > 0 && (
        <div className="mt-1.5 grid grid-cols-2 gap-1">
          {luchikey.quickLinks.map((link) => {
            const Icon = quickLinkIcon(link.id);
            return (
              <button
                key={link.id}
                type="button"
                data-nav="luchikey"
                data-other-item
                onClick={() => onAction(link.id)}
                className={cn(
                  "flex items-center gap-1.5 rounded-lg bg-white/75 px-2 py-1 text-left text-[11.5px] font-medium text-foreground/90 shadow-[0_0.5px_1px_rgba(0,0,0,0.06)] motion-safe:transition-[background-color,transform] motion-safe:duration-100 hover:bg-white motion-safe:active:scale-[0.98] dark:bg-white/[0.08] dark:hover:bg-white/[0.14]",
                  FOCUS_RING,
                )}
              >
                <Icon className="h-3 w-3 shrink-0 text-muted-foreground" />
                <span className="truncate">{link.text}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
