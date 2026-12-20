import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, RotateCw } from "lucide-react";
import {
  FIELD_CLASS,
  FormErrorAlert,
  PillButton,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import { EDITION, mapEditionUrlForHost } from "@/config/edition";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { lotteryInviteLink, type LotteryPool } from "@/lib/api/relayLottery";
import { formatCount, formatUsd } from "@/lib/luchikey/format";
import { cn } from "@/lib/utils";
import { useLotteryInvite } from "./lotteryQueries";
import { lotteryErrorMessage } from "./lotteryText";

const METRICS = ["visits", "registered", "qualified"] as const;

/** 网关限定每日人数 1..1000、同 IP 1..100；取不到时按网关默认值 */
const DEFAULT_DAILY_LIMIT = 10;
const DEFAULT_IP_LIMIT = 1;

function positiveOr(value: number | undefined, fallback: number): number {
  return value !== undefined && value > 0 ? Math.floor(value) : fallback;
}

/**
 * 邀请奖池：专属邀请链接（网关给相对路径，拼上站点地址）、复制、有效访问 / 已注册 / 已达标。
 * 第一次查的时候网关才生成链接，所以只在邀请奖池的卡片里查。
 */
export function InvitePanel({ pool }: { pool: LotteryPool }) {
  const { t, i18n } = useTranslation();
  const { status } = useRelayAccount();
  const locale = i18n.language;
  const linkId = useId();
  const invite = useLotteryInvite(pool.id, true);
  const { copied, copy } = useCopyFeedback();
  const summary = invite.data;
  const consoleOrigin = mapEditionUrlForHost(
    EDITION.consoleUrl,
    status?.effectiveOrigin ?? status?.host,
  );
  const link = summary ? lotteryInviteLink(summary.path, consoleOrigin) : "";
  const config = pool.inviteConfig;

  return (
    <div className="flex flex-col gap-2.5 rounded-[var(--lk-radius-inner)] bg-[var(--lk-fill)] p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="m-0 min-w-0 flex-[1_1_220px] text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
          {t(
            config?.rewardTo === "both"
              ? "luchikey.lottery.invite.rewardBoth"
              : "luchikey.lottery.invite.rewardInviter",
          )}
        </p>
        {summary && (
          <dl className="m-0 flex items-center gap-3">
            {METRICS.map((metric) => {
              const highlight =
                metric === "qualified" && summary.qualified > 0;
              return (
                // 数字在上、名称在下（读屏按 dt、dd 的顺序读）
                <div
                  key={metric}
                  data-qualified-highlight={highlight ? "true" : undefined}
                  className={cn(
                    "flex flex-col-reverse text-center",
                    highlight &&
                      "rounded-[var(--lk-radius-inner)] bg-[var(--lk-status-ok-bg)] px-2.5 py-1 text-[var(--lk-status-ok-fg)]",
                  )}
                >
                  <dt
                    className={cn(
                      "text-[11.5px] leading-4",
                      highlight
                        ? "font-semibold text-[var(--lk-status-ok-fg)]"
                        : "text-[var(--lk-ink-3)]",
                    )}
                  >
                    {t(`luchikey.lottery.invite.${metric}`)}
                  </dt>
                  <dd
                    className={cn(
                      "lk-num m-0 text-[16px] font-extrabold leading-5",
                      highlight
                        ? "text-[var(--lk-status-ok-fg)]"
                        : "text-[var(--lk-ink-1)]",
                    )}
                  >
                    {formatCount(summary[metric], locale)}
                  </dd>
                </div>
              );
            })}
          </dl>
        )}
      </div>
      {summary && link && (
        <div className="flex min-w-0 items-center gap-2">
          <label htmlFor={linkId} className="sr-only">
            {t("luchikey.lottery.invite.link")}
          </label>
          <input
            id={linkId}
            readOnly
            value={link}
            onFocus={(event) => event.currentTarget.select()}
            className={cn(
              FIELD_CLASS,
              "h-9 min-w-0 flex-1 border text-[12.5px]",
            )}
          />
          <PillButton
            variant="soft"
            icon={copied ? Check : Copy}
            onClick={() =>
              void copy(link, {
                successMessage: t("luchikey.lottery.invite.copied"),
                errorMessage: t("luchikey.lottery.invite.copyFailed"),
              })
            }
          >
            {t("luchikey.lottery.invite.copy")}
          </PillButton>
        </div>
      )}
      {summary && !link && !invite.isError && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--lk-radius-inner)] border border-[var(--lk-line)] bg-[var(--lk-raised)] px-3 py-2">
          <p className="m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]">
            {t("luchikey.lottery.invite.linkUnavailable", {
              defaultValue: "暂未生成专属邀请链接，请稍后重试。",
            })}
          </p>
          <PillButton
            variant="outline"
            size="sm"
            icon={RotateCw}
            loading={invite.isFetching}
            onClick={() => void invite.refetch()}
          >
            {t("luchikey.lottery.retry")}
          </PillButton>
        </div>
      )}
      {!summary && !invite.isError && (
        <div
          aria-hidden="true"
          className="h-9 rounded-full bg-[var(--lk-fill-hover)] motion-safe:animate-pulse"
        />
      )}
      {invite.isError && (
        <div className="flex flex-wrap items-center gap-2">
          <FormErrorAlert>
            {t("luchikey.lottery.invite.loadFailed", {
              error: lotteryErrorMessage(t, invite.error),
            })}
          </FormErrorAlert>
          <PillButton
            variant="outline"
            size="sm"
            icon={RotateCw}
            loading={invite.isFetching}
            onClick={() => void invite.refetch()}
          >
            {t("luchikey.lottery.retry")}
          </PillButton>
        </div>
      )}
      {summary?.invited && pool.mode === "invite_recharge" && (
        <p className="lk-num m-0 text-[12px] leading-4 text-[var(--lk-ink-2)]">
          {t("luchikey.lottery.invite.incoming", {
            amount: formatUsd(summary.incomingProgress, locale),
            threshold: formatUsd(pool.threshold, locale),
          })}
        </p>
      )}
      {pool.mode === "invite_visit" && config?.rewardTo === "both" && (
        <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-2)]">
          {t("luchikey.lottery.invite.visitRecipientNote")}
        </p>
      )}
      <p className="lk-num m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
        {t("luchikey.lottery.invite.limits", {
          limit: formatCount(
            positiveOr(config?.dailyLimit, DEFAULT_DAILY_LIMIT),
            locale,
          ),
          ip: formatCount(
            positiveOr(config?.ipDailyLimit, DEFAULT_IP_LIMIT),
            locale,
          ),
        })}
      </p>
    </div>
  );
}
