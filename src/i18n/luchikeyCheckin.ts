/**
 * 签到对话框里的里程碑、本周足迹、月历和签到记录。键都在 `luchikey.checkinBoard.*` 下（不能叫 checkin：brand.ts 是浅合并，会盖掉 luchikeyClient.ts 里的 checkin）。
 * 三种语言的键要一致（tests/i18n/brand.test.ts 会查）。
 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  checkinBoard: {},
};

const zhTW: Messages = {
  checkinBoard: {},
};

const en: Messages = {
  checkinBoard: {},
};

export const CHECKIN_BOARD_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
