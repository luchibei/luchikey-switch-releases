/**
 * 从各种错误对象中提取错误信息
 * @param error 错误对象
 * @returns 提取的错误信息字符串
 */
export const extractErrorMessage = (error: unknown): string => {
  if (!error) return "";
  if (typeof error === "string") {
    return error;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }

  if (typeof error === "object") {
    const errObject = error as Record<string, unknown>;

    const candidate = errObject.message ?? errObject.error ?? errObject.detail;
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate;
    }

    const payload = errObject.payload;
    if (typeof payload === "string" && payload.trim()) {
      return payload;
    }
    if (payload && typeof payload === "object") {
      const payloadObj = payload as Record<string, unknown>;
      const payloadCandidate =
        payloadObj.message ?? payloadObj.error ?? payloadObj.detail;
      if (typeof payloadCandidate === "string" && payloadCandidate.trim()) {
        return payloadCandidate;
      }
    }
  }

  return "";
};

export const translatePiProviderMutationError = (
  message: string,
  t: (key: string, options?: Record<string, unknown>) => string,
): string => {
  if (!message) return "";
  // Oh My Pi / Step Code 的后端错误本身就是 i18n key（`omp.errors.*` / `stepcode.errors.*`）。
  const familyKey = message.match(/(?:omp|stepcode)\.errors\.[A-Za-z]+/)?.[0];
  if (familyKey) return t(familyKey);

  if (
    message.includes("models.json changed") ||
    message.includes("changed outside LuchiKey") ||
    message.includes("no longer present in models.json") ||
    message.includes("another value now owns the key")
  ) {
    return t("pi.provider.writeConflict");
  }

  if (message.includes("Pi provider") && message.includes("already exists")) {
    return t("opencode.providerKeyDuplicate");
  }

  return "";
};

/**
 * Kimi 的默认模型可能在 Kimi Code 里被改过、页面上还是旧的，
 * 后端按 config.toml 现读拒绝后，把这两条英文原因换成说明。
 */
export const translateKimiProviderMutationError = (
  message: string,
  t: (key: string, options?: Record<string, unknown>) => string,
): string => {
  if (!message) return "";
  if (message.includes("Select another default model in Kimi Code")) {
    return t("kimi.error.defaultModelInUse");
  }
  if (message.includes("Update the secondary model selection in Kimi Code")) {
    return t("kimi.error.secondaryModelInUse");
  }
  return "";
};

/**
 * 将已知的 MCP 相关后端错误（通常为中文硬编码）映射为 i18n 文案
 * 采用包含式匹配，尽量稳健地覆盖不同上下文的相似消息。
 * 若无法识别，返回空字符串以便调用方回退到原始 detail 或默认 i18n。
 */
export const translateMcpBackendError = (
  message: string,
  t: (key: string, opts?: any) => string,
): string => {
  if (!message) return "";
  // Oh My Pi / Step Code 的后端错误本身就是 i18n key（`omp.errors.*` / `stepcode.errors.*`）。
  const familyKey = message.match(/(?:omp|stepcode)\.errors\.[A-Za-z]+/)?.[0];
  if (familyKey) return t(familyKey);
  const msg = String(message).trim();

  // Pi 的 MCP 规则（src-tauri/src/mcp/pi.rs）
  if (msg.includes("Pi 不支持 SSE")) {
    return t("mcp.error.piSseUnsupported");
  }
  const piName = msg.match(
    /Pi 的 MCP 服务器名只能包含字母、数字、_ 和 -：(.*)$/,
  );
  if (piName) {
    return t("mcp.error.piInvalidName", { id: piName[1] });
  }
  const piConflict = msg.match(
    /Pi 把只差 - 和 _ 的服务器名视为同一个：(.+) 与已有的 (.+) 冲突/,
  );
  if (piConflict) {
    return t("mcp.error.piNameConflict", {
      id: piConflict[1],
      other: piConflict[2],
    });
  }

  // Antigravity 的 MCP 规则（src-tauri/src/mcp/agy.rs）
  if (msg.includes("Antigravity supports stdio and streamable HTTP, not SSE")) {
    return t("mcp.error.agySseUnsupported");
  }

  // 基础字段与结构校验相关
  if (msg.includes("MCP 服务器 ID 不能为空")) {
    return t("mcp.error.idRequired");
  }
  if (
    msg.includes("MCP 服务器定义必须为 JSON 对象") ||
    msg.includes("MCP 服务器条目必须为 JSON 对象") ||
    msg.includes("MCP 服务器条目缺少 server 字段") ||
    msg.includes("MCP 服务器 server 字段必须为 JSON 对象") ||
    msg.includes("MCP 服务器连接定义必须为 JSON 对象") ||
    msg.includes("MCP 服务器 '" /* 不是对象 */) ||
    msg.includes("不是对象") ||
    msg.includes("服务器配置必须是对象") ||
    msg.includes("MCP 服务器 name 必须为字符串") ||
    msg.includes("MCP 服务器 description 必须为字符串") ||
    msg.includes("MCP 服务器 homepage 必须为字符串") ||
    msg.includes("MCP 服务器 docs 必须为字符串") ||
    msg.includes("MCP 服务器 tags 必须为字符串数组") ||
    msg.includes("MCP 服务器 enabled 必须为布尔值")
  ) {
    return t("mcp.error.jsonInvalid");
  }
  if (msg.includes("MCP 服务器 type 必须是")) {
    return t("mcp.error.jsonInvalid");
  }

  // 必填字段
  if (
    msg.includes("stdio 类型的 MCP 服务器缺少 command 字段") ||
    msg.includes("必须包含 command 字段")
  ) {
    return t("mcp.error.commandRequired");
  }
  if (
    msg.includes("http 类型的 MCP 服务器缺少 url 字段") ||
    msg.includes("sse 类型的 MCP 服务器缺少 url 字段") ||
    msg.includes("必须包含 url 字段") ||
    msg === "URL 不能为空"
  ) {
    return t("mcp.wizard.urlRequired");
  }

  // 文件解析/序列化
  if (
    msg.includes("解析 ~/.claude.json 失败") ||
    msg.includes("解析 config.toml 失败") ||
    msg.includes("无法识别的 TOML 格式") ||
    msg.includes("TOML 内容不能为空")
  ) {
    return t("mcp.error.tomlInvalid");
  }
  if (msg.includes("序列化 config.toml 失败")) {
    return t("mcp.error.tomlInvalid");
  }

  return "";
};

const TOOL_UNINSTALL_ERROR_PATTERNS: Array<{
  pattern: RegExp;
  key: string;
  params?: (match: RegExpMatchArray) => Record<string, string>;
}> = [
  {
    pattern:
      /^Cannot identify the installation of (.+?) to uninstall\. Check installations and try again\.$/,
    key: "settings.toolUninstallError.cannotIdentify",
    params: (match) => ({ tool: match[1] }),
  },
  {
    pattern: /^This CLI is managed by the desktop application\.$/,
    key: "settings.toolUninstallError.desktopManaged",
  },
  {
    pattern:
      /^Cannot automatically uninstall (.+?) at (.+)\. Use the original installer or package manager to uninstall it\.$/,
    key: "settings.toolUninstallError.cannotAutoUninstall",
    params: (match) => ({ tool: match[1], path: match[2] }),
  },
  {
    pattern:
      /^Cannot automatically uninstall (.+?): Homebrew package (.+?) is not a verified owner\. Use the original installer or package manager\.$/,
    key: "settings.toolUninstallError.unverifiedHomebrewOwner",
    params: (match) => ({ tool: match[1], package: match[2] }),
  },
  {
    pattern:
      /^Cannot find the Homebrew executable at (.+)\. Use the original package manager to uninstall this application\.$/,
    key: "settings.toolUninstallError.homebrewExecutableNotFound",
    params: (match) => ({ path: match[1] }),
  },
  {
    pattern:
      /^Installation changed since the uninstall preview\. Check installations and confirm again\.$/,
    key: "settings.toolUninstallError.changedSincePreview",
  },
  {
    pattern:
      /^Installation changed during uninstall\. Check installations and try again\.$/,
    key: "settings.toolUninstallError.changedDuringUninstall",
  },
  {
    pattern: /^Cannot verify removal of (.+?): ([\s\S]+)$/,
    key: "settings.toolUninstallError.cannotVerifyRemoval",
    params: (match) => ({ path: match[1], detail: match[2] }),
  },
  {
    pattern:
      /^(.+?) is still installed at (.+)\. Use the original installer or package manager to uninstall it\.$/,
    key: "settings.toolUninstallError.stillInstalledAt",
    params: (match) => ({ tool: match[1], path: match[2] }),
  },
  {
    pattern: /^Cannot remove (.+?): ([\s\S]+)$/,
    key: "settings.toolUninstallError.cannotRemoveFile",
    params: (match) => ({ path: match[1], detail: match[2] }),
  },
  {
    pattern: /^Refusing to remove directory (.+)$/,
    key: "settings.toolUninstallError.refusingRemoveDirectory",
    params: (match) => ({ path: match[1] }),
  },
  {
    pattern: /^Cannot start WSL uninstall: ([\s\S]+)$/,
    key: "settings.toolUninstallError.cannotStartWsl",
    params: (match) => ({ detail: match[1] }),
  },
  {
    pattern: /^Cannot inspect WSL installation: ([\s\S]+)$/,
    key: "settings.toolUninstallError.cannotInspectWsl",
    params: (match) => ({ detail: match[1] }),
  },
  {
    pattern:
      /^Cannot identify the WSL shell\. Use the original installer to uninstall it\.$/,
    key: "settings.toolUninstallError.cannotIdentifyWslShell",
  },
  {
    pattern: /^Invalid WSL shell: (.+)$/,
    key: "settings.toolUninstallError.invalidWslShell",
    params: (match) => ({ value: match[1] }),
  },
  {
    pattern: /^Invalid WSL shell flag: (.+)$/,
    key: "settings.toolUninstallError.invalidWslShellFlag",
    params: (match) => ({ value: match[1] }),
  },
  {
    pattern: /^Invalid WSL distro name: (.+)$/,
    key: "settings.toolUninstallError.invalidWslDistro",
    params: (match) => ({ value: match[1] }),
  },
  {
    pattern:
      /^Cannot identify the WSL installation(?: paths)?\. Use the original installer to uninstall it\.$/,
    key: "settings.toolUninstallError.cannotIdentifyWsl",
  },
  {
    pattern: /^Use Homebrew to uninstall this WSL application\.$/,
    key: "settings.toolUninstallError.wslUseHomebrew",
  },
  {
    pattern:
      /^Use the original installer or package manager to uninstall this WSL application\.$/,
    key: "settings.toolUninstallError.wslUseOriginalInstaller",
  },
  {
    pattern: /^Application is still installed$/,
    key: "settings.toolUninstallError.stillInstalled",
  },
  {
    pattern:
      /^(?:Uninstall requires only an uninstall plan\.|Preview the uninstall plan before confirming\.|The uninstall plan does not match the selected tool\.)$/,
    key: "settings.toolUninstallError.invalidPlan",
  },
];

export const translateToolUninstallError = (
  message: string,
  t: (key: string, options?: Record<string, unknown>) => string,
): string => {
  const msg = message.trim();
  if (!msg) return "";
  for (const { pattern, key, params } of TOOL_UNINSTALL_ERROR_PATTERNS) {
    const match = msg.match(pattern);
    if (match) {
      return params ? t(key, params(match)) : t(key);
    }
  }
  return "";
};

const PROXY_START_PREFIX_RE =
  /^(?:(?:启动代理服务器失败|启动代理服务失败|啟動代理伺服器失敗|啟動代理服務失敗|Failed to start proxy server)\s*[:：]\s*)+/i;

/** 去掉重复拼接的「启动代理服务器失败: 」前缀，避免双层报错套娃。 */
export const stripProxyStartErrorPrefix = (message: string): string => {
  if (!message) return "";
  return message.trim().replace(PROXY_START_PREFIX_RE, "").trim();
};

function resolveFallbackLang(): "zh" | "zh-TW" | "en" {
  const raw = (
    typeof document !== "undefined" ? document.documentElement.lang : ""
  ).toLowerCase();
  if (
    raw.startsWith("zh-tw") ||
    raw.startsWith("zh-hk") ||
    raw.startsWith("zh-mo") ||
    raw.startsWith("zh-hant")
  ) {
    return "zh-TW";
  }
  if (raw.startsWith("en")) return "en";
  return "zh";
}

const LOCAL_ERROR_DEFAULTS = {
  localPortInUse: {
    zh: "本地代理端口已被其他程序占用，可改用空闲端口后重试。",
    "zh-TW": "本機代理連接埠已被其他程式占用，可改用空閒連接埠後重試。",
    en: "The local proxy port is already in use by another app. Switch to a free port and retry.",
  },
  localPortInUseNumber: {
    zh: "本地代理端口 {{port}} 已被其他程序占用，可改用空闲端口后重试。",
    "zh-TW":
      "本機代理連接埠 {{port}} 已被其他程式占用，可改用空閒連接埠後重試。",
    en: "Local proxy port {{port}} is already in use by another app. Switch to a free port and retry.",
  },
  localPortPermissionDenied: {
    zh: "本地代理端口被系统保留或无权监听，可改用其他空闲端口。",
    "zh-TW": "本機代理連接埠被系統保留或無權監聽，可改用其他空閒連接埠。",
    en: "The local proxy port is reserved by the system or denied permission. Switch to another free port.",
  },
  localPermissionDenied: {
    zh: "无法写入配置文件：权限不足或被安全软件拦截，请检查文件权限后重试。",
    "zh-TW": "無法寫入設定檔：權限不足或被防毒軟體攔截，請檢查檔案權限後重試。",
    en: "Cannot write the config file due to insufficient permissions or security software blocking access.",
  },
  localFileBusy: {
    zh: "配置文件正被其他程序占用，请先关闭相关终端或编辑器后重试。",
    "zh-TW": "設定檔正被其他程式占用，請先關閉相關終端機或編輯器後重試。",
    en: "The config file is locked by another process. Close related terminals or editors and retry.",
  },
  localFileNotFound: {
    zh: "找不到目标配置文件或目录，请确认工具已安装且配置路径有效。",
    "zh-TW": "找不到目標設定檔或目錄，請確認工具已安裝且設定路徑有效。",
    en: "Target config file or directory was not found. Check that the tool is installed and its path is valid.",
  },
  localTomlParse: {
    zh: "配置文件（TOML）格式有误，请检查对应配置文件语法后重试。",
    "zh-TW": "設定檔（TOML）格式有誤，請檢查對應設定檔語法後重試。",
    en: "The TOML config file has a syntax error. Check the config file format and retry.",
  },
  localJsonParse: {
    zh: "配置文件（JSON）格式有误，请检查对应配置文件语法后重试。",
    "zh-TW": "設定檔（JSON）格式有誤，請檢查對應設定檔語法後重試。",
    en: "The JSON config file has a syntax error. Check the config file format and retry.",
  },
  localDbBusy: {
    zh: "本地配置数据库正忙，请稍候 1–2 秒后重试。",
    "zh-TW": "本機設定資料庫正忙，請稍候 1–2 秒後重試。",
    en: "Local settings database is busy. Wait a moment and try again.",
  },
  localProviderNotFound: {
    zh: "找不到目标供应商，可能已被删除，请刷新列表后重试。",
    "zh-TW": "找不到目標供應商，可能已被刪除，請重新整理清單後重試。",
    en: "Target provider was not found (it may have been deleted). Refresh and try again.",
  },
  localProviderInUse: {
    zh: "当前正在使用的供应商无法直接删除，请先切换到其他供应商。",
    "zh-TW": "目前正在使用的供應商無法直接刪除，請先切換到其他供應商。",
    en: "Cannot delete the active provider. Switch to another provider first.",
  },
  localDiskFull: {
    zh: "磁盘空间不足，无法写入配置文件，请清理空间后重试。",
    "zh-TW": "磁碟空間不足，無法寫入設定檔，請清理空間後重試。",
    en: "Not enough disk space to write the config file. Free up space and retry.",
  },
  localProxyAlreadyRunning: {
    zh: "本地代理服务已在运行中。",
    "zh-TW": "本機代理服務已在執行中。",
    en: "Local proxy server is already running.",
  },
  localProxyNotRunning: {
    zh: "本地代理服务未启动。",
    "zh-TW": "本機代理服務未啟動。",
    en: "Local proxy server is not running.",
  },
} as const;

type LocalErrorKey = keyof typeof LOCAL_ERROR_DEFAULTS;

function resolveLocalErrorText(
  key: LocalErrorKey,
  t?: (key: string, options?: Record<string, unknown>) => string,
  params?: Record<string, string>,
): string {
  const lang = resolveFallbackLang();
  let fallback: string = LOCAL_ERROR_DEFAULTS[key][lang];
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      fallback = fallback.replace(new RegExp(`\\{\\{${k}\\}\\}`, "g"), v);
    }
  }
  const fullKey = `luchikey.errors.${key}`;
  if (t) {
    const translated = t(fullKey, {
      ...(params ?? {}),
      defaultValue: fallback,
    });
    if (translated && translated !== fullKey) {
      return translated;
    }
  }
  return fallback;
}

/**
 * 将常见的本地切换 / 代理启动 / 配置文件读写 Rust 英文报错翻译为用户可读文案；
 * 无法识别时返回空字符串，供调用方回退到原始错误。
 */
export const translateLocalSwitchError = (
  message: string,
  t?: (key: string, options?: Record<string, unknown>) => string,
): string => {
  const cleaned = stripProxyStartErrorPrefix(message);
  if (!cleaned) return "";

  // 1. 端口占用（10048 / EADDRINUSE / Address already in use / BindFailed）
  if (
    /\b(?:EADDRINUSE|AddrInUse|BindFailed)\b|address already in use|only one usage of each socket address|os error (?:10048|48|98)\b|port\s*\d*\s*(?:is\s*)?(?:already\s*)?in\s*use/i.test(
      cleaned,
    )
  ) {
    const portMatch =
      cleaned.match(
        /(?:127\.0\.0\.1|0\.0\.0\.0|localhost|\[::1?\]):(\d{2,5})/i,
      ) ?? cleaned.match(/\bport\s+(\d{2,5})\b/i);
    if (portMatch?.[1]) {
      return resolveLocalErrorText("localPortInUseNumber", t, {
        port: portMatch[1],
      });
    }
    return resolveLocalErrorText("localPortInUse", t);
  }

  // 2. 端口被系统保留或无权绑定（Windows Hyper-V 10013 / WSAEACCES / bind PermissionDenied）
  if (
    /os error 10013\b|\bWSAEACCES\b/i.test(cleaned) ||
    (/(?:bind|listen|socket|port|代理)/i.test(cleaned) &&
      /\b(?:PermissionDenied|EACCES)\b|permission denied|access is denied/i.test(
        cleaned,
      ))
  ) {
    return resolveLocalErrorText("localPortPermissionDenied", t);
  }

  // 3. 文件占用 / 共享冲突（Windows os error 32 / 33, POSIX EBUSY）
  if (
    /os error (?:32|33)\b|\bEBUSY\b|sharing violation|being used by another process|The process cannot access the file|text file busy/i.test(
      cleaned,
    )
  ) {
    return resolveLocalErrorText("localFileBusy", t);
  }

  // 4. 文件权限不足（非端口类）
  if (
    /os error (?:5|13)\b|\b(?:PermissionDenied|EACCES|EPERM)\b|Access is denied|Permission denied|Operation not permitted/i.test(
      cleaned,
    )
  ) {
    return resolveLocalErrorText("localPermissionDenied", t);
  }

  // 5. TOML 解析 / 序列化失败
  if (
    /TOML parse error|toml::(?:de|ser)::Error|expected an equals|invalid TOML|failed to parse[^\n]*toml/i.test(
      cleaned,
    )
  ) {
    return resolveLocalErrorText("localTomlParse", t);
  }

  // 6. JSON 解析 / 序列化失败
  if (
    /serde_json|EOF while parsing|expected value at line \d+|trailing comma at line \d+|key must be a string at line \d+|invalid JSON|failed to parse[^\n]*json/i.test(
      cleaned,
    )
  ) {
    return resolveLocalErrorText("localJsonParse", t);
  }

  // 7. SQLite 锁忙
  if (
    /database is locked|database table is locked|SQLITE_BUSY/i.test(cleaned)
  ) {
    return resolveLocalErrorText("localDbBusy", t);
  }

  // 8. 磁盘空间不足
  if (
    /No space left on device|os error (?:28|112)\b|\bENOSPC\b|There is not enough space on the disk/i.test(
      cleaned,
    )
  ) {
    return resolveLocalErrorText("localDiskFull", t);
  }

  // 9. 文件或目录不存在
  if (
    /os error (?:2|3)\b|\bENOENT\b|No such file or directory|cannot find the (?:file|path) specified/i.test(
      cleaned,
    )
  ) {
    return resolveLocalErrorText("localFileNotFound", t);
  }

  // 10. 常见供应商 / 代理状态提示
  if (/Provider\b[^\n]*\bnot found|供应商[^\n]*不存在/i.test(cleaned)) {
    return resolveLocalErrorText("localProviderNotFound", t);
  }
  if (/Cannot delete (?:the )?current provider/i.test(cleaned)) {
    return resolveLocalErrorText("localProviderInUse", t);
  }
  if (/Proxy server is already running/i.test(cleaned)) {
    return resolveLocalErrorText("localProxyAlreadyRunning", t);
  }
  if (/Proxy server is not running/i.test(cleaned)) {
    return resolveLocalErrorText("localProxyNotRunning", t);
  }

  return "";
};

/** 提取并优先中文化本地切换/代理错误，未命中规则时保留去重前缀后的原始文本。 */
export const formatLocalSwitchError = (
  error: unknown,
  t?: (key: string, options?: Record<string, unknown>) => string,
): string => {
  const raw = stripProxyStartErrorPrefix(extractErrorMessage(error));
  if (!raw) return "";
  return translateLocalSwitchError(raw, t) || raw;
};
