/** API Key 页的工具：搜索、筛选、排序、测试连接、接入地址与代码片段。键都在 `luchikey.keyTools.*` 下。 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  keyTools: {
    search: "搜索 Key",
  },
};

const zhTW: Messages = {
  keyTools: {
    search: "搜尋 Key",
  },
};

const en: Messages = {
  keyTools: {
    search: "Search keys",
  },
};

export const KEY_TOOLS_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
