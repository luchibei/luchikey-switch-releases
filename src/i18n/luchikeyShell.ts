/**
 * 窗口外框（标题条、导航胶囊、账号胶囊、扩展菜单、断网横幅、语言菜单）的文字。键都在 `luchikey.shell.*` 下。
 * 三种语言的键要一致（tests/i18n/brand.test.ts 会查）。
 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  shell: {
    accountWithTickets: "已登录：{{email}}，{{n}} 张工单有新回复",
    cardFrozen: "冻结中 {{amount}}，任务结束后结算",
    walletCardFrozen:
      "会员卡，可用余额 {{balance}}，另有 {{frozen}} 冻结中，打开钱包",
    mirrorOrigin: "线路 {{host}}",
    mirrorOriginTip: "当前连接镜像域：{{host}}（点击切换）",
    mirrorSwitchAria: "切换中转站线路，当前 {{host}}",
    mirrorAutoOption: "自动选优（推荐）",
    mirrorPinnedHint: "已固定",
    mirrorCurrentHint: "当前",
    mirrorMenuLabel: "切换线路",
    switchMirrorAction: "切换镜像",
    mirrorSwitchedTo: "已切换至线路 {{host}}",
    mirrorSwitchedAuto: "已恢复自动选优线路",
    mirrorSwitchFailed: "切换线路失败：{{error}}",
    moreBanners: "还有 {{count}} 条提示",
    collapseBanners: "收起提示",
    tray: {
      todayCost: "今日花费",
      subscriptionLeft: "{{group}} 剩 {{percent}}%",
      subscriptionExhausted: "{{group}} 已用完",
      relayTodayTitle: "中转站今日汇总",
      relayTodayRequests: "{{n}} 次请求",
      relayBalance: "余额 {{amount}}",
      relayLoadFailed: "中转站数据加载失败",
      credentialStoreBusy: "系统凭据库暂时忙，请稍后重试",
      sessionExpired: "登录已过期",
      reSignIn: "重新登录",
      retry: "重试",
      refreshRelay: "刷新中转站数据",
      retryQuota: "重试查询额度",
      localProxyTitle: "本机代理统计",
      localProxyHint:
        "仅统计本机代理与会话日志，直连或多端使用请看上方中转站汇总",
    },
  },
};

const zhTW: Messages = {
  shell: {
    accountWithTickets: "已登入：{{email}}，{{n}} 張工單有新回覆",
    cardFrozen: "凍結中 {{amount}}，任務結束後結算",
    walletCardFrozen:
      "會員卡，可用餘額 {{balance}}，另有 {{frozen}} 凍結中，開啟錢包",
    mirrorOrigin: "線路 {{host}}",
    mirrorOriginTip: "目前連線鏡像域：{{host}}（點選切換）",
    mirrorSwitchAria: "切換中轉站線路，目前 {{host}}",
    mirrorAutoOption: "自動選優（推薦）",
    mirrorPinnedHint: "已固定",
    mirrorCurrentHint: "目前",
    mirrorMenuLabel: "切換線路",
    switchMirrorAction: "切換鏡像",
    mirrorSwitchedTo: "已切換至線路 {{host}}",
    mirrorSwitchedAuto: "已恢復自動選優線路",
    mirrorSwitchFailed: "切換線路失敗：{{error}}",
    moreBanners: "還有 {{count}} 條提示",
    collapseBanners: "收起提示",
    tray: {
      todayCost: "今日花費",
      subscriptionLeft: "{{group}} 剩 {{percent}}%",
      subscriptionExhausted: "{{group}} 已用完",
      relayTodayTitle: "中轉站今日彙總",
      relayTodayRequests: "{{n}} 次請求",
      relayBalance: "餘額 {{amount}}",
      relayLoadFailed: "中轉站資料載入失敗",
      credentialStoreBusy: "系統憑證庫暫時忙碌，請稍後重試",
      sessionExpired: "登入已過期",
      reSignIn: "重新登入",
      retry: "重試",
      refreshRelay: "重新整理中轉站資料",
      retryQuota: "重試查詢額度",
      localProxyTitle: "本機代理統計",
      localProxyHint:
        "僅統計本機代理與工作階段日誌，直連或多端使用請看上方中轉站彙總",
    },
  },
};

const en: Messages = {
  shell: {
    accountWithTickets: "Signed in: {{email}}. Tickets with new replies: {{n}}",
    cardFrozen: "{{amount}} on hold until tasks finish",
    walletCardFrozen:
      "Member card, available balance {{balance}}, {{frozen}} on hold. Open wallet",
    mirrorOrigin: "Mirror {{host}}",
    mirrorOriginTip: "Active relay mirror: {{host}} (click to switch)",
    mirrorSwitchAria: "Switch relay mirror, current {{host}}",
    mirrorAutoOption: "Auto-select (recommended)",
    mirrorPinnedHint: "Pinned",
    mirrorCurrentHint: "Current",
    mirrorMenuLabel: "Relay mirror",
    switchMirrorAction: "Switch mirror",
    mirrorSwitchedTo: "Switched relay mirror to {{host}}",
    mirrorSwitchedAuto: "Restored automatic mirror selection",
    mirrorSwitchFailed: "Failed to switch mirror: {{error}}",
    moreBanners: "{{count}} more notice(s)",
    collapseBanners: "Show fewer",
    tray: {
      todayCost: "Today's spend",
      subscriptionLeft: "{{group}} {{percent}}% left",
      subscriptionExhausted: "{{group}} exhausted",
      relayTodayTitle: "Relay today",
      relayTodayRequests: "{{n}} reqs",
      relayBalance: "Balance {{amount}}",
      relayLoadFailed: "Failed to load relay stats",
      credentialStoreBusy: "Keychain busy, please retry",
      sessionExpired: "Session expired",
      reSignIn: "Sign in",
      retry: "Retry",
      refreshRelay: "Refresh relay stats",
      retryQuota: "Retry quota check",
      localProxyTitle: "Local proxy stats",
      localProxyHint:
        "Local proxy & session logs only; direct or multi-device usage appears in Relay today above",
    },
  },
};

export const SHELL_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
