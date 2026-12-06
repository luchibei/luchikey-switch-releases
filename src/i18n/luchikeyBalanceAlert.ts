/**
 * 首页第一屏要紧的事：余额不足提醒（首页横幅、会员卡提示）、今日概况条、新手三步，
 * 以及签到弹窗里的「没调用 API 签到会清零」提醒。
 * 键在 `luchikey.balanceAlert.*`、`luchikey.homeGlance.*`、`luchikey.checkinAlert.*` 下。
 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  balanceAlert: {
    title: "余额不足",
    chipLow: "余额不足",
    chipEmpty: "余额已用完",
    chipStart: "待充值",
    lowTitle: "余额不足",
    lowBody:
      "可用余额 {{balance}}，低于提醒金额 {{threshold}}。及时充值，免得工具的请求中断。",
    emptyTitle: "余额已用完",
    emptyBody:
      "可用余额 {{balance}}，工具的请求会失败。充值或使用兑换码后马上恢复。",
    startTitle: "还没有余额",
    startBody: "充值或使用兑换码后，工具就能调用模型。",
    // 网关关了充值：只剩兑换码这条路
    lowBodyRedeemOnly:
      "可用余额 {{balance}}，低于提醒金额 {{threshold}}。暂时不能在线充值，可以用兑换码补充余额，免得工具的请求中断。",
    emptyBodyRedeemOnly:
      "可用余额 {{balance}}，工具的请求会失败。暂时不能在线充值，使用兑换码后马上恢复。",
    startBodyRedeemOnly: "使用兑换码补充余额后，工具就能调用模型。",
    topUp: "去充值",
    redeem: "兑换码",
    dismiss: "关闭余额提醒",
  },
  homeGlance: {
    stripLabel: "今日概况",
    stripMore: "看用量概览",
    stripLoadFailed: "今日用量没加载出来：{{error}}",
    todayTokens: "今日 Token",
    totalTokens: "累计 Token",
    totalRequests: "累计请求",
    retry: "重试",
    checklistTitle: "四步开始使用",
    checklistBody: "做完这四步，就能在工具里用上 LuchiKey 中转站。",
    progress: "已完成 {{done}}/{{total}}",
    stepFund: "充值或兑换余额",
    stepFundAction: "去充值",
    stepKey: "新建一把 API Key",
    stepKeyAction: "新建 Key",
    stepTool: "把 Key 配置到工具",
    stepToolAction: "去配置",
    stepMessage: "在工具里发第一条消息",
    stepMessageAction: "看教程",
    stepDone: "已完成",
    hide: "隐藏",
    hideLabel: "隐藏新手引导",
  },
  checkinAlert: {
    warning:
      "已连续签到 {{days}} 天，近 {{limit}} 天都没调用过 API。再连续签到 {{remaining}} 天仍不调用，签到临时余额和连续签到会清零。",
    urgent:
      "已连续签到 {{days}} 天，近 {{limit}} 天都没调用过 API。下次签到前请先用工具发一次请求，否则签到临时余额和连续签到会清零。",
    locked:
      "连续签到期间一直没调用 API，签到奖励暂时锁定。用 API Key 成功调用一次后自动恢复。",
    reset:
      "连续 {{limit}} 天签到都没调用 API，签到临时余额和连续签到已清零。先用工具调用一次 API 再来签到。",
  },
};

const zhTW: Messages = {
  balanceAlert: {
    title: "餘額不足",
    chipLow: "餘額不足",
    chipEmpty: "餘額已用完",
    chipStart: "待儲值",
    lowTitle: "餘額不足",
    lowBody:
      "可用餘額 {{balance}}，低於提醒金額 {{threshold}}。及時儲值，免得工具的請求中斷。",
    emptyTitle: "餘額已用完",
    emptyBody:
      "可用餘額 {{balance}}，工具的請求會失敗。儲值或使用兌換碼後馬上恢復。",
    startTitle: "還沒有餘額",
    startBody: "儲值或使用兌換碼後，工具就能呼叫模型。",
    lowBodyRedeemOnly:
      "可用餘額 {{balance}}，低於提醒金額 {{threshold}}。暫時不能線上儲值，可以用兌換碼補充餘額，免得工具的請求中斷。",
    emptyBodyRedeemOnly:
      "可用餘額 {{balance}}，工具的請求會失敗。暫時不能線上儲值，使用兌換碼後馬上恢復。",
    startBodyRedeemOnly: "使用兌換碼補充餘額後，工具就能呼叫模型。",
    topUp: "去儲值",
    redeem: "兌換碼",
    dismiss: "關閉餘額提醒",
  },
  homeGlance: {
    stripLabel: "今日概況",
    stripMore: "看用量概覽",
    stripLoadFailed: "今日用量沒載入出來：{{error}}",
    todayTokens: "今日 Token",
    totalTokens: "累計 Token",
    totalRequests: "累計請求",
    retry: "重試",
    checklistTitle: "四步開始使用",
    checklistBody: "做完這四步，就能在工具裡用上 LuchiKey 中轉站。",
    progress: "已完成 {{done}}/{{total}}",
    stepFund: "儲值或兌換餘額",
    stepFundAction: "去儲值",
    stepKey: "新建一把 API Key",
    stepKeyAction: "新建 Key",
    stepTool: "把 Key 設定到工具",
    stepToolAction: "去設定",
    stepMessage: "在工具裡發第一則訊息",
    stepMessageAction: "看教學",
    stepDone: "已完成",
    hide: "隱藏",
    hideLabel: "隱藏新手引導",
  },
  checkinAlert: {
    warning:
      "已連續簽到 {{days}} 天，近 {{limit}} 天都沒呼叫過 API。再連續簽到 {{remaining}} 天仍不呼叫，簽到臨時餘額和連續簽到會清零。",
    urgent:
      "已連續簽到 {{days}} 天，近 {{limit}} 天都沒呼叫過 API。下次簽到前請先用工具發一次請求，否則簽到臨時餘額和連續簽到會清零。",
    locked:
      "連續簽到期間一直沒呼叫 API，簽到獎勵暫時鎖定。用 API Key 成功呼叫一次後自動恢復。",
    reset:
      "連續 {{limit}} 天簽到都沒呼叫 API，簽到臨時餘額和連續簽到已清零。先用工具呼叫一次 API 再來簽到。",
  },
};

const en: Messages = {
  balanceAlert: {
    title: "Low balance",
    chipLow: "Low balance",
    chipEmpty: "Out of balance",
    chipStart: "No balance yet",
    lowTitle: "Low balance",
    lowBody:
      "Available balance {{balance}} is below your alert amount {{threshold}}. Top up so your tools keep working.",
    emptyTitle: "Out of balance",
    emptyBody:
      "Available balance {{balance}}: requests from your tools will fail. Top up or redeem a code to resume right away.",
    startTitle: "No balance yet",
    startBody: "Top up or redeem a code so your tools can call models.",
    lowBodyRedeemOnly:
      "Available balance {{balance}} is below your alert amount {{threshold}}. Online top-ups are off for now; add credit with a redeem code so your tools keep working.",
    emptyBodyRedeemOnly:
      "Available balance {{balance}}: requests from your tools will fail. Online top-ups are off for now; redeem a code to resume right away.",
    startBodyRedeemOnly: "Redeem a code so your tools can call models.",
    topUp: "Top up",
    redeem: "Redeem code",
    dismiss: "Dismiss balance alert",
  },
  homeGlance: {
    stripLabel: "Today at a glance",
    stripMore: "Usage overview",
    stripLoadFailed: "Today's usage did not load: {{error}}",
    todayTokens: "Tokens today",
    totalTokens: "Total tokens",
    totalRequests: "Total requests",
    retry: "Retry",
    checklistTitle: "Get started in four steps",
    checklistBody:
      "Finish these four steps to use the LuchiKey relay in your tools.",
    progress: "{{done}}/{{total}} done",
    stepFund: "Add balance",
    stepFundAction: "Top up",
    stepKey: "Create an API key",
    stepKeyAction: "New key",
    stepTool: "Set the key up in a tool",
    stepToolAction: "Set up",
    stepMessage: "Send your first message from the tool",
    stepMessageAction: "Tutorial",
    stepDone: "Done",
    hide: "Hide",
    hideLabel: "Hide the getting-started guide",
  },
  checkinAlert: {
    warning:
      "You have checked in {{days}} days in a row without any API call in the last {{limit}} days. Check in {{remaining}} more days without calling the API and your check-in bonus balance and streak reset.",
    urgent:
      "You have checked in {{days}} days in a row without any API call in the last {{limit}} days. Send one request from a tool before your next check-in, or your check-in bonus balance and streak reset.",
    locked:
      "Check-in rewards are paused because you checked in without calling the API. They resume automatically after one successful call with your API key.",
    reset:
      "{{limit}} days of check-ins without any API call reset your check-in bonus balance and streak. Call the API once from a tool, then check in again.",
  },
};

export const BALANCE_ALERT_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
