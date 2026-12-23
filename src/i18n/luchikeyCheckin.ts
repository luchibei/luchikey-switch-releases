/**
 * 签到对话框里的里程碑、本周足迹、月历和签到记录。键都在 `luchikey.checkinBoard.*` 下（不能叫 checkin：brand.ts 是浅合并，会盖掉 luchikeyClient.ts 里的 checkin）。
 * 三种语言的键要一致（tests/i18n/brand.test.ts 会查）。
 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  checkinBoard: {
    currentTemp: "当前临时余额",
    validUntil: "有效至",
    beijingTime: "北京时间",
    allMilestonesDone: "本月里程碑已全部达成",
    nextBadge: "下一档",
    milestoneCounter: "累计 {{days}} / 26 天",
    weekFootprint: "本周足迹",
    weekTotal: "本周合计 {{amount}}",
    weekRange: "{{from}} – {{to}}",
    futureDay: "待开启",
    stateSigned: "已签到，获得 {{amount}}",
    stateSignedMilestone:
      "已签到，获得 {{amount}}（含 {{days}} 天里程碑 +{{bonus}}）",
    stateToday: "今天，还没签到",
    stateFuture: "待开启",
    stateMissed: "没签到",
    dayLabel: "{{weekday}} {{date}}，{{state}}",
    monthToggle: "本月签到日历和记录",
    calendarTitle: "签到日历",
    monthSignedCount: "{{days}} 天已签到",
    signedMark: "已签到",
    recordsTitle: "本周签到记录",
    todayTag: "今天",
    zeroRewardHeading: "今日已记录签到（未发放额度）",
    dailyRecordNote: "每日签到临时余额已到账",
    zeroRecordNote: "今日签到天数已计入（本次未发放临时余额）",
    milestoneTag: "含 {{days}} 天里程碑 +{{amount}}",
    milestoneCappedTag: "{{days}} 天里程碑（受上限限制）",
    milestoneCappedToday: "已达成 {{days}} 天里程碑（受上限限制本次未发放）",
    milestoneCapActual: "受上限限制（当前可领 {{actual}}）",
    hybridCapZeroNotice:
      "当前可用混合匹配额度为 $0.00，完成充值后即可提升本期签到匹配上限。",
    lifetimeGranted: "累计已获签到额度 {{amount}}",
    policyRulesToggle: "查看签到规则说明",
    policyPaidRule: "净充值满 {{amount}} 解锁完整里程碑奖励",
    policyHybridRule: "按量计费按 {{percent}}% 混合比例与合格充值本金协同抵扣",
    policyLifetimeRule: "累计签到发放上限为累计净充值的 {{percent}}%",
    policyFallbackRule:
      "未达充值门槛时，7 天里程碑按降档标准（{{amount}}）发放",
    lockedAction: "请先消费达标",
    successNoCredit: "今日已签到（因额度上限或发放规则本次未入账）",
    inactivityLockedUsage:
      "签到奖励暂时锁定：近 {{windowDays}} 天 API 消费满 {{minUsd}} 后即可自动恢复签到。",
    inactivityWarningUsage:
      "已连续签到 {{days}} 天，近 {{windowDays}} 天 API 消费未满 {{minUsd}}。再连续签到 {{remaining}} 天仍未达标，签到临时余额和连续签到会清零。",
    inactivityUrgentUsage:
      "已连续签到 {{days}} 天，近 {{windowDays}} 天 API 消费未满 {{minUsd}}。下次签到前请先完成 API 消费满 {{minUsd}}，否则签到临时余额和连续签到会清零。",
    inactivityResetUsage:
      "连续 {{limit}} 天签到且近 {{windowDays}} 天 API 消费未满 {{minUsd}}，签到临时余额和连续签到已清零。消费达标后即可恢复签到。",
    weekdayShort: {
      w1: "一",
      w2: "二",
      w3: "三",
      w4: "四",
      w5: "五",
      w6: "六",
      w7: "日",
    },
    weekdayName: {
      w1: "周一",
      w2: "周二",
      w3: "周三",
      w4: "周四",
      w5: "周五",
      w6: "周六",
      w7: "周日",
    },
  },
};

const zhTW: Messages = {
  checkinBoard: {
    currentTemp: "目前臨時餘額",
    validUntil: "有效至",
    beijingTime: "北京時間",
    allMilestonesDone: "本月里程碑已全部達成",
    nextBadge: "下一檔",
    milestoneCounter: "累計 {{days}} / 26 天",
    weekFootprint: "本週足跡",
    weekTotal: "本週合計 {{amount}}",
    weekRange: "{{from}} – {{to}}",
    futureDay: "待開啟",
    stateSigned: "已簽到，獲得 {{amount}}",
    stateSignedMilestone:
      "已簽到，獲得 {{amount}}（含 {{days}} 天里程碑 +{{bonus}}）",
    stateToday: "今天，還沒簽到",
    stateFuture: "待開啟",
    stateMissed: "沒簽到",
    dayLabel: "{{weekday}} {{date}}，{{state}}",
    monthToggle: "本月簽到日曆與紀錄",
    calendarTitle: "簽到日曆",
    monthSignedCount: "{{days}} 天已簽到",
    signedMark: "已簽到",
    recordsTitle: "本週簽到紀錄",
    todayTag: "今天",
    zeroRewardHeading: "今日已紀錄簽到（未發放額度）",
    dailyRecordNote: "每日簽到臨時餘額已入帳",
    zeroRecordNote: "今日簽到天數已計入（本次未發放臨時餘額）",
    milestoneTag: "含 {{days}} 天里程碑 +{{amount}}",
    milestoneCappedTag: "{{days}} 天里程碑（受上限限制）",
    milestoneCappedToday: "已達成 {{days}} 天里程碑（受上限限制本次未發放）",
    milestoneCapActual: "受上限限制（目前可領 {{actual}}）",
    hybridCapZeroNotice:
      "目前可用混合匹配額度為 $0.00，完成儲值後即可提升本期簽到匹配上限。",
    lifetimeGranted: "累計已獲簽到額度 {{amount}}",
    policyRulesToggle: "查看簽到規則說明",
    policyPaidRule: "淨儲值滿 {{amount}} 解鎖完整里程碑獎勵",
    policyHybridRule: "按量計費依 {{percent}}% 混合比例與合格儲值本金協同抵扣",
    policyLifetimeRule: "累計簽到發放上限為累計淨儲值的 {{percent}}%",
    policyFallbackRule:
      "未達儲值門檻時，7 天里程碑依降檔標準（{{amount}}）發放",
    lockedAction: "請先消費達標",
    successNoCredit: "今日已簽到（因額度上限或發放規則本次未入帳）",
    inactivityLockedUsage:
      "簽到獎勵暫時鎖定：近 {{windowDays}} 天 API 消費滿 {{minUsd}} 後即可自動恢復簽到。",
    inactivityWarningUsage:
      "已連續簽到 {{days}} 天，近 {{windowDays}} 天 API 消費未滿 {{minUsd}}。再連續簽到 {{remaining}} 天仍未達標，簽到臨時餘額與連續簽到會歸零。",
    inactivityUrgentUsage:
      "已連續簽到 {{days}} 天，近 {{windowDays}} 天 API 消費未滿 {{minUsd}}。下次簽到前請先完成 API 消費滿 {{minUsd}}，否則簽到臨時餘額與連續簽到會歸零。",
    inactivityResetUsage:
      "連續 {{limit}} 天簽到且近 {{windowDays}} 天 API 消費未滿 {{minUsd}}，簽到臨時餘額與連續簽到已歸零。消費達標後即可恢復簽到。",
    weekdayShort: {
      w1: "一",
      w2: "二",
      w3: "三",
      w4: "四",
      w5: "五",
      w6: "六",
      w7: "日",
    },
    weekdayName: {
      w1: "週一",
      w2: "週二",
      w3: "週三",
      w4: "週四",
      w5: "週五",
      w6: "週六",
      w7: "週日",
    },
  },
};

const en: Messages = {
  checkinBoard: {
    currentTemp: "Current temp balance",
    validUntil: "Valid until",
    beijingTime: "Beijing Time",
    allMilestonesDone: "All monthly milestones reached",
    nextBadge: "Next",
    milestoneCounter: "{{days}} / 26 days",
    weekFootprint: "This week",
    weekTotal: "Week total {{amount}}",
    weekRange: "{{from}} – {{to}}",
    futureDay: "Upcoming",
    stateSigned: "Checked in, earned {{amount}}",
    stateSignedMilestone:
      "Checked in, earned {{amount}} (incl. {{days}}d milestone +{{bonus}})",
    stateToday: "Today, not checked in yet",
    stateFuture: "Upcoming",
    stateMissed: "Missed",
    dayLabel: "{{weekday}} {{date}}, {{state}}",
    monthToggle: "Monthly calendar & records",
    calendarTitle: "Check-in calendar",
    monthSignedCount: "{{days}} days checked in",
    signedMark: "Checked in",
    recordsTitle: "This week's records",
    todayTag: "Today",
    zeroRewardHeading: "Check-in recorded (no credit granted)",
    dailyRecordNote: "Daily check-in temp balance credited",
    zeroRecordNote: "Check-in day counted (no temp balance credited)",
    milestoneTag: "Incl. {{days}}d milestone +{{amount}}",
    milestoneCappedTag: "{{days}}d milestone (capped)",
    milestoneCappedToday:
      "{{days}}d milestone reached (capped, $0.00 credited)",
    milestoneCapActual: "Capped ({{actual}} available)",
    hybridCapZeroNotice:
      "Available hybrid match cap is $0.00. Top up to raise your check-in match cap.",
    lifetimeGranted: "Total check-in credited {{amount}}",
    policyRulesToggle: "View check-in policy rules",
    policyPaidRule:
      "Reach {{amount}} net top-up to unlock full milestone bonuses",
    policyHybridRule:
      "Pay-as-you-go usage matches check-in credit at {{percent}}% alongside qualifying principal",
    policyLifetimeRule:
      "Lifetime check-in cap is {{percent}}% of cumulative net top-ups",
    policyFallbackRule:
      "Before reaching the top-up threshold, the 7-day milestone awards {{amount}}",
    lockedAction: "API usage required",
    successNoCredit:
      "Checked in for today (no credit granted due to cap or policy rules)",
    inactivityLockedUsage:
      "Check-in rewards are locked: spend at least {{minUsd}} on API usage within the last {{windowDays}} days to unlock automatically.",
    inactivityWarningUsage:
      "{{days}} consecutive check-in days with under {{minUsd}} API spend in the last {{windowDays}} days. {{remaining}} more day(s) without meeting the threshold will reset your check-in bonus and streak.",
    inactivityUrgentUsage:
      "{{days}} consecutive check-in days with under {{minUsd}} API spend in the last {{windowDays}} days. Spend at least {{minUsd}} via API before your next check-in, or your check-in bonus and streak will reset.",
    inactivityResetUsage:
      "Reached {{limit}} consecutive check-in days with under {{minUsd}} API spend in the last {{windowDays}} days. Your check-in bonus and streak were reset; meet the usage threshold to unlock.",
    weekdayShort: {
      w1: "Mon",
      w2: "Tue",
      w3: "Wed",
      w4: "Thu",
      w5: "Fri",
      w6: "Sat",
      w7: "Sun",
    },
    weekdayName: {
      w1: "Mon",
      w2: "Tue",
      w3: "Wed",
      w4: "Thu",
      w5: "Fri",
      w6: "Sat",
      w7: "Sun",
    },
  },
};

export const CHECKIN_BOARD_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
