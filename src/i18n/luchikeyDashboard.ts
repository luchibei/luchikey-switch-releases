/**
 * 首页（仪表盘）的「最近使用」、按平台花费、今日/累计花费与 Token、限额说明、签到赠送到期、会员卡冻结金额等。键都在 `luchikey.dashboard.*` 下。
 * 三种语言的键要一致（tests/i18n/brand.test.ts 会查）。
 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  dashboard: {},
};

const zhTW: Messages = {
  dashboard: {},
};

const en: Messages = {
  dashboard: {},
};

export const DASHBOARD_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
