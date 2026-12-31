import { invoke } from "@tauri-apps/api/core";
import type { RelaySubscription } from "@/lib/api/relaySubscriptions";
import type { AppId } from "@/lib/api/types";
import type { AppMode } from "@/types/proxy";

/** 面板文案（后端 `tray_panel::PanelTexts`），随方位一起下发。 */
export interface PanelTexts {
  switchProvider: string;
  searchPlaceholder: string;
  inUse: string;
  noMatch: string;
  openMain: string;
  quit: string;
  settings: string;
  lightweightMode: string;
  openPanel: string;
  configTab: string;
  usageTab: string;
  /** 某一档还有多久重置：`{when}` 是下面几个单位拼出的时长 */
  resetsIn: string;
  /** 时长单位：`{n}` 是数字；最多取两级，中间用 `durationSep` 隔开 */
  durationDays: string;
  durationHours: string;
  durationMinutes: string;
  durationSep: string;
  /** 可用的额度重置次数：`{count}` */
  resetCredits: string;
  tabsLabel?: string;
  close?: string;
  retry?: string;
  loadFailed?: string;
  actionFailed?: string;
  /** 额度时间进度对比提示：`{elapsed}` 时间已过百分比，`{diff}` 差值百分点 */
  paceBehind?: string;
  paceAhead?: string;
  paceFast?: string;
  paceOnPace?: string;
}

export interface PanelLink {
  id: string;
  text: string;
}

export interface PanelQuotaLine {
  text: string;
  /** 托盘面板专用的紧凑短档名（如 `5h`、`7d`、`30d`、`Gemini`、`Claude`） */
  shortLabel?: string | null;
  /** 剩余百分比；余额这种没有总额的为空 */
  left: number | null;
  warn: boolean;
  /** 这一档什么时候重置（ISO 8601） */
  resetsAt: string | null;
  /** 这一档的周期总秒数（用于绘制时间进度闸刀）；非周期档位缺省 */
  windowSeconds?: number | null;
  /** `text` 里要突出的数值（余额金额，含 0 / 欠费；以及未预警时的 Key 限额金额） */
  emphasis: string | null;
}

export interface PanelQuota {
  lines: PanelQuotaLine[];
  note: string | null;
  /** ChatGPT 订阅（Codex）可用的额度重置次数 */
  resetCredits: number | null;
  /** 百分比是否按「已用」展示 */
  showsUsed?: boolean;
  /** 是否隐藏时间进度基准线和悬停提示（设置里关闭了「显示额度消耗节奏」时为 true） */
  hidePace?: boolean;
  /** 本份额度数据的查询时间戳（Unix 毫秒），用于把时间进度锚定到查询时刻 */
  queriedAt?: number | null;
}

export interface PanelProvider {
  name: string;
  hint: string | null;
  /** `hint` 里的 ChatGPT workspace 名称；只有同一邮箱登录了多个 workspace 时才有 */
  workspace?: string | null;
  icon: string | null;
  iconColor: string | null;
  quota: PanelQuota | null;
}

export interface PanelRow {
  kind: "provider" | "check" | "item" | "label" | "separator";
  id: string;
  text: string;
  enabled: boolean;
  checked: boolean;
  provider: PanelProvider | null;
}

export interface PanelApp {
  app: AppId;
  name: string;
  current: string | null;
  /** 有同名的卡时，在用的是哪个 ChatGPT workspace */
  currentWorkspace?: string | null;
  mode: string;
  modeKind: AppMode;
  header: string | null;
  /** 勾着的那行写什么；为空时写「使用中」 */
  checkedText: string | null;
  attention: string | null;
  quota: PanelQuota | null;
  addId: string | null;
  addText: string;
  rows: PanelRow[];
}

/** 托盘面板顶部的 LuchiKey 账号与余额摘要（后端 `tray::PanelLuchikey`） */
export interface PanelLuchikey {
  signedIn: boolean;
  accountLabel: string | null;
  balance: number | null;
  /** 可选：今日中转站花费（美元） */
  todayCost?: number | null;
  /** 可选：主订阅分组名 */
  subscriptionLabel?: string | null;
  /** 可选：主订阅剩余比例（0-100） */
  subscriptionRemainingPercent?: number | null;
  quickLinks: PanelLink[];
}

/** 托盘面板的数据（后端 `tray::PanelModel`）。 */
export interface TrayPanelState {
  /** 自动更新已下好新版本：点了重启安装 */
  update?: PanelLink | null;
  /** 当前本机代理与 WS 活跃连接数（后端实时计数，可选兼容旧后端） */
  activeConnections?: number;
  /** 有路由活跃时对「重启并更新」的提示文案 */
  updateRoutingHint?: string | null;
  problems: PanelLink[];
  feedback: string | null;
  luchikey?: PanelLuchikey | null;
  apps: PanelApp[];
  lightweight: boolean;
  quitHint: string | null;
  /** 用量统计功能开着；关着时不显示「用量」页。旧数据里没有这个字段时当成开着 */
  usageEnabled?: boolean;
}

/** 这次弹出的方位和文案（后端 `tray_panel::PanelPlacement`），坐标为逻辑像素。 */
export interface PanelPlacement {
  seq: number;
  platform: string;
  /** 图标所在显示器的 DPI 缩放；可能与 WebView 的 devicePixelRatio 不同。 */
  scaleFactor: number;
  side: "left" | "right";
  edge: "top" | "bottom";
  boundsTop: number;
  boundsBottom: number;
  mainWidth: number;
  subWidth: number;
  gap: number;
  radius: number;
  layout: "floating" | "joined";
  glass: "native" | "wayland-blur" | "frosted";
  texts: PanelTexts;
}

export interface CardRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PanelLayout {
  seq: number;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  cards: CardRect[];
  dark: boolean | null;
}

export const SHOW_EVENT = "tray-panel-show";
export const GLASS_EVENT = "tray-panel-glass";
export const HIDE_EVENT = "tray-panel-hide";
export const CHANGED_EVENT = "tray-panel-changed";

const NUMERIC_TEXT = /^-?\d+(\.\d+)?$/;

function unexpectedSubscriptionsPayload(detail: string): Error {
  return new Error(`relay_tray_subscriptions_summary: ${detail}`);
}

function parseNumField(value: unknown, fallback = 0): number {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : fallback;
  }
  if (typeof value === "string" && NUMERIC_TEXT.test(value)) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  throw unexpectedSubscriptionsPayload("invalid number field");
}

function parseOptionalNumField(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && NUMERIC_TEXT.test(value)) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  throw unexpectedSubscriptionsPayload("invalid optional number field");
}

function parseStrField(value: unknown, fallback = ""): string {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") return value;
  throw unexpectedSubscriptionsPayload("invalid string field");
}

function parseOptionalStrField(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value ? value : null;
  throw unexpectedSubscriptionsPayload("invalid optional string field");
}

function parseBoolField(value: unknown, fallback = false): boolean {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "boolean") return value;
  throw unexpectedSubscriptionsPayload("invalid boolean field");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 将 `relay_tray_subscriptions_summary` 返回的原始网关 JSON 列表规范化为 `RelaySubscription[]`，
 * 语义与 `SubscriptionListSchema` 保持完全一致，同时避免托盘首帧拉入 `zod` 与受限的通用 `relay_call`。
 */
export function normalizeTrayRelaySubscriptions(
  raw: unknown,
): RelaySubscription[] {
  if (raw === null || raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw unexpectedSubscriptionsPayload("expected array");
  }
  return raw.map((item) => {
    if (!isPlainRecord(item)) {
      throw unexpectedSubscriptionsPayload("expected subscription object");
    }
    const rawGroup = item.group;
    let group: RelaySubscription["group"] = null;
    if (rawGroup !== null && rawGroup !== undefined) {
      if (!isPlainRecord(rawGroup)) {
        throw unexpectedSubscriptionsPayload("invalid group object");
      }
      group = {
        id: parseNumField(rawGroup.id),
        name: parseStrField(rawGroup.name),
        platform: parseStrField(rawGroup.platform),
        description: parseOptionalStrField(rawGroup.description),
        dailyLimitUsd: parseOptionalNumField(
          rawGroup.daily_limit_usd !== undefined
            ? rawGroup.daily_limit_usd
            : rawGroup.dailyLimitUsd,
        ),
        weeklyLimitUsd: parseOptionalNumField(
          rawGroup.weekly_limit_usd !== undefined
            ? rawGroup.weekly_limit_usd
            : rawGroup.weeklyLimitUsd,
        ),
        monthlyLimitUsd: parseOptionalNumField(
          rawGroup.monthly_limit_usd !== undefined
            ? rawGroup.monthly_limit_usd
            : rawGroup.monthlyLimitUsd,
        ),
        rateMultiplier: parseNumField(
          rawGroup.rate_multiplier !== undefined
            ? rawGroup.rate_multiplier
            : rawGroup.rateMultiplier,
          1,
        ),
        peakRateEnabled: parseBoolField(
          rawGroup.peak_rate_enabled !== undefined
            ? rawGroup.peak_rate_enabled
            : rawGroup.peakRateEnabled,
        ),
        peakStart: parseOptionalStrField(
          rawGroup.peak_start !== undefined
            ? rawGroup.peak_start
            : rawGroup.peakStart,
        ),
        peakEnd: parseOptionalStrField(
          rawGroup.peak_end !== undefined
            ? rawGroup.peak_end
            : rawGroup.peakEnd,
        ),
        peakRateMultiplier: parseOptionalNumField(
          rawGroup.peak_rate_multiplier !== undefined
            ? rawGroup.peak_rate_multiplier
            : rawGroup.peakRateMultiplier,
        ),
      };
    }
    return {
      id: parseNumField(item.id),
      groupId: parseNumField(
        item.group_id !== undefined ? item.group_id : item.groupId,
      ),
      group,
      status: parseStrField(item.status, "active"),
      expiresAt: parseOptionalStrField(
        item.expires_at !== undefined ? item.expires_at : item.expiresAt,
      ),
      startsAt: parseOptionalStrField(
        item.starts_at !== undefined ? item.starts_at : item.startsAt,
      ),
      dailyUsageUsd: parseNumField(
        item.daily_usage_usd !== undefined
          ? item.daily_usage_usd
          : item.dailyUsageUsd,
      ),
      weeklyUsageUsd: parseNumField(
        item.weekly_usage_usd !== undefined
          ? item.weekly_usage_usd
          : item.weeklyUsageUsd,
      ),
      monthlyUsageUsd: parseNumField(
        item.monthly_usage_usd !== undefined
          ? item.monthly_usage_usd
          : item.monthlyUsageUsd,
      ),
      dailyWindowStart: parseOptionalStrField(
        item.daily_window_start !== undefined
          ? item.daily_window_start
          : item.dailyWindowStart,
      ),
      weeklyWindowStart: parseOptionalStrField(
        item.weekly_window_start !== undefined
          ? item.weekly_window_start
          : item.weeklyWindowStart,
      ),
      monthlyWindowStart: parseOptionalStrField(
        item.monthly_window_start !== undefined
          ? item.monthly_window_start
          : item.monthlyWindowStart,
      ),
    };
  });
}

export const trayPanelApi = {
  state: () => invoke<TrayPanelState>("tray_panel_state"),
  placement: () => invoke<PanelPlacement | null>("tray_panel_placement"),
  layout: (layout: PanelLayout) =>
    invoke<void>("tray_panel_layout", { layout }),
  hide: () => invoke<void>("tray_panel_hide"),
  action: (id: string) => invoke<void>("tray_panel_action", { id }),
  relaySubscriptionsSummary: async (): Promise<RelaySubscription[]> => {
    const raw = await invoke<unknown>("relay_tray_subscriptions_summary");
    return normalizeTrayRelaySubscriptions(raw);
  },
};
