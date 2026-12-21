import i18next from "i18next";
import { describe, expect, it } from "vitest";
import { EDITION_MESSAGES } from "@/i18n/brand";

/**
 * 英文带数量的文案要分单复数（不出现 “1 draws” “1 days”）：传 count，键写 `_one` / `_other`
 * 和不带后缀的键（中文只用到 `_other`，三种语言的键一致）。
 */

function strings(node: unknown, pathSoFar = ""): Array<[string, string]> {
  if (typeof node === "string") return [[pathSoFar, node]];
  if (node && typeof node === "object") {
    return Object.entries(node).flatMap(([key, child]) =>
      strings(child, pathSoFar ? `${pathSoFar}.${key}` : key),
    );
  }
  return [];
}

async function englishT() {
  const instance = i18next.createInstance();
  await instance.init({
    lng: "en",
    fallbackLng: false,
    interpolation: { escapeValue: false },
    resources: { en: { translation: EDITION_MESSAGES.en } },
  });
  return instance.t.bind(instance);
}

describe("luchikey English plurals", () => {
  it.each([
    ["luchikey.notices.draws.total", "1 ready", "2 ready"],
    ["luchikey.notices.draws.row", "1 draw to use", "2 draws to use"],
    ["luchikey.coupons.section.total", "1 coupon", "2 coupons"],
    ["luchikey.coupons.usage.total", "1 record", "2 records"],
    [
      "luchikey.coupons.picker.expiresSoon",
      "Expires in 1 day",
      "Expires in 2 days",
    ],
    ["luchikey.pelican.itemCount", "1 work", "2 works"],
    ["luchikey.pelican.retentionRule", "kept 1 day", "kept 2 days"],
    ["luchikey.status.pelican.itemCount", "1 work", "2 works"],
    ["luchikey.status.pelican.retentionRule", "kept 1 day", "kept 2 days"],
    ["luchikey.status.v3.componentCount", "1 component", "2 components"],
    [
      "luchikey.status.v3.incidents.downSlots",
      "1 outage slot",
      "2 outage slots",
    ],
  ])("%s says “%s” for one and “%s” for two", async (key, one, two) => {
    const t = await englishT();
    expect(t(key, { count: 1 })).toBe(one);
    expect(t(key, { count: 2 })).toBe(two);
  });

  it("pluralizes group works", async () => {
    const t = await englishT();
    expect(t("luchikey.pelican.groupMeta", { count: 1 })).toBe("1 work");
  });

  it("pluralizes model usage requests with formatted display numbers", async () => {
    const t = await englishT();
    expect(
      t("luchikey.usageCharts.models.requests", { count: 1, formatted: "1" }),
    ).toBe("1 req");
    expect(
      t("luchikey.usageCharts.models.requests", {
        count: 1200,
        formatted: "1,200",
      }),
    ).toBe("1,200 reqs");
  });

  it("always pairs _one with _other and the bare key, in every language", () => {
    for (const [language, messages] of Object.entries(EDITION_MESSAGES)) {
      const keys = new Set(strings(messages).map(([key]) => key));
      for (const key of keys) {
        if (!key.endsWith("_one")) continue;
        const base = key.slice(0, -"_one".length);
        expect(keys.has(`${base}_other`), `${language} ${base}_other`).toBe(
          true,
        );
        expect(keys.has(base), `${language} ${base}`).toBe(true);
      }
    }
  });
});
