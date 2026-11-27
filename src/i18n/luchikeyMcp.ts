type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  mcp: {
    sectionTitle: "MCP 连接与工具授权",
    sectionSubtitle: "通过统一 MCP 服务在编辑器中访问你的 LuchiKey 账号能力",
    resourceLabel: "LuchiKey MCP 服务地址",
    copyResource: "复制地址",
    copiedResource: "已复制 MCP 服务地址",
    configureToolsTitle: "一键写入本机 AI 工具",
    configureToolsHint:
      "自动在选定工具的 MCP 配置中写入或更新 LuchiKey MCP（Codex 将附带 oauth_resource）",
    applyToolConfig: "写入配置",
    applyingToolConfig: "正在写入…",
    configuredBadge: "已配置",
    notConfiguredBadge: "未配置",
    toolInstalled: "已安装 {{version}}",
    toolNotDetected: "未检测到安装",
    configuredSuccess: "已将 LuchiKey MCP 写入受管工具配置",
    configureFailed: "写入 MCP 配置失败：{{error}}",
    authorizeTitle: "手动完成工具 OAuth 授权",
    authorizeHint:
      "将工具终端提示的 MCP 授权链接粘贴到下方，在本应用内安全确认授权。",
    openConsentButton: "粘贴工具授权链接",
    signInToAuthorize:
      "请先登录 LuchiKey 账号，登录后将自动弹出 MCP 工具授权确认。",
    dialogTitle: "MCP 工具授权确认",
    dialogDesc: "请核对请求授权的本地客户端信息与权限范围。",
    linkLabel: "授权链接（包含 /oauth/mcp/authorize）",
    linkPlaceholder: "https://sub2api.luchikey.com/oauth/mcp/authorize?…",
    parseLink: "解析授权请求",
    parsing: "正在解析…",
    clientLabel: "请求客户端",
    clientIdLabel: "客户端 ID",
    callbackLabel: "本机回环回调",
    accountLabel: "授权账号",
    readOnlyLabel: "仅授予只读权限",
    readOnlyHint: "开启后工具仅可读取余额、Key 与用量，不能修改或扣费",
    readWriteNotice:
      "未勾选「仅授予只读权限」时，该工具将获得账户的读写权限（包含管理 Key 等操作），请确认信任该本地客户端。",
    approveAction: "允许授权",
    denyAction: "拒绝",
    submitting: "正在提交…",
    deliveryDirect: "已完成授权并把结果返回给本地工具。",
    deliveryToolError: "工具的本机回调返回了错误，请查看工具终端输出。",
    deliveryToolGoneRevoked:
      "本地工具已退出未收到回调，本应用已自动撤销刚才创建的授权记录。",
    deliveryToolGonePendingRevoke:
      "本地工具已退出未收到回调，自动撤销授权记录失败，请在已授权列表中手动撤销。",
    deniedDone: "已拒绝此次授权请求。",
    grantsTitle: "已授权的连接",
    grantsEmpty: "当前还没有已授权的 MCP 客户端",
    scopeReadOnly: "只读",
    scopeReadWrite: "读写",
    grantCreatedAt: "授权于 {{time}}",
    grantLastUsedAt: "最近使用 {{time}}",
    grantNeverUsed: "尚未使用",
    grantRevoked: "已撤销",
    grantInvalidated: "已失效",
    revokeAction: "撤销",
    revokeConfirmTitle: "撤销「{{name}}」的 MCP 授权？",
    revokeConfirmDesc:
      "撤销后该工具将无法继续使用此授权访问你的账号，需要重新授权后才可恢复。",
    revokeConfirmButton: "确认撤销",
    revokedSuccess: "已撤销「{{name}}」的授权",
    revokeFailed: "撤销授权失败：{{error}}",
    securityResetHint:
      "注意：修改密码或更换登录邮箱后，已建立的 MCP 授权会话也会一并失效，需要在工具中重新授权。",
    loadFailed: "读取 MCP 配置或授权列表失败：{{error}}",
    errors: {
      grantLimit: "MCP 已授权连接数已达上限，请先撤销不再使用的授权后重试",
      grantNotFound: "找不到对应的 MCP 授权记录（可能已被撤销或过期）",
      linkInvalid: "MCP 授权链接格式无效，请检查是否完整复制了终端输出链接",
      redirectNotLoopback:
        "MCP 授权回调地址必须指向本机回环地址（127.0.0.1 / localhost）",
      consentExpired: "本次授权预览已过期，请重新粘贴或唤起授权链接",
      httpInitFailed: "无法初始化网络请求客户端，请检查本机代理配置后重试",
    },
  },
  keyConcurrency: {
    active: "并发 {{n}}",
    waiting: "排队 {{n}}",
  },
  openaiTier: {
    label: "OpenAI 默认服务档位",
    hint: "影响使用该 Key 请求 OpenAI 模型时的默认响应速率与计费倍率（实际倍率以模型定价为准）",
    tierDefault: "标准",
    tierPriority: "Priority（2×）",
    tierUltrafast: "UltraFast（3×~6×）",
  },
  aboutExtra: {
    tutorial: "使用教程",
  },
};

const zhTW: Messages = {
  mcp: {
    sectionTitle: "MCP 連線與工具授權",
    sectionSubtitle: "透過統一 MCP 服務在編輯器中存取你的 LuchiKey 帳號能力",
    resourceLabel: "LuchiKey MCP 服務位址",
    copyResource: "複製位址",
    copiedResource: "已複製 MCP 服務位址",
    configureToolsTitle: "一鍵寫入本機 AI 工具",
    configureToolsHint:
      "自動在選定工具的 MCP 設定中寫入或更新 LuchiKey MCP（Codex 將附帶 oauth_resource）",
    applyToolConfig: "寫入設定",
    applyingToolConfig: "正在寫入…",
    configuredBadge: "已設定",
    notConfiguredBadge: "未設定",
    toolInstalled: "已安裝 {{version}}",
    toolNotDetected: "未偵測到安裝",
    configuredSuccess: "已將 LuchiKey MCP 寫入受管工具設定",
    configureFailed: "寫入 MCP 設定失敗：{{error}}",
    authorizeTitle: "手動完成工具 OAuth 授權",
    authorizeHint:
      "將工具終端提示的 MCP 授權連結貼到下方，於本應用程式內安全確認授權。",
    openConsentButton: "貼上工具授權連結",
    signInToAuthorize:
      "請先登入 LuchiKey 帳號，登入後將自動彈出 MCP 工具授權確認。",
    dialogTitle: "MCP 工具授權確認",
    dialogDesc: "請核對請求授權的本機用戶端資訊與權限範圍。",
    linkLabel: "授權連結（包含 /oauth/mcp/authorize）",
    linkPlaceholder: "https://sub2api.luchikey.com/oauth/mcp/authorize?…",
    parseLink: "解析授權請求",
    parsing: "正在解析…",
    clientLabel: "請求用戶端",
    clientIdLabel: "用戶端 ID",
    callbackLabel: "本機迴環回呼",
    accountLabel: "授權帳號",
    readOnlyLabel: "僅授予唯讀權限",
    readOnlyHint: "開啟後工具僅可讀取餘額、Key 與用量，無法修改或扣費",
    readWriteNotice:
      "未勾選「僅授予唯讀權限」時，該工具將獲得帳號的讀寫權限（包含管理 Key 等操作），請確認信任該本機用戶端。",
    approveAction: "允許授權",
    denyAction: "拒絕",
    submitting: "正在送出…",
    deliveryDirect: "已完成授權並將結果回傳給本機工具。",
    deliveryToolError: "工具的本機回呼回傳了錯誤，請查看工具終端輸出。",
    deliveryToolGoneRevoked:
      "本機工具已結束未收到回呼，本應用程式已自動撤銷剛建立的授權紀錄。",
    deliveryToolGonePendingRevoke:
      "本機工具已結束未收到回呼，自動撤銷授權紀錄失敗，請在已授權清單中手動撤銷。",
    deniedDone: "已拒絕此次授權請求。",
    grantsTitle: "已授權的連線",
    grantsEmpty: "目前還沒有已授權的 MCP 用戶端",
    scopeReadOnly: "唯讀",
    scopeReadWrite: "讀寫",
    grantCreatedAt: "授權於 {{time}}",
    grantLastUsedAt: "最近使用 {{time}}",
    grantNeverUsed: "尚未使用",
    grantRevoked: "已撤銷",
    grantInvalidated: "已失效",
    revokeAction: "撤銷",
    revokeConfirmTitle: "撤銷「{{name}}」的 MCP 授權？",
    revokeConfirmDesc:
      "撤銷後該工具將無法繼續使用此授權存取你的帳號，需要重新授權後才可恢復。",
    revokeConfirmButton: "確認撤銷",
    revokedSuccess: "已撤銷「{{name}}」的授權",
    revokeFailed: "撤銷授權失敗：{{error}}",
    securityResetHint:
      "注意：修改密碼或更換登入信箱後，已建立的 MCP 授權工作階段也會一併失效，需要在工具中重新授權。",
    loadFailed: "讀取 MCP 設定或授權清單失敗：{{error}}",
    errors: {
      grantLimit: "MCP 已授權連線數已達上限，請先撤銷不再使用的授權後重試",
      grantNotFound: "找不到對應的 MCP 授權紀錄（可能已被撤銷或過期）",
      linkInvalid: "MCP 授權連結格式無效，請檢查是否完整複製了終端輸出連結",
      redirectNotLoopback:
        "MCP 授權回呼位址必須指向本機迴環位址（127.0.0.1 / localhost）",
      consentExpired: "本次授權預覽已過期，請重新貼上或喚起授權連結",
      httpInitFailed: "無法初始化網路請求用戶端，請檢查本機代理設定後重試",
    },
  },
  keyConcurrency: {
    active: "並行 {{n}}",
    waiting: "排隊 {{n}}",
  },
  openaiTier: {
    label: "OpenAI 預設服務檔位",
    hint: "影響使用該 Key 請求 OpenAI 模型時的預設回應速率與計費倍率（實際倍率以模型定價為準）",
    tierDefault: "標準",
    tierPriority: "Priority（2×）",
    tierUltrafast: "UltraFast（3×~6×）",
  },
  aboutExtra: {
    tutorial: "使用教學",
  },
};

const en: Messages = {
  mcp: {
    sectionTitle: "MCP Connections & Tool Authorization",
    sectionSubtitle:
      "Access your LuchiKey account from AI editors over the unified MCP endpoint",
    resourceLabel: "LuchiKey MCP endpoint",
    copyResource: "Copy endpoint",
    copiedResource: "MCP endpoint copied",
    configureToolsTitle: "One-click local tool setup",
    configureToolsHint:
      "Write or update LuchiKey MCP in managed AI tools (adds oauth_resource automatically for Codex)",
    applyToolConfig: "Write config",
    applyingToolConfig: "Writing…",
    configuredBadge: "Configured",
    notConfiguredBadge: "Not configured",
    toolInstalled: "Installed {{version}}",
    toolNotDetected: "Not detected",
    configuredSuccess: "LuchiKey MCP saved to managed tool configs",
    configureFailed: "Failed to write MCP config: {{error}}",
    authorizeTitle: "Approve local tool OAuth request",
    authorizeHint:
      "Paste the MCP authorization URL printed by your tool to inspect and approve it safely.",
    openConsentButton: "Paste authorization link",
    signInToAuthorize:
      "Sign in to your LuchiKey account to inspect and approve this MCP tool authorization request.",
    dialogTitle: "MCP Tool Authorization",
    dialogDesc: "Verify the requesting client and requested permissions.",
    linkLabel: "Authorization URL (/oauth/mcp/authorize)",
    linkPlaceholder: "https://sub2api.luchikey.com/oauth/mcp/authorize?…",
    parseLink: "Inspect request",
    parsing: "Inspecting…",
    clientLabel: "Client",
    clientIdLabel: "Client ID",
    callbackLabel: "Local loopback callback",
    accountLabel: "Account",
    readOnlyLabel: "Read-only access only",
    readOnlyHint:
      "Restricts this tool to reading balance, keys, and usage with no mutations",
    readWriteNotice:
      "Without read-only mode, this tool receives read & write access to your account (including key management). Only approve trusted local clients.",
    approveAction: "Authorize",
    denyAction: "Deny",
    submitting: "Submitting…",
    deliveryDirect:
      "Authorization succeeded and was delivered to your local tool.",
    deliveryToolError:
      "Local tool callback returned an error. Check the tool output.",
    deliveryToolGoneRevoked:
      "Local tool exited before receiving the callback; the newly issued grant was automatically revoked.",
    deliveryToolGonePendingRevoke:
      "Local tool exited before receiving the callback and auto-revoke failed. Revoke the grant manually below.",
    deniedDone: "Authorization request denied.",
    grantsTitle: "Authorized connections",
    grantsEmpty: "No authorized MCP clients yet",
    scopeReadOnly: "Read-only",
    scopeReadWrite: "Read & write",
    grantCreatedAt: "Granted {{time}}",
    grantLastUsedAt: "Last used {{time}}",
    grantNeverUsed: "Never used",
    grantRevoked: "Revoked",
    grantInvalidated: "Invalidated",
    revokeAction: "Revoke",
    revokeConfirmTitle: "Revoke MCP access for “{{name}}”?",
    revokeConfirmDesc:
      "This client will immediately lose access until you authorize it again.",
    revokeConfirmButton: "Revoke",
    revokedSuccess: "Revoked MCP access for “{{name}}”",
    revokeFailed: "Failed to revoke grant: {{error}}",
    securityResetHint:
      "Note: Changing your password or login email also invalidates existing MCP grants; re-authorize your tools afterward.",
    loadFailed: "Failed to load MCP config or grants: {{error}}",
    errors: {
      grantLimit:
        "MCP grant limit reached; revoke an unused authorization and retry",
      grantNotFound:
        "MCP authorization record not found (it may already be revoked)",
      linkInvalid:
        "Invalid MCP authorization URL; check that the full URL was copied",
      redirectNotLoopback:
        "MCP callback URL must point to a local loopback address (127.0.0.1 / localhost)",
      consentExpired:
        "Authorization preview expired; paste or launch the authorization URL again",
      httpInitFailed:
        "Failed to initialize the HTTP client; check local proxy settings and try again",
    },
  },
  keyConcurrency: {
    active: "{{n}} active",
    waiting: "{{n}} queued",
  },
  openaiTier: {
    label: "OpenAI default service tier",
    hint: "Controls default speed tier and multiplier when calling OpenAI models (see model pricing for exact rates)",
    tierDefault: "Standard",
    tierPriority: "Priority (2×)",
    tierUltrafast: "UltraFast (3×~6×)",
  },
  aboutExtra: {
    tutorial: "Tutorial",
  },
};

export const MCP_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
