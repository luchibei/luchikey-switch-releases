import {
  EDITION,
  RELAY_DEFAULT_MODELS,
  codexContextWindow,
} from "@/config/edition";
import {
  isModelAllowedByList,
  resolveAllowedModelFallback,
} from "@/lib/api/relayKeyEdit";
import { allowedModelsPermitCodexImage } from "@/lib/luchikey/keyTools";
import { CODEX_IMAGE_EXTENSION_HEADERS_LINE } from "@/utils/codexConfigUtils";
import { buildRelayCodexCatalogUrl } from "@/utils/codexRelayCatalog";
import {
  cleanCmdValue,
  cleanEnvValue,
  envLines,
  type KeyEndpoints,
  type SnippetShell,
} from "./keySnippets";
import type { ElsewhereClientId } from "./keySnippetClients";

export const CODEX_ASTRA_MODEL = "gpt-6.3-astra";
const CODEX_LOCAL_CATALOG_PATH = "~/.codex/codex-models.json";

export type CodexTransportMode = "ws" | "http";
export type CodexCatalogMode = "remote" | "file";

export interface SnippetBlockLabels {
  envVars: string;
  codexAuthLegacy: string;
  tempUseOnly: string;
  geminiModelComment: string;
  curlListModels: string;
  curlChat: string;
  pythonSdk: string;
  nodeSdk: string;
  codexQuickSetup?: string;
  imageSummary?: string;
  imageCurl?: string;
  imagePython?: string;
  imageNode?: string;
}

const DEFAULT_SNIPPET_BLOCK_LABELS: Required<SnippetBlockLabels> = {
  envVars: "环境变量",
  codexAuthLegacy: "auth.json（旧版兼容）",
  tempUseOnly: "只是临时用",
  geminiModelComment: "可换成其他 Gemini 模型",
  curlListModels: "curl 测试（列出模型）",
  curlChat: "curl 对话",
  pythonSdk: "Python（openai SDK）",
  nodeSdk: "Node.js（openai SDK）",
  codexQuickSetup: "一键写入脚本",
  imageSummary: "OpenAI 兼容生图配置",
  imageCurl: "生图 API 请求",
  imagePython: "Python（images.generate）",
  imageNode: "Node.js（images.generate）",
};

export interface SnippetBlock {
  id: string;
  title: string;
  filePath?: string;
  code: string;
  copyCode: string;
  usesShell?: boolean;
}

const RECOMMENDED_MODELS: Record<string, string> = {
  openai: `${RELAY_DEFAULT_MODELS.codex}, ${CODEX_ASTRA_MODEL}`,
  anthropic: "claude-sonnet-5-5, claude-opus-5-5",
  gemini: "gemini-3.8-flash, gemini-4-hydrogen",
  antigravity: "claude-sonnet-4-6, gemini-3.8-flash",
  grok: "grok-4.7, grok-build-0.1",
  deepseek: "deepseek-v4-pro",
  minimax: "MiniMax-M3",
  kimi: "kimi-k2.5",
  zhipu: "glm-4.7",
  composite: `${RELAY_DEFAULT_MODELS.codex}, claude-sonnet-5-5, gemini-3.8-flash`,
};

const PRIMARY_MODEL: Record<string, string> = {
  openai: RELAY_DEFAULT_MODELS.codex,
  anthropic: "claude-sonnet-5-5",
  gemini: "gemini-3.8-flash",
  antigravity: "claude-sonnet-4-6",
  grok: "grok-4.7",
  deepseek: "deepseek-v4-pro",
  minimax: "MiniMax-M3",
  kimi: "kimi-k2.5",
  zhipu: "glm-4.7",
  composite: RELAY_DEFAULT_MODELS.codex,
};

function claudePath(shell: SnippetShell): string {
  return shell === "bash"
    ? "~/.claude/settings.json"
    : "%USERPROFILE%\\.claude\\settings.json";
}

function codexPath(shell: SnippetShell, file: string): string {
  return shell === "bash"
    ? `~/.codex/${file}`
    : `%USERPROFILE%\\.codex\\${file}`;
}

function resolveExampleModel(
  preferred: string,
  allowedModels?: readonly string[] | null,
  verifiedModels?: readonly string[] | null,
): string {
  const candidates =
    verifiedModels && verifiedModels.length > 0
      ? verifiedModels
      : [
          RELAY_DEFAULT_MODELS.codex,
          CODEX_ASTRA_MODEL,
          "claude-sonnet-5-5",
          "claude-opus-5-5",
          "gemini-3.8-flash",
          "gemini-4-hydrogen",
          "grok-4.7",
        ];
  return resolveAllowedModelFallback(preferred, allowedModels, candidates);
}

function resolveRecommendedModelsText(
  norm: string,
  allowedModels?: readonly string[] | null,
  verifiedModels?: readonly string[] | null,
): string {
  const allowed = (allowedModels ?? []).map((m) => m.trim()).filter(Boolean);
  if (verifiedModels && verifiedModels.length > 0) {
    const filtered =
      allowed.length > 0
        ? verifiedModels.filter((m) => isModelAllowedByList(m, allowed))
        : verifiedModels;
    if (filtered.length > 0) return filtered.slice(0, 6).join(", ");
  }
  if (allowed.length > 0) {
    const concrete = allowed.filter((m) => !m.includes("*"));
    if (concrete.length > 0) return concrete.slice(0, 6).join(", ");
  }
  return RECOMMENDED_MODELS[norm] ?? RELAY_DEFAULT_MODELS.codex;
}

const OPENCODE_SOL_ASTRA_OPTIONS = {
  limit: { context: 1050000, output: 128000 },
  options: { store: false },
  variants: {
    low: {},
    medium: {},
    high: {},
    xhigh: {},
    max: {},
  },
};

const OPENCODE_OPENAI_MODELS: Record<string, Record<string, unknown>> = {
  "gpt-6.2-sol": {
    name: "GPT-6.2 Sol",
    ...OPENCODE_SOL_ASTRA_OPTIONS,
    limit: {
      context: codexContextWindow("gpt-6.2-sol") ?? 272000,
      output: 128000,
    },
  },
  "gpt-6.3-astra": {
    name: "GPT-6.3 Astra",
    ...OPENCODE_SOL_ASTRA_OPTIONS,
  },
  "gpt-5.4": {
    name: "GPT-5.4",
    limit: { context: 1050000, output: 128000 },
    options: { store: false },
    variants: { low: {}, medium: {}, high: {}, xhigh: {} },
  },
};

const OPENCODE_ANTHROPIC_MODELS: Record<string, Record<string, unknown>> = {
  "claude-sonnet-5-5": {
    name: "Claude Sonnet 5.5",
    limit: { context: 1000000, output: 128000 },
    modalities: { input: ["text", "image", "pdf"], output: ["text"] },
    options: { thinking: { type: "adaptive" }, effort: "high" },
    variants: {
      low: { effort: "low" },
      medium: { effort: "medium" },
      high: { effort: "high" },
      xhigh: { effort: "xhigh" },
      max: { effort: "max" },
    },
  },
  "claude-opus-5-5": {
    name: "Claude Opus 5.5",
    limit: { context: 1000000, output: 128000 },
    modalities: { input: ["text", "image", "pdf"], output: ["text"] },
    options: { thinking: { type: "adaptive" }, effort: "medium" },
    variants: {
      low: { effort: "low" },
      medium: { effort: "medium" },
      high: { effort: "high" },
      xhigh: { effort: "xhigh" },
      max: { effort: "max" },
    },
  },
};

const OPENCODE_GEMINI_MODELS: Record<string, Record<string, unknown>> = {
  "gemini-3.8-flash": {
    name: "Gemini 3.8 Flash",
    limit: { context: 1048576, output: 65536 },
    modalities: { input: ["text", "image", "pdf"], output: ["text"] },
  },
  "gemini-4-hydrogen": {
    name: "Gemini 4 Hydrogen",
    limit: { context: 1048576, output: 65536 },
    modalities: { input: ["text", "image", "pdf"], output: ["text"] },
    options: { thinkingConfig: { includeThoughts: true } },
  },
  "gemini-4-carbon": {
    name: "Gemini 4 Carbon",
    limit: { context: 1048576, output: 65536 },
    modalities: { input: ["text", "image", "pdf"], output: ["text"] },
    options: { thinkingConfig: { includeThoughts: true } },
  },
};

const OPENCODE_ANTIGRAVITY_CLAUDE_MODELS: Record<
  string,
  Record<string, unknown>
> = {
  "claude-sonnet-4-6": {
    name: "Claude 4.6 Sonnet",
    limit: { context: 200000, output: 64000 },
    modalities: { input: ["text", "image", "pdf"], output: ["text"] },
    options: { thinking: { budgetTokens: 24576, type: "enabled" } },
  },
  "claude-opus-4-6-thinking": {
    name: "Claude 4.6 Opus (Thinking)",
    limit: { context: 200000, output: 128000 },
    modalities: { input: ["text", "image", "pdf"], output: ["text"] },
    options: { thinking: { budgetTokens: 24576, type: "enabled" } },
  },
};

const OPENCODE_GROK_MODELS: Record<string, Record<string, unknown>> = {
  "grok-4.7": {
    name: "Grok 4.7",
    limit: { context: 500000, output: 64000 },
  },
  "grok-build-0.1": {
    name: "Grok Build 0.1",
    limit: { context: 256000, output: 64000 },
  },
};

function buildFallbackOpenCodeModel(
  id: string,
  platform: string,
): Record<string, unknown> {
  if (platform === "gemini" || platform === "antigravity-gemini") {
    return {
      name: id,
      limit: { context: 1048576, output: 65536 },
      modalities: { input: ["text", "image", "pdf"], output: ["text"] },
    };
  }
  if (platform === "anthropic" || platform === "antigravity-claude") {
    return {
      name: id,
      limit: { context: 1000000, output: 64000 },
      modalities: { input: ["text", "image", "pdf"], output: ["text"] },
    };
  }
  if (platform === "grok") {
    return {
      name: id,
      limit: { context: 256000, output: 64000 },
    };
  }
  return {
    name: id,
    limit: { context: 272000, output: 64000 },
    options: { store: false },
  };
}

function filterOpenCodeCatalog(
  catalog: Record<string, Record<string, unknown>>,
  platform: string,
  allowedModels?: readonly string[] | null,
): Record<string, Record<string, unknown>> {
  const allowed = (allowedModels ?? []).map((m) => m.trim()).filter(Boolean);
  if (allowed.length === 0) return catalog;
  const filtered: Record<string, Record<string, unknown>> = {};
  for (const [id, meta] of Object.entries(catalog)) {
    if (isModelAllowedByList(id, allowed)) {
      filtered[id] = meta;
    }
  }
  for (const entry of allowed) {
    if (!entry.includes("*") && !(entry in filtered)) {
      filtered[entry] = buildFallbackOpenCodeModel(entry, platform);
    }
  }
  return Object.keys(filtered).length > 0 ? filtered : catalog;
}

function openCodeConfig(
  platform: string,
  endpoints: KeyEndpoints,
  key: string,
  allowedModels?: readonly string[] | null,
): string {
  const norm = platform.trim().toLowerCase() || "openai";
  const isGemini = norm === "gemini" || norm === "antigravity-gemini";
  const isAnthropic = norm === "anthropic" || norm === "antigravity-claude";
  const isOpenAi = norm === "openai";

  const npm = isAnthropic
    ? "@ai-sdk/anthropic"
    : isGemini
      ? "@ai-sdk/google"
      : isOpenAi
        ? undefined
        : "@ai-sdk/openai-compatible";

  const baseURL = isGemini
    ? endpoints.gemini
    : isAnthropic
      ? endpoints.anthropic
      : endpoints.openai;

  const providerKey =
    norm === "anthropic" ||
    norm === "openai" ||
    norm === "gemini" ||
    norm === "grok" ||
    norm === "antigravity-claude" ||
    norm === "antigravity-gemini"
      ? norm
      : `luchikey-${norm}`;

  let rawCatalog: Record<string, Record<string, unknown>>;
  if (norm === "openai") {
    rawCatalog = OPENCODE_OPENAI_MODELS;
  } else if (norm === "anthropic") {
    rawCatalog = OPENCODE_ANTHROPIC_MODELS;
  } else if (norm === "gemini" || norm === "antigravity-gemini") {
    rawCatalog = OPENCODE_GEMINI_MODELS;
  } else if (norm === "antigravity-claude") {
    rawCatalog = OPENCODE_ANTIGRAVITY_CLAUDE_MODELS;
  } else if (norm === "grok") {
    rawCatalog = OPENCODE_GROK_MODELS;
  } else {
    const fallbackId = PRIMARY_MODEL[norm] ?? RELAY_DEFAULT_MODELS.codex;
    rawCatalog = { [fallbackId]: buildFallbackOpenCodeModel(fallbackId, norm) };
  }

  const models = filterOpenCodeCatalog(rawCatalog, norm, allowedModels);

  const providerEntry: Record<string, unknown> = {
    ...(npm ? { npm } : {}),
    ...(norm === "antigravity-claude" ? { name: "Antigravity (Claude)" } : {}),
    ...(norm === "antigravity-gemini" ? { name: "Antigravity (Gemini)" } : {}),
    ...(norm === "grok" ? { name: "Grok via LuchiKey" } : {}),
    options: {
      baseURL,
      apiKey: cleanEnvValue(key),
    },
    models,
  };

  const doc: Record<string, unknown> = {
    $schema: "https://opencode.ai/config.json",
    provider: {
      [providerKey]: providerEntry,
    },
    ...(isOpenAi && {
      agent: {
        build: { options: { store: false } },
        plan: { options: { store: false } },
      },
    }),
  };
  return JSON.stringify(doc, null, 2);
}

/** 构造 Codex 本地模型目录 JSON（用于 `model_catalog_json` 本地模式） */
export function buildCodexCatalogJson(
  models: readonly string[] = [
    RELAY_DEFAULT_MODELS.codex,
    CODEX_ASTRA_MODEL,
    "gpt-5.4",
  ],
): string {
  const unique = [...new Set(models.map((m) => m.trim()).filter(Boolean))];
  return JSON.stringify(
    {
      models: unique.map((slug) => ({
        slug,
        display_name: slug,
        context_window: codexContextWindow(slug) ?? 272000,
        supported_in_api: true,
      })),
    },
    null,
    2,
  );
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/** 生成一键写入 `~/.codex/config.toml` 的终端脚本（PowerShell / CMD / Bash） */
export function buildCodexQuickSetupScript(
  shell: SnippetShell,
  configToml: string,
): string {
  if (shell === "powershell") {
    return [
      `$dir = Join-Path $env:USERPROFILE ".codex"`,
      `New-Item -ItemType Directory -Force -Path $dir | Out-Null`,
      `$toml = @'`,
      configToml,
      `'@`,
      `[System.IO.File]::WriteAllText((Join-Path $dir "config.toml"), $toml, [System.Text.UTF8Encoding]::new($false))`,
    ].join("\n");
  }
  if (shell === "cmd") {
    const b64 = encodeUtf8Base64(configToml);
    return [
      `mkdir "%USERPROFILE%\\.codex" 2>nul`,
      `powershell -NoProfile -Command "$dir=Join-Path $env:USERPROFILE '.codex'; [System.IO.File]::WriteAllText((Join-Path $dir 'config.toml'), [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')), [System.Text.UTF8Encoding]::new($false))"`,
    ].join("\n");
  }
  return [
    `mkdir -p ~/.codex`,
    `cat <<'EOF' > ~/.codex/config.toml`,
    configToml,
    `EOF`,
  ].join("\n");
}

function curlChatCode(
  shell: SnippetShell,
  endpoints: KeyEndpoints,
  key: string,
  model: string,
): string {
  const url = `${endpoints.openai}/chat/completions`;
  if (shell === "cmd") {
    const cleanUrl = cleanCmdValue(url);
    const cleanKey = cleanCmdValue(key);
    const cleanModel = cleanCmdValue(model).replace(/["\\]/g, "");
    return [
      `curl "${cleanUrl}" ^`,
      `  -H "Content-Type: application/json" ^`,
      `  -H "Authorization: Bearer ${cleanKey}" ^`,
      `  -d "{\\"model\\":\\"${cleanModel}\\",\\"messages\\":[{\\"role\\":\\"user\\",\\"content\\":\\"Hi\\"}]}"`,
    ].join("\n");
  }
  const bin = shell === "powershell" ? "curl.exe" : "curl";
  const cont = shell === "powershell" ? "`" : "\\";
  const body = JSON.stringify({
    model,
    messages: [{ role: "user", content: "Hi" }],
  });
  return [
    `${bin} "${cleanEnvValue(url)}" ${cont}`,
    `  -H "Content-Type: application/json" ${cont}`,
    `  -H "Authorization: Bearer ${cleanEnvValue(key)}" ${cont}`,
    `  -d '${body}'`,
  ].join("\n");
}

export function buildClientBlocks(
  client: ElsewhereClientId,
  platform: string,
  endpoints: KeyEndpoints,
  shownKey: string,
  fullKey: string,
  shell: SnippetShell,
  options: {
    allowImageGeneration?: boolean;
    allowedModels?: readonly string[] | null;
    verifiedModels?: readonly string[] | null;
    codexTransport?: CodexTransportMode;
    codexModel?: string;
    codexCatalogMode?: CodexCatalogMode;
    labels?: Partial<SnippetBlockLabels>;
  } = {},
): SnippetBlock[] {
  const norm = platform.trim().toLowerCase() || "openai";
  const allowedModels = options.allowedModels;
  const verifiedModels = options.verifiedModels;
  const model = resolveExampleModel(
    PRIMARY_MODEL[norm] ?? RELAY_DEFAULT_MODELS.codex,
    allowedModels,
    verifiedModels,
  );
  const recModels = resolveRecommendedModelsText(
    norm,
    allowedModels,
    verifiedModels,
  );
  const labels: Required<SnippetBlockLabels> = {
    ...DEFAULT_SNIPPET_BLOCK_LABELS,
    ...options.labels,
  };

  switch (client) {
    case "claudeCode": {
      const hasRestriction = (allowedModels ?? []).some((m) => m.trim());
      const claudeModel = hasRestriction
        ? resolveExampleModel(
            PRIMARY_MODEL[norm] ?? "claude-sonnet-5-5",
            allowedModels,
            verifiedModels,
          )
        : undefined;
      const envFor = (k: string) =>
        envLines(shell, [
          ["ANTHROPIC_BASE_URL", endpoints.anthropic],
          ["ANTHROPIC_AUTH_TOKEN", k],
          ...(claudeModel ? ([["ANTHROPIC_MODEL", claudeModel]] as const) : []),
          ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"],
        ]);
      const settingsFor = (k: string) =>
        JSON.stringify(
          {
            $schema: "https://json.schemastore.org/claude-code-settings.json",
            env: {
              ANTHROPIC_BASE_URL: endpoints.anthropic,
              ANTHROPIC_AUTH_TOKEN: cleanEnvValue(k),
              ...(claudeModel ? { ANTHROPIC_MODEL: claudeModel } : {}),
              CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
            },
          },
          null,
          2,
        );
      return [
        {
          id: "claude-env",
          title: labels.envVars,
          code: envFor(shownKey),
          copyCode: envFor(fullKey),
          usesShell: true,
        },
        {
          id: "claude-settings",
          title: "settings.json",
          filePath: claudePath(shell),
          code: settingsFor(shownKey),
          copyCode: settingsFor(fullKey),
        },
      ];
    }

    case "codex": {
      const preferredCodex = options.codexModel ?? RELAY_DEFAULT_MODELS.codex;
      const codexModel = resolveExampleModel(
        preferredCodex,
        allowedModels,
        verifiedModels,
      );
      const contextWindow = codexContextWindow(codexModel);
      const baseUrl = endpoints.openai.replace(/\/+$/, "");
      const allowImage =
        options.allowImageGeneration !== false &&
        allowedModelsPermitCodexImage(allowedModels);
      const useWs = (options.codexTransport ?? "ws") === "ws";
      const remoteCatalog = (options.codexCatalogMode ?? "remote") === "remote";
      const codexCatalogUrl =
        buildRelayCodexCatalogUrl(baseUrl, codexModel, {
          pinModel: Boolean(allowedModels?.some((m) => m.trim())),
        }) ?? `${baseUrl}/models?format=codex`;
      const tomlFor = (k: string) =>
        [
          `model_provider = "OpenAI"`,
          `model = ${JSON.stringify(codexModel)}`,
          `review_model = ${JSON.stringify(codexModel)}`,
          `web_search = "live"`,
          ...(contextWindow ? [`model_context_window = ${contextWindow}`] : []),
          ...(!remoteCatalog
            ? [
                `model_catalog_json = ${JSON.stringify(CODEX_LOCAL_CATALOG_PATH)}`,
              ]
            : []),
          ``,
          `[sandbox_workspace_write]`,
          `network_access = true`,
          ``,
          `[model_providers.OpenAI]`,
          `name = ${JSON.stringify(EDITION.relayName)}`,
          `base_url = ${JSON.stringify(baseUrl)}`,
          ...(remoteCatalog
            ? [`model_catalog_url = ${JSON.stringify(codexCatalogUrl)}`]
            : []),
          `wire_api = "responses"`,
          ...(useWs ? [`supports_websockets = true`] : []),
          `requires_openai_auth = false`,
          `experimental_bearer_token = ${JSON.stringify(cleanEnvValue(k))}`,
          ...(allowImage ? [CODEX_IMAGE_EXTENSION_HEADERS_LINE] : []),
          ``,
          `[features]`,
          ...(remoteCatalog ? [`api_key_model_discovery = true`] : []),
          ...(allowImage ? [`image_generation = true`] : []),
          ...(useWs ? [`responses_websockets_v2 = true`] : []),
          `goals = true`,
        ].join("\n");
      const authFor = (k: string) =>
        JSON.stringify({ OPENAI_API_KEY: cleanEnvValue(k) }, null, 2);
      const tempEnvFor = (k: string) =>
        envLines(shell, [
          ["OPENAI_BASE_URL", endpoints.openai],
          ["OPENAI_API_KEY", k],
        ]);
      return [
        {
          id: "codex-toml",
          title: "config.toml",
          filePath: codexPath(shell, "config.toml"),
          code: tomlFor(shownKey),
          copyCode: tomlFor(fullKey),
        },
        {
          id: "codex-auth",
          title: labels.codexAuthLegacy,
          filePath: codexPath(shell, "auth.json"),
          code: authFor(shownKey),
          copyCode: authFor(fullKey),
        },
        {
          id: "codex-env",
          title: labels.tempUseOnly,
          code: tempEnvFor(shownKey),
          copyCode: tempEnvFor(fullKey),
          usesShell: true,
        },
        {
          id: "codex-quick-setup",
          title: labels.codexQuickSetup,
          code: buildCodexQuickSetupScript(shell, tomlFor(shownKey)),
          copyCode: buildCodexQuickSetupScript(shell, tomlFor(fullKey)),
          usesShell: true,
        },
      ];
    }

    case "geminiCli": {
      const geminiModel = resolveExampleModel(
        "gemini-3.8-flash",
        allowedModels,
        verifiedModels,
      );
      const comments: Readonly<Record<string, string>> =
        shell === "cmd" ? {} : { GEMINI_MODEL: labels.geminiModelComment };
      const envFor = (k: string) =>
        envLines(
          shell,
          [
            ["GOOGLE_GEMINI_BASE_URL", endpoints.anthropic],
            ["GEMINI_API_KEY", k],
            ["GEMINI_MODEL", geminiModel],
          ],
          comments,
        );
      return [
        {
          id: "gemini-env",
          title: labels.envVars,
          code: envFor(shownKey),
          copyCode: envFor(fullKey),
          usesShell: true,
        },
      ];
    }

    case "grokCli": {
      const grokModel = resolveExampleModel(
        "grok-4.7",
        allowedModels,
        verifiedModels,
      );
      const envFor = (k: string) =>
        envLines(shell, [
          ["GROK_MODELS_BASE_URL", endpoints.openai],
          ["XAI_API_KEY", k],
        ]);
      const toml = [
        `[endpoints]`,
        `models_base_url = "${cleanEnvValue(endpoints.openai)}"`,
        ``,
        `[auth]`,
        `preferred_method = "api_key"`,
        ``,
        `[model.${JSON.stringify(grokModel)}]`,
        `model = ${JSON.stringify(grokModel)}`,
        `env_key = "XAI_API_KEY"`,
        `api_backend = "responses"`,
        `context_window = 500000`,
        `supports_backend_search = true`,
        ``,
        `[models]`,
        `default = ${JSON.stringify(grokModel)}`,
      ].join("\n");
      return [
        {
          id: "grok-env",
          title: labels.envVars,
          code: envFor(shownKey),
          copyCode: envFor(fullKey),
          usesShell: true,
        },
        {
          id: "grok-toml",
          title: "config.toml",
          filePath: "~/.grok/config.toml",
          code: toml,
          copyCode: toml,
        },
      ];
    }

    case "cursor": {
      const block = (k: string) =>
        [
          `Override OpenAI Base URL: ${endpoints.openai}`,
          `OpenAI API Key: ${cleanEnvValue(k)}`,
          `Recommended Models: ${recModels}`,
        ].join("\n");
      return [
        {
          id: "cursor-settings",
          title: "Cursor → Settings → Models",
          code: block(shownKey),
          copyCode: block(fullKey),
        },
      ];
    }

    case "windsurf": {
      const block = (k: string) =>
        [
          `Base URL: ${endpoints.openai}`,
          `API Key: ${cleanEnvValue(k)}`,
          `Model IDs: ${recModels}`,
        ].join("\n");
      return [
        {
          id: "windsurf-settings",
          title: "Windsurf → Settings → Custom Provider",
          code: block(shownKey),
          copyCode: block(fullKey),
        },
      ];
    }

    case "cline": {
      const blocks: SnippetBlock[] = [];
      if (norm === "gemini") {
        const geminiModel = resolveExampleModel(
          "gemini-3.8-flash",
          allowedModels,
          verifiedModels,
        );
        const g = (k: string) =>
          [
            `API Provider: Google Gemini`,
            `Custom Base URL: ${endpoints.anthropic}`,
            `Gemini API Key: ${cleanEnvValue(k)}`,
            `Model ID: ${geminiModel}`,
          ].join("\n");
        blocks.push({
          id: "cline-gemini",
          title: "Google Gemini",
          code: g(shownKey),
          copyCode: g(fullKey),
        });
      } else if (norm === "anthropic" || norm === "antigravity") {
        const a = (k: string) =>
          [
            `API Provider: Anthropic`,
            `Custom Base URL: ${endpoints.anthropic}`,
            `Anthropic API Key: ${cleanEnvValue(k)}`,
            `Model ID: ${model}`,
          ].join("\n");
        blocks.push({
          id: "cline-anthropic",
          title: "Anthropic",
          code: a(shownKey),
          copyCode: a(fullKey),
        });
      }
      const oai = (k: string) =>
        [
          `API Provider: OpenAI Compatible`,
          `Base URL: ${endpoints.openai}`,
          `API Key: ${cleanEnvValue(k)}`,
          `Model ID: ${model}`,
        ].join("\n");
      blocks.push({
        id: "cline-openai",
        title: "OpenAI Compatible",
        code: oai(shownKey),
        copyCode: oai(fullKey),
      });
      return blocks;
    }

    case "cherryStudio": {
      const providerType =
        norm === "gemini"
          ? "gemini"
          : norm === "anthropic"
            ? "anthropic"
            : "openai";
      const apiHost =
        norm === "gemini" || norm === "anthropic"
          ? endpoints.anthropic
          : endpoints.openai;
      const cherry = (k: string) =>
        [
          `Provider Type: ${providerType}`,
          `API Host: ${apiHost}`,
          `API Key: ${cleanEnvValue(k)}`,
          `Model IDs: ${recModels}`,
        ].join("\n");
      return [
        {
          id: "cherry-fields",
          title: "Cherry Studio",
          code: cherry(shownKey),
          copyCode: cherry(fullKey),
        },
      ];
    }

    case "openCode":
      if (norm === "antigravity") {
        return [
          {
            id: "opencode-antigravity-claude",
            title: "opencode.json (Claude)",
            filePath: "opencode.json",
            code: openCodeConfig(
              "antigravity-claude",
              endpoints,
              shownKey,
              allowedModels,
            ),
            copyCode: openCodeConfig(
              "antigravity-claude",
              endpoints,
              fullKey,
              allowedModels,
            ),
          },
          {
            id: "opencode-antigravity-gemini",
            title: "opencode.json (Gemini)",
            filePath: "opencode.json",
            code: openCodeConfig(
              "antigravity-gemini",
              endpoints,
              shownKey,
              allowedModels,
            ),
            copyCode: openCodeConfig(
              "antigravity-gemini",
              endpoints,
              fullKey,
              allowedModels,
            ),
          },
        ];
      }
      return [
        {
          id: "opencode-json",
          title: "opencode.json",
          filePath: "opencode.json",
          code: openCodeConfig(norm, endpoints, shownKey, allowedModels),
          copyCode: openCodeConfig(norm, endpoints, fullKey, allowedModels),
        },
      ];

    case "imageApi": {
      const preferredImageModel =
        norm === "gemini" || norm === "antigravity"
          ? "gemini-3.1-flash-image"
          : norm === "grok"
            ? "grok-imagine-image-2.0"
            : "gpt-image-2.6-flare";
      const imageModel = resolveAllowedModelFallback(
        preferredImageModel,
        allowedModels,
        [
          "gpt-image-2.6-flare",
          "gpt-image-2.6-sunburst",
          "gemini-3.1-flash-image",
          "grok-imagine-image-2.0",
        ],
      );
      const imagePayload = JSON.stringify({
        model: imageModel,
        prompt: "Clean studio product shot on white background",
        size: "1024x1024",
        n: 1,
      });
      const summaryFor = (k: string) =>
        [
          `Base URL = ${endpoints.openai}`,
          `API Key = ${cleanEnvValue(k)}`,
          `Image Model = ${imageModel}`,
          `Endpoints = ${endpoints.openai}/images/generations , ${endpoints.openai}/images/edits`,
          `Async Task = POST ${endpoints.openai}/images/generations/async -> GET ${endpoints.openai}/images/tasks/{task_id}`,
        ].join("\n");
      const curlFor = (k: string) => {
        const url = `${endpoints.openai}/images/generations`;
        if (shell === "cmd") {
          const cleanImageModel = cleanCmdValue(imageModel).replace(
            /["\\]/g,
            "",
          );
          return [
            `curl -X POST "${cleanCmdValue(url)}" ^`,
            `  -H "Authorization: Bearer ${cleanCmdValue(k)}" ^`,
            `  -H "Content-Type: application/json" ^`,
            `  -d "{\\"model\\":\\"${cleanImageModel}\\",\\"prompt\\":\\"Clean studio product shot\\",\\"size\\":\\"1024x1024\\",\\"n\\":1}"`,
          ].join("\n");
        }
        if (shell === "powershell") {
          return [
            `$headers = @{ Authorization = "Bearer ${cleanEnvValue(k)}" }`,
            `$body = @'\n${imagePayload}\n'@`,
            `Invoke-RestMethod -Method Post -Uri "${cleanEnvValue(url)}" -Headers $headers -ContentType "application/json; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes($body))`,
          ].join("\n");
        }
        return [
          `curl -X POST "${cleanEnvValue(url)}" \\`,
          `  -H "Authorization: Bearer ${cleanEnvValue(k)}" \\`,
          `  -H "Content-Type: application/json" \\`,
          `  -d '${imagePayload}'`,
        ].join("\n");
      };
      const pyFor = (k: string) =>
        [
          "from openai import OpenAI",
          "",
          `client = OpenAI(base_url=${JSON.stringify(cleanEnvValue(endpoints.openai))}, api_key=${JSON.stringify(cleanEnvValue(k))})`,
          "img = client.images.generate(",
          `    model=${JSON.stringify(imageModel)},`,
          '    prompt="Clean studio product shot",',
          '    size="1024x1024",',
          ")",
          "print(img.data[0].url or len(img.data[0].b64_json or ''))",
        ].join("\n");
      const nodeFor = (k: string) =>
        [
          'import OpenAI from "openai";',
          "",
          `const client = new OpenAI({ baseURL: ${JSON.stringify(cleanEnvValue(endpoints.openai))}, apiKey: ${JSON.stringify(cleanEnvValue(k))} });`,
          "const img = await client.images.generate({",
          `  model: ${JSON.stringify(imageModel)},`,
          '  prompt: "Clean studio product shot",',
          '  size: "1024x1024",',
          "});",
          "console.log(img.data?.[0]?.url || img.data?.[0]?.b64_json?.slice(0, 64));",
        ].join("\n");
      return [
        {
          id: "image-summary",
          title: labels.imageSummary,
          code: summaryFor(shownKey),
          copyCode: summaryFor(fullKey),
        },
        {
          id: "image-curl",
          title: labels.imageCurl,
          code: curlFor(shownKey),
          copyCode: curlFor(fullKey),
          usesShell: true,
        },
        {
          id: "image-python",
          title: labels.imagePython,
          code: pyFor(shownKey),
          copyCode: pyFor(fullKey),
        },
        {
          id: "image-node",
          title: labels.imageNode,
          code: nodeFor(shownKey),
          copyCode: nodeFor(fullKey),
        },
      ];
    }

    case "code": {
      const bin = shell === "powershell" ? "curl.exe" : "curl";
      const modelsCurl = (k: string) =>
        shell === "cmd"
          ? `curl "${cleanCmdValue(`${endpoints.openai}/models`)}" -H "Authorization: Bearer ${cleanCmdValue(k)}"`
          : `${bin} "${cleanEnvValue(`${endpoints.openai}/models`)}" -H "Authorization: Bearer ${cleanEnvValue(k)}"`;
      const py = (k: string) =>
        [
          "from openai import OpenAI",
          "",
          "client = OpenAI(",
          `    base_url="${cleanEnvValue(endpoints.openai)}",`,
          `    api_key="${cleanEnvValue(k)}",`,
          ")",
          "res = client.chat.completions.create(",
          `    model="${model}",`,
          '    messages=[{"role": "user", "content": "Hi"}],',
          ")",
          "print(res.choices[0].message.content)",
        ].join("\n");
      const node = (k: string) =>
        [
          'import OpenAI from "openai";',
          "",
          "const client = new OpenAI({",
          `  baseURL: "${cleanEnvValue(endpoints.openai)}",`,
          `  apiKey: "${cleanEnvValue(k)}",`,
          "});",
          "const res = await client.chat.completions.create({",
          `  model: "${model}",`,
          '  messages: [{ role: "user", content: "Hi" }],',
          "});",
          "console.log(res.choices[0].message.content);",
        ].join("\n");
      return [
        {
          id: "code-curl-models",
          title: labels.curlListModels,
          code: modelsCurl(shownKey),
          copyCode: modelsCurl(fullKey),
          usesShell: true,
        },
        {
          id: "code-curl-chat",
          title: labels.curlChat,
          code: curlChatCode(shell, endpoints, shownKey, model),
          copyCode: curlChatCode(shell, endpoints, fullKey, model),
          usesShell: true,
        },
        {
          id: "code-python",
          title: labels.pythonSdk,
          code: py(shownKey),
          copyCode: py(fullKey),
        },
        {
          id: "code-node",
          title: labels.nodeSdk,
          code: node(shownKey),
          copyCode: node(fullKey),
        },
      ];
    }
  }
}
