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
  "1.0.65": {
    version: "1.0.65",
    items: [
      {
        title: {
          zh: "Codex 会话保活、压缩改投与 Gemini Native 工具增强",
          "zh-TW": "Codex 對話保活、壓縮改投與 Gemini Native 工具增強",
          en: "Codex Session Keep-Alive, Compaction Reroute & Gemini Native",
        },
        detail: {
          zh: "迁移 Codex 会话历史时原地改写元数据，打开中的会话新对话不再丢失；聚合模式下旧模型不可用触发回合前压缩失败时，自动改发给会话新选模型；保存官方或第三方卡片时保留 Codex 中已选模型与推理强度，官方卡支持关闭 WebSocket；Gemini Native 启用按需工具加载（突破 512 函数限制）并修复 AI Studio 路径规范化。",
          "zh-TW":
            "遷移 Codex 對話歷史時原地改寫中繼資料，開啟中的對話新回合不再遺失；聚合模式下舊模型不可用導致回合前壓縮失敗時，自動改發給對話新選模型；儲存官方或第三方卡片時保留 Codex 中已選模型與推理強度，官方卡支援關閉 WebSocket；Gemini Native 啟用按需工具載入（突破 512 函式限制）並修復 AI Studio 路徑正規化。",
          en: "Codex history migration now patches session metadata in place so active sessions keep new turns; failed model-switch pre-turn compactions in Aggregation automatically reroute to the newly selected model; saving official or third-party cards preserves the model and reasoning effort picked in Codex, and official cards can opt out of WebSocket; Gemini Native enables on-demand tool loading past the 512-function cap and normalizes AI Studio base URLs.",
        },
      },
      {
        title: {
          zh: "用量速度、Codex Ultrafast、思考强度与失败流统计升级",
          "zh-TW": "用量速度、Codex Ultrafast、思考強度與失敗串流統計升級",
          en: "Output Speed, Codex Ultrafast, Reasoning Effort & Failed Streams",
        },
        detail: {
          zh: "Claude Code 与 Codex 输出速度剔除首字等待时间更贴近真实吐字速率；新增 Codex Ultrafast 标识与计价、DeepSeek Harness 与 Antigravity 思考强度展示、Oh My Pi 首字时间导入；补齐 Gemini/Antigravity 仅思考中断或流报错记录，并内置 Kimi K3.2 Flash 定价。",
          "zh-TW":
            "Claude Code 與 Codex 輸出速度剔除首字等待時間，更貼近實際輸出速率；新增 Codex Ultrafast 標示與計價、DeepSeek Harness 與 Antigravity 思考強度顯示、Oh My Pi 首字時間匯入；補齊 Gemini/Antigravity 僅思考中斷或串流錯誤紀錄，並內建 Kimi K3.2 Flash 定價。",
          en: "Claude Code and Codex speed metrics now exclude time to first token for accurate throughput; added Codex Ultrafast labels and pricing, DeepSeek Harness and Antigravity reasoning effort tracking, Oh My Pi TTFT import, failed Gemini/Antigravity stream logging, and built-in Kimi K3.2 Flash pricing.",
        },
      },
      {
        title: {
          zh: "供应商路由目录、授权中心与桌面端体验优化",
          "zh-TW": "供應商路由目錄、授權中心與桌面端體驗最佳化",
          en: "Provider Catalog, Authorization Center & Desktop Polish",
        },
        detail: {
          zh: "Claude 路由模式发布 Opus / Sonnet 5.6 目录 ID，OpenCode Go / Zen 切换至最新地址，Qoder 接入授权中心统一样式，统一供应商管理页恢复添加按钮；修复 Windows NVM 2.x 代理下的安装识别，并进一步精简依赖与安装包体积。",
          "zh-TW":
            "Claude 路由模式發布 Opus / Sonnet 5.6 目錄 ID，OpenCode Go / Zen 切換至最新位址，Qoder 接入授權中心統一樣式，統一供應商管理頁恢復新增按鈕；修復 Windows NVM 2.x 代理下的安裝識別，並進一步精簡相依套件與安裝檔體積。",
          en: "Published Claude Opus / Sonnet 5.6 route catalog IDs, updated OpenCode Go / Zen endpoints, unified Qoder inside the Authorization Center, restored the Add button on the Universal Providers page, improved NVM for Windows 2.x install detection, and trimmed bundle size.",
        },
      },
    ],
  },
  "1.0.64": {
    version: "1.0.64",
    items: [
      {
        title: {
          zh: "Claude Desktop 与聚合路由全面加固",
          "zh-TW": "Claude Desktop 與聚合路由全面加固",
          en: "Claude Desktop & Aggregation Routing Hardening",
        },
        detail: {
          zh: "修复 Claude Desktop 切回直连与代理深链接复用规范卡、支持聚合四档（含 ANTHROPIC_DEFAULT_FABLE_MODEL）与独立分组模型配置、修复 Codex WebSocket/SSE 路由修订与 Zstd 400 自动降级，并加固多端配置写入与锁序安全。",
          "zh-TW":
            "修復 Claude Desktop 切回直連與代理深連結復用規範卡、支援聚合四檔（含 ANTHROPIC_DEFAULT_FABLE_MODEL）與獨立分組模型設定、修復 Codex WebSocket/SSE 路由修訂與 Zstd 400 自動降級，並加固多端設定寫入與鎖序安全。",
          en: "Fixed Claude Desktop direct switching and canonical proxy deep-link reuse, added 4-tier aggregation (including ANTHROPIC_DEFAULT_FABLE_MODEL) and per-group model setup, repaired Codex WebSocket/SSE route revision and Zstd 400 fallback, and hardened multi-client config writes and lock ordering.",
        },
      },
      {
        title: {
          zh: "登录容错、游客订单认领与账单工单升级",
          "zh-TW": "登入容錯、遊客訂單認領與帳單工單升級",
          en: "Login Recovery, Guest Order Claim & Billing/Tickets",
        },
        detail: {
          zh: "登录、注册与找回密码统一接入本地 PNG 图形验证码、非超时失败自动重试与线路切换自动恢复，主域名连接异常时可一键切换国内镜像；新增游客商城订单认领、活动截止提示、支付手续费展示、工单原图附件与 >=$20 两步验证安全提醒。",
          "zh-TW":
            "登入、註冊與找回密碼統一接入本地 PNG 圖形驗證碼、非逾時失敗自動重試與線路切換自動恢復，主網域連線異常時可一鍵切換國內鏡像；新增遊客商城訂單認領、活動截止提示、支付手續費展示、工單原圖附件與 >=$20 兩步驟驗證安全提醒。",
          en: "Unified local PNG captcha across login, registration, and password reset with automatic non-timeout retries and mirror-switch recovery plus one-click CN mirror fallback; added guest shop order claiming, cutoff banners, payment fee display, original-image ticket attachments, and >=$20 2FA nudges.",
        },
      },
      {
        title: {
          zh: "托盘对比度、Linux RPM 更新与全链路安全打磨",
          "zh-TW": "系統匣對比度、Linux RPM 更新與全鏈路安全打磨",
          en: "Tray Contrast, Linux RPM Updates & Security Polish",
        },
        detail: {
          zh: "修复浅色托盘与按钮对比度、补齐 900×600 弹窗滚动与中文输入法回车防误触、优化后台轮询与 429 退避、隐藏前端加密密钥明文并脱敏诊断日志；新增 Linux RPM 签名与自动更新支持。",
          "zh-TW":
            "修復淺色系統匣與按鈕對比度、補齊 900×600 彈窗捲動與中文輸入法 Enter 防誤觸、最佳化背景輪詢與 429 退避、隱藏前端加密金鑰明文並脫敏診斷日誌；新增 Linux RPM 簽章與自動更新支援。",
          en: "Fixed light-mode tray and button contrast, added 900×600 dialog scrolling and IME Enter guards, tuned background polling with 429 backoff, redacted plaintext encryption keys and diagnostic logs, and added signed Linux RPM auto-updates.",
        },
      },
    ],
  },
  "1.0.63": {
    version: "1.0.63",
    items: [
      {
        title: {
          zh: "聚合模式四档模型自由绑定",
          "zh-TW": "聚合模式四檔模型自由綁定",
          en: "Per-tier model binding in Aggregation",
        },
        detail: {
          zh: "Claude Code 聚合模式可为 Haiku、Sonnet、Opus、Fable 四个档位分别指定模型并实时展示生效映射，后台小任务与子代理无需再统一占用最贵模型；同步补全 Claude Opus 5.6 / Sonnet 5.6 与 Mistral 5 价格表。",
          "zh-TW":
            "Claude Code 聚合模式可為 Haiku、Sonnet、Opus、Fable 四個檔位分別指定模型並即時顯示生效對應，背景小任務與子代理無需再統一佔用最貴模型；同步補全 Claude Opus 5.6 / Sonnet 5.6 與 Mistral 5 價格表。",
          en: "Bind each Claude Code aggregation tier (Haiku, Sonnet, Opus, Fable) to any model with live mapping visibility, plus updated pricing for Claude Opus/Sonnet 5.6 and Mistral 5.",
        },
      },
      {
        title: {
          zh: "Codex / Claude Code 路由与 Antigravity 体验全面修复",
          "zh-TW": "Codex / Claude Code 路由與 Antigravity 體驗全面修復",
          en: "Codex, Claude Code routing & Antigravity reliability fixes",
        },
        detail: {
          zh: "修复 Codex 经路由缺失终端与改文件工具、聚合切回直连 404，以及 Claude Code 接 DeepSeek 丢失思考和接 Gemini 历史错乱；Antigravity 切号更稳且 Windows 升级支持断点续传。",
          "zh-TW":
            "修復 Codex 經路由缺少終端與改檔工具、聚合切回直連 404，以及 Claude Code 接 DeepSeek 遺失思考與接 Gemini 歷史錯亂；Antigravity 切號更穩且 Windows 升級支援斷點續傳。",
          en: "Restored Codex exec/apply_patch tools and post-aggregation sessions, preserved DeepSeek reasoning and Gemini history in Claude Code, and hardened Antigravity account switching & resumable Windows upgrades.",
        },
      },
      {
        title: {
          zh: "应用管理、用量日志、Skills 与代理体验优化",
          "zh-TW": "應用管理、用量日誌、Skills 與代理體驗最佳化",
          en: "Apps, Usage, Skills & Proxy UX improvements",
        },
        detail: {
          zh: "支持识别 OpenCode 桌面版与 Scoop 全局升级；请求日志新增「思考强度」列、模型列表支持全量分页拉取、Skills 支持标出并清理缺失记录、SOCKS5 代理改由远端解析域名，同时包含 OAuth 回调安全加固与托盘交互优化。",
          "zh-TW":
            "支援識別 OpenCode 桌面版與 Scoop 全域升級；請求日誌新增「思考強度」欄、模型列表支援全量分頁拉取、Skills 支援標出並清理缺失紀錄、SOCKS5 代理改由遠端解析網域，同時包含 OAuth 回呼安全加固與托盤互動最佳化。",
          en: "Added OpenCode Desktop detection, reasoning-effort request log column, paginated model fetching, missing Skill cleanup, SOCKS5 remote DNS resolution, OAuth callback hardening, and macOS tray polish.",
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
