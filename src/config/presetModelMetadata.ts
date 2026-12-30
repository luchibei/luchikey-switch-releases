// 把各应用预设里手工核实过的模型参数整理成 `PresetModelSource`，作为表单补全
// 模型参数时的第一优先级（见 `resolveModelMetadata`）。
// 全量通过 `presetLoaders.ts` 动态 `import()` 加载并缓存，避免把 500+ KB 预设数组
// 静态拉进共享对话框或首屏 chunk。

import {
  positiveInteger,
  stringList,
  type KnownModelMetadata,
  type PresetModelSource,
} from "@/lib/modelMetadata";
import { extractCodexBaseUrl } from "@/utils/codexConfigUtils";
import type { OpenCodeModel } from "@/types";
import {
  loadCodexPresets,
  loadHermesPresets,
  loadMcodePresets,
  loadOpenclawPresets,
  loadOpencodePresets,
  loadPiPresets,
} from "./presetLoaders";

function compact(metadata: KnownModelMetadata): KnownModelMetadata | null {
  const entries = Object.entries(metadata).filter(
    ([, value]) => value !== undefined,
  );
  return entries.length > 0
    ? (Object.fromEntries(entries) as KnownModelMetadata)
    : null;
}

function buildSources<M>(
  endpoints: (string | undefined)[],
  models: Iterable<readonly [string, M]>,
  toMetadata: (model: M) => KnownModelMetadata,
): PresetModelSource[] {
  const map = new Map<string, KnownModelMetadata>();
  for (const [id, model] of models) {
    const metadata = id ? compact(toMetadata(model)) : null;
    if (metadata) map.set(id, metadata);
  }
  if (map.size === 0) return [];
  return [...new Set(endpoints.filter((url): url is string => !!url))].map(
    (baseUrl) => ({ baseUrl, models: map }),
  );
}

function createAsyncCachedSources(load: () => Promise<PresetModelSource[]>) {
  let cached: PresetModelSource[] | null = null;
  let pending: Promise<PresetModelSource[]> | null = null;

  const loadSources = (): Promise<PresetModelSource[]> => {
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
  };

  return {
    load: loadSources,
    preload: () => {
      if (cached === null) {
        void loadSources();
      }
    },
    getCached: (): readonly PresetModelSource[] => cached ?? [],
  };
}

function openCodeModelMetadata(model: OpenCodeModel): KnownModelMetadata {
  const modalities =
    model.modalities && typeof model.modalities === "object"
      ? (model.modalities as { input?: unknown; output?: unknown })
      : undefined;
  return {
    contextWindow: positiveInteger(model.limit?.context),
    maxOutputTokens: positiveInteger(model.limit?.output),
    reasoning:
      typeof model.reasoning === "boolean" ? model.reasoning : undefined,
    inputModalities: stringList(modalities?.input),
    outputModalities: stringList(modalities?.output),
  };
}

const codexSources = createAsyncCachedSources(async () => {
  const presets = await loadCodexPresets();
  return presets.flatMap((preset) =>
    buildSources(
      [
        extractCodexBaseUrl(preset.config),
        ...(preset.endpointCandidates ?? []),
      ],
      (preset.modelCatalog ?? []).map((row) => [row.model, row] as const),
      (row) => ({
        contextWindow: positiveInteger(row.contextWindow),
        reasoningEfforts: stringList(row.reasoningLevels),
        inputModalities: stringList(row.inputModalities),
      }),
    ),
  );
});

const openclawSources = createAsyncCachedSources(async () => {
  const presets = await loadOpenclawPresets();
  return presets.flatMap((preset) =>
    buildSources(
      [preset.settingsConfig.baseUrl],
      (preset.settingsConfig.models ?? []).map(
        (model) => [model.id, model] as const,
      ),
      (model) => ({
        contextWindow: positiveInteger(model.contextWindow),
        maxOutputTokens: positiveInteger(model.maxTokens),
        reasoning: model.reasoning,
        inputModalities: stringList(model.input),
        cost: model.cost,
      }),
    ),
  );
});

const hermesSources = createAsyncCachedSources(async () => {
  const presets = await loadHermesPresets();
  return presets.flatMap((preset) =>
    buildSources(
      [preset.settingsConfig.base_url],
      (preset.settingsConfig.models ?? []).map(
        (model) => [model.id, model] as const,
      ),
      (model) => ({ contextWindow: positiveInteger(model.context_length) }),
    ),
  );
});

const opencodeSources = createAsyncCachedSources(async () => {
  const presets = await loadOpencodePresets();
  return presets.flatMap((preset) =>
    buildSources(
      [preset.settingsConfig.options?.baseURL],
      Object.entries(preset.settingsConfig.models ?? {}),
      openCodeModelMetadata,
    ),
  );
});

const mcodeSources = createAsyncCachedSources(async () => {
  const presets = await loadMcodePresets();
  return presets.flatMap((preset) =>
    buildSources(
      [preset.settingsConfig.options.baseURL],
      Object.entries(preset.settingsConfig.models ?? {}),
      openCodeModelMetadata,
    ),
  );
});

const piSources = createAsyncCachedSources(async () => {
  const presets = await loadPiPresets();
  return presets.flatMap((preset) =>
    buildSources(
      [preset.settingsConfig.baseUrl],
      preset.settingsConfig.models.map((model) => [model.id, model] as const),
      (model) => ({
        contextWindow: positiveInteger(model.contextWindow),
        maxOutputTokens: positiveInteger(model.maxTokens),
        reasoning: model.reasoning,
        inputModalities: stringList(model.input),
        piThinking: model.thinkingLevelMap && {
          thinkingLevelMap: model.thinkingLevelMap,
          api: preset.settingsConfig.api,
          baseUrl: preset.settingsConfig.baseUrl,
          compat: model.compat,
        },
      }),
    ),
  );
});

export const codexPresetModelSources = codexSources.load;
export const preloadCodexPresetModelSources = codexSources.preload;
export const getCodexPresetModelSources = codexSources.getCached;

export const openclawPresetModelSources = openclawSources.load;
export const preloadOpenclawPresetModelSources = openclawSources.preload;
export const getOpenclawPresetModelSources = openclawSources.getCached;

export const hermesPresetModelSources = hermesSources.load;
export const preloadHermesPresetModelSources = hermesSources.preload;
export const getHermesPresetModelSources = hermesSources.getCached;

export const opencodePresetModelSources = opencodeSources.load;
export const preloadOpencodePresetModelSources = opencodeSources.preload;
export const getOpencodePresetModelSources = opencodeSources.getCached;

export const mcodePresetModelSources = mcodeSources.load;
export const piPresetModelSources = piSources.load;
