/**
 * 鹈鹕测智作品页（应用内静态沙箱）和服务状态页上摘要里改过的几句。键都在 `luchikey.pelican.*`
 * 下；摘要里没改的文字仍用 `luchikey.status.pelican.*`。数字占位符一般用 {{n}}；英文要分单复数的
 *（作品数、保留天数）用 count，三种语言都写 `_one` / `_other` 和不带后缀的键（中文只用到 `_other`）。
 * 意思照网页 dashboard.ts 里完整的文案（生产里被存根覆盖的「耗时」「推理过程」「隔离预览」不照抄）。
 * 三种语言的键要一致（tests/i18n/brand.test.ts 会查）。
 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  pelican: {
    title: "鹈鹕测智",
    subtitle: "各分组模型定时画同一只鹈鹕，对比风格看有没有降智",
    refresh: "刷新",
    signedOut: "登录后查看各模型的测智作品",
    signIn: "登录",
    loadFailed: "读取测智作品失败：{{error}}",
    retry: "重试",
    allFeatures: "全部功能",
    disabledTitle: "鹈鹕测智暂未开放",
    disabledBody: "管理员开启后，这里会展示各分组定时生成的作品。",
    emptyTitle: "暂无作品",
    emptyBody: "管理员还没有选择要展示的分组。",
    forbiddenTitle: "暂无访问权限",
    forbiddenBody:
      "当前账号暂无查看鹈鹕测智作品的权限，如有疑问请联系客服或返回全部功能。",
    notice:
      "测智任务限制了模型的输出长度，有的鹈鹕可能缺腿、轮子不转，这是正常的；整体风格对得上，就说明模型没有降智。",
    itemCount_one: "共 {{count}} 个作品",
    itemCount_other: "共 {{count}} 个作品",
    itemCount: "共 {{count}} 个作品",
    keepRule: "每个分组最多保留 {{n}} 个",
    retentionRule_one: "保留 {{count}} 天",
    retentionRule_other: "保留 {{count}} 天",
    retentionRule: "保留 {{count}} 天",
    filterLabel: "按分组筛选",
    allGroups: "全部分组",
    groupChip: "{{name}} {{n}}",
    groupMeta_one: "{{count}} 个作品",
    groupMeta_other: "{{count}} 个作品",
    groupMeta: "{{count}} 个作品",
    groupLatest: "最近 {{time}}",
    groupEmpty: "该分组还没有作品，定时测试成功生成后会出现在这里。",
    showAll: "查看全部 {{n}} 个",
    cardLabel: "{{group}} · {{model}}，{{time}} 生成，打开作品",
    duration: "耗时 {{seconds}} 秒",
    generatedAt: "{{time}} 生成",
    effort: {
      minimal: "极简推理",
      low: "低推理",
      medium: "中推理",
      high: "高推理",
      xhigh: "超高推理",
    },
    stage: {
      loading: "作品加载中…",
      thumbTooBig: "作品较大，点开查看",
      invalid: "这次输出里没有可展示的作品",
      tooLarge: "作品超过 2 MB，无法预览",
      tooComplex: "作品结构太复杂，无法预览",
      gone: "作品已过期或被移除",
      failed: "加载失败",
      reload: "重新加载这张作品",
      frameTitle: "{{group}} · {{model}} 的作品",
    },
    dialog: {
      title: "{{group}} · {{model}}",
      sizing: "预览缩放",
      fit: "适应窗口",
      actual: "实际大小",
      stageLabel: "作品画面，可以滚动",
      sandboxNote:
        "作品在隔离框里显示：不运行脚本、不能联网，也读取不到你的账号信息。",
      scriptNote: "这张作品的动画靠脚本运行，应用里只显示静态画面。",
      playInConsole: "在控制台窗口中播放",
      close: "关闭",
    },
    api: {
      open: "作品 API",
      title: "作品 API",
      intro: "用 API Key 读取作品清单和单个作品，可以自己做看板或存档。",
      readOnly:
        "只读、免费：只读取已发布的作品，不发起测试、不调用模型，也不扣 Key 的余额。",
      manifestEndpoint: "作品清单",
      itemEndpoint: "单个作品",
      copyUrl: "复制{{name}}的地址",
      auth: "用本站有效的 API Key 鉴权（Authorization: Bearer YOUR_API_KEY）；登录应用用的凭据在这里不能用。",
      examples: "调用示例",
      shellNote: "示例按 macOS、Linux 和 Git Bash 的终端写。",
      manifestExample: "读取清单",
      itemExample: "读取单个作品",
      cacheExample: "有变化才下载",
      copy: "复制",
      copyExample: "复制「{{name}}」命令",
      copied: "已复制",
      copyFailed: "复制失败，请手动选中后复制",
      manifestHint:
        "data.groups 是各分组的作品摘要，不含作品正文；正文按作品 id 另取。",
      itemHint:
        "把 RESULT_ID 换成清单里的作品 id。data.response_text 是模型的原始输出，可能带代码围栏；作品过期或被移除后返回 404。",
      cacheHint:
        "把 YOUR_ETAG 换成上次响应里 ETag 的完整原值（包括 W/ 和双引号）。返回 304 就沿用本地的清单，返回 200 再下载还没存的作品。",
      polling:
        "建议每 60 秒或更久查一次，用 ETag 和 If-None-Match 判断有没有变化；遇到 429 或 503 请按 Retry-After 等待。",
      keySafety:
        "API Key 请放在你自己的服务端，不要写进公开的网页；自己显示作品时也请放进隔离的 iframe。",
      manageKeys: "管理 API Key",
      close: "关闭",
    },
    summary: {
      viewAll: "查看全部作品",
      moreGroups: "还有 {{n}} 个分组，点「查看全部作品」查看",
      openGroup: "查看 {{group}} 的全部作品",
    },
  },
};

const zhTW: Messages = {
  pelican: {
    title: "鵜鶘測智",
    subtitle: "各分組模型定時畫同一隻鵜鶘，對比風格看有沒有降智",
    refresh: "重新整理",
    signedOut: "登入後查看各模型的測智作品",
    signIn: "登入",
    loadFailed: "讀取測智作品失敗：{{error}}",
    retry: "重試",
    allFeatures: "全部功能",
    disabledTitle: "鵜鶘測智暫未開放",
    disabledBody: "管理員開啟後，這裡會展示各分組定時生成的作品。",
    emptyTitle: "暫無作品",
    emptyBody: "管理員還沒有選擇要展示的分組。",
    forbiddenTitle: "暫無存取權限",
    forbiddenBody:
      "目前帳號暫無檢視鵜鶘測智作品的權限，如有疑問請聯絡客服或返回全部功能。",
    notice:
      "測智任務限制了模型的輸出長度，有的鵜鶘可能缺腿、輪子不轉，這是正常的；整體風格對得上，就說明模型沒有降智。",
    itemCount_one: "共 {{count}} 個作品",
    itemCount_other: "共 {{count}} 個作品",
    itemCount: "共 {{count}} 個作品",
    keepRule: "每個分組最多保留 {{n}} 個",
    retentionRule_one: "保留 {{count}} 天",
    retentionRule_other: "保留 {{count}} 天",
    retentionRule: "保留 {{count}} 天",
    filterLabel: "按分組篩選",
    allGroups: "全部分組",
    groupChip: "{{name}} {{n}}",
    groupMeta_one: "{{count}} 個作品",
    groupMeta_other: "{{count}} 個作品",
    groupMeta: "{{count}} 個作品",
    groupLatest: "最近 {{time}}",
    groupEmpty: "該分組還沒有作品，定時測試成功生成後會出現在這裡。",
    showAll: "查看全部 {{n}} 個",
    cardLabel: "{{group}} · {{model}}，{{time}} 生成，開啟作品",
    duration: "耗時 {{seconds}} 秒",
    generatedAt: "{{time}} 生成",
    effort: {
      minimal: "極簡推理",
      low: "低推理",
      medium: "中推理",
      high: "高推理",
      xhigh: "超高推理",
    },
    stage: {
      loading: "作品載入中…",
      thumbTooBig: "作品較大，點開查看",
      invalid: "這次輸出裡沒有可展示的作品",
      tooLarge: "作品超過 2 MB，無法預覽",
      tooComplex: "作品結構太複雜，無法預覽",
      gone: "作品已過期或被移除",
      failed: "載入失敗",
      reload: "重新載入這張作品",
      frameTitle: "{{group}} · {{model}} 的作品",
    },
    dialog: {
      title: "{{group}} · {{model}}",
      sizing: "預覽縮放",
      fit: "適應視窗",
      actual: "實際大小",
      stageLabel: "作品畫面，可以捲動",
      sandboxNote:
        "作品在隔離框裡顯示：不執行腳本、不能連網，也讀取不到你的帳號資訊。",
      scriptNote: "這張作品的動畫靠腳本執行，應用程式裡只顯示靜態畫面。",
      playInConsole: "在控制台視窗中播放",
      close: "關閉",
    },
    api: {
      open: "作品 API",
      title: "作品 API",
      intro: "用 API Key 讀取作品清單和單個作品，可以自己做看板或存檔。",
      readOnly:
        "唯讀、免費：只讀取已發布的作品，不發起測試、不呼叫模型，也不扣 Key 的餘額。",
      manifestEndpoint: "作品清單",
      itemEndpoint: "單個作品",
      copyUrl: "複製{{name}}的位址",
      auth: "用本站有效的 API Key 驗證（Authorization: Bearer YOUR_API_KEY）；登入應用程式用的憑據在這裡不能用。",
      examples: "呼叫範例",
      shellNote: "範例按 macOS、Linux 和 Git Bash 的終端寫。",
      manifestExample: "讀取清單",
      itemExample: "讀取單個作品",
      cacheExample: "有變化才下載",
      copy: "複製",
      copyExample: "複製「{{name}}」命令",
      copied: "已複製",
      copyFailed: "複製失敗，請手動選取後複製",
      manifestHint:
        "data.groups 是各分組的作品摘要，不含作品內文；內文按作品 id 另取。",
      itemHint:
        "把 RESULT_ID 換成清單裡的作品 id。data.response_text 是模型的原始輸出，可能帶程式碼圍欄；作品過期或被移除後回傳 404。",
      cacheHint:
        "把 YOUR_ETAG 換成上次回應裡 ETag 的完整原值（包括 W/ 和雙引號）。回傳 304 就沿用本機的清單，回傳 200 再下載還沒存的作品。",
      polling:
        "建議每 60 秒或更久查一次，用 ETag 和 If-None-Match 判斷有沒有變化；遇到 429 或 503 請按 Retry-After 等待。",
      keySafety:
        "API Key 請放在你自己的伺服器端，不要寫進公開的網頁；自己顯示作品時也請放進隔離的 iframe。",
      manageKeys: "管理 API Key",
      close: "關閉",
    },
    summary: {
      viewAll: "查看全部作品",
      moreGroups: "還有 {{n}} 個分組，點「查看全部作品」查看",
      openGroup: "查看 {{group}} 的全部作品",
    },
  },
};

const en: Messages = {
  pelican: {
    title: "Pelican showcase",
    subtitle: "Compare each model's pelican to spot downgrades",
    refresh: "Refresh",
    signedOut: "Sign in to see each model's benchmark drawings",
    signIn: "Sign in",
    loadFailed: "Failed to load the showcase: {{error}}",
    retry: "Retry",
    allFeatures: "All features",
    disabledTitle: "The Pelican showcase is not open yet",
    disabledBody:
      "Once an administrator turns it on, the works each group generates on schedule appear here.",
    emptyTitle: "No works yet",
    emptyBody: "The administrator has not chosen any groups to show.",
    forbiddenTitle: "No access permission",
    forbiddenBody:
      "Your account does not have permission to view the Pelican showcase. Contact support if you need access.",
    notice:
      "The benchmark caps the model's output length, so some pelicans may miss legs or have wheels that don't turn. That's normal: if the overall style matches, the model has not been downgraded.",
    itemCount_one: "{{count}} work",
    itemCount_other: "{{count}} works",
    itemCount: "{{count}} works",
    keepRule: "up to {{n}} per group",
    retentionRule_one: "kept {{count}} day",
    retentionRule_other: "kept {{count}} days",
    retentionRule: "kept {{count}} days",
    filterLabel: "Filter by group",
    allGroups: "All groups",
    groupChip: "{{name}} {{n}}",
    groupMeta_one: "{{count}} work",
    groupMeta_other: "{{count}} works",
    groupMeta: "{{count}} works",
    groupLatest: "latest {{time}}",
    groupEmpty:
      "No works in this group yet. They appear here after a scheduled test succeeds.",
    showAll: "View all {{n}}",
    cardLabel: "{{group}} · {{model}}, generated {{time}}, open the work",
    duration: "{{seconds}} s",
    generatedAt: "generated {{time}}",
    effort: {
      minimal: "minimal reasoning",
      low: "low reasoning",
      medium: "medium reasoning",
      high: "high reasoning",
      xhigh: "extra-high reasoning",
    },
    stage: {
      loading: "Loading the work…",
      thumbTooBig: "Large work: open it to view",
      invalid: "This output has no work to show",
      tooLarge: "The work is over 2 MB and can't be previewed",
      tooComplex: "The work is too complex to preview",
      gone: "The work has expired or was removed",
      failed: "Failed to load",
      reload: "Reload this work",
      frameTitle: "Work by {{model}} in {{group}}",
    },
    dialog: {
      title: "{{group}} · {{model}}",
      sizing: "Preview size",
      fit: "Fit to Window",
      actual: "Actual Size",
      stageLabel: "Artwork, scrollable",
      sandboxNote:
        "The work is shown in an isolated frame: no scripts, no network, and no access to your account.",
      scriptNote:
        "This work animates with a script, so the app shows a still picture.",
      playInConsole: "Play in the console window",
      close: "Close",
    },
    api: {
      open: "Works API",
      title: "Works API",
      intro:
        "Read the list of works and single works with an API key, for your own dashboard or archive.",
      readOnly:
        "Read-only and free: it reads published works only. It starts no test, calls no model and charges nothing to the key.",
      manifestEndpoint: "List of works",
      itemEndpoint: "Single work",
      copyUrl: "Copy address: {{name}}",
      auth: "Authenticate with a valid API key of this site (Authorization: Bearer YOUR_API_KEY). The app's sign-in credentials do not work here.",
      examples: "Examples",
      shellNote:
        "The examples are written for macOS, Linux and Git Bash terminals.",
      manifestExample: "Read the list",
      itemExample: "Read one work",
      cacheExample: "Download only on changes",
      copy: "Copy",
      copyExample: "Copy command: {{name}}",
      copied: "Copied",
      copyFailed: "Could not copy. Select the text and copy it yourself",
      manifestHint:
        "data.groups holds a summary of each group's works without their content; fetch the content by work id.",
      itemHint:
        "Replace RESULT_ID with a work id from the list. data.response_text is the model's raw output and may contain code fences. Expired or removed works return 404.",
      cacheHint:
        "Replace YOUR_ETAG with the full ETag of the last response, including W/ and the double quotes. On 304 keep your list; on 200 download only the works you have not saved.",
      polling:
        "Poll every 60 seconds or less often, and use ETag with If-None-Match to detect changes. On 429 or 503, wait as Retry-After says.",
      keySafety:
        "Keep the API key on your own server, never in a public web page, and show works in an isolated iframe.",
      manageKeys: "Manage API keys",
      close: "Close",
    },
    summary: {
      viewAll: "View all works",
      moreGroups: "{{n}} more groups: choose View all works to see them",
      openGroup: "View all works in {{group}}",
    },
  },
};

export const PELICAN_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
