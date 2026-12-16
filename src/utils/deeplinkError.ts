import type { TFunction } from "i18next";
import { extractErrorMessage } from "@/utils/errorUtils";

const DEEPLINK_ERROR_RULES: ReadonlyArray<{
  test: (lower: string) => boolean;
  key: string;
}> = [
  {
    test: (lower) => lower.includes("deep link url too long"),
    key: "luchikey.deeplinkErrors.tooLong",
  },
  {
    test: (lower) => lower.includes("invalid deep link url"),
    key: "luchikey.deeplinkErrors.invalidUrl",
  },
  {
    test: (lower) => lower.includes("invalid scheme"),
    key: "luchikey.deeplinkErrors.invalidScheme",
  },
  {
    test: (lower) =>
      lower.includes("missing version in url host") ||
      lower.includes("unsupported protocol version"),
    key: "luchikey.deeplinkErrors.unsupportedVersion",
  },
  {
    test: (lower) => lower.includes("invalid path"),
    key: "luchikey.deeplinkErrors.invalidPath",
  },
  {
    test: (lower) => lower.includes("duplicate query parameter"),
    key: "luchikey.deeplinkErrors.duplicateParam",
  },
  {
    test: (lower) =>
      lower.includes("missing 'resource' parameter") ||
      lower.includes("unsupported resource type"),
    key: "luchikey.deeplinkErrors.unsupportedResource",
  },
  {
    test: (lower) =>
      lower.includes("missing 'app' parameter") ||
      lower.includes("unsupported app"),
    key: "luchikey.deeplinkErrors.unsupportedApp",
  },
  {
    test: (lower) =>
      lower.includes("missing 'endpoint'") ||
      lower.includes("invalid endpoint"),
    key: "luchikey.deeplinkErrors.invalidEndpoint",
  },
  {
    test: (lower) =>
      lower.includes("missing 'apikey'") ||
      lower.includes("missing 'api_key'") ||
      lower.includes("api key is required"),
    key: "luchikey.deeplinkErrors.missingApiKey",
  },
  {
    test: (lower) => lower.includes("missing 'name'"),
    key: "luchikey.deeplinkErrors.missingName",
  },
  {
    test: (lower) =>
      lower.includes("invalid base64") || lower.includes("decode"),
    key: "luchikey.deeplinkErrors.invalidPayload",
  },
  {
    test: (lower) =>
      lower.includes("missing 'apps'") || lower.includes("missing 'config'"),
    key: "luchikey.deeplinkErrors.invalidMcpPayload",
  },
  {
    test: (lower) => lower.includes("missing 'content'"),
    key: "luchikey.deeplinkErrors.missingPromptContent",
  },
  {
    test: (lower) => lower.includes("missing 'repo'"),
    key: "luchikey.deeplinkErrors.missingSkillRepo",
  },
];

/**
 * 将深链接解析与导入的后端英文原始报错映射为本地化提示与恢复建议；未匹配时保留原始信息。
 */
export function localizeDeeplinkError(t: TFunction, error: unknown): string {
  const raw =
    typeof error === "string"
      ? error.trim()
      : extractErrorMessage(error).trim();
  if (!raw) return t("common.unknown");
  const lower = raw.toLowerCase();
  const matched = DEEPLINK_ERROR_RULES.find((rule) => rule.test(lower));
  return matched ? t(matched.key) : raw;
}
