import type { BadgeTone, KitIcon } from "@/components/luchikey/kit";
import type { RelayConsolePage } from "@/config/edition";
import type { AppId } from "@/lib/api";
import type { GlobalPage, SettingsSection } from "@/lib/navigation";
import type { AccountSectionId } from "../accountPage/accountSections";

/** 全部功能页上的分组（按这个顺序排） */
export const HUB_GROUPS = [
  "account",
  "wallet",
  "keys",
  "rewards",
  "help",
  "tools",
] as const;
export type HubGroup = (typeof HUB_GROUPS)[number];

/** 在哪儿打开：应用里（›）、控制台窗口（↗）、系统浏览器（↗） */
export type HubKind = "native" | "console" | "external";

/** 网关公开设置里的功能开关（没开时入口不显示） */
export type HubFlag =
  | "lotteryEnabled"
  | "affiliateEnabled"
  | "supportTicketsEnabled"
  | "subscriptionEnabled"
  | "paymentEnabled"
  | "mcpEnabled"
  | "modelPlazaEnabled"
  | "availableChannelsEnabled"
  | "channelMonitorEnabled"
  | "pelicanShowcaseEnabled";

/** 应用里的动作（对话框、带意图的跳页、工作台…） */
export type HubAction =
  | "signIn"
  | "signOut"
  | "topUp"
  | "orders"
  | "billingLedger"
  | "redeem"
  | "coupons"
  | "subscriptions"
  | "checkin"
  | "newKey"
  | "affiliate"
  | "tickets"
  | "contact"
  | "desktopGuide"
  | "notices"
  | "imageStudio"
  | "chatStudio"
  | "switchMirror"
  | "toggleTheme"
  | "switchLanguage"
  | "networkSelfCheck"
  | "switchClaudeDesktopMode"
  | "switchClaudeMode"
  | "switchCodexMode"
  | "switchGeminiMode"
  | "toggleCodexImage"
  | "switchCodexModel"
  | "switchGeminiModel";

/** 外部地址：会员代充商店、视频教程 */
export type HubExternal = "shop" | "videoTutorial";

export type HubTarget =
  | {
      type: "page";
      page: GlobalPage | "settings";
      section?: AccountSectionId;
      priceSection?: "pricing" | "channels";
      settingsSection?: SettingsSection;
    }
  | { type: "app"; app: AppId }
  | { type: "action"; action: HubAction }
  | { type: "console"; page: RelayConsolePage }
  | { type: "external"; url: HubExternal };

/** 账号要求：要登录（默认）、不用登录、只在没登录时出现（「登录」） */
export type HubAccess = "account" | "public" | "signedOut";

export interface HubFeature {
  id: string;
  group: HubGroup;
  icon: KitIcon;
  tone: BadgeTone;
  /** 名字的 i18n 键 */
  labelKey: string;
  /** 一行说明的 i18n 键 */
  hintKey: string;
  /** 额外的搜索词：中文同义词、英文、拼音首字母 */
  keywords: readonly string[];
  kind: HubKind;
  target: HubTarget;
  access: HubAccess;
  /** 网关开了这个开关才显示 */
  flag?: HubFlag;
  /** 只在快捷搜索里出现（如切换主题） */
  paletteOnly?: boolean;
  /** 快捷搜索里放在「快捷操作」一组 */
  quick?: boolean;
  /** 全局快捷键（如 "1".."6" 或 ","），用于在命令面板显示 */
  shortcut?: string;
}

/** 过滤入口要看的状态 */
export interface HubContext {
  signedIn: boolean;
  /** 网关公开设置里的开关；没取到时都当没开 */
  flags: Partial<Record<HubFlag, boolean>>;
}
