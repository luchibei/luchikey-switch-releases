type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  studio: {
    buttonLabel: "工作台",
    menuLabel: "AI 工作室",
    sectionTitle: "在线工作室",
    sectionHint: "免密一键进入网页工作台，使用账号额度",
    imageTitle: "创作工作台",
    imageDesc: "画布创作、AI 生图与 Agent 协作",
    chatTitle: "对话工作台",
    chatDesc: "浏览器内快速对话与模型对比",
    openAction: "打开",
    opening: "正在准备免密入口…",
    openedSignedIn: "已在浏览器打开{{target}}，正在用 {{email}} 自动登录",
    openedPlain: "暂未完成免密登录，已直接打开工作台网页",
    openFailed: "打不开工作台网页：{{error}}",
    needSignIn: "请先登录 LuchiKey 账号后再一键进入工作台",
    managedGroupTitle: "工作台自动管理的 Key（{{n}} 张）",
    managedGroupHint: "这些 Key 由在线工作室自动创建与维护，正常无需手动修改。",
    managedDisableWarn:
      "这把 Key 由工作台自动使用，停用后正在进行的生成任务或创作工作台将立即失败。",
    managedDeleteWarn:
      "这把 Key 由工作台自动管理，删除后可能影响工作台当前会话，下次使用会自动重建。",
    errors: {
      openFailed: "无法打开系统浏览器前往工作台，请检查默认浏览器设置后重试",
    },
  },
};

const zhTW: Messages = {
  studio: {
    buttonLabel: "工作台",
    menuLabel: "AI 工作室",
    sectionTitle: "線上工作室",
    sectionHint: "免密一鍵進入網頁工作台，使用帳號額度",
    imageTitle: "創作工作台",
    imageDesc: "畫布創作、AI 生圖與 Agent 協作",
    chatTitle: "對話工作台",
    chatDesc: "瀏覽器內快速對話與模型對比",
    openAction: "開啟",
    opening: "正在準備免密入口…",
    openedSignedIn: "已在瀏覽器開啟{{target}}，正在使用 {{email}} 自動登入",
    openedPlain: "暫未完成免密登入，已直接開啟工作台網頁",
    openFailed: "打不開工作台網頁：{{error}}",
    needSignIn: "請先登入 LuchiKey 帳號後再一鍵進入工作台",
    managedGroupTitle: "工作台自動管理的 Key（{{n}} 張）",
    managedGroupHint: "這些 Key 由線上工作室自動建立與維護，正常無需手動修改。",
    managedDisableWarn:
      "這把 Key 由工作台自動使用，停用後進行中的生成任務或創作工作台將立即失敗。",
    managedDeleteWarn:
      "這把 Key 由工作台自動管理，刪除後可能影響工作台目前工作階段，下次使用會自動重建。",
    errors: {
      openFailed: "無法開啟系統瀏覽器前往工作台，請檢查預設瀏覽器設定後重試",
    },
  },
};

const en: Messages = {
  studio: {
    buttonLabel: "Studio",
    menuLabel: "AI Studio",
    sectionTitle: "Online Studios",
    sectionHint: "One-click browser launch using your account session",
    imageTitle: "Creative Studio",
    imageDesc: "Image generation, infinite canvas, and AI Agent workspace",
    chatTitle: "Chat Studio",
    chatDesc: "Quick multi-model chat playground",
    openAction: "Open",
    opening: "Preparing sign-in link…",
    openedSignedIn:
      "Opened {{target}} in your browser; signing in as {{email}}",
    openedPlain: "Opened studio webpage directly (single sign-on unavailable)",
    openFailed: "Failed to open studio webpage: {{error}}",
    needSignIn:
      "Sign in to your LuchiKey account to launch with single sign-on",
    managedGroupTitle: "Studio-managed keys ({{n}})",
    managedGroupHint:
      "Created and maintained automatically by the online studios.",
    managedDisableWarn:
      "This key is managed by a studio. Disabling it will immediately fail studio requests.",
    managedDeleteWarn:
      "This key is managed by a studio. Deleting it may disrupt active studio sessions until recreated.",
    errors: {
      openFailed:
        "Could not launch your system browser for the studio; check default browser settings and try again",
    },
  },
};

export const STUDIO_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
