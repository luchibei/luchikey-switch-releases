/** 联系客服：站长配置的联系渠道、服务时间，失败处的入口。键都在 `luchikey.contact.*` 下。 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  contact: {
    title: "联系客服",
    subtitle: "遇到问题可以通过下面的方式找到我们",
    hours: "服务时间：{{hours}}",
    link: "联系客服",
    problem: "你遇到的问题",
    problemCopied: "已复制问题描述，可以直接发给客服",
    copy: "复制",
    copyFailed: "复制失败，请手动选中复制",
    copyValue: "复制{{name}}",
    valueCopied: "已复制{{name}}",
    open: "打开",
    openLink: "打开{{name}}",
    openFailed: "打不开链接，请手动访问：{{url}}",
    qr: "{{name}}二维码",
    primary: "推荐",
    noChannels: "站点还没有填写联系方式。可以提交工单，或先看看帮助文档。",
    docs: "帮助文档",
    ticket: "提交工单",
    close: "关闭",
    types: {
      wechat: "微信",
      qq: "QQ",
      qq_group: "QQ 群",
      telegram: "Telegram",
      email: "邮箱",
      link: "链接",
    },
  },
};

const zhTW: Messages = {
  contact: {
    title: "聯絡客服",
    subtitle: "遇到問題可以透過下面的方式找到我們",
    hours: "服務時間：{{hours}}",
    link: "聯絡客服",
    problem: "你遇到的問題",
    problemCopied: "已複製問題描述，可以直接傳給客服",
    copy: "複製",
    copyFailed: "複製失敗，請手動選取複製",
    copyValue: "複製{{name}}",
    valueCopied: "已複製{{name}}",
    open: "開啟",
    openLink: "開啟{{name}}",
    openFailed: "無法開啟連結，請手動前往：{{url}}",
    qr: "{{name}}QR 碼",
    primary: "推薦",
    noChannels: "網站還沒有填寫聯絡方式。可以提交工單，或先看看說明文件。",
    docs: "說明文件",
    ticket: "提交工單",
    close: "關閉",
    types: {
      wechat: "微信",
      qq: "QQ",
      qq_group: "QQ 群",
      telegram: "Telegram",
      email: "電子郵件",
      link: "連結",
    },
  },
};

const en: Messages = {
  contact: {
    title: "Contact support",
    subtitle: "Reach us through any of the channels below",
    hours: "Support hours: {{hours}}",
    link: "Contact support",
    problem: "Your problem",
    problemCopied: "Problem description copied; you can send it to support",
    copy: "Copy",
    copyFailed: "Copy failed; please select and copy it manually",
    copyValue: "Copy {{name}}",
    valueCopied: "{{name}} copied",
    open: "Open",
    openLink: "Open {{name}}",
    openFailed: "Couldn't open the link; visit it manually: {{url}}",
    qr: "{{name}} QR code",
    primary: "Recommended",
    noChannels:
      "The site hasn't listed any contact details yet. You can submit a ticket or check the help docs.",
    docs: "Help docs",
    ticket: "Submit a ticket",
    close: "Close",
    types: {
      wechat: "WeChat",
      qq: "QQ",
      qq_group: "QQ group",
      telegram: "Telegram",
      email: "Email",
      link: "Link",
    },
  },
};

export const CONTACT_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
