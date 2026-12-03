/** 余额不足提醒：首页横幅、会员卡提示。键都在 `luchikey.balanceAlert.*` 下。 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  balanceAlert: {
    title: "余额不足",
  },
};

const zhTW: Messages = {
  balanceAlert: {
    title: "餘額不足",
  },
};

const en: Messages = {
  balanceAlert: {
    title: "Low balance",
  },
};

export const BALANCE_ALERT_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
