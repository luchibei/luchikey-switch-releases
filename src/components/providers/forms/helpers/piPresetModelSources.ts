import { positiveInteger, stringList } from "@/lib/modelMetadata";
import { piProviderPresets } from "@/config/piProviderPresets";
import {
  buildPresetModelSources,
  memoizePresetSources,
} from "./presetModelSources";

export const piPresetModelSources = memoizePresetSources(() =>
  piProviderPresets.flatMap((preset) =>
    buildPresetModelSources(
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
  ),
);
