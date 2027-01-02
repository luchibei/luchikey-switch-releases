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

export const LUCHIKEY_WHATS_NEW: Readonly<
  Record<string, LuchiKeyWhatsNewEntry>
> = {
  "1.0.82": {
    version: "1.0.82",
    items: [
      {
        title: {
          zh: "超大上下文 zstd 压缩上限扩至 96 MiB 与阶段遥测",
          "zh-TW": "超大上下文 zstd 壓縮上限擴至 96 MiB 與階段遙測",
          en: "96 MiB Relay zstd Compression & Request Phase Telemetry",
        },
        detail: {
          zh: "发往中转站的大请求自动 zstd 压缩上限由 32 MiB 提升至 96 MiB（对齐网关 8 MiB 窗口上限，内置多窗口高熵/图片快速跳过与并发内存护栏），同时修正路由提示文案并补齐上传/等待/思考/生成实时阶段统计与零载荷压缩诊断。",
          "zh-TW":
            "發往中轉站的大請求自動 zstd 壓縮上限由 32 MiB 提升至 96 MiB（對齊閘道 8 MiB 視窗上限，內建多視窗高熵/圖片快速跳過與並發記憶體護欄），同時修正路由提示文案並補齊上傳/等待/思考/生成即時階段統計與零載荷壓縮診斷。",
          en: "Raises relay zstd compression ceiling from 32 MiB to 96 MiB (pinned to 2 MiB window_log with multi-window high-entropy skip and concurrency permits), aligns routing notice copy, and adds lock-free uploading/waiting/thinking/streaming phase counters and zero-payload compression diagnostics.",
        },
      },
      {
        title: {
          zh: "更新下载重定向去重与模型发现作用域缓存",
          "zh-TW": "更新下載重新導向去重與模型發現作用域快取",
          en: "Updater Redirect Deduplication & Scoped Model Discovery",
        },
        detail: {
          zh: "自动更新器在遇到 302 跳转至已失败同源镜像时自动跳过并优先切换独立备用镜像，同时修正慢速正常下载误判停滞的问题；模型目录按「账号 × 供应商 × 权限」隔离缓存，瞬时失败保留同作用域旧列表并标注过期，切换账号/供应商或遇 401/403 立即清空。",
          "zh-TW":
            "自動更新器在遇到 302 跳轉至已失敗同源鏡像時自動跳過並優先切換獨立備用鏡像，同時修正慢速正常下載誤判停滯的問題；模型目錄按「帳號 × 供應商 × 權限」隔離快取，瞬時失敗保留同作用域舊清單並標註過期，切換帳號/供應商或遇 401/403 立即清空。",
          en: "Deduplicates update mirror redirects so candidates resolving to an already-failed host are skipped in favor of distinct mirrors, prevents active slow downloads from false stall timeouts, and scopes model discovery cache by account/provider/permissions with immediate clear on switches or 401/403.",
        },
      },
      {
        title: {
          zh: "系统托盘异常恢复与并发状态一致性加固",
          "zh-TW": "系統匣異常恢復與並發狀態一致性加固",
          en: "Tray Panel Error Recovery & Refresh Race Guards",
        },
        detail: {
          zh: "分离托盘读取错误与操作错误：冷启动失败关闭提示后仍保留重试入口不再卡在加载动画；相同快照数据刷新成功立即清除历史读错；为异步刷新补齐单调序号与切换代次守卫，杜绝旧响应覆盖新状态。",
          "zh-TW":
            "分離系統匣讀取錯誤與操作錯誤：冷啟動失敗關閉提示後仍保留重試入口不再卡在載入動畫；相同快照資料重新整理成功立即清除歷史讀錯；為非同步重新整理補齊單調序號與切換代次守衛，杜絕舊回應覆蓋新狀態。",
          en: "Separates tray read errors from action errors, preserves a retry fallback after dismissing cold-boot errors, clears stale read errors before identical-snapshot early returns, and guards async refreshes with monotonic sequence IDs.",
        },
      },
    ],
  },
  "1.0.81": {
    version: "1.0.81",
    items: [
      {
        title: {
          zh: "启动、切页与大列表全面提速",
          "zh-TW": "啟動、切頁與大列表全面提速",
          en: "Faster Startup, Tab Switching & Large Lists",
        },
        detail: {
          zh: "首页、设置页、会话管理与供应商编辑弹窗按需拆包，最高减重 87%；切页启用平滑过渡与悬停预加载，彻底告别白屏闪烁；系统托盘复用缓存并并行拉取，热开秒出；用量明细长列表启用虚拟滚动，热力图与密钥/会话搜索丝滑不卡顿。",
          "zh-TW":
            "首頁、設定頁、工作階段管理與供應商編輯彈窗按需拆包，最高減重 87%；切頁啟用平滑過渡與懸停預載，徹底告別白屏閃爍；系統匣複用快取並並行拉取，熱開秒出；用量明細長列表啟用虛擬捲動，熱力圖與金鑰/工作階段搜尋流暢不卡頓。",
          en: "Splits heavy views (Home, Settings, Sessions, and Provider editors) by up to 87%, adds hover route preloading with flicker-free transitions, removes redundant tray waterfall refreshes, virtualizes long usage logs, and defers session/key search filtering.",
        },
      },
      {
        title: {
          zh: "数据库读写分离、代理断网自愈与更新提速",
          "zh-TW": "資料庫讀寫分離、代理斷網自癒與更新提速",
          en: "Read/Write DB Separation, Proxy Self-Healing & Faster Updates",
        },
        detail: {
          zh: "高频只读查询切换独立读连接，年度活动后台扫描与手动用量刷新解耦不再互相锁死；休眠唤醒或切换网络时自动清理单供应商代理死连接池，代理报错精准提示中文排查步骤；冷启动自动并发择优刷新登录态、多镜像更新竞速提速，等待活跃请求排空支持实时倒计时与取消/立即安装；已开控制台窗口直接聚焦不再重载冲毁表单，深色首帧告别白闪。",
          "zh-TW":
            "高頻唯讀查詢切換獨立讀連線，年度活動背景掃描與手動用量重新整理徹底解耦不再互相鎖死；休眠喚醒或切換網路時自動清理單供應商代理死連線池，代理報錯精準提示中文排查步驟；冷啟動自動並發擇優刷新登入態、多鏡像更新競速提速，等待活躍請求排空支援即時倒數與取消/立即安裝；已開控制台視窗直接聚焦不再重載沖毀表單，深色首幀告別白閃。",
          en: "Moves high-frequency reads to the dedicated SQLite read connection, decouples background activity scans from manual usage sync, clears stale per-provider proxy pools on network changes with clear Chinese diagnostics, races update mirrors with cancelable/forceable drain progress, warms relay sessions on cold start, and refocuses open console windows without reloading or dark-mode white flashes.",
        },
      },
      {
        title: {
          zh: "年度报告视觉融合、高缩放适配与无障碍升级",
          "zh-TW": "年度報告視覺融合、高縮放適配與無障礙升級",
          en: "Annual Report Polish, High-Zoom Layout & Accessibility",
        },
        detail: {
          zh: "年度报告入口融入 LuchiKey 藏青蓝胶囊风格并在失焦窗口暂停动画；弹窗补齐 Windows 贴角窗口三键、系统高对比度支持及 115%–125% 缩放自适应，海报改为单次无损 PNG 缓存；同步修复窄窗顶栏防裁切、代理密码显隐按钮键盘可达性、深色嵌套弹窗边框对比度与教程正文焦点环。",
          "zh-TW":
            "年度報告入口融入 LuchiKey 藏青藍膠囊風格並在失焦視窗暫停動畫；彈窗補齊 Windows 貼角視窗三鍵、系統高對比支援及 115%–125% 縮放自適應，海報改為單次無損 PNG 快取；同步修復窄窗頂欄防裁切、代理密碼顯隱按鈕鍵盤可達性、深色嵌套彈窗邊框對比度與教學正文焦點環。",
          en: "Aligns the Annual Report button with the navy capsule shell (pausing animations when unfocused), adds corner window controls, high-contrast rules, 115%–125% zoom layout fixes, and cached single-pass lossless PNG poster rendering; also fixes narrow title-bar overflow, proxy password button keyboard access, dark dialog border contrast, and guide focus rings.",
        },
      },
    ],
  },
  "1.0.80": {
    version: "1.0.80",
    items: [
      {
        title: {
          zh: "年度编程报告与分享海报",
          "zh-TW": "年度程式設計報告與分享海報",
          en: "Annual Coding Report & Shareable Poster",
        },
        detail: {
          zh: "在「设置 → 关于」或本弹窗顶部打开年度报告，回顾全年 Token 用量、活跃日历、最忙时段、常用工具与模型、命令/提交统计、徽章及画像（中性/锐评），支持导出 PNG 或复制海报图片，全部统计仅在本机完成不上传。",
          "zh-TW":
            "在「設定 → 關於」或本彈窗頂部開啟年度報告，回顧全年 Token 用量、活躍日曆、最忙時段、常用工具與模型、命令/提交統計、徽章與畫像（中性/銳評），支援匯出 PNG 或複製海報圖片，全部統計僅在本機完成不上傳。",
          en: "Open your Annual Report from Settings → About or the top of this dialog to review yearly tokens, active calendar, peak hours, favorite tools/models, command/commit counts, earned badges, and portrait copy (neutral/roast). Export or copy light/dark PNG posters — all computed locally.",
        },
      },
      {
        title: {
          zh: "供应商单独设置代理",
          "zh-TW": "供應商單獨設定代理",
          en: "Per-Provider Proxy URL",
        },
        detail: {
          zh: "编辑第三方供应商时可单独填写代理地址（支持 http/https/socks5/socks5h 及账号密码），全局代理优先，未配置时跟随系统代理；经路由/聚合转发、测速、拉取模型与用量查询均生效，且显式代理不可达时绝不静默直连回退。",
          "zh-TW":
            "編輯第三方供應商時可單獨填寫代理位址（支援 http/https/socks5/socks5h 及帳號密碼），全域代理優先，未設定時跟隨系統代理；經路由/聚合轉發、測速、拉取模型與用量查詢皆生效，且明確代理不可達時絕不靜默直連回退。",
          en: "Configure an optional per-provider proxy (http/https/socks5/socks5h with optional credentials) for third-party providers. Global proxy takes precedence; applies to routed/stacked requests, speed tests, model fetching, and usage queries without silent direct fallback.",
        },
      },
      {
        title: {
          zh: "用量精度、Skills 安全与托盘体验修复",
          "zh-TW": "用量精度、Skills 安全與系統匣體驗修復",
          en: "Usage Accuracy, Skills Safety & Tray Fixes",
        },
        detail: {
          zh: "修复 Qoder Anthropic 协议缓存重复计费、Codex 压缩时切模型记错用量、超过 4 位小数模型价格无法保存与 Claude 空白模型名问题；Skill 导入/更新失败不再残留残缺文件并自动清理超过 24 小时的中断暂存；粘贴单个网址即可一键填充 HTTP MCP 草稿；修复 OpenCode Go 自动模式思考耗尽预算、mise 安装包误覆盖、Pi 多行模板描述与托盘同邮箱多工作区名称显示。",
          "zh-TW":
            "修復 Qoder Anthropic 協定快取重複計費、Codex 壓縮時切換模型記錯用量、超過 4 位小數模型價格無法儲存與 Claude 空白模型名問題；Skill 匯入/更新失敗不再殘留殘缺檔案並自動清理超過 24 小時的中斷暫存；貼上單一網址即可一鍵填入 HTTP MCP 草稿；修復 OpenCode Go 自動模式思考耗盡預算、mise 安裝套件誤覆蓋、Pi 多行範本描述與系統匣同信箱多工作區名稱顯示。",
          en: "Fixes Qoder Anthropic double-counted cache tokens, Codex mid-compaction model attribution, >4-decimal pricing saves, and blank Claude log models; makes Skill imports/updates atomic and cleans stale >24h staging folders; fills HTTP MCP drafts from a pasted URL; fixes OpenCode Go Auto Mode thinking exhaustion, mise package protection, Pi block-scalar templates, and ChatGPT workspace visibility in the tray.",
        },
      },
    ],
  },
  "1.0.79": {
    version: "1.0.79",
    items: [
      {
        title: {
          zh: "同步上游 v4.0.66 核心功能与巴西葡萄牙语",
          "zh-TW": "同步上游 v4.0.66 核心功能與巴西葡萄牙語",
          en: "Synced Upstream v4.0.66 Features & pt-BR Localization",
        },
        detail: {
          zh: "Windows 会话管理支持一键在首选终端恢复会话；隐私过滤器新增自定义关键词/正则规则与实时预览；请求详情点「未定价」可直接补填模型价格；应用页合并展示桌面版与命令行版并改为三态菜单；手打模型 ID 自动补全已知参数；新增巴西葡萄牙语（pt-BR）、Kimi K3.2 Flash 预设，并跟随腾讯官方将 CodeBuddy CLI 改名为 WorkBuddy Code。",
          "zh-TW":
            "Windows 工作階段管理支援一鍵在首選終端機恢復工作階段；隱私過濾器新增自訂關鍵字/正規表示式規則與即時預覽；請求詳情點「未定價」可直接補填模型價格；應用頁合併顯示桌面版與命令列版並改為三態選單；手動輸入模型 ID 自動補全已知參數；新增巴西葡萄牙語（pt-BR）、Kimi K3.2 Flash 預設，並跟隨騰訊官方將 CodeBuddy CLI 改名為 WorkBuddy Code。",
          en: "Adds one-click session resume in your preferred Windows terminal, custom keyword/regex privacy filter rules with live preview, inline pricing setup directly from unpriced requests, merged desktop/CLI app rows with a 3-state menu, auto-filled model metadata when typing IDs, Brazilian Portuguese (pt-BR), the Kimi K3.2 Flash preset, and the WorkBuddy Code rename.",
        },
      },
      {
        title: {
          zh: "数据库损坏恢复、路由报错与用量准确性修复",
          "zh-TW": "資料庫損壞還原、路由錯誤與用量準確性修復",
          en: "Database Recovery, Routing Errors & Usage Fixes",
        },
        detail: {
          zh: "数据库文件损坏时自动寻找最新可用备份并询问恢复，启动报错窗口跟随界面语言；修复 Claude 经路由使用 OpenAI Chat / Gemini Native 上游中途报错被误判为正常结束的问题；修复 Copilot 切模型报错、Codex Windows 多实例重启与工作区名显示、换到 Kimi 后压缩失败、OpenCode 历史用量重复累加与余额刷新过频。",
          "zh-TW":
            "資料庫檔案損壞時自動尋找最新可用備份並詢問還原，啟動錯誤視窗跟隨介面語言；修復 Claude 經路由使用 OpenAI Chat / Gemini Native 上游中途錯誤被誤判為正常結束的問題；修復 Copilot 切換模型錯誤、Codex Windows 多執行個體重啟與工作區名稱顯示、換到 Kimi 後壓縮失敗、OpenCode 歷史用量重複累加與餘額刷新過頻。",
          en: "Offers to restore the latest usable backup when the SQLite database is damaged and honors the saved UI language in startup dialogs; reports mid-stream upstream errors back to Claude instead of treating them as success; fixes Copilot model-switching errors, Windows default-instance Codex restarts, workspace labels, Kimi compaction retries, OpenCode pruned-message double counting, and redundant balance refreshes.",
        },
      },
      {
        title: {
          zh: "新版教程视频与视觉性能打磨",
          "zh-TW": "新版教學影片與視覺效能打磨",
          en: "Updated Tutorial Video & Visual Polish",
        },
        detail: {
          zh: "同步新版《LuchiKey 桌面端使用教程》视频地址；优化半透明托盘对比度、字体与无障碍标签，接入 3D WebP 视觉素材并升级弹窗与下载页；新增路由切换骨架屏并实现供应商预设懒加载以进一步瘦身弹窗包体积。",
          "zh-TW":
            "同步新版《LuchiKey 桌面端使用教學》影片網址；最佳化半透明系統匣對比度、字型與無障礙標籤，接入 3D WebP 視覺素材並升級彈窗與下載頁；新增路由切換骨架屏並實作供應商預設懶載入以進一步精簡彈窗體積。",
          en: "Points the in-app guide to the refreshed LuchiKey desktop tutorial video; improves translucent tray contrast, typography, and accessibility with new 3D WebP visuals and upgraded dialogs/download page; adds delayed route skeletons and lazy-loaded provider presets to slim shared dialog chunks.",
        },
      },
    ],
  },
  "1.0.78": {
    version: "1.0.78",
    items: [
      {
        title: {
          zh: "新增应用内《桌面端使用教程》",
          "zh-TW": "新增應用程式內《桌面端使用教學》",
          en: "Built-in Desktop User Guide",
        },
        detail: {
          zh: "内置 5 章图文指南，手把手讲清界面布局、30 秒一键接入主力工具、本地路由多线路容灾、系统托盘与高频技巧以及常见排障。每章自带一键直达操作按钮，离线也能随时查阅。",
          "zh-TW":
            "內建 5 章圖文指南，手把手說明介面配置、30 秒一鍵接入主力工具、本機路由多線路容錯、系統匣與高頻技巧以及常見排障。每章內建一鍵直達操作按鈕，離線也能隨時查閱。",
          en: "Adds a 5-chapter interactive guide covering the workspace layout, 30-second setup for your core tools, local routing failover, tray and workflow shortcuts, and troubleshooting—each with one-click jump actions and full offline access.",
        },
      },
      {
        title: {
          zh: "4 处全局快捷入口随时呼出",
          "zh-TW": "4 處全域快捷入口隨時開啟",
          en: "Four Global Quick-Access Entry Points",
        },
        detail: {
          zh: "顶栏新增常驻「使用教程」按钮，同时在账号下拉菜单、设置「关于」页与「全部功能 / 快捷搜索」中均可一键打开，遇到问题无需离开当前窗口即可快速查找指引。",
          "zh-TW":
            "頂列新增常駐「使用教學」按鈕，同時在帳號下拉選單、設定「關於」頁與「全部功能 / 快捷搜尋」中皆可一鍵開啟，遇到問題無需離開目前視窗即可快速查找指引。",
          en: "Access the guide anytime from the persistent User Guide button in the top bar, the account menu, Settings → About, or All Features and Quick Search without leaving your current window.",
        },
      },
    ],
  },
  "1.0.77": {
    version: "1.0.77",
    items: [
      {
        title: {
          zh: "自动更新等待与切换端口更稳妥",
          "zh-TW": "自動更新等待與切換連接埠更穩妥",
          en: "Safer Update Draining & Port Switching",
        },
        detail: {
          zh: "修复空闲的 Codex WebSocket 连接导致更新等待重启超时的问题，同时避免在切换本地端口时误断正在进行的回答。",
          "zh-TW":
            "修復閒置的 Codex WebSocket 連線導致更新等待重啟逾時的問題，同時避免在切換本機連接埠時誤斷正在進行的回答。",
          en: "Fixes idle Codex WebSocket connections causing update wait-to-restart timeouts and prevents local port changes from interrupting in-flight responses.",
        },
      },
      {
        title: {
          zh: "备份恢复、网络切换与报错透传更可靠",
          "zh-TW": "備份還原、網路切換與錯誤透傳更可靠",
          en: "More Reliable Backups, Network Recovery & Error Passthrough",
        },
        detail: {
          zh: "补齐只读数据库备份并发保护，过滤 Windows 虚拟网卡与参数噪音造成的误触发，降低 macOS 与 Linux 后台唤醒检测开销；使用第三方自有密钥时，流式报错将原样透传便于排查。",
          "zh-TW":
            "補齊唯讀資料庫備份併發保護，過濾 Windows 虛擬網卡與參數雜訊造成的誤觸發，降低 macOS 與 Linux 背景喚醒偵測開銷；使用第三方自有金鑰時，串流錯誤將原樣透傳便於排查。",
          en: "Adds concurrent-read lock protection for database backups, filters Windows virtual-adapter and parameter noise, reduces macOS/Linux wake-detection overhead, and passes third-party BYOK streaming errors through verbatim.",
        },
      },
      {
        title: {
          zh: "更新弹窗与托盘视觉及流畅度打磨",
          "zh-TW": "更新彈窗與系統匣視覺及流暢度打磨",
          en: "Polished Update Dialogs, Tray Contrast & Lighter Overhead",
        },
        detail: {
          zh: "统一确认弹窗与授权恢复页的按钮层级，提升半透明玻璃态托盘的文字与进度条对比度，并进一步降低后台轮询与页面监听开销。",
          "zh-TW":
            "統一確認彈窗與授權恢復頁的按鈕層級，提升半透明玻璃態系統匣的文字與進度條對比度，並進一步降低背景輪詢與頁面監聽開銷。",
          en: "Harmonizes button hierarchy across update confirmation and elevation-recovery views, improves text and progress contrast in the translucent tray panel, and trims background polling and DOM observer overhead.",
        },
      },
    ],
  },
  "1.0.76": {
    version: "1.0.76",
    items: [
      {
        title: {
          zh: "切网、唤醒与换线自愈更快更稳",
          "zh-TW": "切網、喚醒與換線自癒更快更穩",
          en: "Faster Network-Switch, Wake & Failover Recovery",
        },
        detail: {
          zh: "修复关闭系统代理后残留旧连接池及固定线路被预热覆盖的问题；休眠唤醒或切换 VPN / Wi-Fi 时自动重建连接并秒断失效 WebSocket，避免长卡顿。",
          "zh-TW":
            "修復關閉系統代理後殘留舊連線池及固定線路被預熱覆蓋的問題；休眠喚醒或切換 VPN / Wi-Fi 時自動重建連線並秒斷失效 WebSocket，避免長時間卡頓。",
          en: "Fixes stale proxy pools after disabling the system proxy and preserves pinned mirrors during prewarm; automatically rebuilds connections and drops dead WebSocket links on wake or VPN/Wi-Fi changes.",
        },
      },
      {
        title: {
          zh: "自动更新安全重启与后台降噪",
          "zh-TW": "自動更新安全重啟與背景降噪",
          en: "Safe Update Restarts & Quieter Background Updates",
        },
        detail: {
          zh: "有活跃对话时，右下角提示、关于页与系统托盘均会二次确认，支持等待当前对话完成后自动重启；后台静默下载失败不再弹红字打扰，切换镜像或直连重试进度清晰可见，Windows 取消授权后可一键重启恢复。",
          "zh-TW":
            "有活躍對話時，右下角提示、關於頁與系統匣皆會二次確認，支援等待目前對話完成後自動重啟；背景靜默下載失敗不再彈紅字打擾，切換鏡像或直連重試進度清晰可見，Windows 取消授權後可一鍵重啟恢復。",
          en: "Prompts before restarting while chats are active across the update toast, About page, and tray—with an option to wait for active chats to finish; silences background download error toasts, shows mirror-switch and direct-retry status, and adds one-click recovery after canceled Windows elevation.",
        },
      },
      {
        title: {
          zh: "首屏聚焦工具卡、更轻后台与中文排障引导",
          "zh-TW": "首屏聚焦工具卡、更輕背景與中文排障引導",
          en: "Focused Home Layout, Lighter Background & Clearer Errors",
        },
        detail: {
          zh: "默认窗口首屏优先呈现四张工具卡并收口壳层顶部横幅；首页「本地路由」提示现覆盖全部主力工具并支持一键启用；后台扫盘与数据库读写显著减负，常见本地与代理报错提供清晰中文说明与端口冲突一键换端口。",
          "zh-TW":
            "預設視窗首屏優先呈現四張工具卡並收口外框頂部橫幅；首頁「本機路由」提示現涵蓋全部主力工具並支援一鍵啟用；背景掃描與資料庫讀寫顯著減負，常見本機與代理報錯提供清晰中文說明與連接埠衝突一鍵換埠。",
          en: "Brings all 4 core tool cards above the fold and consolidates top shell banners into a single priority slot; Home's Local Routing tip now covers all primary tools with one-click enablement; reduces background scanning and DB lock contention, and adds clearer localized diagnostics with one-click free-port recovery.",
        },
      },
    ],
  },
  "1.0.75": {
    version: "1.0.75",
    items: [
      {
        title: {
          zh: "冷建 WebSocket 首域失败立即并发竞速换域",
          "zh-TW": "冷建 WebSocket 首域失敗立即併發競速換域",
          en: "Cold WebSocket Health Race on First-Mirror Failure",
        },
        detail: {
          zh: "冷建 WebSocket 握手在首域失败（严格在升级前、零重复会话/计费）时立即对剩余 LuchiKey 官方镜像发起错峰只读 HEAD /health 竞速并直接切换至最快健康域，避免串行 4 秒等待（同时预热大包连接池，非 LuchiKey 域保持不变）。",
          "zh-TW":
            "冷建 WebSocket 交握在首域失敗（嚴格在升級前、零重複工作階段/計費）時立即對剩餘 LuchiKey 官方鏡像發起錯峰唯讀 HEAD /health 競速並直接切換至最快健康域，避免串行 4 秒等待（同時預熱大包連線池，非 LuchiKey 域保持不變）。",
          en: "When a cold WebSocket handshake fails on the first LuchiKey mirror (strictly pre-upgrade with zero duplicate sessions or billing), Switch now runs a staggered read-only HEAD /health race excluding the failed host and jumps directly to the winning healthy mirror instead of stepping serially.",
        },
      },
      {
        title: {
          zh: "Codex 模型列表复用已预热快速连接池",
          "zh-TW": "Codex 模型清單複用已預熱快速連線池",
          en: "Codex Models Passthrough Reuses Prewarmed Pool",
        },
        detail: {
          zh: "针对 LuchiKey 官方 5 域的 /v1/models 透传请求改用与竞速预热一致的快速 HTTP/2 连接池（4 秒建连超时），减少冷建连接耗时；第三方与本地地址维持原有行为。",
          "zh-TW":
            "針對 LuchiKey 官方 5 域的 /v1/models 透傳請求改用與競速預熱一致的快速 HTTP/2 連線池（4 秒連線逾時），減少冷建連線耗時；第三方與本機位址維持原有行為。",
          en: "Codex /v1/models passthrough requests for LuchiKey's 5 official mirrors now share the prewarmed fast HTTP/2 connection pool (4s connect cap), cutting cold-dial latency while keeping third-party and loopback targets unchanged.",
        },
      },
    ],
  },
  "1.0.74": {
    version: "1.0.74",
    items: [
      {
        title: {
          zh: "5 域健康竞速与 4 秒快速换域",
          "zh-TW": "5 域健康競速與 4 秒快速換域",
          en: "5-Domain Health Race & 4s Fast Failover",
        },
        detail: {
          zh: "启动、唤醒与主域建连失败时对 LuchiKey 官方 5 域发起错峰只读 HEAD /health 竞速并直接预热获胜镜像的大小双连接池（零额外计费风险）；非末位镜像 TCP+TLS 建连超时收紧至 4 秒（严格保持请求投递后绝不重放 POST）。",
          "zh-TW":
            "啟動、喚醒與主域連線失敗時對 LuchiKey 官方 5 域發起錯峰唯讀 HEAD /health 競速並直接預熱勝出鏡像的大小雙連線池；非末位鏡像 TCP+TLS 連線逾時收緊至 4 秒（嚴格保持請求送出後絕不重放 POST）。",
          en: "Staggered read-only HEAD /health race picks the fastest healthy LuchiKey mirror on startup, wake, and primary connect failure while warming both Regular and Large fast-connect pools; non-final mirror connect timeout drops from 10s to 4s with zero POST replay after delivery.",
        },
      },
      {
        title: {
          zh: "共享 TLS 1.3 会话缓存、24 KiB 压缩与非流式响应 gzip",
          "zh-TW": "共用 TLS 1.3 工作階段快取、24 KiB 壓縮與非串流回應 gzip",
          en: "Shared TLS 1.3 Resumption, 24 KiB zstd & Non-Stream POST gzip",
        },
        detail: {
          zh: "HTTP/2 与 WebSocket 共享同一份 TLS 1.3 会话票据缓存，冷建 WS 省去 1 个跨洋 RTT；LuchiKey 5 域 zstd 上传压缩阈值下探至 24 KiB（>4 MiB 自动切至 1 级以降低 CPU 尖峰），并为未指定 Accept-Encoding 的非流式 POST 响应默认补齐 gzip。",
          "zh-TW":
            "HTTP/2 與 WebSocket 共用同一份 TLS 1.3 工作階段票據快取，冷建 WS 省去 1 個跨洋 RTT；LuchiKey 5 域 zstd 上傳壓縮門檻下探至 24 KiB（>4 MiB 自動切至 1 級以降低 CPU 尖峰），並為未指定 Accept-Encoding 的非串流 POST 回應預設補齊 gzip。",
          en: "HTTP/2 and WebSocket now share a single TLS 1.3 session-resumption cache to save 1 RTT on cold WS dials; LuchiKey zstd upload compression starts at 24 KiB (switching to level 1 above 4 MiB to curb CPU spikes), and non-streaming LuchiKey POST responses default to gzip when unspecified.",
        },
      },
      {
        title: {
          zh: "macOS / Linux 唤醒自动重预热与本地路由引导",
          "zh-TW": "macOS / Linux 喚醒自動重預熱與本機路由引導",
          en: "macOS / Linux Wake Refresh & Local Routing Guide",
        },
        detail: {
          zh: "为 macOS 与 Linux 补齐休眠唤醒检测，自动重建过期连接池并重新预热健康域；首页为仍处于直连模式的用户新增轻量化一次性「开启本地路由」提示条。",
          "zh-TW":
            "為 macOS 與 Linux 補齊休眠喚醒偵測，自動重建過期連線池並重新預熱健康域；首頁為仍處於直連模式的使用者新增輕量化一次性「開啟本機路由」提示列。",
          en: "Adds sleep/resume detection on macOS and Linux to rebuild stale proxy pools and re-prewarm healthy origins, plus a subtle dismissible Home tip guiding Direct Mode users to Local Routing.",
        },
      },
    ],
  },
  "1.0.73": {
    version: "1.0.73",
    items: [
      {
        title: {
          zh: "界面视觉对比度与控件细节全面修复",
          "zh-TW": "介面視覺對比度與控制項細節全面修復",
          en: "Visual Contrast & Control Polish",
        },
        detail: {
          zh: "修复暗色模式下 API Key 快速换分组白底白字与更新亮点卡片融底问题；补齐表单控件边框并统一单选/复选与下拉样式，提升浅/深色状态文案、用量额度与系统托盘对比度，并优化宽屏居中与品牌图标浅色徽章展示。",
          "zh-TW":
            "修復深色模式下 API Key 快速換分組白底白字與更新亮點卡片融底問題；補齊表單控制項邊框並統一單選/核取與下拉樣式，提升淺/深色狀態文案、用量額度與系統匣對比度，並最佳化寬螢幕置中與品牌圖示淺色徽章顯示。",
          en: "Fixes unreadable dark-mode text in the API Key quick group switcher and low-contrast What's New cards; restores form field borders, unifies native radio/checkbox/select controls, improves light/dark contrast across status labels, quota lines, and tray rows, and refines wide-screen framing and light icon badges.",
        },
      },
      {
        title: {
          zh: "恢复全仓浮层苹果减速动效与交互细节",
          "zh-TW": "恢復全倉浮層蘋果減速動效與互動細節",
          en: "Apple-Style Overlay Motion & Micro-Interactions",
        },
        detail: {
          zh: "修复全仓弹窗、抽屉与下拉菜单 180ms/120ms 非对称减速曲线被编译忽略的问题；优化复制成功双图标形变反馈、切页内容轻柔入场与分段滑块过渡，进度条统一改用 GPU 缩放动画，并完整遵循减弱动态效果偏好。",
          "zh-TW":
            "修復全倉彈窗、抽屜與下拉選單 180ms/120ms 非對稱減速曲線被編譯忽略的問題；最佳化複製成功雙圖示形變回饋、切頁內容輕柔入場與分段滑塊過渡，進度條統一改用 GPU 縮放動畫，並完整遵循減少動態效果偏好。",
          en: "Restores the 180ms/120ms asymmetric deceleration easing across dialogs, sheets, and menus; adds smooth Copy-to-Check morph feedback, gentle page-content transitions, fluid segmented-pill resizing, and GPU-composited progress bars with full reduced-motion support.",
        },
      },
      {
        title: {
          zh: "运行流畅度、后台省电与冷启动再瘦身",
          "zh-TW": "執行流暢度、背景省電與冷啟動再瘦身",
          en: "Smoother Runtime, Idle Power Savings & Lighter Startup",
        },
        detail: {
          zh: "消除供应商模式面板与 Grok Build 桌面端无效高频轮询，收敛账号上下文扇出与列表重算，窗口隐藏到托盘后自动暂停后台定时器；更新亮点改为升级时按需加载，非首屏词条进一步延迟补载，降低冷启动解析开销。",
          "zh-TW":
            "消除供應商模式面板與 Grok Build 桌面端無效高頻輪詢，收斂帳號上下文扇出與列表重算，視窗隱藏到系統匣後自動暫停背景計時器；更新亮點改為升級時按需載入，非首屏詞條進一步延遲補載，降低冷啟動解析開銷。",
          en: "Eliminates redundant polling in the switch-mode panel and Grok Build Desktop section, narrows account-context re-renders and key-list recomputation, and pauses background timers when hidden to the tray; lazy-loads release highlights only on upgrades and defers additional secondary locale namespaces for faster cold starts.",
        },
      },
    ],
  },
  "1.0.72": {
    version: "1.0.72",
    items: [
      {
        title: {
          zh: "非 Codex 模型列表默认启用 gzip 压缩",
          "zh-TW": "非 Codex 模型清單預設啟用 gzip 壓縮",
          en: "Default gzip Compression for Non-Codex Model Lists",
        },
        detail: {
          zh: "经本地路由转发至 LuchiKey 官方 5 域网关的 Gemini / Antigravity 等 GET .../models 请求在客户端未指定 Accept-Encoding 时默认补齐 gzip 并透明解压（兼容 HTTP/2 :authority 入站），保留客户端及供应商显式请求头，避免回落慢速明文列表拉取；同时补齐 5 域 × 6 条对话路径的 zstd 上传压缩回归验证。",
          "zh-TW":
            "經本地路由轉發至 LuchiKey 官方 5 域閘道的 Gemini / Antigravity 等 GET .../models 請求在用戶端未指定 Accept-Encoding 時預設補齊 gzip 並透明解壓（相容 HTTP/2 :authority 入站），保留用戶端及供應商顯式標頭，避免回落慢速明文清單；同時補齊 5 域 × 6 條對話路徑的 zstd 上傳壓縮回歸驗證。",
          en: "Forwarded non-Codex GET .../models requests (Gemini / Antigravity) to LuchiKey's 5 gateway domains now default to Accept-Encoding: gzip when unspecified and decompress transparently (including HTTP/2 :authority requests without a Host header), preserving explicit client/provider headers and avoiding slow uncompressed catalog fetches; adds 5-domain × 6-conversation-path zstd upload regression tests.",
        },
      },
    ],
  },
  "1.0.71": {
    version: "1.0.71",
    items: [
      {
        title: {
          zh: "支持 Grok Build Desktop 统一管理与用量统计",
          "zh-TW": "支援 Grok Build Desktop 統一管理與用量統計",
          en: "Grok Build Desktop Management & Usage Tracking",
        },
        detail: {
          zh: "可与 Grok Build CLI 在同一入口管理：在授权中心收录并切换桌面端账号（官方卡支持联动），支持同步第三方供应商、MCP 与插件，并自动记录桌面端用量（可在用量设置中随时关闭）。",
          "zh-TW":
            "可與 Grok Build CLI 於同一入口管理：在授權中心收錄並切換桌面端帳號（官方卡支援連動），支援同步第三方供應商、MCP 與外掛，並自動記錄桌面端用量（可於用量設定中隨時關閉）。",
          en: "Manage Grok Build Desktop alongside Grok Build CLI: import and switch desktop accounts in the Authorization Center (with optional official-card linking), sync third-party providers, MCP servers, and plugins, and track desktop usage automatically (can be toggled off in Usage settings).",
        },
      },
      {
        title: {
          zh: "本地用量支持导出 Excel / CSV 与计费修复",
          "zh-TW": "本機用量支援匯出 Excel / CSV 與計費修復",
          en: "Excel / CSV Usage Export & Cost Tracking Fixes",
        },
        detail: {
          zh: "用量统计页新增本地导出 Excel（含总览、请求日志与多维汇总）及 CSV 请求日志（不含密钥与对话内容）；修复火山方舟横杠版本号模型漏计费用、带 Content-Length 失败流记录异常与 ZCode 关闭思考强度显示。",
          "zh-TW":
            "用量統計頁新增本機匯出 Excel（含總覽、請求日誌與多維彙整）及 CSV 請求日誌（不含金鑰與對話內容）；修復火山方舟連字號版本號模型漏計費用、帶 Content-Length 失敗串流記錄異常與 ZCode 關閉思考強度顯示。",
          en: "Export local usage statistics to Excel (summary, request logs, and breakdowns) or CSV request logs without API keys or conversation text; fixes missing pricing for dash-versioned Volcengine Ark models, failed streaming responses with Content-Length, and ZCode disabled-thinking labels.",
        },
      },
      {
        title: {
          zh: "代理路由、Antigravity 与托盘体验升级",
          "zh-TW": "代理路由、Antigravity 與系統匣體驗升級",
          en: "Proxy Routing, Antigravity & Tray Enhancements",
        },
        detail: {
          zh: "后台登录与额度查询自动跟随系统代理；修复 Codex 路由/聚合下生图工具消失与自定义请求头转发、llama.cpp 上 Qwen 对话中 system 消息报错及 Copilot 思考过程显示；Antigravity 第三方供应商支持关闭上游流式、携带自定义请求头拉取模型及直连思考等级，托盘零/欠费余额统一右侧展示，并更新 StepFun/Step Code 图标与安装来源识别。",
          "zh-TW":
            "背景登入與額度查詢自動跟隨系統代理；修復 Codex 路由/聚合下生圖工具消失與自訂請求標頭轉發、llama.cpp 上 Qwen 對話中 system 訊息報錯及 Copilot 思考過程顯示；Antigravity 第三方供應商支援關閉上游串流、攜帶自訂請求標頭拉取模型及直連思考等級，系統匣零/欠費餘額統一右側顯示，並更新 StepFun/Step Code 圖示與安裝來源識別。",
          en: "Background Claude/agy auth and quota checks now follow the system proxy; fixes Codex image-tool discovery and custom headers under routing/aggregation, mid-conversation system errors for Qwen on llama.cpp, and Copilot reasoning display; third-party Antigravity providers gain upstream streaming overrides, custom-header model fetching, and direct thinking levels; tray zero/negative balances align inline on the right, and StepFun/Step Code logo & install detection are updated.",
        },
      },
    ],
  },
  "1.0.70": {
    version: "1.0.70",
    items: [
      {
        title: {
          zh: "默认开启后台自动下载更新",
          "zh-TW": "預設開啟背景自動下載更新",
          en: "Background Auto-Download Updates Enabled by Default",
        },
        detail: {
          zh: "新装及升级用户默认在后台静默下载新版本，下载完成后提示一键安装重启，不中断当前使用。",
          "zh-TW":
            "新安裝及升級使用者預設於背景靜默下載新版本，下載完成後提示一鍵安裝重啟，不中斷目前使用。",
          en: "Fresh installs and upgraded users now silently download new versions in the background and see a one-click install & restart prompt once ready, without interrupting ongoing work.",
        },
      },
      {
        title: {
          zh: "随时可控与环境兼容",
          "zh-TW": "隨時可控與環境相容",
          en: "Full User Control & Environment Compatibility",
        },
        detail: {
          zh: "可在「设置 → 关于」中随时关闭自动更新；便携版及不支持自更新的环境仍保持手动下载。",
          "zh-TW":
            "可於「設定 → 關於」中隨時關閉自動更新；可攜版及不支援自動更新的環境仍維持手動下載。",
          en: "You can turn off auto-updates anytime in Settings → About; portable builds and environments without self-update support stay on manual downloads.",
        },
      },
    ],
  },
  "1.0.69": {
    version: "1.0.69",
    items: [
      {
        title: {
          zh: "界面对比度、布局对齐与交互细节打磨",
          "zh-TW": "介面對比度、版面配置對齊與互動細節打磨",
          en: "Contrast, Layout Alignment & Interaction Polish",
        },
        detail: {
          zh: "默认启动窗完整保留会员卡订阅进度条，控件边框与暗色开关对比度达标；补齐 3 个弹窗的关闭入口与加载骨架，统一页头消除切页跳动；消除双滚动条，并优化价格页筛选抽屉与吸顶目录。",
          "zh-TW":
            "預設啟動視窗完整保留會員卡訂閱進度條，控制項邊框與暗色開關對比度達標；補齊 3 個彈窗的關閉入口與載入骨架，統一頁首消除切頁跳動；消除雙捲軸，並最佳化價格頁篩選抽屜與置頂目錄。",
          en: "Keeps the membership subscription progress bar visible in the default launch window and brings control borders and dark-mode switches up to contrast standards; adds close buttons and loading skeletons to 3 dialogs and unifies page headers to stop tab-switch shifts; removes double scrollbars and refines the pricing filter drawer and sticky table of contents.",
        },
      },
      {
        title: {
          zh: "丝滑动效与页面流畅度全面升级",
          "zh-TW": "絲滑動效與頁面流暢度全面升級",
          en: "Smoother Motion & Page Responsiveness",
        },
        detail: {
          zh: "修复全仓按钮按压过渡，分段切换新增滑动胶囊，钱包栏支持平滑折叠，弹窗防吞连点；大幅优化供应商卡片与日志表的重渲染及高亮性能，改用共享分钟时钟并补齐完整减少动态效果降级。",
          "zh-TW":
            "修復全倉按鈕按壓過渡，分段切換新增滑動膠囊，錢包列支援平滑收合，彈窗防吞連點；大幅最佳化供應商卡片與日誌表的重渲染及高亮效能，改用共用分鐘時鐘並補齊完整減少動態效果降級。",
          en: "Fixes button press transitions across the app, adds sliding pills to segmented controls, smoothly collapses the wallet bar, and prevents dialogs from swallowing rapid clicks; significantly speeds up provider-card and log-table re-renders and highlighting, shares a single minute clock, and adds full reduced-motion fallbacks.",
        },
      },
      {
        title: {
          zh: "冷启动与系统托盘大幅瘦身提速",
          "zh-TW": "冷啟動與系統匣大幅瘦身提速",
          en: "Faster Cold Start & Lighter System Tray",
        },
        detail: {
          zh: "首帧必载减少约 231 KB 并消除语言包串行等待，vendor-zod 移出首屏，常规弹窗脱离 Motion 运行时；系统托盘体积直降 40%，编辑弹窗减重 48%，品牌图标优化 59%。",
          "zh-TW":
            "首幀必載減少約 231 KB 並消除語言套件序列等待，vendor-zod 移出首屏，常規彈窗脫離 Motion 執行階段；系統匣體積直降 40%，編輯彈窗減重 48%，品牌圖示最佳化 59%。",
          en: "Trims ~231 KB from the initial load and removes serial locale-bundle waits; moves vendor-zod off the first screen and decouples standard dialogs from the Motion runtime; cuts tray size by 40%, editor dialog weight by 48%, and brand icon assets by 59%.",
        },
      },
    ],
  },
  "1.0.67": {
    version: "1.0.67",
    items: [
      {
        title: {
          zh: "账单支付、密钥批量编辑与账号安全体验优化",
          "zh-TW": "帳單支付、金鑰批次編輯與帳號安全體驗最佳化",
          en: "Billing, Bulk API Key Editing & Account Security Polish",
        },
        detail: {
          zh: "修复加密支付切单竞态与非终态拒单后重填哈希解锁，支持大额及欧洲小数金额输入；跨日打开签到自动刷新当日状态，抽奖重放清晰保留已确认奖品；批量编辑 API Key 保留原有额外分组并按目标分组交集校验模型，一键导出与代码片段兼容 Codex 模型目录格式；工单高频提交增加冷却提示并支持未发送草稿保护，优化订单分批开票校验、退款申请信息展示与密码长度即时提醒。",
          "zh-TW":
            "修復加密支付切單競態與非終態拒單後重填雜湊解鎖，支援大額及歐洲小數金額輸入；跨日開啟簽到自動重新整理當日狀態，抽獎重播清晰保留已確認獎品；批次編輯 API Key 保留原有額外分組並依目標分組交集校驗模型，一鍵匯出與程式碼片段相容 Codex 模型目錄格式；工單高頻提交增加冷卻提示並支援未送出草稿保護，最佳化訂單分批開票校驗、退款申請資訊顯示與密碼長度即時提醒。",
          en: "Fixes crypto payment order-switch races and hash re-submission after non-terminal rejections while supporting large and comma-decimal amounts; refreshes daily check-in automatically after midnight and preserves confirmed lottery prizes on replay; bulk API key edits keep existing extra groups and validate allowed models against group intersections with Codex catalog snippet support; adds ticket cooldown feedback and draft recovery, chunked invoice checks before refunds, and live password byte-length guidance.",
        },
      },
      {
        title: {
          zh: "代理串流稳定性、隐私过滤与多工具切换加固",
          "zh-TW": "代理串流穩定性、隱私過濾與多工具切換加固",
          en: "Proxy Streaming Stability, Privacy Filter & Client Switching",
        },
        detail: {
          zh: "收紧隐私过滤器通用规则以减少域名与常规字段误报，同时完整守护真实密钥与令牌；优化 Codex 思考块流式聚合与会话历史内存上限，大响应体更早转入后台解压；加固模式切换与浏览器授权取消并发保护，镜像切线凭据瞬时异常不再误刷退登；完善 Claude Desktop 跨平台安装识别、多账号切换锁安全与系统托盘交互防抖，并将用量 CSV 统一为 UTF-8 BOM 编码以改善表格软件打开体验。",
          "zh-TW":
            "收緊隱私過濾器通用規則以減少網域與常規欄位誤報，同時完整守護真實金鑰與權杖；最佳化 Codex 思考區塊串流彙整與對話歷史記憶體上限，大回應體更早轉入背景解壓；加固模式切換與瀏覽器授權取消並發保護，鏡像切線憑證瞬時異常不再誤刷登出；完善 Claude Desktop 跨平台安裝識別、多帳號切換鎖安全與系統匣互動防抖，並將用量 CSV 統一為 UTF-8 BOM 編碼以改善試算表軟體開啟體驗。",
          en: "Tightens generic privacy-filter rules to prevent false positives on hostnames and normal config fields while keeping real secrets protected; improves Codex reasoning stream handling, session-history memory caps, and earlier async decompression; hardens mode switching, browser-auth cancellation, and transient mirror-switch snapshots so temporary credential errors never drop sessions; refines Claude Desktop detection, account-switch locking, tray responsiveness, and UTF-8 BOM usage CSV exports.",
        },
      },
      {
        title: {
          zh: "桌面端性能提速、无障碍细节与构建瘦身",
          "zh-TW": "桌面端效能提速、無障礙細節與建置瘦身",
          en: "Desktop Performance, Accessibility & Smaller Bundle",
        },
        detail: {
          zh: "供应商健康状态改为单次批量查询并收敛后台无谓轮询，移除启动阶段非必要资源预载；多语言资源提取共享回退分片，前端打包体积净减约 980 KiB；完善托盘焦点切换、401 防风暴刷新与更新弹窗排队防叠盖；补齐提示词加载失败重试、中文输入法防误触、深链接风险全量校验及图标按钮无障碍标注，同时升级本地数据库分批空间回收与 Windows 签名环境清理机制。",
          "zh-TW":
            "供應商健康狀態改為單次批次查詢並收斂背景無謂輪詢，移除啟動階段非必要資源預載；多語言資源提取共享回退分片，前端打包體積淨減約 980 KiB；完善系統匣焦點切換、401 防風暴重新整理與更新彈窗排隊防疊蓋；補齊提示詞載入失敗重試、中文輸入法防誤觸、深連結風險全量校驗及圖示按鈕無障礙標註，同時升級本機資料庫分批空間回收與 Windows 簽章環境清理機制。",
          en: "Batches provider health checks into a single request, reduces idle background polling, and removes unnecessary startup preloads; deduplicates shared locale fallbacks to trim ~980 KiB from the renderer bundle; improves tray focus handling, 401 refresh guards, and sequential notice dialogs; adds prompt load-error retries, IME composition guards, full case-insensitive deep-link checks, icon accessibility labels, batched database vacuuming, and cleaner Windows signing cleanup.",
        },
      },
    ],
  },
  "1.0.66": {
    version: "1.0.66",
    items: [
      {
        title: {
          zh: "同步上游 v4.0.63：Windows 更新修复、Codex 路由与 Skills 提速",
          "zh-TW":
            "同步上游 v4.0.63：Windows 更新修復、Codex 路由與 Skills 提速",
          en: "Upstream v4.0.63 Sync: Windows Updater Fix, Codex Routing & Faster Skills",
        },
        detail: {
          zh: "Windows 应用内更新后自动解除执行限制恢复工具探测并修复关机崩溃；Codex 支持中途调整推理强度即时生效、退出聚合压缩自动改投、跨格式换模型续聊防 400，补充官方卡登录过期提示与路由字段校验；保存设置时保留当前供应商；Skills 更新提速并新增目录检测失败重试入口；内置 Kimi For Coding 1M 上下文预设与最新模型定价。",
          "zh-TW":
            "Windows 應用內更新後自動解除執行限制恢復工具偵測並修復關機崩潰；Codex 支援中途調整推理強度即時生效、退出聚合壓縮自動改投、跨格式換模型續聊防 400，補充官方卡登入過期提示與路由欄位校驗；儲存設定時保留目前供應商；Skills 更新提速並新增目錄偵測失敗重試入口；內建 Kimi For Coding 1M 上下文預設與最新模型定價。",
          en: "Windows in-app updates now clear post-update restrictions to restore tool detection and prevent shutdown crashes; Codex applies mid-session reasoning effort changes, reroutes compaction after leaving Aggregation, avoids 400 errors on cross-format model switches, and adds official-card expiry notices plus route field validation; saving settings preserves active providers; Skills updates run faster with retry UI on directory detection errors; includes the Kimi For Coding 1M context preset and updated model pricing.",
        },
      },
      {
        title: {
          zh: "账单、密钥与桌面端交互契约全面打磨",
          "zh-TW": "帳單、金鑰與桌面端互動契約全面打磨",
          en: "Billing, API Keys & Desktop UX Polish",
        },
        detail: {
          zh: "订阅跨币种缺失汇率时防误显金额，余额充值新增免手续费门槛提示，补齐游客订单认领、验证码与工单附件错误码映射；修正 API Key 启用状态并加入 1M 上限校验，抽奖重放保留已确认奖品，严格校验退款与开票状态；优化更新摘要弹窗在 900×600 下的滚动与防叠盖、OpenClaw 未保存草稿保护、托盘浅/深色 WCAG 对比度及 16+ 处中文输入法防误触。",
          "zh-TW":
            "訂閱跨幣別缺少匯率時防誤顯金額，餘額儲值新增免手續費門檻提示，補齊遊客訂單認領、驗證碼與工單附件錯誤碼對應；修正 API Key 啟用狀態並加入 1M 上限校驗，抽獎重播保留已確認獎品，嚴格校驗退款與開票狀態；最佳化更新摘要彈窗在 900×600 下的捲動與防疊蓋、OpenClaw 未儲存草稿保護、系統匣淺/深色 WCAG 對比度及 16+ 處中文輸入法防誤觸。",
          en: "Guards cross-currency subscriptions when FX rates are missing, surfaces fee-free top-up thresholds, and maps new error codes for guest order claiming, captchas, and ticket attachments; fixes API Key enabled states with a 1M cap check, preserves confirmed lottery prizes on replay, and tightens refund/invoice state checks; refines What's New 900×600 scrolling and overlap protection, OpenClaw dirty-draft guards, light/dark tray WCAG contrast, and 16+ IME composition guards.",
        },
      },
      {
        title: {
          zh: "代理容错、隐私脱敏与发布链路安全加固",
          "zh-TW": "代理容錯、隱私去識別化與發布鏈路安全加固",
          en: "Proxy Resilience, Privacy Filtering & Release Security Hardening",
        },
        detail: {
          zh: "WebSocket 尾镜像单次超时不再误拉黑；隐私过滤补齐 local_shell_call_output 与 3 条 gitleaks 密钥规则；多端配置采用 0600 私密权限原子写入并支持多库迁移失败回滚；精准识别 Linux AppImage 进程，加固控制台子框架弹窗与清理失败阻断；macOS 一行直装脚本补齐 LF/CRLF 双保险校验，新增 Linux .deb 更新包签名支持。",
          "zh-TW":
            "WebSocket 尾鏡像單次逾時不再誤拉黑；隱私過濾補齊 local_shell_call_output 與 3 條 gitleaks 金鑰規則；多端設定採用 0600 私密權限原子寫入並支援多庫遷移失敗回滾；精準識別 Linux AppImage 處理程序，加固主控台子框架彈窗與清理失敗阻斷；macOS 一行直裝腳本補齊 LF/CRLF 雙保險校驗，新增 Linux .deb 更新套件簽章支援。",
          en: "Prevents single timeouts on WebSocket tail mirrors from blacklisting endpoints; extends privacy filtering with local_shell_call_output and 3 gitleaks rules; writes multi-client configs with private 0600 permissions and rolls back failed multi-DB migrations; accurately identifies Linux AppImage processes and blocks unsafe console subframe popups or incomplete cleanups; adds LF/CRLF integrity guards for the macOS one-line installer and signed Linux .deb updater artifacts.",
        },
      },
    ],
  },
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
