import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { BellOff, BellRing } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { useMountedRef } from "@/hooks/useMountedRef";
import { profileApi, type Profile } from "@/lib/api/relayProfile";
import { formatUsd } from "@/lib/luchikey/format";
import {
  isSignedOutError,
  relayErrorMessage,
} from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayErrorReporter } from "../../account/RelayAccountProvider";
import {
  addPendingProfilePatch,
  captureProfileTarget,
  enqueueProfileWrite,
  isSameSessionTarget,
  isStaleProfileTargetError,
} from "../../account/accountQueries";
import { appWarningThreshold } from "../../home/lowBalance";
import { AccountRow } from "../parts";
import {
  applyProfileChange,
  patchCachedProfile,
  rollbackProfileChange,
  stopProfileRefetch,
  withNotify,
} from "./profileCache";
import { effectiveThreshold, parseThreshold } from "./threshold";
import { ThresholdField } from "./ThresholdField";

/**
 * 「邮件提醒」这一行：总开关，下面一句话说清现在按多少提醒；开着时下面是提醒金额。
 * 主句子始终只看已经保存的设置；草稿有合法变动时在下面另外说明「保存后：…」。
 */
export function NotifySwitchRow({
  profile,
  siteDefault,
}: {
  profile: Profile;
  /** 站点默认的提醒金额（美元） */
  siteDefault: number;
}) {
  const { t, i18n } = useTranslation();
  const sentenceId = useId();
  const { busy, setEnabled } = useNotifyToggle(profile);
  const [draft, setDraft] = useState<string | null>(null);
  const notify = profile.balanceNotify;
  const savedAmount = effectiveThreshold(
    notify,
    siteDefault,
    profile.totalRecharged,
    null,
  );
  // 邮件关着时应用里仍会提示：说清按多少提示（站点默认金额，没有就 1 美元，见 lowBalance.ts）
  const sentence = !notify.enabled
    ? t("luchikey.notify.offHint", {
        amount: formatUsd(appWarningThreshold(siteDefault), i18n.language),
      })
    : savedAmount > 0
      ? t("luchikey.notify.sentence", {
          amount: formatUsd(savedAmount, i18n.language),
        })
      : t("luchikey.notify.noThreshold");

  const draftValid =
    notify.enabled &&
    notify.thresholdType !== "percentage" &&
    draft !== null &&
    parseThreshold(draft).kind !== "invalid";
  const pendingAmount = draftValid
    ? effectiveThreshold(notify, siteDefault, profile.totalRecharged, draft)
    : savedAmount;
  const pendingSentence =
    draftValid &&
    Math.round(pendingAmount * 100) !== Math.round(savedAmount * 100)
      ? pendingAmount > 0
        ? t("luchikey.notify.threshold.pendingSentence", {
            amount: formatUsd(pendingAmount, i18n.language),
          })
        : t("luchikey.notify.threshold.pendingNoThreshold")
      : null;

  return (
    <AccountRow
      icon={notify.enabled ? BellRing : BellOff}
      tone="amber"
      title={t("luchikey.notify.switchTitle")}
      hint={
        <span id={sentenceId}>
          {sentence}
          {pendingSentence ? (
            <span className="mt-0.5 block font-semibold text-[var(--lk-link)]">
              {pendingSentence}
            </span>
          ) : null}
        </span>
      }
      trailing={
        <Switch
          checked={notify.enabled}
          aria-busy={busy || undefined}
          aria-disabled={busy || undefined}
          className={busy ? "cursor-not-allowed opacity-50" : undefined}
          aria-label={t("luchikey.notify.switchLabel")}
          aria-describedby={sentenceId}
          onCheckedChange={(next) => {
            if (busy) return;
            // 关掉再打开时不带着上次没保存的金额
            setDraft(null);
            void setEnabled(next);
          }}
        />
      }
    >
      {notify.enabled ? (
        <ThresholdField
          profile={profile}
          siteDefault={siteDefault}
          draft={draft}
          onDraftChange={setDraft}
          sentenceId={sentenceId}
        />
      ) : null}
    </AccountRow>
  );
}

/**
 * 总开关：先在缓存里拨过去（乐观，网关慢的时候也马上有反应），再排进资料写队列告诉网关；
 * 失败了只把这一项拨回原位，说明原因。登录失效交给 `reportError`，不另外提示。
 */
function useNotifyToggle(profile: Profile) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const mountedRef = useMountedRef();

  const setEnabled = async (next: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const previous = profile.balanceNotify.enabled;
    const target = captureProfileTarget(queryClient);
    const patch = withNotify({ enabled: next });
    let pendingId: number | null = null;
    try {
      await stopProfileRefetch(queryClient);
      pendingId = addPendingProfilePatch(queryClient, target, patch);
      patchCachedProfile(queryClient, patch, target);
      await enqueueProfileWrite(
        queryClient,
        async () => {
          await stopProfileRefetch(queryClient);
          const updated = await profileApi.update({
            balanceNotifyEnabled: next,
          });
          applyProfileChange(queryClient, updated, patch, target, pendingId);
        },
        target,
      );
    } catch (error) {
      rollbackProfileChange(
        queryClient,
        withNotify({ enabled: previous }),
        target,
        pendingId,
      );
      if (
        isStaleProfileTargetError(error) ||
        !isSameSessionTarget(queryClient, target)
      ) {
        return;
      }
      reportError(error);
      if (!isSignedOutError(error)) {
        toast.error(
          t("luchikey.notify.toggleFailed", {
            reason: relayErrorMessage(t, error),
          }),
        );
      }
    } finally {
      inFlight.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  return { busy, setEnabled };
}
