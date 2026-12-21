import type { TFunction } from "i18next";
import type {
  RelayKeyTestErrorKind,
  RelayKeyTestResult,
} from "@/lib/api/relayAccount";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";

export type ExtendedKeyTestErrorKind =
  | RelayKeyTestErrorKind
  | "paymentRequired"
  | "clientCancelled";

export type ExtendedKeyTestResult = Omit<RelayKeyTestResult, "errorKind"> & {
  errorKind?: ExtendedKeyTestErrorKind;
  /** Wave 1 Rust `relay_key_test` 返回的可用模型 ID 列表（最多 200 项） */
  models?: string[];
};

/** 网关的原因码里认得的几个：说得比错误类别更具体 */
const KNOWN_REASONS = [
  "INVALID_API_KEY",
  "API_KEY_DISABLED",
  "API_KEY_EXPIRED",
  "USER_INACTIVE",
  "USER_NOT_FOUND",
  "API_KEY_REQUIRED",
  "GROUP_NOT_ALLOWED",
  "GROUP_DISABLED",
  "GROUP_DELETED",
  "NO_ELIGIBLE_API_KEY_GROUP",
  "MODEL_LISTING_UNAVAILABLE",
  "INSUFFICIENT_BALANCE",
  "API_KEY_QUOTA_EXHAUSTED",
  "insufficient_quota",
  "ACCESS_DENIED",
  "API_KEY_AUTH_OVERLOADED",
] as const;

const KNOWN_KINDS: readonly ExtendedKeyTestErrorKind[] = [
  "network",
  "timeout",
  "unauthorized",
  "forbidden",
  "paymentRequired",
  "clientCancelled",
  "rateLimited",
  "server",
  "unexpectedResponse",
];

export type KeyTestRepairAction =
  | "enableKey"
  | "renewExpiry"
  | "switchGroup"
  | "editIp"
  | "topUp"
  | "adjustQuota"
  | "checkNetwork";

/** 测试的状态：还没测、在测、测完（结果），或者根本没测成（登录失效、Key 找不到……） */
export type KeyTestState =
  | { phase: "idle" }
  | { phase: "running" }
  | { phase: "done"; result: ExtendedKeyTestResult }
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
  result: ExtendedKeyTestResult,
): string {
  const latency = roundMs(result.latencyMs);
  const count =
    typeof result.modelCount === "number"
      ? result.modelCount
      : Array.isArray(result.models)
        ? result.models.length
        : undefined;
  return typeof count === "number"
    ? t("luchikey.keyTools.test.okModels", {
        latency,
        count,
      })
    : t("luchikey.keyTools.test.ok", { latency });
}

/** 没通的原因：先看网关的原因码，认不出再按错误类别（含 402/499 兜底）；带上 HTTP 状态码 */
export function keyTestFailureReason(
  t: TFunction,
  result: ExtendedKeyTestResult,
): string {
  const reason = result.reason?.trim();
  const known = KNOWN_REASONS.find((item) => item === reason);
  let kind: ExtendedKeyTestErrorKind = "unexpectedResponse";
  if (result.errorKind && KNOWN_KINDS.includes(result.errorKind)) {
    kind = result.errorKind;
  } else if (result.status === 402) {
    kind = "paymentRequired";
  } else if (result.status === 499) {
    kind = "clientCancelled";
  }
  const text = known
    ? t(`luchikey.keyTools.test.reasons.${known}`)
    : t(`luchikey.keyTools.test.kinds.${kind}`);
  return typeof result.status === "number"
    ? `${text}${t("luchikey.keyTools.test.httpStatus", { status: result.status })}`
    : text;
}

/** 根据测试结果给出最直接的 1-click 修复动作 */
export function keyTestRepairAction(
  result: ExtendedKeyTestResult,
): KeyTestRepairAction | null {
  if (result.ok) {
    const count =
      typeof result.modelCount === "number"
        ? result.modelCount
        : Array.isArray(result.models)
          ? result.models.length
          : undefined;
    return count === 0 ? "switchGroup" : null;
  }
  const reason = result.reason?.trim();
  switch (reason) {
    case "API_KEY_DISABLED":
      return "enableKey";
    case "API_KEY_EXPIRED":
      return "renewExpiry";
    case "GROUP_NOT_ALLOWED":
    case "GROUP_DISABLED":
    case "GROUP_DELETED":
    case "NO_ELIGIBLE_API_KEY_GROUP":
    case "MODEL_LISTING_UNAVAILABLE":
      return "switchGroup";
    case "ACCESS_DENIED":
      return "editIp";
    case "INSUFFICIENT_BALANCE":
    case "insufficient_quota":
      return "topUp";
    case "API_KEY_QUOTA_EXHAUSTED":
      return "adjustQuota";
  }
  if (result.errorKind === "paymentRequired" || result.status === 402) {
    return "topUp";
  }
  if (result.errorKind === "network" || result.errorKind === "timeout") {
    return "checkNetwork";
  }
  if (result.errorKind === "forbidden") {
    return "switchGroup";
  }
  return null;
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
