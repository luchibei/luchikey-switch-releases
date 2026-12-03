/** 全部功能页与快捷搜索（Ctrl K）。键都在 `luchikey.hub.*` 下。 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  hub: {
    title: "全部功能",
  },
};

const zhTW: Messages = {
  hub: {
    title: "全部功能",
  },
};

const en: Messages = {
  hub: {
    title: "All features",
  },
};

export const HUB_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
