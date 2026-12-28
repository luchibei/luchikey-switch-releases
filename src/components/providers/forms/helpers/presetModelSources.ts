// 表单模型元数据补全用的预设源构造器（按应用隔离，避免静态导入整桶 presetModelMetadata）。

import {
  positiveInteger,
  stringList,
  type KnownModelMetadata,
  type PresetModelSource,
} from "@/lib/modelMetadata";
import type { OpenCodeModel } from "@/types";

function compact(metadata: KnownModelMetadata): KnownModelMetadata | null {
  const entries = Object.entries(metadata).filter(
    ([, value]) => value !== undefined,
  );
  return entries.length > 0
    ? (Object.fromEntries(entries) as KnownModelMetadata)
    : null;
}

export function buildPresetModelSources<M>(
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

export function memoizePresetSources<T>(build: () => T): () => T {
  let value: T | undefined;
  return () => (value ??= build());
}

export function openCodeModelMetadata(
  model: OpenCodeModel,
): KnownModelMetadata {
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
