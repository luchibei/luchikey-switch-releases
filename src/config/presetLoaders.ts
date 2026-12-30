import type { ProviderPreset } from "./claudeProviderPresets";
import type { CodexProviderPreset } from "./codexProviderPresets";
import type { GeminiProviderPreset } from "./geminiProviderPresets";
import type { HermesProviderPreset } from "./hermesProviderPresets";
import type { McodeProviderPreset } from "./mcodeProviderPresets";
import type { OpenClawProviderPreset } from "./openclawProviderPresets";
import type { OpenCodeProviderPreset } from "./opencodeProviderPresets";
import type { PiProviderPreset } from "./piProviderPresets";
import type { ZCodeProviderPreset } from "./zcodeProviderPresets";

/**
 * 轻量元数据索引：把同步打开表单时仅需的小表（OpenCode npm 包列表、Claude 特殊
 * `modelsUrl` 覆写索引、按应用定位动态预设加载器的描述表）从 500+ KB 的预设主数组里
 * 拆出来，避免 AddProviderDialog / EditProviderDialog / ProviderForm 共享块把整套预设
 * 静态打进同一个 chunk。
 */
export const opencodeNpmPackages = [
  { value: "@ai-sdk/openai", label: "OpenAI Responses" },
  { value: "@ai-sdk/openai-compatible", label: "OpenAI Compatible" },
  { value: "@ai-sdk/anthropic", label: "Anthropic" },
  { value: "@ai-sdk/amazon-bedrock", label: "Amazon Bedrock" },
  { value: "@ai-sdk/google", label: "Google (Gemini)" },
] as const;

export const CLAUDE_PRESET_MODELS_URL_INDEX: Readonly<Record<string, string>> =
  {
    "https://api.ppio.com/anthropic": "https://api.ppio.com/openai/v1/models",
    "https://api.deepseek.com/anthropic": "https://api.deepseek.com/models",
    "https://api.lkeap.cloud.tencent.com/plan/anthropic":
      "https://tokenhub.tencentmaas.com/plan/v3/models",
    "https://api.novita.ai/anthropic":
      "https://api.novita.ai/openai/v1/models",
    "https://ai-gateway.vercel.sh/claude-code":
      "https://ai-gateway.vercel.sh/coding-agent/v1/models",
    "https://api.jiekou.ai/anthropic":
      "https://api.jiekou.ai/openai/v1/models",
    "https://api.commandcode.ai/provider":
      "https://api.commandcode.ai/provider/v1/models",
    "https://token.moi.matrixorigin.cn":
      "https://token.moi.matrixorigin.cn/v1/models?type=chat",
  };

export type DynamicPresetAppKey =
  | "claude"
  | "codex"
  | "gemini"
  | "opencode"
  | "openclaw"
  | "hermes"
  | "zcode";

export const PRESET_LOADER_INDEX: Readonly<
  Record<DynamicPresetAppKey, { idPrefix: string; chunk: string }>
> = {
  claude: { idPrefix: "claude", chunk: "claudeProviderPresets" },
  codex: { idPrefix: "codex", chunk: "codexProviderPresets" },
  gemini: { idPrefix: "gemini", chunk: "geminiProviderPresets" },
  opencode: { idPrefix: "opencode", chunk: "opencodeProviderPresets" },
  openclaw: { idPrefix: "openclaw", chunk: "openclawProviderPresets" },
  hermes: { idPrefix: "hermes", chunk: "hermesProviderPresets" },
  zcode: { idPrefix: "zcode", chunk: "zcodeProviderPresets" },
};

function createCachedLoader<T>(load: () => Promise<T>) {
  let cached: T | null = null;
  let pending: Promise<T> | null = null;

  return {
    getCached: (): T | null => cached,
    load: (): Promise<T> => {
      if (cached !== null) return Promise.resolve(cached);
      pending ??= load()
        .then((value) => {
          cached = value;
          return value;
        })
        .catch((error) => {
          pending = null;
          throw error;
        });
      return pending;
    },
  };
}

const claudeLoader = createCachedLoader<ProviderPreset[]>(() =>
  import("./claudeProviderPresets").then((m) => m.providerPresets),
);
const codexLoader = createCachedLoader<CodexProviderPreset[]>(() =>
  import("./codexProviderPresets").then((m) => m.codexProviderPresets),
);
const geminiLoader = createCachedLoader<GeminiProviderPreset[]>(() =>
  import("./geminiProviderPresets").then((m) => m.geminiProviderPresets),
);
const opencodeLoader = createCachedLoader<OpenCodeProviderPreset[]>(() =>
  import("./opencodeProviderPresets").then((m) => m.opencodeProviderPresets),
);
const openclawLoader = createCachedLoader<OpenClawProviderPreset[]>(() =>
  import("./openclawProviderPresets").then((m) => m.openclawProviderPresets),
);
const hermesLoader = createCachedLoader<HermesProviderPreset[]>(() =>
  import("./hermesProviderPresets").then((m) => m.hermesProviderPresets),
);
const zcodeLoader = createCachedLoader<ZCodeProviderPreset[]>(() =>
  import("./zcodeProviderPresets").then((m) => m.zcodeProviderPresets),
);
const mcodeLoader = createCachedLoader<McodeProviderPreset[]>(() =>
  import("./mcodeProviderPresets").then((m) => m.mcodeProviderPresets),
);
const piLoader = createCachedLoader<PiProviderPreset[]>(() =>
  import("./piProviderPresets").then((m) => m.piProviderPresets),
);

export const loadClaudePresets = claudeLoader.load;
export const getCachedClaudePresets = claudeLoader.getCached;

export const loadCodexPresets = codexLoader.load;
export const getCachedCodexPresets = codexLoader.getCached;

export const loadGeminiPresets = geminiLoader.load;
export const getCachedGeminiPresets = geminiLoader.getCached;

export const loadOpencodePresets = opencodeLoader.load;
export const getCachedOpencodePresets = opencodeLoader.getCached;

export const loadOpenclawPresets = openclawLoader.load;
export const getCachedOpenclawPresets = openclawLoader.getCached;

export const loadHermesPresets = hermesLoader.load;
export const getCachedHermesPresets = hermesLoader.getCached;

export const loadZcodePresets = zcodeLoader.load;
export const getCachedZcodePresets = zcodeLoader.getCached;

export const loadMcodePresets = mcodeLoader.load;
export const getCachedMcodePresets = mcodeLoader.getCached;

export const loadPiPresets = piLoader.load;
export const getCachedPiPresets = piLoader.getCached;

/**
 * 同步查询 Claude 预设的 `modelsUrl` 覆写：已加载完整预设时优先查完整预设，未加载时
 * 走轻量静态索引，既不引入 `claudeProviderPresets` 同步依赖，也不增加拉模型前的等待。
 */
export function findClaudePresetModelsUrl(baseUrl: string): string | undefined {
  const cached = getCachedClaudePresets();
  if (cached) {
    const matched = cached.find((preset) => {
      const env = (preset.settingsConfig as { env?: Record<string, string> })
        ?.env;
      return env?.ANTHROPIC_BASE_URL === baseUrl;
    });
    if (matched?.modelsUrl) return matched.modelsUrl;
  }
  return CLAUDE_PRESET_MODELS_URL_INDEX[baseUrl];
}
