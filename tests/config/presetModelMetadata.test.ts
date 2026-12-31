import { describe, expect, it } from "vitest";

import {
  codexPresetModelSources,
  hermesPresetModelSources,
  mcodePresetModelSources,
  openclawPresetModelSources,
  opencodePresetModelSources,
  piPresetModelSources,
} from "@/config/presetModelMetadata";
import {
  CLAUDE_PRESET_MODELS_URL_INDEX,
  findClaudePresetModelsUrl,
} from "@/config/presetLoaders";
import { providerPresets } from "@/config/claudeProviderPresets";
import { OPENCODE_PRESET_MODEL_VARIANTS } from "@/config/opencodeProviderPresets";
import { piModelCatalog } from "@/config/piModelCatalog";
import {
  GPT_CONTEXT_WINDOW_CAP,
  isGptModelId,
  resolveModelMetadata,
} from "@/lib/modelMetadata";
import type { ModelsDevResponse } from "@/lib/modelsDev";

describe("preset model metadata sources", () => {
  it("carries a reviewed Pi thinking map with the protocol it depends on", async () => {
    const piSources = await piPresetModelSources();
    const [source, id, metadata] = piSources
      .flatMap((source) =>
        [...source.models].map(
          ([id, metadata]) => [source, id, metadata] as const,
        ),
      )
      .find(([, , metadata]) => metadata.piThinking?.compat !== undefined)!;
    expect(
      resolveModelMetadata(id, {
        baseUrl: source.baseUrl,
        presets: piSources,
      })?.piThinking,
    ).toEqual(metadata.piThinking);
  });

  it.each([
    ["codex", codexPresetModelSources],
    ["openclaw", openclawPresetModelSources],
    ["hermes", hermesPresetModelSources],
    ["opencode", opencodePresetModelSources],
    ["mcode", mcodePresetModelSources],
    ["pi", piPresetModelSources],
  ])(
    "collects reviewed model values from %s presets",
    async (_app, sources) => {
      const list = await sources();
      expect(list.length).toBeGreaterThan(0);
      expect(await sources()).toBe(list);
      for (const source of list) {
        expect(source.baseUrl).toBeTruthy();
        expect(source.models.size).toBeGreaterThan(0);
      }
    },
  );

  it("keeps lightweight Claude modelsUrl index aligned with claudeProviderPresets", () => {
    const expected: Record<string, string> = {};
    for (const preset of providerPresets) {
      const env = (preset.settingsConfig as { env?: Record<string, string> })
        ?.env;
      if (preset.modelsUrl && env?.ANTHROPIC_BASE_URL) {
        expected[env.ANTHROPIC_BASE_URL] = preset.modelsUrl;
      }
    }
    expect(CLAUDE_PRESET_MODELS_URL_INDEX).toEqual(expected);
    for (const [baseUrl, modelsUrl] of Object.entries(expected)) {
      expect(findClaudePresetModelsUrl(baseUrl)).toBe(modelsUrl);
    }
  });

  it("keeps a partner's own window over the vendor default", async () => {
    // FluxA 转售的百度国际 team 部署：glm-5.2 是 500K，不是原厂的 1M。
    const modelsDev: ModelsDevResponse = {
      zhipuai: {
        api: "https://open.bigmodel.cn/api/paas/v4",
        models: { "glm-5.2": { limit: { context: 1000000 } } },
      },
      openrouter: {
        models: {
          "z-ai/glm-5.2": { canonical_model_id: "zhipuai/glm-5.2" },
        },
      },
    };
    expect(
      resolveModelMetadata("glm-5.2", {
        baseUrl: "https://api.baiduqianfan.ai/v2/tokenplan/team",
        presets: await codexPresetModelSources(),
        modelsDev,
      })?.contextWindow,
    ).toBe(500000);
  });

  it("reads OpenCode limits from the preset for the same address", async () => {
    expect(
      resolveModelMetadata("moonshotai/kimi-k3.1-pro", {
        baseUrl: "https://api.ppio.com/openai/v1",
        presets: await opencodePresetModelSources(),
      }),
    ).toMatchObject({
      contextWindow: 1048576,
      maxOutputTokens: 131072,
      inputModalities: ["text", "image"],
    });
  });

  it("caps GPT windows at the subscription window except on API-billed platforms", async () => {
    // 这几家按 API 计费，GPT 窗口就是 OpenAI API 的 1.05M；其余（中转多走订阅）一律封顶。
    const apiBilledHosts = new Set([
      "openrouter.ai",
      "ai-gateway.vercel.sh",
      "api.cloudflare.com",
      "inference.do-ai.run",
    ]);
    const allSources = await Promise.all([
      codexPresetModelSources(),
      hermesPresetModelSources(),
      mcodePresetModelSources(),
      openclawPresetModelSources(),
      opencodePresetModelSources(),
      piPresetModelSources(),
    ]);
    const windows: [string | null, string, number | undefined][] = [
      ...allSources.flatMap((sources) =>
        sources.flatMap((source) =>
          [...source.models].map(
            ([id, metadata]) =>
              [
                new URL(source.baseUrl).hostname,
                id,
                metadata.contextWindow,
              ] as [string, string, number | undefined],
          ),
        ),
      ),
      // 不带地址的通用目录：没有例外。
      ...Object.values(OPENCODE_PRESET_MODEL_VARIANTS)
        .flat()
        .map(
          (variant) =>
            [null, variant.id, variant.contextLimit] as [
              null,
              string,
              number | undefined,
            ],
        ),
      ...Object.entries(piModelCatalog).map(
        ([id, entry]) =>
          [null, id, entry.capabilities.contextWindow] as [
            null,
            string,
            number | undefined,
          ],
      ),
    ];
    const gptWindows = windows.filter(([, id]) => isGptModelId(id));
    expect(gptWindows.length).toBeGreaterThan(0);
    expect(
      gptWindows.filter(
        ([host, , window]) =>
          window !== undefined &&
          window > GPT_CONTEXT_WINDOW_CAP &&
          !(host && apiBilledHosts.has(host)),
      ),
    ).toEqual([]);
    // 例外确实在用：四家都至少有一个 GPT 窗口超过封顶值。
    expect(
      new Set(
        gptWindows
          .filter(([, , window]) => (window ?? 0) > GPT_CONTEXT_WINDOW_CAP)
          .map(([host]) => host),
      ),
    ).toEqual(apiBilledHosts);
  });
});
