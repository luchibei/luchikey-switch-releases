/**
 * LuchiKey 客户端（第 3 批）：Key 风险提醒（API Key 页上的提醒、知晓、对有风险的 Key 的快捷操作）的文案，并进 `luchikey.*`。
 * 三种语言的键和占位符必须一致（`tests/i18n/brand.test.ts` 检查）。
 */

type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  keyRisk: {
    title: "Key 风险提醒 · {{count}} 条待处理",
    titleBoth: "Key 风险提醒 · {{count}} 条待处理 · {{seen}} 条已知晓",
    titleSeen: "Key 风险提醒 · {{count}} 条已知晓，风险未解除",
    refresh: "刷新风险提醒",
    refreshFailed: "风险提醒没刷新成功：{{error}}",
    hint: "如果不是你自己在多台电脑或代理上用，Key 可能已经泄露：请停用这把 Key，或点「编辑…」在「更多设置」里只允许你自己的 IP。「我已知晓」只是不再发提醒邮件，风险不会因此解除。",
    rules: {
      key_ip_spread: "同一把 Key 短时间内从多个 IP 使用",
      unknown: "其他风险",
    },
    eventId: "事件 #{{id}}",
    lastSeen: "最近一次 {{time}}",
    attempts: "已提醒 {{attempts}}/{{max}} 次",
    attemptsOnly: "已提醒 {{attempts}} 次",
    acknowledgedAt: "已知晓 · {{time}}",
    keysLabel: "涉及的 Key",
    keyById: "Key #{{id}}",
    keyDeleted: "已删除",
    noKeys: "涉及的 Key 已经不在你的列表里（可能删除了）",
    disableKey: "停用这把 Key",
    editKey: "编辑…",
    acknowledge: "我已知晓",
    acknowledgeHint: "知晓后这条提醒不再发邮件，风险不会因此解除。",
    acknowledgeConfirm: "确认知晓",
    cancel: "取消",
    acknowledged: "已知晓，这条提醒不再发邮件",
    stale: "这条提醒已更新，已刷新",
    acknowledgeFailed: "没能标成已知晓：{{error}}",
    showMore: "再显示 {{count}} 条",
    view: "查看",
    collapse: "收起",
    rowBadge: "风险",
    rowBadgeLabel: "这把 Key 有 {{count}} 条风险提醒待处理，详情在页面上方",
    rowBadgeSeenLabel:
      "这把 Key 有 {{count}} 条已知晓的风险提醒，风险未解除，详情在页面上方",
  },
};

const zhTW: Messages = {
  keyRisk: {
    title: "Key 風險提醒 · {{count}} 則待處理",
    titleBoth: "Key 風險提醒 · {{count}} 則待處理 · {{seen}} 則已知曉",
    titleSeen: "Key 風險提醒 · {{count}} 則已知曉，風險未解除",
    refresh: "重新整理風險提醒",
    refreshFailed: "風險提醒沒有重新整理成功：{{error}}",
    hint: "如果不是你自己在多台電腦或代理上使用，Key 可能已經外洩：請停用這把 Key，或點「編輯…」在「更多設定」裡只允許你自己的 IP。「我已知曉」只是不再寄提醒信，風險不會因此解除。",
    rules: {
      key_ip_spread: "同一把 Key 短時間內從多個 IP 使用",
      unknown: "其他風險",
    },
    eventId: "事件 #{{id}}",
    lastSeen: "最近一次 {{time}}",
    attempts: "已提醒 {{attempts}}/{{max}} 次",
    attemptsOnly: "已提醒 {{attempts}} 次",
    acknowledgedAt: "已知曉 · {{time}}",
    keysLabel: "涉及的 Key",
    keyById: "Key #{{id}}",
    keyDeleted: "已刪除",
    noKeys: "涉及的 Key 已經不在你的清單裡（可能已刪除）",
    disableKey: "停用這把 Key",
    editKey: "編輯…",
    acknowledge: "我已知曉",
    acknowledgeHint: "知曉後這則提醒不再寄信，風險不會因此解除。",
    acknowledgeConfirm: "確認知曉",
    cancel: "取消",
    acknowledged: "已知曉，這則提醒不再寄信",
    stale: "這則提醒已更新，已重新整理",
    acknowledgeFailed: "沒能標成已知曉：{{error}}",
    showMore: "再顯示 {{count}} 則",
    view: "查看",
    collapse: "收起",
    rowBadge: "風險",
    rowBadgeLabel: "這把 Key 有 {{count}} 則風險提醒待處理，詳情在頁面上方",
    rowBadgeSeenLabel:
      "這把 Key 有 {{count}} 則已知曉的風險提醒，風險未解除，詳情在頁面上方",
  },
};

const en: Messages = {
  keyRisk: {
    title: "Key risk alerts · {{count}} to review",
    titleBoth: "Key risk alerts · {{count}} to review · {{seen}} seen",
    titleSeen: "Key risk alerts · {{count}} seen, risk not cleared",
    refresh: "Refresh risk alerts",
    refreshFailed: "Risk alerts did not refresh: {{error}}",
    hint: "Unless you use the key from several computers or proxies yourself, it may have leaked: disable it, or choose Edit… and allow only your own IPs under More. “Got it” only stops the reminder emails; it does not remove the risk.",
    rules: {
      key_ip_spread: "One key used from several IPs within a short time",
      unknown: "Other risk",
    },
    eventId: "Event #{{id}}",
    lastSeen: "Last seen {{time}}",
    attempts: "Reminders sent: {{attempts}}/{{max}}",
    attemptsOnly: "Reminders sent: {{attempts}}",
    acknowledgedAt: "Seen · {{time}}",
    keysLabel: "Keys involved",
    keyById: "Key #{{id}}",
    keyDeleted: "Deleted",
    noKeys:
      "The key involved is no longer in your list (it may have been deleted)",
    disableKey: "Disable this key",
    editKey: "Edit…",
    acknowledge: "Got it",
    acknowledgeHint:
      "No more emails for this alert. This does not remove the risk.",
    acknowledgeConfirm: "Confirm",
    cancel: "Cancel",
    acknowledged: "Got it. No more emails for this alert",
    stale: "This alert has changed and was refreshed",
    acknowledgeFailed: "Could not mark it as seen: {{error}}",
    showMore: "Show {{count}} more",
    view: "View",
    collapse: "Hide",
    rowBadge: "Risk",
    rowBadgeLabel:
      "Risk alerts to review for this key: {{count}}. Details at the top of the page",
    rowBadgeSeenLabel:
      "Seen risk alerts for this key: {{count}}, risk not cleared. Details at the top of the page",
  },
};

export const KEY_RISK_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
