/** 抽奖页：奖池、抽奖、中奖记录、邀请。键都在 `luchikey.lottery.*` 下。 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  lottery: {
    title: "抽奖",
  },
};

const zhTW: Messages = {
  lottery: {
    title: "抽獎",
  },
};

const en: Messages = {
  lottery: {
    title: "Lucky draw",
  },
};

export const LOTTERY_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
