/**
 * 首页（仪表盘）的「最近使用」、按平台花费、今日/累计花费与 Token、限额说明、签到赠送到期、会员卡冻结金额等。键都在 `luchikey.dashboard.*` 下。
 * 三种语言的键要一致（tests/i18n/brand.test.ts 会查）。
 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  dashboard: {
    recentTitle: "最近使用",
    recentViewAll: "查看全部",
    recentListLabel: "最近 5 次请求",
    recentEmpty: "近 7 天没有使用记录",
    recentLoadFailed: "最近使用没加载出来：{{error}}",
    recentCostTitle: "实际 {{actual}} · 标准价 {{standard}}",
    bonusHint:
      "余额含签到赠送 {{amount}}（按混合比例与本金协同抵扣），{{date}} 到期；永久余额 {{permanent}}",
    bonusHintNoDate:
      "余额含签到赠送 {{amount}}（按混合比例与本金协同抵扣）；永久余额 {{permanent}}",
    bonusExpiredLine: "签到赠送已于 {{date}} 到期",
    bonusExpiredHint: "签到赠送 {{amount}} 已于 {{date}} 到期，余额更新中",
    platformTitle: "按平台",
    platformCount: "{{count}} 个平台",
    platformOther: "其他",
    platformOtherHint:
      "没有归到任何平台的用量（如分组已删除），所以各平台加起来比合计少",
    platformRequests: "请求",
    platformTokens: "Token",
    serverDayNote:
      "「今日」和近 7 天按服务器时间（{{offset}}）统计，用量页按本机日期，数字可能略有不同",
    standardCost: "标准价 {{amount}}",
    tokenSplit: "输入 {{input}} · 输出 {{output}} · 缓存 {{cache}}",
    loadLabel: "当前速率",
    loadValue: "{{rpm}} RPM",
    loadHint: "{{tpm}} TPM · 近 5 分钟，全部 Key",
    proxyRunning: "本地路由 · 运行中",
    proxyStopped: "本地路由 · 未启动",
    codexWsBadge: "WS",
    codexWsTip: "Codex WebSocket 长连接已启用",
    switchModelAria: "切换 {{app}} 模型，当前 {{model}}",
    loadingModels: "正在读取这把 Key 能用的模型…",
    modelSwitched: "{{app}} 已切换到模型 {{model}}",
    modelSwitchFailed: "切换 {{app}} 模型失败：{{error}}",
    avgDuration: "平均耗时 {{duration}}",
    yesterdaySiteRank: "昨日全站排名第 {{rank}} 名",
    usageDiscountGroupRank: "昨日「{{group}}」用量折扣排名第 {{rank}} 名",
    usageDiscountTopBand: "前 {{percent}}%",
    usageDiscountDistribution: "昨日分组用量分布",
    usageDiscountLowSpend: "低消费",
    usageDiscountHighSpend: "高消费",
    usageDiscountChartAlt: "你的昨日消费位于第 {{bin}} / {{total}} 档位",
    usageDiscountChartLegend: "高亮柱为你所在档位，折线示意折扣趋势",
    usageDiscountRateHint: "按昨日消费排名自动生效阶梯折扣（仅你自己可见）",
    usageDiscountToggleShow: "查看分布",
    usageDiscountToggleHide: "收起分布",
    archivedDailyFallbackHint: "仅保留近 30 天小时明细，以下为按日归档总额",
  },
};

const zhTW: Messages = {
  dashboard: {
    recentTitle: "最近使用",
    recentViewAll: "查看全部",
    recentListLabel: "最近 5 次請求",
    recentEmpty: "近 7 天沒有使用紀錄",
    recentLoadFailed: "最近使用沒有載入：{{error}}",
    recentCostTitle: "實際 {{actual}} · 標準價 {{standard}}",
    bonusHint:
      "餘額含簽到贈送 {{amount}}（依混合比例與本金協同抵扣），{{date}} 到期；永久餘額 {{permanent}}",
    bonusHintNoDate:
      "餘額含簽到贈送 {{amount}}（依混合比例與本金協同抵扣）；永久餘額 {{permanent}}",
    bonusExpiredLine: "簽到贈送已於 {{date}} 到期",
    bonusExpiredHint: "簽到贈送 {{amount}} 已於 {{date}} 到期，餘額更新中",
    platformTitle: "按平台",
    platformCount: "{{count}} 個平台",
    platformOther: "其他",
    platformOtherHint:
      "沒有歸到任何平台的用量（例如分組已刪除），所以各平台加起來比合計少",
    platformRequests: "請求",
    platformTokens: "Token",
    serverDayNote:
      "「今日」和近 7 天依伺服器時間（{{offset}}）統計，用量頁依本機日期，數字可能略有不同",
    standardCost: "標準價 {{amount}}",
    tokenSplit: "輸入 {{input}} · 輸出 {{output}} · 快取 {{cache}}",
    loadLabel: "目前速率",
    loadValue: "{{rpm}} RPM",
    loadHint: "{{tpm}} TPM · 近 5 分鐘，全部 Key",
    proxyRunning: "本機路由 · 執行中",
    proxyStopped: "本機路由 · 未啟動",
    codexWsBadge: "WS",
    codexWsTip: "Codex WebSocket 長連線已啟用",
    switchModelAria: "切換 {{app}} 模型，目前 {{model}}",
    loadingModels: "正在讀取這把 Key 能用的模型…",
    modelSwitched: "{{app}} 已切換到模型 {{model}}",
    modelSwitchFailed: "切換 {{app}} 模型失敗：{{error}}",
    avgDuration: "平均耗時 {{duration}}",
    yesterdaySiteRank: "昨日全站排名第 {{rank}} 名",
    usageDiscountGroupRank: "昨日「{{group}}」用量折扣排名第 {{rank}} 名",
    usageDiscountTopBand: "前 {{percent}}%",
    usageDiscountDistribution: "昨日分組用量分佈",
    usageDiscountLowSpend: "低消費",
    usageDiscountHighSpend: "高消費",
    usageDiscountChartAlt: "你的昨日消費位於第 {{bin}} / {{total}} 檔位",
    usageDiscountChartLegend: "高亮柱為你所在檔位，折線示意折扣趨勢",
    usageDiscountRateHint: "依昨日消費排名自動生效階梯折扣（僅你自己可見）",
    usageDiscountToggleShow: "查看分佈",
    usageDiscountToggleHide: "收起分佈",
    archivedDailyFallbackHint: "僅保留近 30 天小時明細，以下為按日歸檔總額",
  },
};

const en: Messages = {
  dashboard: {
    recentTitle: "Recent requests",
    recentViewAll: "View all",
    recentListLabel: "Last 5 requests",
    recentEmpty: "No requests in the last 7 days",
    recentLoadFailed: "Couldn't load recent requests: {{error}}",
    recentCostTitle: "Charged {{actual}} · List price {{standard}}",
    bonusHint:
      "Includes {{amount}} check-in bonus (matched with principal in hybrid mode), expires {{date}}; permanent balance {{permanent}}",
    bonusHintNoDate:
      "Includes {{amount}} check-in bonus (matched with principal in hybrid mode); permanent balance {{permanent}}",
    bonusExpiredLine: "Check-in bonus expired {{date}}",
    bonusExpiredHint:
      "The {{amount}} check-in bonus expired {{date}}; updating balance",
    platformTitle: "By platform",
    platformCount: "Platforms: {{count}}",
    platformOther: "Other",
    platformOtherHint:
      "Usage not tied to any platform (for example a deleted group), so the platforms add up to less than the total",
    platformRequests: "Requests",
    platformTokens: "Tokens",
    serverDayNote:
      '"Today" and the last 7 days follow server time ({{offset}}); the Usage page uses your local date, so totals may differ slightly',
    standardCost: "List price {{amount}}",
    tokenSplit: "In {{input}} · Out {{output}} · Cache {{cache}}",
    loadLabel: "Current rate",
    loadValue: "{{rpm}} RPM",
    loadHint: "{{tpm}} TPM · last 5 min, all keys",
    proxyRunning: "Local proxy · Running",
    proxyStopped: "Local proxy · Stopped",
    codexWsBadge: "WS",
    codexWsTip: "Codex WebSocket enabled",
    switchModelAria: "Switch {{app}} model, current {{model}}",
    loadingModels: "Loading the models this key can use…",
    modelSwitched: "{{app}} switched to {{model}}",
    modelSwitchFailed: "Failed to switch {{app}} model: {{error}}",
    avgDuration: "Avg {{duration}}",
    yesterdaySiteRank: "Yesterday's site rank: #{{rank}}",
    usageDiscountGroupRank: "Yesterday's {{group}} discount rank: #{{rank}}",
    usageDiscountTopBand: "Top {{percent}}%",
    usageDiscountDistribution: "Yesterday's group spend distribution",
    usageDiscountLowSpend: "Lower spend",
    usageDiscountHighSpend: "Higher spend",
    usageDiscountChartAlt: "Your spend is in tier {{bin}} of {{total}}",
    usageDiscountChartLegend:
      "Highlighted bar marks your tier; line shows the discount curve",
    usageDiscountRateHint:
      "Tiered discounts apply automatically from yesterday's spend rank (visible only to you)",
    usageDiscountToggleShow: "Show chart",
    usageDiscountToggleHide: "Hide chart",
    archivedDailyFallbackHint:
      "Hourly breakdown is kept for 30 days; showing archived daily rollup total",
  },
};

export const DASHBOARD_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
