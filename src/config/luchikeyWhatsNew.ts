export const LUCHIKEY_WHATS_NEW_STORAGE_KEY = "luchikey:last-seen-version";

export interface LuchiKeyWhatsNewItem {
  title: { zh: string; en: string };
  detail: { zh: string; en: string };
}

export interface LuchiKeyWhatsNewEntry {
  version: string;
  items: readonly LuchiKeyWhatsNewItem[];
}

export const LUCHIKEY_WHATS_NEW: Readonly<
  Record<string, LuchiKeyWhatsNewEntry>
> = {
  "1.0.59": {
    version: "1.0.59",
    items: [
      {
        title: {
          zh: "顶栏升级为「工作台」文字入口",
          en: "Labeled Studio entry pill in the top bar",
        },
        detail: {
          zh: "顶部菜单栏原来的纯图标生图按钮升级为带文字标签与下拉箭头的「工作台」胶囊，打开客户端即可一眼发现并一键免密进入生图或对话工作台。",
          en: "Replaced the icon-only sparkle button in the top bar with a clearly labeled Studio pill and dropdown cue so you can jump straight into Image or Chat Studio in one click.",
        },
      },
    ],
  },
  "1.0.58": {
    version: "1.0.58",
    items: [
      {
        title: {
          zh: "首页卡片与快捷栏接入一键重启桌面版",
          en: "One-click desktop restart on Home & QuickBar",
        },
        detail: {
          zh: "在首页切换中转站/官方、改模型、开生图、升级 WebSocket 或使用顶部快捷栏切换后，可直接点击提示里的按钮重启 Codex / Claude Desktop / Antigravity。",
          en: "Restart Codex, Claude Desktop, or Antigravity directly from toast notifications after switching mode, model, image gen, or WebSocket on Home or QuickBar.",
        },
      },
      {
        title: {
          zh: "新增升级后「更新亮点」弹窗",
          en: "Upgrade Highlights dialog",
        },
        detail: {
          zh: "自动更新重启后仅展示一次当前版本的核心改进；全新安装静默记录版本，不打扰首次使用。",
          en: "Shows key improvements once after upgrading; fresh installs record the version silently without interrupting onboarding.",
        },
      },
      {
        title: {
          zh: "zstd 上传压缩补齐 400 解压拒绝回退",
          en: "zstd 400 decompression-rejection fallback",
        },
        detail: {
          zh: "中转站压缩请求若遇到明确拒绝压缩体的 400 错误，会自动无损还原原文重试并冷却对应域名；普通 400 参数校验错误原样透传。",
          en: "Automatically retries uncompressed and cools down the host when an upstream explicitly rejects a zstd body with 400; normal 400 validation errors pass through unchanged.",
        },
      },
    ],
  },
  "1.0.57": {
    version: "1.0.57",
    items: [
      {
        title: {
          zh: "默认主站域名升级为 luchikeyai.com",
          en: "Default primary domain updated to luchikeyai.com",
        },
        detail: {
          zh: "保留 .cc / .org / .cn / .com 五域自动故障转移与零退登兼容，商城跳转参数保持一致。",
          en: "Keeps 5-domain automatic failover and zero-logout keyring compatibility, with consistent shop link parameters.",
        },
      },
      {
        title: {
          zh: "桌面版一键重启与 Codex 压缩修复",
          en: "One-click desktop restart & Codex compaction fix",
        },
        detail: {
          zh: "合入上游 v4.0.60：切换后支持一键重启 Codex / Claude Desktop / Antigravity，修复压缩请求携带多余 tool_choice 的问题。",
          en: "Includes upstream v4.0.60: restart Codex / Claude Desktop / Antigravity from switch notifications and strip stray tool_choice on compaction.",
        },
      },
      {
        title: {
          zh: "ChatGPT 官方路由 zstd 压缩",
          en: "zstd compression for ChatGPT official routing",
        },
        detail: {
          zh: "切到 ChatGPT 官方账号经本地路由时自动压缩大请求体，上传量降至约 1/3；中转站链路继续走现有 zstd / WebSocket 加速。",
          en: "Compresses large requests routed to ChatGPT backend to ~1/3 upload size while preserving relay zstd and WebSocket acceleration.",
        },
      },
    ],
  },
};

export interface UpgradeWhatsNewDecision {
  shouldShow: boolean;
  entry: LuchiKeyWhatsNewEntry | null;
  shouldRecordSilently: boolean;
}

export function resolveUpgradeWhatsNew(
  currentVersion: string,
  lastSeenVersion: string | null,
): UpgradeWhatsNewDecision {
  const normalized = currentVersion.trim();
  if (!normalized) {
    return { shouldShow: false, entry: null, shouldRecordSilently: false };
  }
  if (lastSeenVersion === null) {
    return { shouldShow: false, entry: null, shouldRecordSilently: true };
  }
  if (lastSeenVersion.trim() === normalized) {
    return { shouldShow: false, entry: null, shouldRecordSilently: false };
  }
  const entry = LUCHIKEY_WHATS_NEW[normalized] ?? null;
  if (entry) {
    return { shouldShow: true, entry, shouldRecordSilently: false };
  }
  return { shouldShow: false, entry: null, shouldRecordSilently: true };
}
