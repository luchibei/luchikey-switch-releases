import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  EDITION_MESSAGES,
  brandResources,
  brandText,
  editionTranslation,
} from "@/i18n/brand";
import de from "@/i18n/locales/de.json";
import en from "@/i18n/locales/en.json";
import ja from "@/i18n/locales/ja.json";
import ko from "@/i18n/locales/ko.json";
import ru from "@/i18n/locales/ru.json";
import tr from "@/i18n/locales/tr.json";
import zh from "@/i18n/locales/zh.json";
import zhTW from "@/i18n/locales/zh-TW.json";

// 这个文件里的「CC Switch」「.cc-switch」是测试输入，luchikey/rebrand.mjs 不改写它

const LOCALES = { de, en, ja, ko, ru, tr, zh, "zh-TW": zhTW } as const;

function strings(node: unknown, pathSoFar = ""): Array<[string, string]> {
  if (typeof node === "string") return [[pathSoFar, node]];
  if (node && typeof node === "object") {
    return Object.entries(node).flatMap(([key, child]) =>
      strings(child, pathSoFar ? `${pathSoFar}.${key}` : key),
    );
  }
  return [];
}

describe("brandText", () => {
  it("renames the app in running text", () => {
    expect(brandText("欢迎使用 CC Switch")).toBe("欢迎使用 LuchiKey Switch");
    expect(brandText("CC Switch 和 CC Switch")).toBe(
      "LuchiKey Switch 和 LuchiKey Switch",
    );
    expect(brandText("CC-Switch 未安装")).toBe("LuchiKey-Switch 未安装");
  });

  it("renames the data directory wherever a path mentions it", () => {
    expect(brandText("备份到 ~/.cc-switch/backups")).toBe(
      "备份到 ~/.luchikey-switch/backups",
    );
    expect(brandText("`~/.cc-switch`")).toBe("`~/.luchikey-switch`");
    expect(brandText("C:\\Users\\me\\.cc-switch\\cc-switch.db")).toBe(
      "C:\\Users\\me\\.luchikey-switch\\cc-switch.db",
    );
  });

  it("leaves identifiers that merely start with the directory name", () => {
    // Codex 会话里记着的 provider id、项目目录里的同步标记文件
    expect(brandText("[model_providers.cc-switch-official]")).toBe(
      "[model_providers.cc-switch-official]",
    );
    // 早期版本的改道表 id：TOML 键路径，前面紧跟字母
    expect(brandText("[model_providers.cc-switch]")).toBe(
      "[model_providers.cc-switch]",
    );
    expect(brandText(".cc-switch-profile-sync.json")).toBe(
      ".cc-switch-profile-sync.json",
    );
    expect(brandText("cc-switch.db")).toBe("cc-switch.db");
    expect(brandText("ccswitch://v1/import")).toBe("ccswitch://v1/import");
  });

  it("is idempotent", () => {
    const once = brandText("CC Switch 的数据在 ~/.cc-switch");
    expect(brandText(once)).toBe(once);
  });
});

describe("brandResources", () => {
  it("rewrites nested strings without touching the input", () => {
    const input = {
      title: "CC Switch",
      nested: { hint: "见 ~/.cc-switch", count: 3, list: ["CC Switch", true] },
    };
    const output = brandResources(input);
    expect(output).toEqual({
      title: "LuchiKey Switch",
      nested: {
        hint: "见 ~/.luchikey-switch",
        count: 3,
        list: ["LuchiKey Switch", true],
      },
    });
    expect(input.title).toBe("CC Switch");
    expect(input.nested.list[0]).toBe("CC Switch");
  });
});

describe("editionTranslation", () => {
  it.each(Object.entries(LOCALES))(
    "%s: no upstream app name or data directory is left in any string",
    (language, upstream) => {
      const leftovers = strings(editionTranslation(language, upstream)).filter(
        ([, text]) =>
          /CC[ -]Switch/.test(text) ||
          /(?<![\w])\.cc-switch(?![-\w])/.test(text),
      );
      expect(leftovers).toEqual([]);
    },
  );

  it("keeps every upstream key", () => {
    const upstreamKeys = strings(zh).map(([key]) => key);
    const editionKeys = new Set(
      strings(editionTranslation("zh", zh)).map(([key]) => key),
    );
    expect(upstreamKeys.filter((key) => !editionKeys.has(key))).toEqual([]);
  });

  it("adds this edition's texts in Simplified, Traditional and English", () => {
    for (const language of ["zh", "zh-TW", "en"] as const) {
      const translation = editionTranslation(
        language,
        LOCALES[language],
      ) as Record<string, any>;
      expect(translation.luchikey).toEqual(EDITION_MESSAGES[language].luchikey);
      expect(translation.firstRunNotice.title).toContain("LuchiKey Switch");
      expect(translation.providerForm.partnerPromotion.luchikey).toBeTruthy();
      // 上游的同级键还在
      expect(translation.providerForm.partnerPromotion.kimi).toBeTruthy();
      expect(translation.firstRunNotice.confirm).toBeTruthy();
    }
  });

  it("gives other languages the new texts in English and keeps their own", () => {
    const translation = editionTranslation("ja", ja) as Record<string, any>;
    expect(translation.luchikey).toEqual(EDITION_MESSAGES.en.luchikey);
    // 上游已有的键不被英文覆盖，只换了应用名
    expect(translation.firstRunNotice.title).toBe(
      brandText((ja as Record<string, any>).firstRunNotice.title),
    );
    expect(translation.firstRunNotice.title).not.toBe(
      (EDITION_MESSAGES.en.firstRunNotice as Record<string, string>).title,
    );
  });

  it("defines the same message keys in all three written languages", () => {
    const keysOf = (messages: unknown) =>
      strings(messages)
        .map(([key]) => key)
        .sort();
    expect(keysOf(EDITION_MESSAGES["zh-TW"])).toEqual(
      keysOf(EDITION_MESSAGES.zh),
    );
    expect(keysOf(EDITION_MESSAGES.en)).toEqual(keysOf(EDITION_MESSAGES.zh));
  });

  it("keeps interpolation placeholders consistent across languages", () => {
    const placeholders = (text: string) =>
      (text.match(/\{\{\w+\}\}/g) ?? []).sort();
    const zhStrings = new Map(strings(EDITION_MESSAGES.zh));
    for (const language of ["zh-TW", "en"] as const) {
      for (const [key, text] of strings(EDITION_MESSAGES[language])) {
        expect(placeholders(text), `${language} ${key}`).toEqual(
          placeholders(zhStrings.get(key) ?? ""),
        );
      }
    }
  });
});

describe("rebrand script", () => {
  // 语言包在运行时改写，源码里写死的字符串由脚本改写：两边的规则必须一样
  it("applies the same rules as the runtime rewrite", () => {
    const script = readFileSync(
      path.resolve(__dirname, "../../luchikey/rebrand.mjs"),
      "utf8",
    );
    expect(script).toContain(
      '[/(?<![\\w])\\.cc-switch(?![-\\w])/g, ".luchikey-switch"]',
    );
    expect(script).toContain('[/CC Switch/g, "LuchiKey Switch"]');
    expect(script).toContain('[/CC-Switch/g, "LuchiKey-Switch"]');
  });
});
