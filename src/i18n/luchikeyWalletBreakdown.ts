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
    permanentHint: "不含签到赠送，签到赠送先扣",
    bonus: "签到赠送",
    bonusExpires: "{{date}} 到期",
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
    permanentHint: "不含簽到贈送，簽到贈送先扣",
    bonus: "簽到贈送",
    bonusExpires: "{{date}} 到期",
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
    permanentHint: "Excludes the check-in bonus, which is spent first",
    bonus: "Check-in bonus",
    bonusExpires: "Expires {{date}}",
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
