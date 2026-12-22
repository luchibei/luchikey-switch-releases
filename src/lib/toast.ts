import { toast as sonnerToast, type ExternalToast } from "sonner";

/**
 * sonner 的 toast，加一层去重：同一句话还在屏幕上时再弹一次，就原地刷新那条（计时重来），
 * 不再往上叠一摞一样的（反复点「检查更新」之类的按钮）。
 * 其余用法和 sonner 完全一样，业务代码统一从这里 import。
 */

type Kind = "success" | "error" | "info" | "warning";
type Message = Parameters<typeof sonnerToast.success>[0];

/** `<SonnerToaster>` 默认时长（`src/components/ui/sonner.tsx`），成功/提示直接沿用，不额外注入冗余 options */
const TOASTER_DEFAULT_DURATION = 3000;

/** 按语义分层默认时长：成功/提示利落（3s），警告（5s）与错误（6s）留足阅读与排障时间 */
export const TOAST_DURATIONS: Readonly<Record<Kind, number>> = {
  success: TOASTER_DEFAULT_DURATION,
  info: TOASTER_DEFAULT_DURATION,
  warning: 5000,
  error: 6000,
};

const active = new Map<string, { id: string | number; until: number }>();

function dedupeKeyOf(
  kind: Kind,
  message: Message,
  options?: ExternalToast,
  scope?: string,
): string | undefined {
  if (typeof message !== "string") return undefined;
  const prefix = scope ? `${kind}:${scope}:${message}` : `${kind}:${message}`;
  const description = options?.description;
  if (description === undefined || description === null) {
    return `${prefix}\0`;
  }
  if (typeof description === "string" || typeof description === "number") {
    return `${prefix}\0${String(description)}`;
  }
  // 非纯文本 ReactNode / 工厂函数描述不去重，避免吞掉不同错误详情
  return undefined;
}

function show(
  kind: Kind,
  message: Message,
  options?: ExternalToast,
  scope?: string,
) {
  const key = dedupeKeyOf(kind, message, options, scope);
  const now = Date.now();
  if (active.size > 64) {
    for (const [entryKey, entry] of active) {
      if (entry.until <= now) active.delete(entryKey);
    }
  }
  const previous = key ? active.get(key) : undefined;
  const duration = options?.duration ?? TOAST_DURATIONS[kind];
  const needsSemanticDefaults = kind === "error" || kind === "warning";
  const mergedOptions: ExternalToast | undefined = needsSemanticDefaults
    ? {
        ...options,
        duration,
        closeButton: options?.closeButton ?? true,
      }
    : options;
  const finalOptions: ExternalToast | undefined =
    previous &&
    previous.id !== undefined &&
    previous.until > now &&
    options?.id === undefined
      ? { ...mergedOptions, id: previous.id }
      : mergedOptions;
  const id =
    finalOptions !== undefined
      ? sonnerToast[kind](message, finalOptions)
      : sonnerToast[kind](message);
  if (key) {
    active.set(key, {
      id: finalOptions?.id ?? id,
      until: Number.isFinite(duration) ? now + duration : Infinity,
    });
  }
  return id;
}

export function showScopedSuccess(
  scope: string,
  message: Message,
  options?: ExternalToast,
) {
  return show("success", message, options, scope);
}

export const toast = Object.assign(
  (message: Message, options?: ExternalToast) => sonnerToast(message, options),
  sonnerToast,
  {
    success: (message: Message, options?: ExternalToast) =>
      show("success", message, options),
    error: (message: Message, options?: ExternalToast) =>
      show("error", message, options),
    info: (message: Message, options?: ExternalToast) =>
      show("info", message, options),
    warning: (message: Message, options?: ExternalToast) =>
      show("warning", message, options),
  },
);
