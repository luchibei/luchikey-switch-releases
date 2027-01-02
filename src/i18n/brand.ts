/**
 * LuchiKey 版对语言包的处理。
 *
 * 上游的八个语言包里有上千处写着应用名和数据目录。这里在加载时统一改写，语言包文件本身
 * 保持和上游一致，合并上游新版本时不会在这些行上冲突。源码里写死的字符串由
 * `luchikey/rebrand.mjs` 处理（那边一律换成品牌名；这里的行文按语言另有称呼，见
 * `APP_NAME_IN_TEXT`）。
 *
 * 本版本新增的文案（一键配置、切换条等）也放在这里，叠加在改写后的语言包上。只写了简体、
 * 繁体和英文；其余语言缺这些键时按 i18next 的 fallback 显示英文。
 */

import { CLIENT_MESSAGES } from "./luchikeyClient";
import { USAGE_MESSAGES } from "./luchikeyUsage";
import { NOTICES_MESSAGES } from "./luchikeyNotices";
import { TICKETS_MESSAGES } from "./luchikeyTickets";
import { KEY_RISK_MESSAGES } from "./luchikeyKeyRisk";
import { AFFILIATE_MESSAGES } from "./luchikeyAffiliate";
import { ACCOUNT_SHARED_MESSAGES } from "./luchikeyAccountShared";
import { ACCOUNT_MESSAGES } from "./luchikeyAccount";
import { TWO_FACTOR_MESSAGES } from "./luchikeyTwoFactor";
import { NOTIFY_MESSAGES } from "./luchikeyNotify";
import { AUTH_MESSAGES } from "./luchikeyAuth";
import { SECURITY_RECORDS_MESSAGES } from "./luchikeySecurityRecords";
import { PRICING_MESSAGES } from "./luchikeyPricing";
import { STATUS_MESSAGES } from "./luchikeyStatus";
import { STUDIO_MESSAGES } from "./luchikeyStudio";
import { SUBSCRIPTIONS_MESSAGES } from "./luchikeySubscriptions";
import { MCP_MESSAGES } from "./luchikeyMcp";
import { HUB_MESSAGES } from "./luchikeyHub";
import { LOTTERY_MESSAGES } from "./luchikeyLottery";
import { CONTACT_MESSAGES } from "./luchikeyContact";
import { COUPONS_MESSAGES } from "./luchikeyCoupons";
import { KEY_TOOLS_MESSAGES } from "./luchikeyKeyTools";
import { BALANCE_ALERT_MESSAGES } from "./luchikeyBalanceAlert";
import { STATUS_V2_MESSAGES } from "./luchikeyStatusV2";
import { WALLET_BREAKDOWN_MESSAGES } from "./luchikeyWalletBreakdown";
import { PELICAN_MESSAGES } from "./luchikeyPelican";
import { DASHBOARD_MESSAGES } from "./luchikeyDashboard";
import { SHELL_MESSAGES } from "./luchikeyShell";
import { CHECKIN_BOARD_MESSAGES } from "./luchikeyCheckin";
import { INVOICES_MESSAGES } from "./luchikeyInvoices";
import { PARITY_MESSAGES } from "./luchikeyParity";
import {
  BRAND_NAME,
  applyBrandOverlay,
  brandResources,
  brandText,
  type Messages,
} from "./brandCore";

export { BRAND_NAME, brandResources, brandText };

const zh: Messages = {
  // 要露品牌名的地方（行文里的应用名在中文里是「本应用」，见 APP_NAME_IN_TEXT）
  app: { title: BRAND_NAME },
  mode: {
    roleBindingsEmptyMembers:
      "{{providers}} 暂未发布任何模型，无法作为档位候选。请编辑该供应商卡片，拉取或配置模型列表后重试。",
    roleBindingsConfigureModels: "前往配置模型",
  },
  common: {
    expand: "展开",
    show: "显示",
    hide: "隐藏",
    copied: "已复制",
  },
  provider: {
    loadFailed: "读取供应商列表失败",
  },
  quota: {
    viewErrorDetail: "查看错误详情",
  },
  deeplink: {
    mcp: {
      headers: "请求头",
      invalidConfig: "MCP 配置解码失败或格式无效，无法预览。",
    },
    prompt: {
      invalidContent: "提示词内容解码失败，无法预览。",
    },
    skill: {
      status: "导入后状态",
      statusInstall: "启用并立即安装",
      statusEnabled: "启用",
      statusDisabled: "仅保存（未启用）",
      installHintDetail:
        "导入后将从该 GitHub 仓库下载目标目录并立即安装到 {{app}}。",
    },
    codexAuthLabel: "Auth 配置：",
    codexTomlLabel: "TOML 配置：",
    targetDesktop: "Claude Desktop",
    targetTerminal: "Claude Code",
    targetBoth: "同时导入两者",
    targetDesktopTag: "桌面端",
    targetTerminalTag: "终端",
    targetDesktopHint:
      "默认导入到 Claude 桌面端（3P 配置）。如需终端 CLI 请选择 Claude Code。",
    targetTerminalHint: "导入到 Claude Code 终端 CLI。",
    targetBothHint:
      "同时写入 Claude Desktop 与 Claude Code，各自保留独立配置。",
    targetDesktopNeedsModelHint:
      "此链接为非 Anthropic 格式且未指定模型，Claude Desktop 需要模型名才能导入。",
    targetBothSuccessDescription: "已将 {{name}} 导入到 {{apps}}",
    targetPartialError: "部分导入完成，但 {{app}} 失败：{{error}}",
    importSavedNeedsRouting: "已保存，需要开启本地路由模式",
    importSavedNeedsRoutingDescription:
      "{{description}}。Claude Desktop 当前为直连模式，此配置需要开启本地路由模式后才能激活。",
  },
  sessionManager: {
    loadFailed: "加载会话列表失败",
    launchAndCopyFailed:
      "无法打开 {{terminal}}：{{error}}。自动复制恢复命令也失败了，请手动复制：{{command}}",
  },
  backgroundTask: {
    updateCheckFailed: {
      description:
        "本应用启动时会访问 static.luchikey.com/luchikey-switch 查询有没有新版本，这次没有成功：{{detail}}。不影响其他功能；如果是网络或防火墙拦截了，可以忽略。",
    },
    modelsDevSyncDisabled:
      "已关闭模型定价自动同步，可以在「用量 → 本机统计」里重新开启。",
  },
  trayPanel: {
    tabsLabel: "托盘面板视图",
  },
  // 请求头的示例值：只能是 ASCII
  opencode: { headerValuePlaceholder: BRAND_NAME },
  dbUpgrade: {
    manualTitle: "需要下载新版客户端",
    manualDescription:
      "当前安装方式（如便携版或包管理器安装）不支持应用内自动更新。请前往官网下载安装最新版 LuchiKey，安装后即可继续使用你的本地数据。",
    openDownloadPage: "前往下载最新版",
    openOrgMirror: "备用线路 (.org)",
  },
  settings: {
    themeLight: "浅色",
    themeDark: "深色",
    selectDirFailed: "选择目录失败",
    directoryPath: "目录路径",
    globalProxy: {
      label: "全局代理",
      hint: "代理所有请求（API、Skills 下载等）。开启本地路由时，应用的请求也会经过此代理服务器。留空将继承系统代理（无系统代理时直连），手动填写则优先覆盖系统代理。",
      showPassword: "显示密码",
      hidePassword: "隐藏密码",
    },
    webdavSync: {
      showPassword: "显示密码",
      hidePassword: "隐藏密码",
    },
    s3Sync: {
      showSecret: "显示 Secret Access Key",
      hideSecret: "隐藏 Secret Access Key",
    },
    importExportHint:
      "导入/导出数据库 SQL 备份（仅支持导入由 LuchiKey 导出的备份）。备份包含明文 API Key 与代理配置（不含 LuchiKey 账号登录态），导入会覆盖本机配置与工具已绑定的 Key。",
    importRefreshWarning:
      "配置已导入，但界面没有刷新。请重新打开应用查看最新配置，无需再次导入。",
    portableUpdateHint:
      "便携版：点击上方按钮将打开下载页，下载新版便携压缩包后解压并覆盖目录内的 luchikey-switch.exe 及同目录运行库（MinGW 构建如附带 WebView2Loader.dll 也请一并覆盖，注意保留 portable.ini）即可。配置与数据保存在用户目录下的 .luchikey-switch，不会因覆盖而丢失。",
    portableUpdateHintLinux:
      "便携版：点击上方按钮将打开下载页，下载新版 Linux 压缩包后解压并覆盖目录内的 luchikey-switch 及运行库（注意保留 portable.ini）即可。配置与数据保存在用户目录下的 .luchikey-switch，不会因覆盖而丢失。",
    manualUpdateHintLinux:
      "当前 Linux 安装包不支持应用内自动更新，请点击上方按钮前往下载页获取最新 .deb 或 .tar.gz 安装包手动升级。",
    goToDownloadVersion: "前往下载 v{{version}}",
    openDownloadPage: "前往下载页",
    checkUpdateTimeout:
      "检查更新超时（{{seconds}} 秒），请检查网络或代理设置，或直接前往下载页获取新版本。",
    backupStorage: {
      items: {
        codexRelayHistoryMigration: {
          name: "Codex 中转站会话迁移备份",
          hint: "把中转站旧分组（OpenAI、sub2api、luchikey）的会话并入共享组前留的副本。应用不会再读取。",
        },
      },
    },
    advanced: {
      logConfig: {
        exportBundle: "导出诊断包",
        exportBundleSuccess: "诊断包已保存到：{{path}}",
        exportBundleFailed: "导出诊断包失败：{{error}}",
      },
    },
    general: {
      sidebarAndHeader: "接入工具与显示",
      visibleApps: "在「接入工具」显示哪些应用",
      goToApps: "前往「更多工具」",
      checkToolUpdatesHelp:
        "打开后，每次启动本应用会查一次已安装的命令行应用有没有新版本，查到了就在「接入工具 → 更多工具」上显示一个圆点。不会自动升级。",
    },
  },
  appsPage: {
    showInSidebar: "在「接入工具」显示 {{name}}",
    helpBody: "在这里安装、升级命令行应用，并选择在「接入工具」显示哪些。",
    visibleHelp:
      "关掉后，这个应用不再出现在「接入工具」常驻入口、托盘菜单、MCP / Skills 的应用列，以及提示词和会话的应用下拉里（仍可在「更多工具」管理）。只是不显示：它的供应商、MCP 等配置都还在，它自己的配置文件也不会被改动。",
  },
  authCenter: {
    pending: {
      openFailed: "无法打开浏览器，请手动复制登录链接。",
    },
    group: {
      copilotHelp:
        "用于 GitHub Copilot CLI（Copilot）的官方登录绑定；可在这里管理并切换本地授权账号。",
      chatgptHelp:
        "用于 Codex 的 ChatGPT 官方登录绑定；没指定账号的官方连接会使用「默认」账号。",
      xaiHelp:
        "用于 Grok Build 的 xAI 官方登录绑定；没指定账号的官方连接会使用「默认」账号。",
    },
  },
  autoUpdate: {
    unsupported: "便携版和 Linux 的 deb / .tar.gz / rpm 安装包不支持自动更新",
    downloadFailed: "下载更新失败",
  },
  firstRunNotice: {
    title: "欢迎使用 LuchiKey",
    dismissForSession: "本次先关闭",
    bodyDefault:
      "本应用帮你在 LuchiKey 中转站和官方账号之间一键切换 Claude Desktop / Claude Code / Codex / Gemini CLI。登录后在「API Key」页选一把 Key，点「用于…」就能用（不登录也可以在工具页面顶部点「配置中转站」，粘贴 API Key）；想回官方账号时，在首页把开关拨到「官方」。如果你之前已经配置过这些工具，现有设置会自动保存为名为 “default” 的供应商，不会丢失。",
    bodyOfficial:
      "切换只改连接地址和密钥，本地的会话记录不动，切过去可以接着聊。Codex 的新旧会话默认合并成同一组（新版 Codex 只允许继续当前供应商那一组的会话），合并前会自动备份；不需要的话可以在「设置」里关闭「统一 Codex 会话历史」并按备份还原。例外：在中转站上聊过的 Codex 会话，切到官方继续时可能因为官方解不开其中的加密推理内容而报错，这类会话请在中转站继续，或在官方新开会话。",
  },
  qoder: {
    apiKeyHint: "本地免认证服务可留空，也支持 ${ENV_NAME} 环境变量引用。",
    authType: "认证方式",
    invalidProviderId:
      "以字母或数字开头，只能包含字母、数字、点、下划线和连字符，不能使用保留名称。",
    providerDefaultModel: "供应商默认模型",
  },
  providerForm: {
    partnerPromotion: {
      luchikey:
        "LuchiKey 中转站：在控制台创建 API Key，粘贴到这里即可使用。也可以在工具页面顶部的「配置中转站」里一次配好多个工具。",
    },
  },
  luchikey: {
    // LuchiKey 客户端界面（侧栏、登录、首页、API Key、钱包）
    ...CLIENT_MESSAGES.zh,
    ...USAGE_MESSAGES.zh,
    ...NOTICES_MESSAGES.zh,
    ...TICKETS_MESSAGES.zh,
    ...KEY_RISK_MESSAGES.zh,
    ...AFFILIATE_MESSAGES.zh,
    ...ACCOUNT_SHARED_MESSAGES.zh,
    ...ACCOUNT_MESSAGES.zh,
    ...TWO_FACTOR_MESSAGES.zh,
    ...NOTIFY_MESSAGES.zh,
    ...AUTH_MESSAGES.zh,
    ...SECURITY_RECORDS_MESSAGES.zh,
    ...PRICING_MESSAGES.zh,
    ...STATUS_MESSAGES.zh,
    ...STUDIO_MESSAGES.zh,
    ...SUBSCRIPTIONS_MESSAGES.zh,
    ...MCP_MESSAGES.zh,
    ...HUB_MESSAGES.zh,
    ...LOTTERY_MESSAGES.zh,
    ...CONTACT_MESSAGES.zh,
    ...COUPONS_MESSAGES.zh,
    ...KEY_TOOLS_MESSAGES.zh,
    ...BALANCE_ALERT_MESSAGES.zh,
    ...STATUS_V2_MESSAGES.zh,
    ...WALLET_BREAKDOWN_MESSAGES.zh,
    ...PELICAN_MESSAGES.zh,
    ...DASHBOARD_MESSAGES.zh,
    ...SHELL_MESSAGES.zh,
    ...CHECKIN_BOARD_MESSAGES.zh,
    ...INVOICES_MESSAGES.zh,
    ...PARITY_MESSAGES.zh,
    nav: {
      ...(CLIENT_MESSAGES.zh.nav as Messages),
      ...(PRICING_MESSAGES.zh.nav as Messages),
    },
    whatsNew: {
      title: "LuchiKey v{{version}} 更新亮点",
      subtitle: "已为你完成升级，以下是本次主要改进：",
      confirm: "知道了",
    },
    bar: {
      title: "LuchiKey 中转站",
      statusRelay: "当前：中转站",
      statusOfficial: "当前：官方账号",
      statusOther: "当前：{{name}}",
      statusNone: "当前：未选择",
      switchToRelay: "切到中转站",
      switchToOfficial: "切到官方账号",
      setup: "配置中转站",
      changeKey: "更换 Key",
      console: "控制台",
      more: "更多",
      allToRelay: "全部工具切到中转站",
      allToOfficial: "全部工具切到官方账号",
      sessionsHint: "切换不动本地会话，切过去可以接着聊",
      codexImageOn: "直接生图：已开",
      codexImageOff: "直接生图：未开",
      codexImageTutorial: "Codex 生图插件教程",
    },
    setup: {
      title: "配置 LuchiKey 中转站",
      description:
        "粘贴控制台里的 API Key，选好要用的工具，保存后就能用。Key 只保存在这台电脑上。",
      apiKeyLabel: "API Key",
      apiKeyPlaceholder: "sk-…",
      showKey: "显示 Key",
      hideKey: "隐藏 Key",
      getKey: "去控制台获取 Key",
      appsLabel: "用于这些工具",
      activate: "保存后立即切到中转站",
      codexImage: "允许 Codex 直接生图",
      codexImageTextOnlyWarn:
        "当前 Key 所在分组仅支持文本，开启后 Codex 会露出可能被拒绝的生图工具。",
      detecting: "正在识别这把 Key 能用于哪些工具…",
      detected: "这把 Key 可用于：{{apps}}",
      detectedNone: "没识别出这把 Key 支持哪个工具，请手动勾选。",
      detectFailed: "没能自动识别（{{error}}），可以手动勾选后保存。",
      invalidKey: "API Key 无效，请到控制台核对后重新粘贴。",
      notForApp: "这把 Key 的分组里没有 {{app}} 可用的模型",
      save: "保存并切换",
      saveOnly: "保存",
      saving: "正在保存…",
      cancel: "取消",
      needKey: "请先粘贴 API Key",
      needApp: "请至少勾选一个工具",
      saved: "已保存：{{apps}}",
      savedPartialSwitchFailed: "配置已保存，但切换失败：{{error}}",
      desktopNeedsRouting:
        "Claude Desktop 当前卡片包含非 Claude 模型路由映射。请先在 Claude Desktop 开启「本地路由模式」，再应用此 Key。",
      switched: "已切到 LuchiKey 中转站：{{apps}}",
      failed: "{{app}} 配置失败：{{error}}",
    },
    switch: {
      toRelay: "已切到 LuchiKey 中转站：{{apps}}",
      toOfficial: "已切到官方账号：{{apps}}",
      alreadyRelay: "{{apps}} 已经在用中转站",
      alreadyOfficial: "{{apps}} 已经在用官方账号",
      noRelay: "还没有配置中转站，先粘贴 API Key",
      partialNoRelay: "{{apps}} 还没配置中转站，已跳过",
      failed: "{{app}} 切换失败：{{error}}",
      restartHint:
        "Claude Desktop、Codex、Gemini CLI 重启后生效；Claude Code 已打开的会话会自动跟随。",
      restartAppPrompt: "{{name}} 重启后生效",
      codexOfficialHint:
        "提示：在中转站上聊过的 Codex 会话，切到官方后继续时如果报 “encrypted content could not be verified”，是官方解不开中转站那边的加密推理内容。这类会话请切回中转站继续，或在官方新开会话。官方会话切到中转站继续不受影响。",
    },
    about: {
      openSource:
        "基于开源项目 {{upstream}}（MIT License，© Jason Young）构建，感谢原作者与社区。",
      viewUpstream: "查看开源项目",
      getNewVersion: "获取新版本",
      fallbackCnBadge: "已切至 .cn 备用域",
      docs: "接口文档",
      noSelfUpdate: "本版本不自动更新，新版本请从官网获取。",
    },
    account: {
      nav: "LuchiKey 账号",
      title: "LuchiKey 账号",
      windowTitle: "LuchiKey 控制台",
      openConsole: "打开控制台",
      intro:
        "在应用里登录你的 LuchiKey 中转站账号，用法和网页版一样：充值、兑换、新建 API Key、查看用量和订单……",
      introPrivacy:
        "控制台在本应用自己的窗口里打开。登录状态只保存在这台电脑上，和本应用的其他数据分开存放。",
      shortcutsTitle: "常用入口",
      pages: {
        keys: "API 密钥",
        purchase: "充值",
        orders: "我的订单",
        redeem: "兑换",
        usage: "使用记录",
        checkin: "每日签到",
        membershipRecharge: "会员代充",
        affiliate: "邀请返利",
        supportTickets: "网站工单",
        price: "模型价格",
        profile: "个人资料",
        tutorial: "使用教程",
      },
      importTitle: "一键用于 Claude Desktop、Claude Code、Codex、Gemini CLI",
      importStepConsole:
        "在控制台「API 密钥」页点「导入到 LuchiKey」，本应用会直接收到这把 Key，在主窗口确认后就能用。",
      importStepPaste:
        "也可以在工具页面顶部点「配置中转站」，粘贴 API Key，一次配好几个工具。",
      signOutTitle: "退出控制台登录",
      signOutHint:
        "清除这台电脑上控制台的登录状态和缓存，换账号或在公用电脑上用完后使用。已经配置到工具里的 API Key 不受影响。",
      signOut: "退出登录",
      signOutMessage:
        "将清除这台电脑上控制台的登录状态和缓存，下次打开控制台需要重新登录。已经配置到 Claude Desktop、Claude Code、Codex、Gemini CLI 的 API Key 不受影响。",
      signOutConfirm: "退出登录",
      signOutCancel: "取消",
      signedOut: "已退出控制台登录",
      signOutFailed: "退出登录失败：{{error}}",
      openedInBrowser: "没能在应用里打开控制台，已改用浏览器打开。",
      openFailed: "打不开控制台，请稍后重试，或在浏览器里访问 luchikeyai.com。",
    },
    localRoutingNotice: {
      title: "开启 Codex 本地路由加速上传？",
      body: "长对话时，Codex 默认不会压缩发往中转站的大请求。开启本地路由后，本应用会在本机自动压缩符合条件的大请求再上传，可减少约 70%–90% 的上传体积，明显缩短长上下文等待时间。\n\n供应商、模型和账号都不变；退出本应用时会自动写回直连，下次启动再接上。之后随时可以在 Codex 页面的「直连 / 路由」页签里切换。",
      later: "暂不开启",
      enable: "开启本地路由",
      enabled: "已为 Codex 开启本地路由",
      autoEnabled: "已为 Codex 自动开启本地路由（大请求压缩上传）",
      restartHint: "重启 Codex 后生效；退出本应用时会自动写回直连。",
      failed: "开启本地路由失败：{{detail}}",
      autostartTitle: "建议同时开启开机自启",
      autostartDescription:
        "已启用本地路由。开启开机自启后，电脑重启或意外关闭时可自动恢复本地代理，避免 CLI 断连。",
      autostartEnable: "开启开机自启",
      autostartEnabled: "已开启开机自启",
      autostartFailed: "开启开机自启失败：{{detail}}",
      autostartPersistFailed:
        "系统开机自启已开启，但应用偏好保存失败，请稍后在设置中确认。",
      autostartDismiss: "不再提示",
    },
  },
};

const zhTW: Messages = {
  app: { title: BRAND_NAME },
  mode: {
    roleBindingsEmptyMembers:
      "{{providers}} 暫未發布任何模型，無法作為檔位候選。請編輯該供應商卡片，拉取或設定模型清單後重試。",
    roleBindingsConfigureModels: "前往設定模型",
  },
  common: {
    expand: "展開",
    show: "顯示",
    hide: "隱藏",
    copied: "已複製",
  },
  provider: {
    loadFailed: "讀取供應商列表失敗",
  },
  quota: {
    viewErrorDetail: "查看錯誤詳情",
  },
  deeplink: {
    mcp: {
      headers: "請求標頭",
      invalidConfig: "MCP 設定解碼失敗或格式無效，無法預覽。",
    },
    prompt: {
      invalidContent: "提示詞內容解碼失敗，無法預覽。",
    },
    skill: {
      status: "匯入後狀態",
      statusInstall: "啟用並立即安裝",
      statusEnabled: "啟用",
      statusDisabled: "僅儲存（未啟用）",
      installHintDetail:
        "匯入後將從該 GitHub 倉庫下載目標目錄並立即安裝到 {{app}}。",
    },
    codexAuthLabel: "Auth 設定：",
    codexTomlLabel: "TOML 設定：",
    targetDesktop: "Claude Desktop",
    targetTerminal: "Claude Code",
    targetBoth: "同時匯入兩者",
    targetDesktopTag: "桌面版",
    targetTerminalTag: "終端機",
    targetDesktopHint:
      "預設匯入到 Claude 桌面版（3P 設定）。如需終端機 CLI 請選擇 Claude Code。",
    targetTerminalHint: "匯入到 Claude Code 終端機 CLI。",
    targetBothHint:
      "同時寫入 Claude Desktop 與 Claude Code，各自保留獨立設定。",
    targetDesktopNeedsModelHint:
      "此連結為非 Anthropic 格式且未指定模型，Claude Desktop 需要模型名稱才能匯入。",
    targetBothSuccessDescription: "已將 {{name}} 匯入到 {{apps}}",
    targetPartialError: "部分匯入完成，但 {{app}} 失敗：{{error}}",
    importSavedNeedsRouting: "已儲存，需要開啟本機路由模式",
    importSavedNeedsRoutingDescription:
      "{{description}}。Claude Desktop 目前為直連模式，此設定需要開啟本機路由模式後才能啟用。",
  },
  sessionManager: {
    loadFailed: "載入對話列表失敗",
    launchAndCopyFailed:
      "無法開啟 {{terminal}}：{{error}}。自動複製繼續指令也失敗了，請手動複製：{{command}}",
  },
  backgroundTask: {
    updateCheckFailed: {
      description:
        "本應用程式啟動時會存取 static.luchikey.com/luchikey-switch 查詢有沒有新版本，這次沒有成功：{{detail}}。不影響其他功能；如果是網路或防火牆攔截了，可以忽略。",
    },
    modelsDevSyncDisabled:
      "已關閉模型定價自動同步，可以在「用量 → 本機統計」裡重新開啟。",
  },
  trayPanel: {
    tabsLabel: "匣面板檢視",
  },
  opencode: { headerValuePlaceholder: BRAND_NAME },
  dbUpgrade: {
    manualTitle: "需要下載新版用戶端",
    manualDescription:
      "目前安裝方式（例如可攜版或套件管理器安裝）不支援應用程式內自動更新。請前往官網下載安裝最新版 LuchiKey，安裝後即可繼續使用你的本機資料。",
    openDownloadPage: "前往下載最新版",
    openOrgMirror: "備用線路 (.org)",
  },
  settings: {
    themeLight: "淺色",
    themeDark: "深色",
    selectDirFailed: "選擇目錄失敗",
    directoryPath: "目錄路徑",
    globalProxy: {
      label: "全域代理伺服器",
      hint: "代理所有請求（API、Skills 下載等）。開啟本地路由時，應用程式的請求也會經過此代理伺服器。留空將繼承系統代理（無系統代理時直連），手動填寫則優先覆蓋系統代理。",
      showPassword: "顯示密碼",
      hidePassword: "隱藏密碼",
    },
    webdavSync: {
      showPassword: "顯示密碼",
      hidePassword: "隱藏密碼",
    },
    s3Sync: {
      showSecret: "顯示 Secret Access Key",
      hideSecret: "隱藏 Secret Access Key",
    },
    importExportHint:
      "匯入/匯出資料庫 SQL 備份（僅支援匯入由 LuchiKey 匯出的備份）。備份包含明文 API Key 與代理設定（不含 LuchiKey 帳號登入態），匯入會覆寫本機設定與工具已綁定的 Key。",
    importRefreshWarning:
      "設定已匯入，但畫面未更新。請重新開啟應用程式查看最新設定，無須再次匯入。",
    portableUpdateHint:
      "可攜版：點擊上方按鈕將開啟下載頁，下載新版可攜壓縮包後解壓並覆寫目錄內的 luchikey-switch.exe 及同目錄執行庫（MinGW 建置如附帶 WebView2Loader.dll 也請一併覆寫，注意保留 portable.ini）即可。設定與資料儲存在使用者目錄下的 .luchikey-switch，不會因覆寫而遺失。",
    portableUpdateHintLinux:
      "可攜版：點擊上方按鈕將開啟下載頁，下載新版 Linux 壓縮包後解壓並覆寫目錄內的 luchikey-switch 及執行庫（注意保留 portable.ini）即可。設定與資料儲存在使用者目錄下的 .luchikey-switch，不會因覆寫而遺失。",
    manualUpdateHintLinux:
      "目前 Linux 安裝套件不支援應用內自動更新，請點擊上方按鈕前往下載頁取得最新 .deb 或 .tar.gz 安裝套件手動升級。",
    goToDownloadVersion: "前往下載 v{{version}}",
    openDownloadPage: "前往下載頁",
    checkUpdateTimeout:
      "檢查更新逾時（{{seconds}} 秒），請檢查網路或代理設定，或直接前往下載頁取得新版本。",
    backupStorage: {
      items: {
        codexRelayHistoryMigration: {
          name: "Codex 中轉站對話遷移備份",
          hint: "把中轉站舊分組（OpenAI、sub2api、luchikey）的對話併入共享組前留的副本。應用程式不會再讀取。",
        },
      },
    },
    advanced: {
      logConfig: {
        exportBundle: "匯出診斷包",
        exportBundleSuccess: "診斷包已儲存至：{{path}}",
        exportBundleFailed: "匯出診斷包失敗：{{error}}",
      },
    },
    general: {
      sidebarAndHeader: "接入工具與顯示",
      visibleApps: "在「接入工具」顯示哪些應用",
      goToApps: "前往「更多工具」",
      checkToolUpdatesHelp:
        "開啟後，每次啟動本應用程式會查一次已安裝的命令列應用有沒有新版本，查到了就在「接入工具 → 更多工具」上顯示一個圓點。不會自動升級。",
    },
  },
  appsPage: {
    showInSidebar: "在「接入工具」顯示 {{name}}",
    helpBody: "在這裡安裝、升級命令列應用，並選擇在「接入工具」顯示哪些。",
    visibleHelp:
      "關掉後，這個應用不再出現在「接入工具」常駐入口、系統匣選單、MCP / Skills 的應用欄，以及提示詞與工作階段的應用下拉選單裡（仍可在「更多工具」管理）。只是不顯示：它的供應商、MCP 等設定都還在，它自己的設定檔也不會被改動。",
  },
  authCenter: {
    pending: {
      openFailed: "無法開啟瀏覽器，請手動複製登入連結。",
    },
    group: {
      copilotHelp:
        "用於 GitHub Copilot CLI（Copilot）的官方登入綁定；可在這裡管理並切換本機授權帳號。",
      chatgptHelp:
        "用於 Codex 的 ChatGPT 官方登入綁定；沒指定帳號的官方連線會使用「預設」帳號。",
      xaiHelp:
        "用於 Grok Build 的 xAI 官方登入綁定；沒指定帳號的官方連線會使用「預設」帳號。",
    },
  },
  autoUpdate: {
    unsupported: "可攜版和 Linux 的 deb / .tar.gz / rpm 安裝套件不支援自動更新",
    downloadFailed: "下載更新失敗",
  },
  firstRunNotice: {
    title: "歡迎使用 LuchiKey",
    dismissForSession: "本次先關閉",
    bodyDefault:
      "本應用程式幫你在 LuchiKey 中轉站和官方帳號之間一鍵切換 Claude Desktop / Claude Code / Codex / Gemini CLI。登入後在「API Key」頁選一把 Key，點「用於…」就能用（不登入也可以在工具頁面頂部點「設定中轉站」，貼上 API Key）；想回官方帳號時，在首頁把開關撥到「官方」。如果你之前已經設定過這些工具，現有設定會自動儲存為名為 “default” 的供應商，不會遺失。",
    bodyOfficial:
      "切換只改連線位址和金鑰，本機的對話記錄不動，切過去可以接著聊。Codex 的新舊對話預設合併成同一組（新版 Codex 只允許繼續目前供應商那一組的對話），合併前會自動備份；不需要的話可以在「設定」裡關閉「統一 Codex 會話歷史」並按備份還原。例外：在中轉站上聊過的 Codex 對話，切到官方繼續時可能因為官方解不開其中的加密推理內容而報錯，這類對話請在中轉站繼續，或在官方新開對話。",
  },
  qoder: {
    apiKeyHint: "本機免驗證服務可留空，也支援 ${ENV_NAME} 環境變數參照。",
    authType: "驗證方式",
    invalidProviderId:
      "以字母或數字開頭，只能包含字母、數字、點、底線和連字號，不能使用保留名稱。",
    providerDefaultModel: "供應商預設模型",
  },
  providerForm: {
    partnerPromotion: {
      luchikey:
        "LuchiKey 中轉站：在控制台建立 API Key，貼到這裡即可使用。也可以在工具頁面頂部的「設定中轉站」裡一次設好多個工具。",
    },
  },
  luchikey: {
    // LuchiKey 客户端界面（侧栏、登录、首页、API Key、钱包）
    ...CLIENT_MESSAGES["zh-TW"],
    ...USAGE_MESSAGES["zh-TW"],
    ...NOTICES_MESSAGES["zh-TW"],
    ...TICKETS_MESSAGES["zh-TW"],
    ...KEY_RISK_MESSAGES["zh-TW"],
    ...AFFILIATE_MESSAGES["zh-TW"],
    ...ACCOUNT_SHARED_MESSAGES["zh-TW"],
    ...ACCOUNT_MESSAGES["zh-TW"],
    ...TWO_FACTOR_MESSAGES["zh-TW"],
    ...NOTIFY_MESSAGES["zh-TW"],
    ...AUTH_MESSAGES["zh-TW"],
    ...SECURITY_RECORDS_MESSAGES["zh-TW"],
    ...PRICING_MESSAGES["zh-TW"],
    ...STATUS_MESSAGES["zh-TW"],
    ...STUDIO_MESSAGES["zh-TW"],
    ...SUBSCRIPTIONS_MESSAGES["zh-TW"],
    ...MCP_MESSAGES["zh-TW"],
    ...HUB_MESSAGES["zh-TW"],
    ...LOTTERY_MESSAGES["zh-TW"],
    ...CONTACT_MESSAGES["zh-TW"],
    ...COUPONS_MESSAGES["zh-TW"],
    ...KEY_TOOLS_MESSAGES["zh-TW"],
    ...BALANCE_ALERT_MESSAGES["zh-TW"],
    ...STATUS_V2_MESSAGES["zh-TW"],
    ...WALLET_BREAKDOWN_MESSAGES["zh-TW"],
    ...PELICAN_MESSAGES["zh-TW"],
    ...DASHBOARD_MESSAGES["zh-TW"],
    ...SHELL_MESSAGES["zh-TW"],
    ...CHECKIN_BOARD_MESSAGES["zh-TW"],
    ...INVOICES_MESSAGES["zh-TW"],
    ...PARITY_MESSAGES["zh-TW"],
    nav: {
      ...(CLIENT_MESSAGES["zh-TW"].nav as Messages),
      ...(PRICING_MESSAGES["zh-TW"].nav as Messages),
    },
    whatsNew: {
      title: "LuchiKey v{{version}} 更新亮點",
      subtitle: "已為你完成升級，以下是本次主要改進：",
      confirm: "知道了",
    },
    bar: {
      title: "LuchiKey 中轉站",
      statusRelay: "目前：中轉站",
      statusOfficial: "目前：官方帳號",
      statusOther: "目前：{{name}}",
      statusNone: "目前：未選擇",
      switchToRelay: "切到中轉站",
      switchToOfficial: "切到官方帳號",
      setup: "設定中轉站",
      changeKey: "更換 Key",
      console: "控制台",
      more: "更多",
      allToRelay: "全部工具切到中轉站",
      allToOfficial: "全部工具切到官方帳號",
      sessionsHint: "切換不動本機對話，切過去可以接著聊",
      codexImageOn: "直接生圖：已開",
      codexImageOff: "直接生圖：未開",
      codexImageTutorial: "Codex 生圖外掛教學",
    },
    setup: {
      title: "設定 LuchiKey 中轉站",
      description:
        "貼上控制台裡的 API Key，選好要用的工具，儲存後就能用。Key 只儲存在這台電腦上。",
      apiKeyLabel: "API Key",
      apiKeyPlaceholder: "sk-…",
      showKey: "顯示 Key",
      hideKey: "隱藏 Key",
      getKey: "去控制台取得 Key",
      appsLabel: "用於這些工具",
      activate: "儲存後立即切到中轉站",
      codexImage: "允許 Codex 直接生圖",
      codexImageTextOnlyWarn:
        "目前 Key 所屬分組僅支援文字，開啟後 Codex 會露出可能被拒絕的生圖工具。",
      detecting: "正在識別這把 Key 能用於哪些工具…",
      detected: "這把 Key 可用於：{{apps}}",
      detectedNone: "沒識別出這把 Key 支援哪個工具，請手動勾選。",
      detectFailed: "沒能自動識別（{{error}}），可以手動勾選後儲存。",
      invalidKey: "API Key 無效，請到控制台核對後重新貼上。",
      notForApp: "這把 Key 的分組裡沒有 {{app}} 可用的模型",
      save: "儲存並切換",
      saveOnly: "儲存",
      saving: "正在儲存…",
      cancel: "取消",
      needKey: "請先貼上 API Key",
      needApp: "請至少勾選一個工具",
      saved: "已儲存：{{apps}}",
      savedPartialSwitchFailed: "設定已儲存，但切換失敗：{{error}}",
      desktopNeedsRouting:
        "Claude Desktop 目前卡片包含非 Claude 模型路由映射。請先在 Claude Desktop 開啟「本地路由模式」，再套用此 Key。",
      switched: "已切到 LuchiKey 中轉站：{{apps}}",
      failed: "{{app}} 設定失敗：{{error}}",
    },
    switch: {
      toRelay: "已切到 LuchiKey 中轉站：{{apps}}",
      toOfficial: "已切到官方帳號：{{apps}}",
      alreadyRelay: "{{apps}} 已經在用中轉站",
      alreadyOfficial: "{{apps}} 已經在用官方帳號",
      noRelay: "還沒有設定中轉站，先貼上 API Key",
      partialNoRelay: "{{apps}} 尚未設定中轉站，已略過",
      failed: "{{app}} 切換失敗：{{error}}",
      restartHint:
        "Claude Desktop、Codex、Gemini CLI 重新啟動後生效；Claude Code 已開啟的對話會自動跟隨。",
      restartAppPrompt: "{{name}} 重新啟動後生效",
      codexOfficialHint:
        "提示：在中轉站上聊過的 Codex 對話，切到官方後繼續時如果出現 “encrypted content could not be verified”，是官方解不開中轉站那邊的加密推理內容。這類對話請切回中轉站繼續，或在官方新開對話。官方對話切到中轉站繼續不受影響。",
    },
    about: {
      openSource:
        "基於開源專案 {{upstream}}（MIT License，© Jason Young）建構，感謝原作者與社群。",
      viewUpstream: "查看開源專案",
      getNewVersion: "取得新版本",
      fallbackCnBadge: "已切至 .cn 備用網域",
      docs: "介面文件",
      noSelfUpdate: "本版本不自動更新，新版本請從官網取得。",
    },
    account: {
      nav: "LuchiKey 帳號",
      title: "LuchiKey 帳號",
      windowTitle: "LuchiKey 控制台",
      openConsole: "開啟控制台",
      intro:
        "在應用程式裡登入你的 LuchiKey 中轉站帳號，用法和網頁版一樣：儲值、兌換、建立 API Key、查看用量和訂單……",
      introPrivacy:
        "控制台在本應用程式自己的視窗裡開啟。登入狀態只儲存在這台電腦上，和本應用程式的其他資料分開存放。",
      shortcutsTitle: "常用入口",
      pages: {
        keys: "API 金鑰",
        purchase: "儲值",
        orders: "我的訂單",
        redeem: "兌換",
        usage: "使用紀錄",
        checkin: "每日簽到",
        membershipRecharge: "會員代儲",
        affiliate: "邀請返利",
        supportTickets: "網站工單",
        price: "模型價格",
        profile: "個人資料",
        tutorial: "使用教學",
      },
      importTitle: "一鍵用於 Claude Desktop、Claude Code、Codex、Gemini CLI",
      importStepConsole:
        "在控制台「API 金鑰」頁點「導入到 LuchiKey」，本應用程式會直接收到這把 Key，在主視窗確認後就能用。",
      importStepPaste:
        "也可以在工具頁面頂部點「設定中轉站」，貼上 API Key，一次設好幾個工具。",
      signOutTitle: "登出控制台",
      signOutHint:
        "清除這台電腦上控制台的登入狀態和快取，換帳號或在公用電腦上用完後使用。已經設定到工具裡的 API Key 不受影響。",
      signOut: "登出",
      signOutMessage:
        "將清除這台電腦上控制台的登入狀態和快取，下次開啟控制台需要重新登入。已經設定到 Claude Desktop、Claude Code、Codex、Gemini CLI 的 API Key 不受影響。",
      signOutConfirm: "登出",
      signOutCancel: "取消",
      signedOut: "已登出控制台",
      signOutFailed: "登出失敗：{{error}}",
      openedInBrowser: "沒能在應用程式裡開啟控制台，已改用瀏覽器開啟。",
      openFailed:
        "無法開啟控制台，請稍後重試，或在瀏覽器裡造訪 luchikeyai.com。",
    },
    localRoutingNotice: {
      title: "開啟 Codex 本地路由加速上傳？",
      body: "長對話時，Codex 預設不會壓縮發往中轉站的大請求。開啟本地路由後，本應用程式會在本機自動壓縮符合條件的大請求再上傳，可減少約 70%–90% 的上傳體積，明顯縮短長上下文等待時間。\n\n供應商、模型和帳號都不變；退出本應用程式時會自動寫回直連，下次啟動再接上。之後隨時可以在 Codex 頁面的「直連 / 路由」頁籤裡切換。",
      later: "暫不開啟",
      enable: "開啟本地路由",
      enabled: "已為 Codex 開啟本地路由",
      autoEnabled: "已為 Codex 自動開啟本地路由（大請求壓縮上傳）",
      restartHint: "重新啟動 Codex 後生效；退出本應用程式時會自動寫回直連。",
      failed: "開啟本地路由失敗：{{detail}}",
      autostartTitle: "建議同時開啟開機自啟",
      autostartDescription:
        "已啟用本地路由。開啟開機自啟後，電腦重新啟動或意外關閉時可自動恢復本地代理，避免 CLI 斷線。",
      autostartEnable: "開啟開機自啟",
      autostartEnabled: "已開啟開機自啟",
      autostartFailed: "開啟開機自啟失敗：{{detail}}",
      autostartPersistFailed:
        "系統開機自啟已開啟，但應用程式偏好儲存失敗，請稍後在設定中確認。",
      autostartDismiss: "不再提示",
    },
  },
};

const enNewCommon: Messages = {
  expand: "Expand",
  show: "Show",
  hide: "Hide",
  copied: "Copied",
};

const enNewProvider: Messages = {
  loadFailed: "Failed to load providers",
};

const enNewQuota: Messages = {
  viewErrorDetail: "View error details",
};

const enNewDeeplink: Messages = {
  mcp: {
    headers: "Headers",
    invalidConfig: "MCP configuration could not be decoded or is invalid.",
  },
  prompt: {
    invalidContent: "Prompt content could not be decoded for preview.",
  },
  skill: {
    status: "Status after import",
    statusInstall: "Enable and install now",
    statusEnabled: "Enabled",
    statusDisabled: "Save only (disabled)",
    installHintDetail:
      "After import, the target directory will be downloaded from this GitHub repository and installed into {{app}}.",
  },
  codexAuthLabel: "Auth:",
  codexTomlLabel: "TOML Config:",
  targetDesktop: "Claude Desktop",
  targetTerminal: "Claude Code",
  targetBoth: "Import to both",
  targetDesktopTag: "Desktop",
  targetTerminalTag: "Terminal",
  targetDesktopHint:
    "Defaults to Claude Desktop (3P profile). Choose Claude Code for the terminal CLI.",
  targetTerminalHint: "Import into the Claude Code terminal CLI.",
  targetBothHint:
    "Writes separate configurations for both Claude Desktop and Claude Code.",
  targetDesktopNeedsModelHint:
    "This link uses a non-Anthropic format without a model; Claude Desktop requires a model name.",
  targetBothSuccessDescription: "Imported {{name}} into {{apps}}",
  targetPartialError: "Partially imported, but {{app}} failed: {{error}}",
  importSavedNeedsRouting: "Saved — local routing required",
  importSavedNeedsRoutingDescription:
    "{{description}}. Claude Desktop is in Direct mode; enable local routing mode to activate this configuration.",
};

const enNewSessionManager: Messages = {
  loadFailed: "Failed to load sessions",
  launchAndCopyFailed:
    "Couldn’t open {{terminal}}: {{error}}. Could not copy the resume command either; copy it manually: {{command}}",
};

const enNewTrayPanel: Messages = {
  tabsLabel: "Tray panel views",
};

const enNewSettings: Messages = {
  selectDirFailed: "Failed to select directory",
  directoryPath: "Directory path",
  importRefreshWarning:
    "Configuration imported. Reopen the app to refresh the display. No need to import again.",
  openDownloadPage: "Open download page",
  checkUpdateTimeout:
    "Update check timed out after {{seconds}}s. Check your network or proxy settings, or open the download page.",
  portableUpdateHintLinux:
    "Portable mode: the button above opens the download page for the new Linux archive. Extract and overwrite luchikey-switch and its runtime files (keep portable.ini). Your settings and data live in .luchikey-switch under your user folder and are not affected.",
  manualUpdateHintLinux:
    "This Linux package does not support in-app auto-updates. Click above to open the download page and install the latest .deb or .tar.gz package.",
  goToDownloadVersion: "Download v{{version}}",
  globalProxy: {
    label: "Global Proxy",
    showPassword: "Show password",
    hidePassword: "Hide password",
  },
  webdavSync: {
    showPassword: "Show password",
    hidePassword: "Hide password",
  },
  s3Sync: {
    showSecret: "Show Secret Access Key",
    hideSecret: "Hide Secret Access Key",
  },
  backupStorage: {
    items: {
      codexRelayHistoryMigration: {
        name: "Codex relay session migration backups",
        hint: "Copies kept before sessions of the old relay groups (OpenAI, sub2api, luchikey) were moved into the shared group. The app does not read them again.",
      },
    },
  },
  advanced: {
    logConfig: {
      exportBundle: "Export diagnostic bundle",
      exportBundleSuccess: "Diagnostic bundle saved to: {{path}}",
      exportBundleFailed: "Failed to export diagnostic bundle: {{error}}",
    },
  },
};

const enNewAutoUpdate: Messages = {
  downloadFailed: "Failed to download update",
};

const enNewFirstRunNotice: Messages = {
  dismissForSession: "Close for now",
};

const enNewMode: Messages = {
  roleBindingsEmptyMembers:
    "{{providers}} has no published models yet and cannot be used as a tier candidate. Edit the provider card to fetch or configure its model list, then try again.",
  roleBindingsConfigureModels: "Configure models",
};

const en: Messages = {
  app: { title: BRAND_NAME },
  mode: enNewMode,
  common: enNewCommon,
  provider: enNewProvider,
  quota: enNewQuota,
  deeplink: enNewDeeplink,
  sessionManager: enNewSessionManager,
  backgroundTask: {
    updateCheckFailed: {
      description:
        "At startup LuchiKey contacts static.luchikey.com/luchikey-switch to look for a new version, and this time it failed: {{detail}}. Nothing else is affected; if your network or firewall blocks it, you can ignore this.",
    },
    modelsDevSyncDisabled:
      "Model pricing auto sync is off. You can turn it back on under Usage → This computer.",
  },
  trayPanel: enNewTrayPanel,
  opencode: { headerValuePlaceholder: BRAND_NAME },
  dbUpgrade: {
    manualTitle: "Download a newer client version",
    manualDescription:
      "Your current installation type (such as portable mode or a package manager install) does not support in-app auto-updates. Download and install the latest LuchiKey from the website to continue using your local data.",
    openDownloadPage: "Download latest version",
    openOrgMirror: "Backup Mirror (.org)",
  },
  settings: {
    themeLight: "Light",
    themeDark: "Dark",
    importExportHint:
      "Import or export database SQL backups (only backups exported by LuchiKey are supported). Backups include plaintext API keys and proxy settings (excluding your LuchiKey account sign-in), and importing overwrites local settings and tool-bound keys.",
    portableUpdateHint:
      "Portable mode: the button above opens the download page for the new portable zip. Extract and overwrite luchikey-switch.exe along with any bundled runtime files (also overwrite WebView2Loader.dll if present in MinGW builds, and keep portable.ini). Your settings and data live in .luchikey-switch under your user folder and are not affected.",
    general: {
      sidebarAndHeader: "Tools dock and header",
      visibleApps: "Apps shown in Tools",
      goToApps: "Open More tools",
      checkToolUpdatesHelp: `When on, ${BRAND_NAME} checks your installed command-line apps for new versions each time it starts, and shows a dot on Tools → More tools if it finds one. Nothing is upgraded automatically.`,
    },
    ...enNewSettings,
    globalProxy: {
      ...(enNewSettings.globalProxy as Messages),
      hint: "Proxy all requests (API, Skills download, etc.). When local routing is enabled, app traffic is also routed through this proxy. Leave empty to inherit the system proxy (direct when none is set); a manual value overrides the system proxy.",
    },
  },
  appsPage: {
    showInSidebar: "Show {{name}} in Tools",
    helpBody:
      "Install and upgrade command-line apps here, and choose which ones appear in Tools.",
    visibleHelp:
      "When off, the app no longer appears in the pinned Tools list, tray menu, MCP / Skills app columns, or the app pickers on Prompts and Sessions (you can still open it from More tools). It is only hidden: its providers, MCP servers and other settings stay, and its own config files are left untouched.",
  },
  authCenter: {
    pending: {
      openFailed:
        "Could not open the browser. Please copy the sign-in link manually.",
    },
    group: {
      copilotHelp:
        "Used by Copilot CLI's official-login binding; manage and switch signed-in accounts here.",
      chatgptHelp:
        "Used by Codex's official-login binding. Official connections without a chosen account use the Default one.",
      xaiHelp:
        "Used by Grok Build's official-login binding. Official connections without a chosen account use the Default one.",
    },
  },
  autoUpdate: {
    unsupported:
      "Not available for the portable build or Linux deb / .tar.gz / rpm packages",
    ...enNewAutoUpdate,
  },
  firstRunNotice: {
    title: "Welcome to LuchiKey",
    ...enNewFirstRunNotice,
    bodyDefault:
      "This app switches Claude Desktop, Claude Code, Codex and Gemini CLI between the LuchiKey relay and your official accounts with one click. After signing in, pick a key on the API Keys page and choose “Use for…” (without signing in you can still click “Set up relay” at the top of a tool's page and paste an API key); to go back, flip the switch on Home to “Official”. If these tools were already configured, the existing setup is saved as a provider named “default”, so nothing is lost.",
    bodyOfficial:
      "Switching only changes the endpoint and the key. Your local sessions stay where they are, and you can keep chatting after a switch. Codex sessions are merged into one group by default (recent Codex versions only continue sessions of the provider group in use); a backup is made first, and you can turn off “Unify Codex session history” in Settings and restore it. One exception: a Codex session that was used on the relay may fail when continued on the official account, because the official backend cannot read its encrypted reasoning. Continue such a session on the relay, or start a new one on the official account.",
  },
  qoder: {
    apiKeyHint:
      "Leave empty for local services without authentication. Environment references such as ${ENV_NAME} are supported.",
    authType: "Authentication",
    invalidProviderId:
      "Start with a letter or digit and use only letters, digits, dots, underscores and dashes. Reserved names are not allowed.",
    providerDefaultModel: "Provider default model",
  },
  providerForm: {
    partnerPromotion: {
      luchikey:
        "LuchiKey relay: create an API key in the console and paste it here. “Set up relay” at the top of a tool's page configures several tools at once.",
    },
  },
  luchikey: {
    // LuchiKey 客户端界面（侧栏、登录、首页、API Key、钱包）
    ...CLIENT_MESSAGES.en,
    ...USAGE_MESSAGES.en,
    ...NOTICES_MESSAGES.en,
    ...TICKETS_MESSAGES.en,
    ...KEY_RISK_MESSAGES.en,
    ...AFFILIATE_MESSAGES.en,
    ...ACCOUNT_SHARED_MESSAGES.en,
    ...ACCOUNT_MESSAGES.en,
    ...TWO_FACTOR_MESSAGES.en,
    ...NOTIFY_MESSAGES.en,
    ...AUTH_MESSAGES.en,
    ...SECURITY_RECORDS_MESSAGES.en,
    ...PRICING_MESSAGES.en,
    ...STATUS_MESSAGES.en,
    ...STUDIO_MESSAGES.en,
    ...SUBSCRIPTIONS_MESSAGES.en,
    ...MCP_MESSAGES.en,
    ...HUB_MESSAGES.en,
    ...LOTTERY_MESSAGES.en,
    ...CONTACT_MESSAGES.en,
    ...COUPONS_MESSAGES.en,
    ...KEY_TOOLS_MESSAGES.en,
    ...BALANCE_ALERT_MESSAGES.en,
    ...STATUS_V2_MESSAGES.en,
    ...WALLET_BREAKDOWN_MESSAGES.en,
    ...PELICAN_MESSAGES.en,
    ...DASHBOARD_MESSAGES.en,
    ...SHELL_MESSAGES.en,
    ...CHECKIN_BOARD_MESSAGES.en,
    ...INVOICES_MESSAGES.en,
    ...PARITY_MESSAGES.en,
    nav: {
      ...(CLIENT_MESSAGES.en.nav as Messages),
      ...(PRICING_MESSAGES.en.nav as Messages),
    },
    whatsNew: {
      title: "What's New in LuchiKey v{{version}}",
      subtitle: "Updated successfully. Here are the key improvements:",
      confirm: "Got it",
    },
    bar: {
      title: "LuchiKey relay",
      statusRelay: "In use: relay",
      statusOfficial: "In use: official account",
      statusOther: "In use: {{name}}",
      statusNone: "In use: none",
      switchToRelay: "Use relay",
      switchToOfficial: "Use official account",
      setup: "Set up relay",
      changeKey: "Change key",
      console: "Console",
      more: "More",
      allToRelay: "Switch all tools to the relay",
      allToOfficial: "Switch all tools to official accounts",
      sessionsHint:
        "Local sessions are untouched; keep chatting after a switch",
      codexImageOn: "Image gen: on",
      codexImageOff: "Image gen: off",
      codexImageTutorial: "Codex image plugin guide",
    },
    setup: {
      title: "Set up the LuchiKey relay",
      description:
        "Paste the API key from the console and pick the tools to use it with. The key is stored on this computer only.",
      apiKeyLabel: "API key",
      apiKeyPlaceholder: "sk-…",
      showKey: "Show key",
      hideKey: "Hide key",
      getKey: "Get a key in the console",
      appsLabel: "Use with",
      activate: "Switch to the relay after saving",
      codexImage: "Allow Codex direct image generation",
      codexImageTextOnlyWarn:
        "This key's group is text-only; enabling it makes Codex expose an image tool the group will reject.",
      detecting: "Checking which tools this key works with…",
      detected: "This key works with: {{apps}}",
      detectedNone:
        "Could not tell which tools this key supports. Pick them yourself.",
      detectFailed:
        "Automatic check failed ({{error}}). Pick the tools yourself and save.",
      invalidKey:
        "Invalid API key. Check it in the console and paste it again.",
      notForApp: "This key's group has no models for {{app}}",
      save: "Save and switch",
      saveOnly: "Save",
      saving: "Saving…",
      cancel: "Cancel",
      needKey: "Paste an API key first",
      needApp: "Pick at least one tool",
      saved: "Saved: {{apps}}",
      savedPartialSwitchFailed: "Config saved, but switching failed: {{error}}",
      desktopNeedsRouting:
        "The current Claude Desktop card includes non-Claude model routing mappings. Enable Local routing mode in Claude Desktop first, then apply this key.",
      switched: "Now using the LuchiKey relay: {{apps}}",
      failed: "{{app}} setup failed: {{error}}",
    },
    switch: {
      toRelay: "Now using the LuchiKey relay: {{apps}}",
      toOfficial: "Now using official accounts: {{apps}}",
      alreadyRelay: "{{apps}} already on the relay",
      alreadyOfficial: "{{apps}} already on the official account",
      noRelay: "The relay is not set up yet. Paste an API key first.",
      partialNoRelay: "Skipped {{apps}} because the relay is not set up yet.",
      failed: "{{app}} switch failed: {{error}}",
      restartHint:
        "Restart Claude Desktop, Codex and Gemini CLI to apply. Open Claude Code sessions follow automatically.",
      restartAppPrompt: "Restart {{name}} to apply.",
      codexOfficialHint:
        "Tip: if a Codex session that was used on the relay reports “encrypted content could not be verified” on the official account, the official backend cannot read the relay's encrypted reasoning. Continue that session on the relay, or start a new one on the official account. Official sessions continue on the relay without this problem.",
    },
    about: {
      openSource:
        "Built on the open-source project {{upstream}} (MIT License, © Jason Young). Thanks to its author and community.",
      viewUpstream: "View the open-source project",
      getNewVersion: "Get the latest version",
      fallbackCnBadge: "Using .cn fallback",
      docs: "API docs",
      noSelfUpdate:
        "This edition does not update itself. Get new versions from the website.",
    },
    account: {
      nav: "LuchiKey account",
      title: "LuchiKey account",
      windowTitle: "LuchiKey console",
      openConsole: "Open console",
      intro:
        "Sign in to your LuchiKey relay account inside the app and use it just like the website: top up, redeem codes, create API keys, check usage and orders…",
      introPrivacy:
        "The console opens in a window of this app. Your sign-in is kept on this computer only, apart from the app's other data.",
      shortcutsTitle: "Shortcuts",
      pages: {
        keys: "API keys",
        purchase: "Top up",
        orders: "My orders",
        redeem: "Redeem",
        usage: "Usage records",
        checkin: "Daily check-in",
        membershipRecharge: "Membership top-up",
        affiliate: "Referrals",
        supportTickets: "Support tickets",
        price: "Model pricing",
        profile: "Profile",
        tutorial: "Tutorial",
      },
      importTitle:
        "Use a key with Claude Desktop, Claude Code, Codex and Gemini CLI",
      importStepConsole:
        "On the console's API keys page, click its import button. This app receives the key directly; confirm in the main window and it is ready.",
      importStepPaste:
        "Or click “Set up relay” at the top of a tool's page and paste an API key to set up several tools at once.",
      signOutTitle: "Sign out of the console",
      signOutHint:
        "Clears the console's sign-in and cache on this computer. Use it to switch accounts or after using a shared computer. API keys already set up in your tools keep working.",
      signOut: "Sign out",
      signOutMessage:
        "This clears the console's sign-in and cache on this computer; you will sign in again the next time you open the console. API keys already set up in Claude Desktop, Claude Code, Codex and Gemini CLI keep working.",
      signOutConfirm: "Sign out",
      signOutCancel: "Cancel",
      signedOut: "Signed out of the console",
      signOutFailed: "Sign-out failed: {{error}}",
      openedInBrowser:
        "Could not open the console in the app, so it opened in your browser.",
      openFailed:
        "Could not open the console. Try again later, or visit luchikeyai.com in your browser.",
    },
    localRoutingNotice: {
      title: "Enable Codex local routing for faster uploads?",
      body: "During long conversations, Codex does not compress large requests sent to the relay. With local routing enabled, this app automatically compresses eligible large requests on your computer before uploading—cutting upload size by roughly 70%–90% and speeding up long-context turns.\n\nYour provider, model and account stay unchanged. When this app exits, Codex automatically reverts to Direct mode and reconnects on next launch. You can switch between Direct and Routing anytime on the Codex page.",
      later: "Not now",
      enable: "Enable local routing",
      enabled: "Local routing enabled for Codex",
      autoEnabled:
        "Local routing enabled automatically for Codex (compressed uploads)",
      restartHint:
        "Restart Codex to apply. Exiting this app automatically restores Direct mode.",
      failed: "Failed to enable local routing: {{detail}}",
      autostartTitle: "Enable launch on startup?",
      autostartDescription:
        "Local routing is active. Launching on startup automatically restores the local proxy after reboots or unexpected exits so your CLI stays connected.",
      autostartEnable: "Enable startup launch",
      autostartEnabled: "Launch on startup enabled",
      autostartFailed: "Failed to enable launch on startup: {{detail}}",
      autostartPersistFailed:
        "System launch on startup was enabled, but saving the app preference failed. Please verify it in Settings.",
      autostartDismiss: "Don't ask again",
    },
  },
};

/** 本版本新增或覆盖的文案。其余语言只补新增的 `luchikey.*`（英文），不覆盖它们原有的键。 */
export const EDITION_MESSAGES = { zh, "zh-TW": zhTW, en } as const;

/**
 * 非中文语言里同时提到应用和中转站、或者读起来像是中转站在读本机数据的 11 句文案，把应用
 * 消歧为各语言下的「本应用」（this app / このアプリ / diese App / 이 앱 / это приложение / bu uygulama）。
 * （中文由 `APP_NAME_IN_TEXT` 统一处理。）键和占位符要跟上游对应语言包对得上，
 * `tests/i18n/brand.test.ts` 会检查；上游改了这些句子时照着新原文同步调整。
 */
export const APP_WORDING_BY_LANG: Readonly<Record<string, Messages>> = {
  en: {
    mode: {
      help: {
        direct:
          "Direct: this app never touches your requests; the client talks to the chosen provider itself for the most native experience.",
      },
      dialog: {
        exitLead:
          "{{app}} will connect to {{provider}} directly; requests no longer go through this app.",
        routeNoteFile:
          "Rewrites the address and key in {{file}}. The real key stays in this app; other settings are untouched.",
      },
    },
    provider: {
      openTerminalDialog: {
        isolationBody:
          "It stays on \"{{name}}\": switching providers in this app later won't affect it, and it won't change the provider this app is currently using.",
      },
    },
    confirm: {
      removeProviderMessage:
        'Are you sure you want to remove provider "{{name}}" from the configuration?\n\nAfter removal, this provider will no longer be active, but the configuration data will be retained in this app. You can re-add it at any time.',
    },
    sessionManager: {
      helpBody:
        "This app reads the session records each app keeps on this computer. See “Where sessions are stored” in the ⋯ menu. Claude Desktop has no session records of its own.",
      whereLead:
        "This app reads sessions from these locations. Claude Desktop has no session records of its own.",
      emptyAppHint: "This app reads session data from {{path}}",
    },
    usage: {
      sources: {
        scanHelp:
          "The conversation records each app writes on this computer. This app reads usage from them, so you get data even without routing.",
      },
    },
    managedAuth: {
      remove: {
        leadOne:
          "This deletes the sign-in credentials this app keeps for this account. This can’t be undone.",
        leadAll:
          "This deletes the sign-in credentials this app keeps for these {{count}} accounts. This can’t be undone.",
      },
    },
  },
  ja: {
    mode: {
      help: {
        direct:
          "直接接続：このアプリはリクエストに一切関与せず、クライアントが選んだプロバイダーに直接つながる、最もネイティブな使い方です。",
      },
      dialog: {
        exitLead:
          "{{app}} は {{provider}} に直接接続し、リクエストはこのアプリを経由しなくなります。",
        routeNoteFile:
          "{{file}} のアドレスとキーを書き換えます。本物のキーはこのアプリに残り、ほかの設定は変わりません。",
      },
    },
    provider: {
      openTerminalDialog: {
        isolationBody:
          "常に「{{name}}」を使います。あとでこのアプリでプロバイダーを切り替えても影響を受けず、このアプリで使用中のプロバイダーも変更しません。",
      },
    },
    confirm: {
      removeProviderMessage:
        "プロバイダー「{{name}}」を設定から解除してもよろしいですか？\n\n解除後、このプロバイダーは無効になりますが、設定データはこのアプリに保持されます。いつでも再追加できます。",
    },
    sessionManager: {
      helpBody:
        "このアプリは各アプリがこのコンピューターに保存しているセッション記録を読み取ります。保存場所は右上の ⋯ の「セッションの保存場所」で確認できます。Claude Desktop には独自のセッション記録はありません。",
      whereLead:
        "このアプリは次の場所からセッションを読み取ります。Claude Desktop には独自のセッション記録はありません。",
      emptyAppHint: "このアプリは {{path}} のセッションデータを読み取ります",
    },
    usage: {
      sources: {
        scanHelp:
          "各アプリがこのコンピューターに書き込む会話記録です。このアプリはここから使用量を読み取るので、ルーティングなしでもデータがあります。",
      },
    },
    managedAuth: {
      remove: {
        leadOne:
          "このアプリに保存されているこのアカウントのログイン情報を削除します。元に戻せません。",
        leadAll:
          "このアプリに保存されているこれら {{count}} 件のアカウントのログイン情報を削除します。元に戻せません。",
      },
    },
  },
  de: {
    mode: {
      help: {
        direct:
          "Direkt: Diese App greift nie in Ihre Anfragen ein; der Client spricht selbst mit dem gewählten Anbieter und bietet so das nativste Erlebnis.",
      },
      dialog: {
        exitLead:
          "{{app}} verbindet sich direkt mit {{provider}}; Anfragen laufen nicht mehr über diese App.",
        routeNoteFile:
          "Schreibt Adresse und Schlüssel in {{file}} um. Der echte Schlüssel bleibt in dieser App; andere Einstellungen bleiben unberührt.",
      },
    },
    provider: {
      openTerminalDialog: {
        isolationBody:
          "Es bleibt bei „{{name}}“: Ein späterer Anbieterwechsel in dieser App wirkt sich nicht darauf aus, und es ändert nicht den Anbieter, den diese App gerade verwendet.",
      },
    },
    confirm: {
      removeProviderMessage:
        "Möchten Sie den Anbieter „{{name}}“ wirklich aus der Konfiguration entfernen?\n\nNach dem Entfernen ist dieser Anbieter nicht mehr aktiv, die Konfigurationsdaten bleiben aber in dieser App erhalten. Sie können ihn jederzeit erneut hinzufügen.",
    },
    sessionManager: {
      helpBody:
        "Diese App liest die Sitzungsaufzeichnungen, die jede App auf diesem Computer ablegt. Siehe „Speicherorte der Sitzungen“ im ⋯-Menü. Claude Desktop hat keine eigenen Sitzungsaufzeichnungen.",
      whereLead:
        "Diese App liest Sitzungen von diesen Orten. Claude Desktop hat keine eigenen Sitzungsaufzeichnungen.",
      emptyAppHint: "Diese App liest Sitzungsdaten aus {{path}}",
    },
    usage: {
      sources: {
        scanHelp:
          "Die Konversationsaufzeichnungen, die jede App auf diesem Computer schreibt. Diese App liest die Nutzung daraus, sodass Sie auch ohne Routing Daten erhalten.",
      },
    },
    managedAuth: {
      remove: {
        leadOne:
          "Dadurch werden die Anmeldedaten gelöscht, die diese App für dieses Konto speichert. Dies kann nicht rückgängig gemacht werden.",
        leadAll:
          "Dadurch werden die Anmeldedaten gelöscht, die diese App für diese {{count}} Konten speichert. Dies kann nicht rückgängig gemacht werden.",
      },
    },
  },
  ko: {
    mode: {
      help: {
        direct:
          "직접 연결: 요청이 이 앱을 거치지 않고 클라이언트에서 선택한 공급자로 바로 전달됩니다. 클라이언트 본연의 동작을 그대로 사용할 수 있습니다.",
      },
      dialog: {
        exitLead:
          "{{app}}에서 {{provider}}에 직접 연결합니다. 요청은 더 이상 이 앱을 거치지 않습니다.",
        routeNoteFile:
          "{{file}}의 주소와 API 키를 변경하여 저장합니다. 실제 API 키는 이 앱에 보관하며 다른 설정은 변경하지 않습니다.",
      },
    },
    provider: {
      openTerminalDialog: {
        isolationBody:
          "이 터미널은 ‘{{name}}’ 설정을 계속 사용합니다. 이후 이 앱에서 공급자를 전환해도 영향을 받지 않으며, 이 앱에서 현재 사용 중인 공급자도 바꾸지 않습니다.",
      },
    },
    confirm: {
      removeProviderMessage:
        '설정에서 "{{name}}" 공급자를 제거하시겠습니까?\n\n제거 후에는 이 공급자가 더 이상 활성화되지 않지만 설정 데이터는 이 앱에 유지됩니다. 언제든지 다시 추가할 수 있습니다.',
    },
    sessionManager: {
      helpBody:
        "이 앱은 각 앱이 이 컴퓨터에 보관하는 세션 기록을 읽습니다. ⋯ 메뉴에서 “세션이 저장되는 위치”를 참조하세요. Claude Desktop에는 자체 세션 기록이 없습니다.",
      whereLead:
        "이 앱은 이러한 위치에서 세션을 읽습니다. Claude Desktop에는 자체 세션 기록이 없습니다.",
      emptyAppHint: "이 앱은 {{path}}에서 세션 데이터를 읽습니다.",
    },
    usage: {
      sources: {
        scanHelp:
          "각 앱이 이 컴퓨터에 저장하는 대화 기록입니다. 이 앱이 여기에서 사용량을 읽으므로 라우팅을 사용하지 않아도 데이터가 표시됩니다.",
      },
    },
    managedAuth: {
      remove: {
        leadOne:
          "이 앱에 저장된 이 계정의 로그인 자격 증명이 삭제됩니다. 이 작업은 취소할 수 없습니다.",
        leadAll:
          "이 앱에 저장된 계정 {{count}}개의 로그인 자격 증명이 삭제됩니다. 이 작업은 취소할 수 없습니다.",
      },
    },
  },
  ru: {
    mode: {
      help: {
        direct:
          "Напрямую: это приложение не касается ваших запросов; клиент сам обращается к выбранному провайдеру — самый нативный вариант.",
      },
      dialog: {
        exitLead:
          "{{app}} будет подключаться к {{provider}} напрямую; запросы больше не идут через это приложение.",
        routeNoteFile:
          "Адрес и ключ в {{file}} будут перезаписаны. Настоящий ключ остаётся в этом приложении; остальные настройки не меняются.",
      },
    },
    provider: {
      openTerminalDialog: {
        isolationBody:
          "Он закреплён за «{{name}}»: последующее переключение провайдеров в этом приложении на него не повлияет, и он не меняет провайдера, который сейчас использует это приложение.",
      },
    },
    confirm: {
      removeProviderMessage:
        "Вы уверены, что хотите удалить провайдера «{{name}}» из конфигурации?\n\nПосле удаления он больше не будет активен, но данные конфигурации останутся в этом приложении. Его можно будет добавить снова в любой момент.",
    },
    sessionManager: {
      helpBody:
        "Это приложение читает записи сессий, которые каждое приложение хранит на этом компьютере. См. «Где хранятся сессии» в меню ⋯. У Claude Desktop нет собственных записей сессий.",
      whereLead:
        "Это приложение читает сессии из этих расположений. У Claude Desktop нет собственных записей сессий.",
      emptyAppHint: "Это приложение читает данные сессий из {{path}}",
    },
    usage: {
      sources: {
        scanHelp:
          "Записи разговоров, которые каждое приложение сохраняет на этом компьютере. Это приложение читает из них статистику использования, поэтому данные есть даже без маршрутизации.",
      },
    },
    managedAuth: {
      remove: {
        leadOne:
          "Будут удалены учётные данные входа, которые это приложение хранит для этого аккаунта. Это действие нельзя отменить.",
        leadAll:
          "Будут удалены учётные данные входа, которые это приложение хранит для этих аккаунтов ({{count}}). Это действие нельзя отменить.",
      },
    },
  },
  tr: {
    mode: {
      help: {
        direct:
          "Doğrudan: bu uygulama isteklerinize müdahale etmez; istemci, seçtiğiniz sağlayıcıyla kendi yerel özelliklerini kullanarak doğrudan iletişim kurar.",
      },
      dialog: {
        exitLead:
          "{{app}} doğrudan {{provider}} sağlayıcısına bağlanacak; istekler artık bu uygulama üzerinden geçmeyecek.",
        routeNoteFile:
          "{{file}}'deki adresi ve anahtarı yeniden yazar. Gerçek anahtar bu uygulamada kalır; diğer ayarlara dokunulmaz.",
      },
    },
    provider: {
      openTerminalDialog: {
        isolationBody:
          'Bu terminal "{{name}}" sağlayıcısında kalır: bu uygulamada daha sonra sağlayıcı değiştirmeniz bu terminali etkilemez ve bu uygulamanın o anda kullandığı sağlayıcıyı değiştirmez.',
      },
    },
    confirm: {
      removeProviderMessage:
        '"{{name}}" sağlayıcısını yapılandırmadan kaldırmak istediğinizden emin misiniz?\n\nKaldırma işleminden sonra bu sağlayıcı artık etkin olmayacak ancak yapılandırma verileri bu uygulamada saklanacak. İstediğiniz zaman yeniden ekleyebilirsiniz.',
    },
    sessionManager: {
      helpBody:
        "Bu uygulama, her uygulamanın bu bilgisayarda tuttuğu oturum kayıtlarını okur. ⋯ menüsündeki “Oturumların nerede saklandığı” konusuna bakın. Claude Desktop'nin kendine ait oturum kaydı yoktur.",
      whereLead:
        "Bu uygulama bu konumlardaki oturumları okur. Claude Desktop'nin kendine ait oturum kaydı yoktur.",
      emptyAppHint: "Bu uygulama, {{path}}'den oturum verilerini okur",
    },
    usage: {
      sources: {
        scanHelp:
          "Konuşma, bu bilgisayara yazılan her uygulamanın kaydını tutar. Bu uygulama bunların kullanımını okur, böylece yönlendirme olmadan bile veri alırsınız.",
      },
    },
    managedAuth: {
      remove: {
        leadOne:
          "Bu, bu uygulamanın bu hesap için tuttuğu oturum açma kimlik bilgilerini siler. Bu geri alınamaz.",
        leadAll:
          "Bu, bu uygulamanın bu {{count}} hesapları için tuttuğu oturum açma kimlik bilgilerini siler. Bu geri alınamaz.",
      },
    },
  },
};

export const ENGLISH_APP_WORDING: Messages = APP_WORDING_BY_LANG.en;

export const NEW_KEYS_ONLY: Messages = {
  app: { title: BRAND_NAME },
  authCenter: {
    pending: {
      openFailed:
        "Could not open the browser. Please copy the sign-in link manually.",
    },
  },
  common: enNewCommon,
  provider: enNewProvider,
  quota: enNewQuota,
  deeplink: enNewDeeplink,
  sessionManager: enNewSessionManager,
  backgroundTask: en.backgroundTask,
  trayPanel: enNewTrayPanel,
  autoUpdate: enNewAutoUpdate,
  firstRunNotice: enNewFirstRunNotice,
  mode: enNewMode,
  dbUpgrade: en.dbUpgrade,
  providerForm: en.providerForm,
  settings: enNewSettings,
  luchikey: en.luchikey,
};

/**
 * 一个语言的最终语言包：先把上游的文案改写成本版本的名字，再叠加本版本的文案。
 */
export function editionTranslation<T extends object>(
  language: string,
  upstream: T,
): T {
  const extra =
    (EDITION_MESSAGES as Record<string, Messages>)[language] ?? NEW_KEYS_ONLY;
  const wording = APP_WORDING_BY_LANG[language];
  return applyBrandOverlay(language, upstream, extra, wording);
}
