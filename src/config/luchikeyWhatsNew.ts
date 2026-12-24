export const LUCHIKEY_WHATS_NEW_STORAGE_KEY = "luchikey:last-seen-version";

export type LuchiKeyWhatsNewLang = "zh" | "zh-TW" | "en";

export interface LuchiKeyWhatsNewItem {
  title: { zh: string; "zh-TW": string; en: string };
  detail: { zh: string; "zh-TW": string; en: string };
}

export interface LuchiKeyWhatsNewEntry {
  version: string;
  items: readonly LuchiKeyWhatsNewItem[];
}

export function resolveWhatsNewLang(
  language: string | undefined | null,
): LuchiKeyWhatsNewLang {
  const normalized = (language ?? "").trim().toLowerCase();
  if (
    normalized === "zh-tw" ||
    normalized.startsWith("zh-tw-") ||
    normalized.startsWith("zh-hk") ||
    normalized.startsWith("zh-mo") ||
    normalized.startsWith("zh-hant")
  ) {
    return "zh-TW";
  }
  if (normalized.startsWith("zh")) {
    return "zh";
  }
  return "en";
}

export const LUCHIKEY_WHATS_NEW: Readonly<
  Record<string, LuchiKeyWhatsNewEntry>
> = {
  "1.0.62": {
    version: "1.0.62",
    items: [
      {
        title: {
          zh: "模型目录下载与复制失败不再误报成功",
          "zh-TW": "模型目錄下載與複製失敗不再誤報成功",
          en: "Catalog download/copy failures no longer reported as success",
        },
        detail: {
          zh: "下载或复制 Codex 模型目录失败时会明确提示失败，不再显示成功；下载链接触发后延迟释放，避免部分环境下文件未保存。",
          "zh-TW": "下載或複製 Codex 模型目錄失敗時會明確提示失敗，不再顯示成功；下載連結觸發後延遲釋放，避免部分環境下檔案未儲存。",
          en: "Failed Codex catalog downloads or copies now show an error instead of a success toast, and the download URL is revoked later so the file is saved reliably.",
        },
      },
      {
        title: {
          zh: "登录回调安全校验加固",
          "zh-TW": "登入回呼安全校驗加固",
          en: "Hardened login callback validation",
        },
        detail: {
          zh: "浏览器登录回调的状态校验改为常量时间比较，并拒绝包含重复参数的回调请求。",
          "zh-TW": "瀏覽器登入回呼的狀態校驗改為常數時間比較，並拒絕包含重複參數的回呼請求。",
          en: "Browser login callback state is now compared in constant time, and callbacks with duplicate parameters are rejected.",
        },
      },
      {
        title: {
          zh: "按钮类型与细节修复",
          "zh-TW": "按鈕類型與細節修復",
          en: "Button type and small fixes",
        },
        detail: {
          zh: "供应商卡片、每日记忆与工作区文件面板的按钮显式声明为普通按钮，避免在表单中被当作提交按钮误触发。",
          "zh-TW": "供應商卡片、每日記憶與工作區檔案面板的按鈕明確宣告為普通按鈕，避免在表單中被當作送出按鈕誤觸發。",
          en: "Buttons on provider cards and the daily memory and workspace files panels are explicitly non-submit buttons, so they cannot accidentally submit a surrounding form.",
        },
      },
    ],
  },
  "1.0.61": {
    version: "1.0.61",
    items: [
      {
        title: {
          zh: "Claude 默认导入桌面端并支持自由切换",
          "zh-TW": "Claude 預設匯入桌面版並支援自由切換",
          en: "Claude imports default to Desktop with target selector",
        },
        detail: {
          zh: "网页一键导入与深链接收到 Claude 配置时，默认导入到 Claude Desktop（桌面端），并可直接切换为 Claude Code（终端）或同时导入两者；支持部分失败单独重试与桌面端一键重启提示。",
          "zh-TW":
            "網頁一鍵匯入與深連結收到 Claude 設定時，預設匯入到 Claude Desktop（桌面版），並可直接切換為 Claude Code（終端機）或同時匯入兩者；支援部分失敗單獨重試與桌面版一鍵重啟提示。",
          en: "Deep-link Claude imports now default to Claude Desktop, with a selector to switch to Claude Code (terminal) or import to both, partial-failure retry, and desktop restart toast.",
        },
      },
      {
        title: {
          zh: "软件内全链路支持 Claude Desktop",
          "zh-TW": "軟體內全鏈路支援 Claude Desktop",
          en: "Full in-app Claude Desktop relay support",
        },
        detail: {
          zh: "首页「我的工具」升级为 4 卡均衡布局并接入 Claude Desktop 安装探测；一键配置、新建 Key 应用步骤、API Key「用于…」菜单与命令面板全线支持桌面端默认优先，升级后侧栏自动显示 Desktop。",
          "zh-TW":
            "首頁「我的工具」升級為 4 卡均衡版面並接入 Claude Desktop 安裝偵測；一鍵設定、新建 Key 套用步驟、API Key「用於…」選單與命令面板全線支援桌面版預設優先，升級後側欄自動顯示 Desktop。",
          en: "Home upgrades to a balanced 4-card grid with Claude Desktop install detection; Relay Setup, New Key Apply Step, API Key menus, and Command Palette all prioritize Claude Desktop and auto-reveal it once after upgrading.",
        },
      },
      {
        title: {
          zh: "Claude Desktop 直连凭据与规范卡升级",
          "zh-TW": "Claude Desktop 直連憑證與規範卡升級",
          en: "Canonical Claude Desktop card & direct credential hardening",
        },
        detail: {
          zh: "中转站导入复用固定卡片 luchikey-claude-desktop 防重复建卡，直连配置强制使用 ANTHROPIC_AUTH_TOKEN 并自动补齐官方恢复入口。",
          "zh-TW":
            "中轉站匯入復用固定卡片 luchikey-claude-desktop 防重複建卡，直連設定強制使用 ANTHROPIC_AUTH_TOKEN 並自動補齊官方還原入口。",
          en: "Reuses canonical card luchikey-claude-desktop to prevent duplicates, enforces ANTHROPIC_AUTH_TOKEN for direct mode, and ensures the official restore seed exists.",
        },
      },
    ],
  },
  "1.0.60": {
    version: "1.0.60",
    items: [
      {
        title: {
          zh: "多账号切换与隐私状态全面隔离",
          "zh-TW": "多帳號切換與隱私狀態全面隔離",
          en: "Strict multi-account & privacy isolation",
        },
        detail: {
          zh: "切换账号或站点时自动重置首页配置向导、兑换/抽奖/卡券/发票弹窗、账单通知、退款草稿与托盘过期状态；订单刷新后卡密自动重新遮罩，避免跨账号串显。",
          "zh-TW":
            "切換帳號或站點時自動重設首頁設定精靈、兌換/抽獎/卡券/發票彈窗、帳單通知、退款草稿與托盤過期狀態；訂單重新整理後卡密自動重新遮罩，避免跨帳號串顯。",
          en: "Switching accounts or sites now cleanly resets setup dialogs, redeem/lottery/coupon/invoice state, notices, refund drafts, and tray expiry, and re-masks refreshed shop card codes.",
        },
      },
      {
        title: {
          zh: "工作台入口、搜索与网络自检体验打磨",
          "zh-TW": "工作台入口、搜尋與網路自檢體驗打磨",
          en: "Studio entry, search & self-check polish",
        },
        detail: {
          zh: "「工作台」菜单新增加载中防连点状态与网络自检结果同步；订单搜索无结果支持一键清除并自动归还输入框焦点，密钥/状态搜索清空同样保持焦点。",
          "zh-TW":
            "「工作台」選單新增載入中防連點狀態與網路自檢結果同步；訂單搜尋無結果支援一鍵清除並自動歸還輸入框焦點，金鑰/狀態搜尋清空同樣保持焦點。",
          en: "Added busy/anti-double-click feedback to the Studio menu, synced network self-check relay state, added search-empty reset copy, and restored input focus after clearing searches.",
        },
      },
      {
        title: {
          zh: "无障碍、防误触与请求收敛优化",
          "zh-TW": "無障礙、防誤觸與請求收斂最佳化",
          en: "Accessibility & request efficiency fixes",
        },
        detail: {
          zh: "补齐 v1.0.59 繁体中文亮点文案、图形验证码刷新实时播报与发票字段错误关联；修复远程下拉框未打开即触发搜索、剪贴板粘贴竞态及关闭弹窗残留草稿问题。",
          "zh-TW":
            "補齊 v1.0.59 繁體中文亮點文案、圖形驗證碼重新整理即時播報與發票欄位錯誤關聯；修復遠端下拉選單未開啟即觸發搜尋、剪貼簿貼上競態及關閉彈窗殘留草稿問題。",
          en: "Completed zh-TW copy for v1.0.59, added captcha live status announcements and invoice error ARIA bindings, deferred closed remote searches, and guarded clipboard paste races.",
        },
      },
    ],
  },
  "1.0.59": {
    version: "1.0.59",
    items: [
      {
        title: {
          zh: "顶栏升级为「工作台」文字入口",
          "zh-TW": "頂欄升級為「工作台」文字入口",
          en: "Labeled Studio entry pill in the top bar",
        },
        detail: {
          zh: "顶部菜单栏原来的纯图标生图按钮升级为带文字标签与下拉箭头的「工作台」胶囊，打开客户端即可一眼发现并一键免密进入生图或对话工作台。",
          "zh-TW":
            "頂部選單欄原本的純圖示生圖按鈕升級為帶文字標籤與下拉箭頭的「工作台」膠囊，開啟用戶端即可一眼發現並一鍵免密進入生圖或對話工作台。",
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
          "zh-TW": "首頁卡片與快捷欄接入一鍵重啟桌面版",
          en: "One-click desktop restart on Home & QuickBar",
        },
        detail: {
          zh: "在首页切换中转站/官方、改模型、开生图、升级 WebSocket 或使用顶部快捷栏与首次配置弹窗切换后，可直接点击提示里的按钮重启 Codex / Claude Desktop / Antigravity。",
          "zh-TW":
            "在首頁切換中轉站/官方、改模型、開生圖、升級 WebSocket 或使用頂部快捷欄與首次設定彈窗切換後，可直接點擊提示裡的按鈕重啟 Codex / Claude Desktop / Antigravity。",
          en: "Restart Codex, Claude Desktop, or Antigravity directly from toast notifications after switching mode, model, image gen, or WebSocket on Home, QuickBar, or initial setup.",
        },
      },
      {
        title: {
          zh: "新增升级后「更新亮点」弹窗",
          "zh-TW": "新增升級後「更新亮點」彈窗",
          en: "Upgrade Highlights dialog",
        },
        detail: {
          zh: "自动更新重启后仅展示一次当前版本的核心改进；全新安装静默记录版本，不打扰首次使用。",
          "zh-TW":
            "自動更新重啟後僅展示一次目前版本的核心改進；全新安裝靜默記錄版本，不打擾首次使用。",
          en: "Shows key improvements once after upgrading; fresh installs record the version silently without interrupting onboarding.",
        },
      },
      {
        title: {
          zh: "zstd 上传压缩补齐 400 解压拒绝回退",
          "zh-TW": "zstd 上傳壓縮補齊 400 解壓拒絕回退",
          en: "zstd 400 decompression-rejection fallback",
        },
        detail: {
          zh: "中转站压缩请求若遇到明确拒绝压缩体的 400 错误，会自动无损还原原文重试并冷却对应域名；普通 400 参数校验错误原样透传。",
          "zh-TW":
            "中轉站壓縮請求若遇到明確拒絕壓縮體的 400 錯誤，會自動無損還原原文重試並冷卻對應網域；一般 400 參數校驗錯誤原樣透傳。",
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
          "zh-TW": "預設主站網域升級為 luchikeyai.com",
          en: "Default primary domain updated to luchikeyai.com",
        },
        detail: {
          zh: "保留 .cc / .org / .cn / .com 五域自动故障转移与零退登兼容，商城跳转参数保持一致。",
          "zh-TW":
            "保留 .cc / .org / .cn / .com 五域自動故障轉移與零退登相容，商城跳轉參數保持一致。",
          en: "Keeps 5-domain automatic failover and zero-logout keyring compatibility, with consistent shop link parameters.",
        },
      },
      {
        title: {
          zh: "桌面版一键重启与 Codex 压缩修复",
          "zh-TW": "桌面版一鍵重啟與 Codex 壓縮修復",
          en: "One-click desktop restart & Codex compaction fix",
        },
        detail: {
          zh: "合入上游 v4.0.60：切换后支持一键重启 Codex / Claude Desktop / Antigravity，修复压缩请求携带多余 tool_choice 的问题。",
          "zh-TW":
            "合入上游 v4.0.60：切換後支援一鍵重啟 Codex / Claude Desktop / Antigravity，修復壓縮請求攜帶多餘 tool_choice 的問題。",
          en: "Includes upstream v4.0.60: restart Codex / Claude Desktop / Antigravity from switch notifications and strip stray tool_choice on compaction.",
        },
      },
      {
        title: {
          zh: "ChatGPT 官方路由 zstd 压缩",
          "zh-TW": "ChatGPT 官方路由 zstd 壓縮",
          en: "zstd compression for ChatGPT official routing",
        },
        detail: {
          zh: "切到 ChatGPT 官方账号经本地路由时自动压缩大请求体，上传量降至约 1/3；中转站链路继续走现有 zstd / WebSocket 加速。",
          "zh-TW":
            "切到 ChatGPT 官方帳號經本機路由時自動壓縮大請求體，上傳量降至約 1/3；中轉站鏈路繼續走現有 zstd / WebSocket 加速。",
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
