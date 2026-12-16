import type { TFunction } from "i18next";
import type {
  RelayKeyTestErrorKind,
  RelayKeyTestResult,
} from "@/lib/api/relayAccount";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";

/** 网关的原因码里认得的几个：说得比错误类别更具体 */
const KNOWN_REASONS = [
  "INVALID_API_KEY",
  "API_KEY_DISABLED",
  "API_KEY_EXPIRED",
  "USER_INACTIVE",
  "GROUP_NOT_ALLOWED",
  "ACCESS_DENIED",
  "API_KEY_AUTH_OVERLOADED",
] as const;

const KNOWN_KINDS: readonly RelayKeyTestErrorKind[] = [
  "network",
  "timeout",
  "unauthorized",
  "forbidden",
  "rateLimited",
  "server",
  "unexpectedResponse",
];

/** 测试的状态：还没测、在测、测完（结果），或者根本没测成（登录失效、Key 找不到……） */
export type KeyTestState =
  | { phase: "idle" }
  | { phase: "running" }
  | { phase: "done"; result: RelayKeyTestResult }
  | { phase: "error"; error: unknown };

export const KEY_TEST_IDLE: KeyTestState = { phase: "idle" };

/** 毫秒取整（网关给的可能带小数） */
const roundMs = (value: number) =>
  Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;

/**
 * 通了的那句话。只说连接、延迟、模型数：要模型列表时网关不查余额和额度，
 * 所以绝不说成「余额正常」。
 */
export function keyTestOkText(
  t: TFunction,
  result: RelayKeyTestResult,
): string {
  const latency = roundMs(result.latencyMs);
  return typeof result.modelCount === "number"
    ? t("luchikey.keyTools.test.okModels", {
        latency,
        count: result.modelCount,
      })
    : t("luchikey.keyTools.test.ok", { latency });
}

/** 没通的原因：先看网关的原因码，认不出再按错误类别；带上 HTTP 状态码 */
export function keyTestFailureReason(
  t: TFunction,
  result: RelayKeyTestResult,
): string {
  const reason = result.reason?.trim();
  const known = KNOWN_REASONS.find((item) => item === reason);
  const kind =
    result.errorKind && KNOWN_KINDS.includes(result.errorKind)
      ? result.errorKind
      : "unexpectedResponse";
  const text = known
    ? t(`luchikey.keyTools.test.reasons.${known}`)
    : t(`luchikey.keyTools.test.kinds.${kind}`);
  return typeof result.status === "number"
    ? `${text}${t("luchikey.keyTools.test.httpStatus", { status: result.status })}`
    : text;
}

/** 测完 / 出错时给用户看的一句话（在测、没测时是 null） */
export function keyTestMessage(
  t: TFunction,
  state: KeyTestState,
): { ok: boolean; text: string } | null {
  switch (state.phase) {
    case "done":
      return state.result.ok
        ? { ok: true, text: keyTestOkText(t, state.result) }
        : {
            ok: false,
            text: t("luchikey.keyTools.test.failed", {
              reason: keyTestFailureReason(t, state.result),
            }),
          };
    case "error":
      return {
        ok: false,
        text: t("luchikey.keyTools.test.requestFailed", {
          error: relayErrorMessage(t, state.error),
        }),
      };
    default:
      return null;
  }
}

/** 联系客服时带上的细节：Key 的名字和 ID、原因、错误码（绝不带 Key 本身） */
export function keyTestSupportDetail(
  t: TFunction,
  key: { id: number; name: string },
  state: KeyTestState,
): string {
  const message = keyTestMessage(t, state)?.text ?? "";
  const codes =
    state.phase === "done"
      ? [state.result.errorKind, state.result.reason].filter(Boolean)
      : [];
  const reason =
    codes.length > 0 ? `${message} [${codes.join(" / ")}]` : message;
  return t("luchikey.keyTools.test.supportDetail", {
    name: key.name,
    id: key.id,
    reason,
  });
}
