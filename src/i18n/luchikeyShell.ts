/**
 * 窗口外框（标题条、导航胶囊、账号胶囊、扩展菜单、断网横幅、语言菜单）的文字。键都在 `luchikey.shell.*` 下。
 * 三种语言的键要一致（tests/i18n/brand.test.ts 会查）。
 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  shell: {},
};

const zhTW: Messages = {
  shell: {},
};

const en: Messages = {
  shell: {},
};

export const SHELL_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
