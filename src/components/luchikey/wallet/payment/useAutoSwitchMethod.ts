import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PayMethod } from "@/lib/api/relayPayment";
import {
  pickFittingMethod,
  type MethodFitContext,
  type MethodIssue,
} from "@/lib/luchikey/methodFit";
import { methodLabel } from "./paymentText";

const AUTO_SWITCH_DEBOUNCE_MS = 300;

/**
 * 金额超限时防抖 300ms 自动换到同币种、能付这个金额的下一个可用方式，
 * 并给出一次切换提示；用户手动点选过方式后不再自动切走，直到金额再次变化。
 */
export function useAutoSwitchMethod({
  names,
  methods,
  method,
  amountText,
  amount,
  validAmount,
  issues,
  ctx,
  disabled,
  onSwitch,
}: {
  names: readonly string[];
  methods: ReadonlyMap<string, PayMethod>;
  method: string | null;
  amountText: string;
  amount: number;
  validAmount: boolean;
  issues: ReadonlyMap<string, MethodIssue | null>;
  ctx: MethodFitContext;
  disabled: boolean;
  onSwitch: (next: string) => void;
}) {
  const { t } = useTranslation();
  const [switched, setSwitched] = useState<{ from: string; to: string } | null>(
    null,
  );
  const manualPickRef = useRef(false);
  const prevAmountRef = useRef(amountText);

  useEffect(() => {
    if (prevAmountRef.current !== amountText) {
      prevAmountRef.current = amountText;
      manualPickRef.current = false;
      setSwitched(null);
    }
  }, [amountText]);

  useEffect(() => {
    if (disabled || manualPickRef.current || !validAmount || !method) return;
    const issue = issues.get(method);
    if (!issue || (issue.kind !== "tooLow" && issue.kind !== "tooHigh")) return;
    const next = pickFittingMethod(names, methods, method, amount, ctx);
    if (!next || next === method) return;
    const timer = window.setTimeout(() => {
      const fromName = methodLabel(t, method, methods.get(method)?.displayName);
      const toName = methodLabel(t, next, methods.get(next)?.displayName);
      onSwitch(next);
      setSwitched({ from: fromName, to: toName });
    }, AUTO_SWITCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [
    disabled,
    validAmount,
    method,
    issues,
    names,
    methods,
    amount,
    ctx,
    onSwitch,
    t,
  ]);

  return {
    switched,
    markManualPick: () => {
      manualPickRef.current = true;
      setSwitched(null);
    },
  };
}
