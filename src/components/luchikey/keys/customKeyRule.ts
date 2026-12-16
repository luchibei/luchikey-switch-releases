export const CUSTOM_KEY_MIN = 16;
export const CUSTOM_KEY_MAX = 128;
const CUSTOM_KEY_RE = /^[A-Za-z0-9_-]+$/;

export type CustomKeyProblem =
  | "empty"
  | "tooShort"
  | "tooLong"
  | "invalidChars";

/** 校验自定义 Key（不做 trim，规则与网关 ValidateCustomKey 一致） */
export function validateCustomKey(value: string): CustomKeyProblem | null {
  if (value.length === 0) return "empty";
  if (value.length < CUSTOM_KEY_MIN) return "tooShort";
  if (value.length > CUSTOM_KEY_MAX) return "tooLong";
  if (!CUSTOM_KEY_RE.test(value)) return "invalidChars";
  return null;
}
