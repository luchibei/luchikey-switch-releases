import { describe, expect, it } from "vitest";
import {
  formatLocalizedGroupDescription,
  formatLocalizedGroupName,
  formatPlazaGroupName,
  groupSearchHaystack,
  normalizePlazaLabel,
} from "@/lib/luchikey/localizedGroupCopy";

describe("localizedGroupCopy (P1-2)", () => {
  it("normalizes double-dash separators and independent per-image price suffixes", () => {
    expect(normalizePlazaLabel("OpenAI-Codex--全量--官方渠道")).toBe(
      "OpenAI-Codex · 全量 · 官方渠道",
    );
    expect(
      formatPlazaGroupName(
        {
          name: "Gemini-生图-5分每张",
          imageRateIndependent: true,
        },
        "zh",
      ),
    ).toBe("Gemini-生图 · 5分/张");
    expect(
      formatPlazaGroupName(
        {
          name: "Gemini-生图-5分每张",
          imageRateIndependent: true,
        },
        "en",
      ),
    ).toBe("Gemini-生图 · ¥0.05/img");
  });

  it("translates live 16-group Chinese names and descriptions in English locale while preserving zh", () => {
    const sampleName = "GPT-普通分组";
    expect(formatLocalizedGroupName(sampleName, "zh")).toBe("GPT-普通分组");
    const enName = formatLocalizedGroupName(sampleName, "en");
    expect(enName).not.toMatch(/[\u4e00-\u9fff]/);
    expect(enName).toBe("GPT Standard");

    const liveGroupName = "GPT-超级特惠90%不降智";
    expect(formatLocalizedGroupName(liveGroupName, "en")).not.toMatch(
      /[\u4e00-\u9fff]/,
    );

    const desc = formatLocalizedGroupDescription(
      { name: sampleName, description: "plus和team混池，稳定性一般" },
      "en",
    );
    expect(desc).toContain("Mixed Plus and Team");
  });

  it("builds bilingual search haystack matching both raw Chinese and localized English names", () => {
    const haystack = groupSearchHaystack({
      name: "OpenAI-Codex-全量--官方渠道",
      description: "官方稳定通道",
    });
    expect(haystack).toContain("全量");
    expect(haystack).toContain("codex");
  });
});
