/**
 * 窗口外框（标题条、导航胶囊、账号胶囊、扩展菜单、断网横幅、语言菜单）的文字。键都在 `luchikey.shell.*` 下。
 * 三种语言的键要一致（tests/i18n/brand.test.ts 会查）。
 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  shell: {
    accountWithTickets: "已登录：{{email}}，{{n}} 张工单有新回复",
    cardFrozen: "冻结中 {{amount}}，任务结束后结算",
    walletCardFrozen:
      "会员卡，可用余额 {{balance}}，另有 {{frozen}} 冻结中，打开钱包",
  },
};

const zhTW: Messages = {
  shell: {
    accountWithTickets: "已登入：{{email}}，{{n}} 張工單有新回覆",
    cardFrozen: "凍結中 {{amount}}，任務結束後結算",
    walletCardFrozen:
      "會員卡，可用餘額 {{balance}}，另有 {{frozen}} 凍結中，開啟錢包",
  },
};

const en: Messages = {
  shell: {
    accountWithTickets: "Signed in: {{email}}. Tickets with new replies: {{n}}",
    cardFrozen: "{{amount}} on hold until tasks finish",
    walletCardFrozen:
      "Member card, available balance {{balance}}, {{frozen}} on hold. Open wallet",
  },
};

export const SHELL_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
