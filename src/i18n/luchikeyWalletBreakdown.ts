/**
 * 钱包页大卡下面的「余额明细」：永久余额、签到赠送、冻结金额、总余额。键都在 `luchikey.walletBreakdown.*` 下。
 * 没登录时钱包页的那块面板（不再画第二张未登录的大卡）也在这里。
 * 三种语言的键要一致（tests/i18n/brand.test.ts 会查）。
 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  walletBreakdown: {
    title: "余额明细",
    permanent: "永久余额",
    permanentHint: "不含签到赠送；签到赠送按站内本金匹配规则与本金协同抵扣",
    permanentHintHybrid: "不含签到赠送；混合模式下需与充值本金按比例匹配使用",
    bonus: "签到赠送",
    bonusExpires: "{{date}} 到期",
    bonusSpendableLocked: "当前可用 {{spendable}} · 待解锁 {{locked}}",
    bonusLockedHint:
      "符合条件的充值本金为 {{principal}}，当前签到赠送仅 {{spendable}} 可用，另有 {{locked}} 需充值本金解锁后方可使用。",
    bonusLockedHintNoPrincipal:
      "受混合额度匹配限制，当前签到赠送仅 {{spendable}} 可用，另有 {{locked}} 需充值本金解锁后方可使用。",
    frozen: "冻结金额",
    frozenHint: "进行中的任务（如批量生图）先冻结，结束后按实际用量结算",
    total: "总余额",
    totalHint: "可用余额加冻结金额",
    signedOut: "登录后查看余额、充值和兑换码",
    signIn: "登录",
  },
};

const zhTW: Messages = {
  walletBreakdown: {
    title: "餘額明細",
    permanent: "永久餘額",
    permanentHint: "不含簽到贈送；簽到贈送依站內本金匹配規則與本金協同抵扣",
    permanentHintHybrid: "不含簽到贈送；混合模式下需與儲值本金按比例匹配使用",
    bonus: "簽到贈送",
    bonusExpires: "{{date}} 到期",
    bonusSpendableLocked: "目前可用 {{spendable}} · 待解鎖 {{locked}}",
    bonusLockedHint:
      "符合條件的儲值本金為 {{principal}}，目前簽到贈送僅 {{spendable}} 可用，另有 {{locked}} 需儲值本金解鎖後方可使用。",
    bonusLockedHintNoPrincipal:
      "受混合額度匹配限制，目前簽到贈送僅 {{spendable}} 可用，另有 {{locked}} 需儲值本金解鎖後方可使用。",
    frozen: "凍結金額",
    frozenHint: "進行中的任務（如批次生圖）先凍結，結束後按實際用量結算",
    total: "總餘額",
    totalHint: "可用餘額加凍結金額",
    signedOut: "登入後查看餘額、儲值和兌換碼",
    signIn: "登入",
  },
};

const en: Messages = {
  walletBreakdown: {
    title: "Balance details",
    permanent: "Permanent balance",
    permanentHint:
      "Excludes check-in bonus, which is matched with qualifying principal under the hybrid policy",
    permanentHintHybrid:
      "Excludes check-in bonus; hybrid mode matches check-in credit against principal",
    bonus: "Check-in bonus",
    bonusExpires: "Expires {{date}}",
    bonusSpendableLocked: "Spendable {{spendable}} · Locked {{locked}}",
    bonusLockedHint:
      "Qualifying principal is {{principal}}. Only {{spendable}} of your check-in bonus is spendable now; top up principal to unlock the remaining {{locked}}.",
    bonusLockedHintNoPrincipal:
      "Under hybrid matching, only {{spendable}} of your check-in bonus is spendable now; top up principal to unlock the remaining {{locked}}.",
    frozen: "Frozen",
    frozenHint:
      "Held while a task (such as batch image generation) runs, then settled at actual usage",
    total: "Total balance",
    totalHint: "Available balance plus frozen amount",
    signedOut: "Sign in to see your balance, top up and redeem codes",
    signIn: "Sign in",
  },
};

export const WALLET_BREAKDOWN_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
