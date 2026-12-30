import { isMac } from "@/lib/platform";
import type { DesktopGuideChapterId } from "./guideIntent";

export type GuideLocale = "zh" | "zh-TW" | "en";

export type GuideActionId =
  | "goHome"
  | "openSearch"
  | "goKeys"
  | "openRoutingSettings"
  | "goAllFeatures"
  | "openAboutSelfCheck";

export interface GuideStep {
  badge?: string;
  title: string;
  body: string;
}

export interface GuideActionSpec {
  id: GuideActionId;
  label: string;
}

export interface GuideChapter {
  id: DesktopGuideChapterId;
  eyebrow: string;
  navTitle: string;
  navSubtitle: string;
  title: string;
  summary: string;
  steps: readonly GuideStep[];
  tipTitle: string;
  tipBody: string;
  primaryAction: GuideActionSpec;
  secondaryAction?: GuideActionSpec;
}

export interface GuideUiLabels {
  dialogTitle: string;
  dialogDescription: string;
  chapterListAria: string;
  prevChapter: string;
  nextChapter: string;
  close: string;
  webTutorial: string;
  videoTutorial: string;
  opensOutsideSr: string;
}

export interface DesktopGuideCopy {
  locale: GuideLocale;
  ui: GuideUiLabels;
  chapters: readonly GuideChapter[];
}

export function resolveGuideLocale(language?: string): GuideLocale {
  const normalized = (language ?? "").trim().toLowerCase();
  if (
    normalized === "zh-tw" ||
    normalized === "zh-hk" ||
    normalized === "zh-mo" ||
    normalized.startsWith("zh-hant")
  ) {
    return "zh-TW";
  }
  if (normalized === "zh" || normalized.startsWith("zh-")) {
    return "zh";
  }
  return "en";
}

function buildZhCopy(mac: boolean): DesktopGuideCopy {
  const mod = mac ? "⌘" : "Ctrl+";
  const kSearch = `${mod}K`;
  const kPages = `${mod}1–${mod}6`;
  const kSettings = `${mod},`;
  const kAll = `${mod}6`;

  return {
    locale: "zh",
    ui: {
      dialogTitle: "桌面端使用教程",
      dialogDescription:
        "5 章快速上手 LuchiKey 桌面端：界面、接入、本地路由、实用技巧与排障",
      chapterListAria: "教程章节",
      prevChapter: "上一章",
      nextChapter: "下一章",
      close: "关闭",
      webTutorial: "网页图文教程",
      videoTutorial: "新手视频教程",
      opensOutsideSr: "（在新窗口打开）",
    },
    chapters: [
      {
        id: "overview",
        eyebrow: "第 1 章 / 共 5 章 · 30 秒速览",
        navTitle: "认识界面",
        navSubtitle: "30 秒速览布局",
        title: "认识界面（30 秒速览）",
        summary:
          "主界面由左侧卡包、中央白纸主区与顶部标题栏组成，常用操作一步直达。",
        steps: [
          {
            title: "左侧卡包与快捷操作",
            body: "顶部深蓝会员卡实时展示余额与额度；下方 2×2 按钮直达充值、兑换码、每日签到与新建 Key；继续往下依次是 6 大主导航、接入工具栏与扩展入口。窗口变窄时自动收起为图标轨。",
          },
          {
            title: "首页 4 张主力工具卡",
            body: "首页集中展示 Claude Code、Claude Desktop、Codex 与 Gemini CLI 的当前状态：一眼确认正在使用的 Key、模式（中转 / 官方）与默认模型，并支持原地一键切换。",
          },
          {
            title: "顶部标题栏",
            body: `左侧为应用标志与卡包收起按钮；右侧依次提供服务异常状态提示、多镜像线路切换、账号菜单、工作台（免登直达 AI 生图与对话）、快捷搜索（${kSearch}）、使用教程、公告铃铛及系统设置。`,
          },
        ],
        tipTitle: "高效小贴士",
        tipBody: `在任意页面按下 ${kSearch} 即可呼出快捷搜索，支持直接搜功能、切换模型、更换镜像线路或直达你的 API Key。`,
        primaryAction: { id: "goHome", label: "回到首页" },
        secondaryAction: { id: "openSearch", label: "打开快捷搜索" },
      },
      {
        id: "setup",
        eyebrow: "第 2 章 / 共 5 章 · 快速上手",
        navTitle: "一键接入工具",
        navSubtitle: "30 秒完成配置",
        title: "30 秒一键接入工具",
        summary:
          "无需手改 JSON 或 TOML 配置文件，三步即可让主力 AI 工具连上 LuchiKey。",
        steps: [
          {
            title: "准备账号与余额",
            body: "登录 LuchiKey 账号后，点击左侧卡包的「充值」扫码到账，或点击「兑换码」输入卡密兑换余额与订阅套餐。",
          },
          {
            title: "新建或选择 API Key",
            body: "在「API Key」页选好对应分组并创建一把 Key。每把 Key 支持按需设置可用模型与额度上限，也能随时停用或替换。",
          },
          {
            title: "首页点击工具卡「配置中转站」",
            body: "回到首页，在 Claude Code、Claude Desktop、Codex 或 Gemini CLI 卡片上点「配置中转站」，在弹窗中选中 Key 并确认一键写入配置即可生效。",
          },
        ],
        tipTitle: "随时切回，原有配置安全保留",
        tipBody:
          "你可以随时在首页工具卡一键切回「官方账号」或切换为你自有的第三方 Key——你原有的官方登录与自定义配置都会被安全保留，不会丢失。",
        primaryAction: { id: "goHome", label: "去首页配置工具" },
        secondaryAction: { id: "goKeys", label: "去管理 API Key" },
      },
      {
        id: "routing",
        eyebrow: "第 3 章 / 共 5 章 · 稳定加速",
        navTitle: "本地路由与容灾",
        navSubtitle: "多线路自动择优",
        title: "本地路由与多线路容灾",
        summary:
          "开启本地路由后，客户端在本机接管请求分发，自动择优并屏蔽单线路波动。",
        steps: [
          {
            title: "多条官方镜像并发择优",
            body: "本地路由会自动检测多条 LuchiKey 官方镜像线路延迟，优先把请求发往当前响应最快的健康节点，同时覆盖 Claude Code、Claude Desktop、Codex 与 Gemini CLI 全部 4 大主力工具。",
          },
          {
            title: "秒级容灾与断网自愈",
            body: "遇到单条线路抖动或超时，本地路由会自动秒级切换至备用健康线路；电脑休眠唤醒、切换 Wi-Fi 或开关 VPN 后也会自动重建连接，减少长对话中断。",
          },
          {
            title: "端口冲突一键自动切换",
            body: "如果默认本地代理端口恰好被本机其他软件占用，无需手动改端口号，在本地路由设置中出现端口占用报错横幅时，点击「改用空闲端口并启动」即可自动避让并恢复。",
          },
        ],
        tipTitle: "推荐搭配开机自启",
        tipBody:
          "在「设置 → 通用」开启开机自启后，电脑重启时本地代理会自动就绪，终端与桌面端工具随时打开就能直接对话。",
        primaryAction: {
          id: "openRoutingSettings",
          label: "打开本地路由设置",
        },
      },
      {
        id: "tips",
        eyebrow: "第 4 章 / 共 5 章 · 进阶效率",
        navTitle: "托盘与高频技巧",
        navSubtitle: "工作台与快捷键",
        title: "托盘、工作台与高频技巧",
        summary:
          "善用托盘菜单、免登工作台与全局快捷键，让日常开发和创作更顺手。",
        steps: [
          {
            title: "系统托盘免开主窗",
            body: "点击系统托盘图标，不用打开主窗口即可查看 LuchiKey 余额、今日花费与套餐余量，按工具切换中转/官方/自定义供应商、查看用量标签或开启轻量模式（需要本地路由的供应商点击后会自动引导到主窗口处理）。",
          },
          {
            title: "顶栏「工作台」免登直达 AI 生图与对话",
            body: "点击顶部「工作台」按钮即可免密直达网页生图工作台与对话工作台，直接使用账号额度；所有交付成图始终保持原图原字节无损保存。",
          },
          {
            title: "常用全局快捷键",
            body: `${kSearch} 打开快捷搜索、${kPages} 在 6 大主页面之间秒切、${kSettings} 直达系统设置（macOS 自动使用 ⌘ 键，Windows / Linux 使用 Ctrl 键）。`,
          },
          {
            title: "不打断对话的自动更新",
            body: "发现新版本并安装重启时，若检测到仍有通过本地路由进行的活跃对话，可选择「等待当前对话完成后自动重启」，绝不中途掐断回复。",
          },
        ],
        tipTitle: "一屏找齐全部能力",
        tipBody: `按 ${kAll} 进入「全部功能」，签到、幸运抽奖、自助开票、账单明细、模型价格与 MCP 工具都在这里集中检索。`,
        primaryAction: { id: "goAllFeatures", label: "查看全部功能" },
      },
      {
        id: "troubleshoot",
        eyebrow: "第 5 章 / 共 5 章 · 排障自救",
        navTitle: "常见问题与排障",
        navSubtitle: "新手高频 Q&A",
        title: "常见问题与排障",
        summary:
          "遇到配置未生效、连不上或端口占用？先按下面 4 步快速定位解决。",
        steps: [
          {
            badge: "Q1",
            title: "配置完工具后没有生效？",
            body: "请完全关闭并重启对应的终端窗口（Claude Code / Codex / Gemini CLI）或 Claude Desktop；同时检查本机环境变量或系统代理是否存在冲突覆盖。",
          },
          {
            badge: "Q2",
            title: "连不上网关或响应明显变慢？",
            body: "先点击顶部标题栏的镜像线路按钮手动切换其他官方线路；若仍异常，可前往「设置 → 关于」运行「一键网络自检」，快速排查镜像连通性与代理配置。",
          },
          {
            badge: "Q3",
            title: "本地路由提示端口被占用？",
            body: "前往「设置 → 本地路由」，在端口占用报错横幅中点击「改用空闲端口并启动」，客户端会自动选择空闲端口重启本地代理并同步刷新各工具配置。",
          },
          {
            badge: "Q4",
            title: "想看 CLI 详细命令行配置或视频演示？",
            body: "点击下方「网页图文教程」可查阅各命令行工具的完整参数说明，或点击「新手视频教程」跟着视频从注册到对话一步步完成。",
          },
        ],
        tipTitle: "需要人工协助？",
        tipBody:
          "点右上角头像菜单里的「联系客服」或「我的工单」，附上网络自检结果与报错截图即可获得更快定位。",
        primaryAction: {
          id: "openAboutSelfCheck",
          label: "前往关于页网络自检",
        },
      },
    ],
  };
}

function buildZhTWCopy(mac: boolean): DesktopGuideCopy {
  const mod = mac ? "⌘" : "Ctrl+";
  const kSearch = `${mod}K`;
  const kPages = `${mod}1–${mod}6`;
  const kSettings = `${mod},`;
  const kAll = `${mod}6`;

  return {
    locale: "zh-TW",
    ui: {
      dialogTitle: "桌面端使用教學",
      dialogDescription:
        "5 章快速上手 LuchiKey 桌面端：介面、接入、本機路由、技巧與排障",
      chapterListAria: "教學章節",
      prevChapter: "上一章",
      nextChapter: "下一章",
      close: "關閉",
      webTutorial: "網頁圖文教學",
      videoTutorial: "新手影片教學",
      opensOutsideSr: "（在新視窗開啟）",
    },
    chapters: [
      {
        id: "overview",
        eyebrow: "第 1 章 / 共 5 章 · 30 秒速覽",
        navTitle: "認識介面",
        navSubtitle: "30 秒速覽版面",
        title: "認識介面（30 秒速覽）",
        summary:
          "主介面由左側卡包、中央主區域與頂部標題列組成，常用功能一步直達。",
        steps: [
          {
            title: "左側卡包與快捷操作",
            body: "頂部深藍會員卡即時顯示餘額與額度；下方 2×2 按鈕直達儲值、兌換碼、每日簽到與新建 Key；往下依序是 6 大主導覽、接入工具列與擴充入口。視窗變窄時會自動收合為圖示軌。",
          },
          {
            title: "首頁 4 張主力工具卡",
            body: "首頁集中顯示 Claude Code、Claude Desktop、Codex 與 Gemini CLI 的目前狀態：一眼確認使用中的 Key、模式（中轉 / 官方）與預設模型，並支援原地一鍵切換。",
          },
          {
            title: "頂部標題列",
            body: `左側為應用標誌與卡包收合按鈕；右側依序提供服務異常狀態燈、多鏡像線路切換、帳號選單、工作台（免登入直達 AI 生圖與對話）、快速搜尋（${kSearch}）、使用教學、公告鈴鐺與系統設定。`,
          },
        ],
        tipTitle: "效率小技巧",
        tipBody: `在任意頁面按下 ${kSearch} 即可開啟快速搜尋，直接搜尋功能、切換模型、更換鏡像線路或直達你的 API Key。`,
        primaryAction: { id: "goHome", label: "回到首頁" },
        secondaryAction: { id: "openSearch", label: "開啟快速搜尋" },
      },
      {
        id: "setup",
        eyebrow: "第 2 章 / 共 5 章 · 快速上手",
        navTitle: "一鍵接入工具",
        navSubtitle: "30 秒完成設定",
        title: "30 秒一鍵接入工具",
        summary:
          "不必手動編輯 JSON 或 TOML 設定檔，三步驟讓主力 AI 工具連上 LuchiKey。",
        steps: [
          {
            title: "準備帳號與餘額",
            body: "登入 LuchiKey 帳號後，點左側卡包的「儲值」掃碼入帳，或點「兌換碼」輸入序號兌換餘額與訂閱方案。",
          },
          {
            title: "新建或選擇 API Key",
            body: "前往「API Key」頁選好分組並建立一把 Key。每把 Key 皆可依需求設定可用模型與額度上限，也能隨時停用或更換。",
          },
          {
            title: "首頁點擊工具卡「設定中轉站」",
            body: "回到首頁，在 Claude Code、Claude Desktop、Codex 或 Gemini CLI 卡片上點「設定中轉站」，在彈窗中選擇 Key 並確認一鍵寫入設定免手改。",
          },
        ],
        tipTitle: "隨時切回，原有設定安全保留",
        tipBody:
          "你隨時都能在首頁工具卡一鍵切回「官方帳號」或切換為你自有的第三方 Key——原有的官方登入與自訂設定都會安全保留，不會遺失。",
        primaryAction: { id: "goHome", label: "前往首頁設定工具" },
        secondaryAction: { id: "goKeys", label: "前往管理 API Key" },
      },
      {
        id: "routing",
        eyebrow: "第 3 章 / 共 5 章 · 穩定加速",
        navTitle: "本機路由與容災",
        navSubtitle: "多線路自動擇優",
        title: "本機路由與多線路容災",
        summary:
          "開啟本機路由後，用戶端在本機接管請求分發，自動擇優並避開單線路波動。",
        steps: [
          {
            title: "多條官方鏡像並行擇優",
            body: "本機路由會自動偵測多條 LuchiKey 官方鏡像線路延遲，優先將請求送往目前最快的健康節點，完整支援 Claude Code、Claude Desktop、Codex 與 Gemini CLI 全部 4 大工具。",
          },
          {
            title: "秒級容災與斷線自癒",
            body: "單條線路波動或逾時時會自動秒級切換至健康線路；電腦休眠喚醒、切換 Wi-Fi 或開關 VPN 後也會自動重建連線，大幅減少長對話中斷。",
          },
          {
            title: "連接埠衝突一鍵化解",
            body: "若預設本機代理連接埠已被其他程式佔用，無需手動排查，在本機路由設定中出現連接埠佔用錯誤橫幅時，點選「改用空閒連接埠並啟動」即可立即恢復。",
          },
        ],
        tipTitle: "建議搭配開機自啟",
        tipBody:
          "在「設定 → 通用」啟用「開機自動啟動」後，電腦重新啟動時本機代理會自動就緒，終端機與桌面端工具隨時開啟都能直接對話。",
        primaryAction: {
          id: "openRoutingSettings",
          label: "開啟本機路由設定",
        },
      },
      {
        id: "tips",
        eyebrow: "第 4 章 / 共 5 章 · 進階效率",
        navTitle: "托盤與高頻技巧",
        navSubtitle: "工作台與快捷鍵",
        title: "托盤、工作台與高頻技巧",
        summary:
          "善用系統托盤、免登入工作台與全域快捷鍵，讓日常開發與創作更順手。",
        steps: [
          {
            title: "系統托盤免開主視窗",
            body: "點擊系統托盤圖示，不用開啟主視窗即可檢視 LuchiKey 餘額、今日花費與方案餘量，依工具切換中轉/官方/自訂供應商、檢視用量標籤或開啟輕量模式（需要本地路由的供應商點擊後會自動引導至主視窗處理）。",
          },
          {
            title: "頂欄「工作台」免登入直達 AI 生圖與對話",
            body: "點擊頂部「工作台」按鈕即可免密直達網頁生圖工作台與對話工作台，直接消耗帳號額度；產出圖片一律 100% 保留原圖原位元組無損下載。",
          },
          {
            title: "常用全域快捷鍵",
            body: `${kSearch} 開啟快速搜尋、${kPages} 在 6 大主頁面間秒切、${kSettings} 直達系統設定（macOS 自動顯示 ⌘，Windows / Linux 顯示 Ctrl）。`,
          },
          {
            title: "不中斷對話的自動更新",
            body: "偵測到新版本準備安裝重啟時，若目前仍有透過本機路由進行的對話，可選擇「等待目前對話完成後自動重啟」，絕不中途打斷回覆。",
          },
        ],
        tipTitle: "一屏找齊全部能力",
        tipBody: `按 ${kAll} 進入「全部功能」，每日簽到、幸運抽獎、自助開票、帳單明細、模型價格與 MCP 工具都能快速找到。`,
        primaryAction: { id: "goAllFeatures", label: "檢視全部功能" },
      },
      {
        id: "troubleshoot",
        eyebrow: "第 5 章 / 共 5 章 · 排障自救",
        navTitle: "常見問題與排障",
        navSubtitle: "新手高頻 Q&A",
        title: "常見問題與排障",
        summary: "遇到設定未生效、連不上或連接埠被佔用？先照這 4 條快速排查。",
        steps: [
          {
            badge: "Q1",
            title: "設定完工具後沒有生效？",
            body: "請完全關閉並重新啟動對應的終端機視窗（Claude Code / Codex / Gemini CLI）或 Claude Desktop；同時檢查系統代理或環境變數是否造成覆蓋衝突。",
          },
          {
            badge: "Q2",
            title: "連不上閘道或回應變慢？",
            body: "先點頂部標題列的鏡像線路按鈕手動切換其他官方線路；若仍異常，前往「設定 → 關於」執行「一鍵網路自檢」，快速確認鏡像連通性與代理狀態。",
          },
          {
            badge: "Q3",
            title: "本機路由提示連接埠被佔用？",
            body: "前往「設定 → 本地路由」，在連接埠佔用錯誤橫幅中點擊「改用空閒連接埠並啟動」，用戶端會自動尋找可用連接埠並同步更新各工具設定。",
          },
          {
            badge: "Q4",
            title: "想看 CLI 詳細命令列設定或影片示範？",
            body: "點擊下方「網頁圖文教學」查閱各工具進階參數，或點擊「新手影片教學」跟著影片一步步操作。",
          },
        ],
        tipTitle: "需要專人協助？",
        tipBody:
          "點擊右上角頭像選單中的「聯絡客服」或「我的工單」，附上網路自檢結果即可更快定位問題。",
        primaryAction: {
          id: "openAboutSelfCheck",
          label: "前往關於頁網路自檢",
        },
      },
    ],
  };
}

function buildEnCopy(mac: boolean): DesktopGuideCopy {
  const mod = mac ? "⌘" : "Ctrl+";
  const kSearch = `${mod}K`;
  const kPages = `${mod}1–${mod}6`;
  const kSettings = `${mod},`;
  const kAll = `${mod}6`;

  return {
    locale: "en",
    ui: {
      dialogTitle: "Desktop User Guide",
      dialogDescription:
        "5 quick chapters covering layout, one-click setup, local routing, shortcuts & troubleshooting",
      chapterListAria: "Guide chapters",
      prevChapter: "Previous",
      nextChapter: "Next",
      close: "Close",
      webTutorial: "Web tutorial",
      videoTutorial: "Video guide",
      opensOutsideSr: "(opens in a new window)",
    },
    chapters: [
      {
        id: "overview",
        eyebrow: "Chapter 1 of 5 · 30-Second Tour",
        navTitle: "Interface Overview",
        navSubtitle: "30-second layout tour",
        title: "Interface Overview (30-Second Tour)",
        summary:
          "Three focused zones—the Wallet sidebar, main sheet, and top title bar—keep everyday actions one click away.",
        steps: [
          {
            title: "Wallet sidebar & quick actions",
            body: "The navy member card tracks your live balance and quota. Below it sit 2×2 shortcuts (Top up, Redeem, Check-in, New Key), 6 main pages, connected tools, and extensions—folding automatically into an icon rail on narrower windows.",
          },
          {
            title: "4 core tool cards on Home",
            body: "Home brings Claude Code, Claude Desktop, Codex, and Gemini CLI into one view: check active keys, toggle Relay vs. Official mode, and switch default models in place.",
          },
          {
            title: "Top title bar",
            body: `Brand mark and sidebar toggle sit on the left; on the right you'll find service incident alerts, relay mirror switcher, Account menu, Studio (passwordless AI image & chat), Quick Search (${kSearch}), User Guide, Announcements, and Settings.`,
          },
        ],
        tipTitle: "Power tip",
        tipBody: `Press ${kSearch} anywhere to open Quick Search—jump to any feature, switch models or mirrors, or look up your API keys.`,
        primaryAction: { id: "goHome", label: "Go to Home" },
        secondaryAction: { id: "openSearch", label: "Open Quick Search" },
      },
      {
        id: "setup",
        eyebrow: "Chapter 2 of 5 · Quick Start",
        navTitle: "30-Second Setup",
        navSubtitle: "One-click tool config",
        title: "30-Second One-Click Tool Setup",
        summary:
          "Connect your favorite AI tools in three steps—no hand-editing JSON or TOML config files.",
        steps: [
          {
            title: "Prepare your account & balance",
            body: "Sign in to LuchiKey, then click Top up in the Wallet sidebar to pay via QR code, or click Redeem to apply a balance/subscription code.",
          },
          {
            title: "Create or pick an API key",
            body: "Open API Keys, pick a group, and create a key. You can scope allowed models and quota caps per key, and pause or rotate keys anytime.",
          },
          {
            title: "Click Set up relay on Home",
            body: "Back on Home, click Set up relay on Claude Code, Claude Desktop, Codex, or Gemini CLI, select your key in the dialog, and confirm to write the configuration in one click.",
          },
        ],
        tipTitle: "Switch back anytime—your configs stay safe",
        tipBody:
          "You can toggle back to your Official account or your own third-party API key on any tool card at any time. Your existing official logins and custom configs are preserved intact.",
        primaryAction: { id: "goHome", label: "Configure Tools on Home" },
        secondaryAction: { id: "goKeys", label: "Manage API Keys" },
      },
      {
        id: "routing",
        eyebrow: "Chapter 3 of 5 · Reliability",
        navTitle: "Local Routing",
        navSubtitle: "Multi-mirror failover",
        title: "Local Routing & Multi-Mirror Failover",
        summary:
          "A lightweight local proxy selects the fastest relay mirror and recovers automatically from network hiccups.",
        steps: [
          {
            title: "Concurrent multi-mirror selection",
            body: "Local routing probes multiple official LuchiKey mirrors and routes requests to the fastest healthy origin across all 4 core tools: Claude Code, Claude Desktop, Codex, and Gemini CLI.",
          },
          {
            title: "Second-level failover & wake recovery",
            body: "If a single mirror stalls or fluctuates, traffic fails over within seconds. Connections also rebuild automatically after sleep/wake, Wi-Fi switches, or VPN toggles.",
          },
          {
            title: "One-click port conflict recovery",
            body: "If another app already occupies the default local proxy port, open Local routing settings and click Use free port & start in the port-in-use error banner—no manual port hunting needed.",
          },
        ],
        tipTitle: "Pair with Launch at Login",
        tipBody:
          "Enable Launch on Startup in Settings → General so the local proxy comes up automatically after a reboot and your CLI tools never lose connection.",
        primaryAction: {
          id: "openRoutingSettings",
          label: "Open Local Routing Settings",
        },
      },
      {
        id: "tips",
        eyebrow: "Chapter 4 of 5 · Everyday Flow",
        navTitle: "Tray & Shortcuts",
        navSubtitle: "Studio, tray & keys",
        title: "System Tray, Studio & Everyday Tips",
        summary:
          "Use the tray panel, passwordless Studio, and keyboard shortcuts to stay in flow.",
        steps: [
          {
            title: "System tray without opening the main window",
            body: "Click the tray icon anytime without opening the main window to check your LuchiKey balance, today's spend, and plan allowance, switch Relay/Official/custom providers per tool, view usage tags, or turn on Lightweight mode (providers that need local routing guide you to the main window).",
          },
          {
            title: "One-click Studio in the title bar",
            body: "Open AI Image Studio or Chat Studio right from the top Studio menu with zero extra login, billed to your account balance. Every generated image is delivered in lossless original bytes.",
          },
          {
            title: "Global keyboard shortcuts",
            body: `Use ${kSearch} for Quick Search, ${kPages} to jump across the 6 primary pages, and ${kSettings} for Settings (⌘ on macOS, Ctrl on Windows/Linux).`,
          },
          {
            title: "Non-disruptive auto-updates",
            body: "When an update is ready while a local-routing conversation is active, choose Wait for active chats then restart so responses are never cut off mid-stream.",
          },
        ],
        tipTitle: "Everything in one directory",
        tipBody: `Press ${kAll} to open All Features—Daily check-in, Lucky draw, Self-service invoices, Billing ledger, Model prices, and MCP tools are all searchable there.`,
        primaryAction: { id: "goAllFeatures", label: "Browse All Features" },
      },
      {
        id: "troubleshoot",
        eyebrow: "Chapter 5 of 5 · Quick Fixes",
        navTitle: "Troubleshooting",
        navSubtitle: "Common Q&A",
        title: "Troubleshooting & FAQ",
        summary:
          "Changes not taking effect, connection slow, or port busy? Start with these four quick checks.",
        steps: [
          {
            badge: "Q1",
            title: "Configured a tool, but changes haven't taken effect?",
            body: "Fully restart the target terminal (Claude Code / Codex / Gemini CLI) or Claude Desktop, and check whether a system proxy or overriding environment variable is intercepting requests.",
          },
          {
            badge: "Q2",
            title: "Can't connect to the relay or responses feel slow?",
            body: "Switch to another official domain from the Mirror menu in the title bar, or open Settings → About and run Network self-check to diagnose mirror reachability and proxy status.",
          },
          {
            badge: "Q3",
            title: "Local routing reports that the port is in use?",
            body: "Open Settings → Local routing and click Use free port & start in the port-in-use error banner. The app binds a free port and updates your configured tools automatically.",
          },
          {
            badge: "Q4",
            title: "Looking for detailed CLI flags or a step-by-step video?",
            body: "Click Web tutorial below for full CLI reference docs, or open Video guide to follow along from sign-up to your first request.",
          },
        ],
        tipTitle: "Still stuck?",
        tipBody:
          "Open Contact support or My tickets from the top-right account menu and include your Network self-check output for faster help.",
        primaryAction: {
          id: "openAboutSelfCheck",
          label: "Run Network Self-Check in About",
        },
      },
    ],
  };
}

export function getDesktopGuideCopy(
  language?: string,
  mac: boolean = isMac(),
): DesktopGuideCopy {
  const locale = resolveGuideLocale(language);
  switch (locale) {
    case "zh":
      return buildZhCopy(mac);
    case "zh-TW":
      return buildZhTWCopy(mac);
    case "en":
      return buildEnCopy(mac);
  }
}
