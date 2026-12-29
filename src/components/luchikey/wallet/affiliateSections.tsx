import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import {
  BadgePercent,
  Copy,
  Gift,
  HandCoins,
  MessageSquareShare,
  PiggyBank,
  Snowflake,
  UserPlus,
} from "lucide-react";
import {
  FormErrorAlert,
  PillButton,
  StatTile,
  StatusPill,
} from "@/components/luchikey/kit";
import {
  AFFILIATE_INVITEES_LIMIT,
  INVITEE_REBATE_CAP_USD,
  INVITER_RECHARGE_THRESHOLD_USD,
  inviteLink,
  type AffiliateDetail,
  type AffiliateInvitee,
} from "@/lib/api/relayAffiliate";
import { qrApi } from "@/lib/api/relayQr";
import { copyText } from "@/lib/clipboard";
import { formatCount, formatUsd } from "@/lib/luchikey/format";
import { formatShortPayAmount } from "@/lib/luchikey/payment";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { relayQueryKeys } from "../account/queries";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  affiliateShareText,
  formatJoinedAt,
  formatRate,
} from "./affiliateText";
import { QrCode } from "./payment/QrCode";

/** 邀请链接二维码的边长（CSS 像素） */
const QR_SIZE = 112;

/** 小标题（「怎么得到返利」「邀请到的朋友」） */
const SECTION_TITLE_CLASS =
  "m-0 text-[13px] font-extrabold leading-5 text-[var(--lk-ink-1)]";

/** 复制并提示；剪贴板写不进去时也说一声，不悄悄失败 */
function useCopyWithToast() {
  const { t } = useTranslation();
  return async (text: string, done: string) => {
    try {
      await copyText(text);
      toast.success(done);
    } catch {
      toast.error(t("luchikey.affiliate.copyFailed"));
    }
  };
}

/**
 * 邀请卡（卡包风格的横幅）：邀请码、邀请链接（各带「复制」）、「复制分享文案」，右边是邀请
 * 链接的二维码。纸窄时二维码换到下面。
 */
export function AffiliateInviteCard({ detail }: { detail: AffiliateDetail }) {
  const { t, i18n } = useTranslation();
  const { status } = useRelayAccount();
  const copy = useCopyWithToast();
  // 网关第一次打开时就会生成邀请码；万一没给，不拼出一条没有邀请码的链接
  if (!detail.code.trim()) {
    return <FormErrorAlert>{t("luchikey.affiliate.noCode")}</FormErrorAlert>;
  }
  const link = inviteLink(detail.code, status?.effectiveOrigin ?? status?.host);
  const share = affiliateShareText(
    t,
    link,
    formatRate(detail.ratePercent, i18n.language),
  );

  return (
    <div
      role="group"
      aria-label={t("luchikey.affiliate.inviteTitle")}
      className="lk-banner flex flex-wrap items-center gap-4 p-[18px]"
    >
      {/* 右上角的同心细圆纹样（装饰，线色由 lk-banner 给）；内容都要 relative 才盖在它上面 */}
      <span
        aria-hidden="true"
        className="lk-guilloche pointer-events-none absolute -right-[120px] -top-[120px] h-[240px] w-[240px]"
      />
      <div className="relative flex min-w-0 flex-[1_1_240px] flex-col gap-3">
        <InviteField
          label={t("luchikey.affiliate.code")}
          copyLabel={t("luchikey.affiliate.copyCode")}
          onCopy={() =>
            void copy(detail.code, t("luchikey.affiliate.codeCopied"))
          }
        >
          <span className="lk-num min-w-0 truncate font-mono text-[20px] font-extrabold leading-7 tracking-[0.06em] text-[var(--lk-ink-1)]">
            {detail.code}
          </span>
        </InviteField>
        <InviteField
          label={t("luchikey.affiliate.link")}
          copyLabel={t("luchikey.affiliate.copyLink")}
          onCopy={() => void copy(link, t("luchikey.affiliate.linkCopied"))}
        >
          <span
            title={link}
            className="min-w-0 truncate text-[12.5px] leading-7 text-[var(--lk-ink-2)]"
          >
            {link}
          </span>
        </InviteField>
        {/* 横幅本身是浅蓝：用白色凸起的胶囊，不用浅蓝的 soft（会和底色糊在一起） */}
        <PillButton
          variant="white"
          icon={MessageSquareShare}
          className="self-start"
          onClick={() => void copy(share, t("luchikey.affiliate.shareCopied"))}
        >
          {t("luchikey.affiliate.copyShare")}
        </PillButton>
      </div>
      <InviteQr link={link} />
    </div>
  );
}

/** 一行：小标签在上，值和「复制」在下（按钮的名字说清复制的是什么） */
function InviteField({
  label,
  copyLabel,
  onCopy,
  children,
}: {
  label: string;
  copyLabel: string;
  onCopy: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[12px] font-semibold leading-4 text-[var(--lk-ink-3)]">
        {label}
      </span>
      <div className="flex min-w-0 items-center gap-2">
        {children}
        <PillButton
          size="sm"
          variant="outline"
          icon={Copy}
          aria-label={copyLabel}
          className="ms-auto"
          onClick={onCopy}
        >
          {t("luchikey.affiliate.copy")}
        </PillButton>
      </div>
    </div>
  );
}

/**
 * 邀请链接的二维码（本机生成），朋友用手机扫了直接打开注册页。生成不出来时整块不显示：
 * QrCode 自己的失败提示说的是「换一种付款方式」，这里用不上，旁边已经有「复制邀请链接」。
 */
function InviteQr({ link }: { link: string }) {
  const { t } = useTranslation();
  // 和 QrCode 是同一个查询（同一个键，缓存共用，不会多生成一次），只为知道生成失败了没有
  const query = useQuery({
    queryKey: relayQueryKeys.qr(link),
    queryFn: () => qrApi.matrix(link),
    staleTime: Infinity,
    retry: false,
  });
  if (query.isError) return null;
  return (
    <figure className="relative m-0 flex shrink-0 flex-col items-center gap-1.5">
      <QrCode
        text={link}
        label={t("luchikey.affiliate.qrLabel")}
        size={QR_SIZE}
      />
      <figcaption className="text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
        {t("luchikey.affiliate.qrHint")}
      </figcaption>
    </figure>
  );
}

/**
 * 返利的数字：可转入余额、累计返利；有冻结中的额度时多一整行「冻结中」（冻结期过了自动变成
 * 可转）；返利比例、已邀请人数。
 */
export function AffiliateStats({ detail }: { detail: AffiliateDetail }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  return (
    <div className="lk-panel grid grid-cols-2 gap-2 p-2">
      <StatTile
        icon={HandCoins}
        tone="green"
        label={t("luchikey.affiliate.available")}
        value={formatUsd(detail.available, locale)}
      />
      <StatTile
        icon={PiggyBank}
        tone="blue"
        label={t("luchikey.affiliate.lifetime")}
        value={formatUsd(detail.lifetime, locale)}
      />
      {detail.frozen > 0 && (
        <StatTile
          className="col-span-2"
          icon={Snowflake}
          tone="cyan"
          label={t("luchikey.affiliate.frozen")}
          value={formatUsd(detail.frozen, locale)}
          hint={t("luchikey.affiliate.frozenHint")}
        />
      )}
      <StatTile
        icon={BadgePercent}
        tone="purple"
        label={t("luchikey.affiliate.rate")}
        value={formatRate(detail.ratePercent, locale)}
      />
      <StatTile
        icon={UserPlus}
        tone="amber"
        label={t("luchikey.affiliate.invited")}
        value={formatCount(detail.invitedCount, locale)}
      />
    </div>
  );
}

/** 站点是否配置了受邀好友注册奖励（体验余额或注册充值券） */
export function hasInviteeSignupRewards(detail: AffiliateDetail): boolean {
  return (
    (detail.inviteeSignupBalance ?? 0) > 0 || Boolean(detail.inviteeCoupon)
  );
}

/** 邀请人累计充值解锁「受邀好友注册奖励」进度条（邀请人自身返利无此门槛） */
export function AffiliateUnlockProgress({
  totalRecharged,
  hasInviteeRewards = true,
  thresholdUsd = INVITER_RECHARGE_THRESHOLD_USD,
}: {
  totalRecharged?: number;
  hasInviteeRewards?: boolean;
  thresholdUsd?: number;
}) {
  const { t, i18n } = useTranslation();
  if (
    !hasInviteeRewards ||
    typeof totalRecharged !== "number" ||
    !Number.isFinite(totalRecharged)
  ) {
    return null;
  }
  const locale = i18n.language;
  const threshold =
    thresholdUsd > 0 ? thresholdUsd : INVITER_RECHARGE_THRESHOLD_USD;
  const recharged = Math.max(0, totalRecharged);
  const remaining = Math.max(0, threshold - recharged);
  const unlocked = remaining <= 0;
  const percent = Math.min(100, Math.round((recharged / threshold) * 100));
  const targetText = formatUsd(threshold, locale);
  const paidText = formatUsd(recharged, locale);

  return (
    <div
      data-testid="lk-affiliate-unlock-progress"
      className="lk-panel flex flex-col gap-2 px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12.5px] font-bold leading-5 text-[var(--lk-ink-1)]">
          {t("luchikey.affiliate.unlockTitle", {
            target: targetText,
            defaultValue: `好友注册奖励解锁进度（需累计充值满 ${targetText}）`,
          })}
        </span>
        <StatusPill tone={unlocked ? "ok" : "warn"} size="sm" dot={false}>
          {unlocked
            ? t("luchikey.affiliate.unlockMet", { defaultValue: "已解锁" })
            : t("luchikey.affiliate.unlockGap", {
                gap: formatUsd(remaining, locale),
                defaultValue: `还差 ${formatUsd(remaining, locale)}`,
              })}
        </StatusPill>
      </div>
      <div
        role="progressbar"
        aria-label={t("luchikey.affiliate.unlockProgressAria", {
          paid: paidText,
          target: targetText,
          defaultValue: `已累计充值 ${paidText}，目标 ${targetText}`,
        })}
        aria-valuemin={0}
        aria-valuemax={threshold}
        aria-valuenow={Math.min(recharged, threshold)}
        className="lk-progressbar h-2 w-full overflow-hidden rounded-full bg-[var(--lk-fill)]"
      >
        <div
          className={cn(
            "lk-progressbar-fill h-full w-full origin-left rounded-full motion-safe:transition-transform",
            unlocked
              ? "bg-[var(--lk-status-ok-fg)]"
              : "bg-[var(--lk-status-warn-fg)]",
          )}
          style={{ transform: `scaleX(${percent / 100})` }}
        />
      </div>
      <p className="lk-num m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]">
        {t("luchikey.affiliate.unlockSummary", {
          paid: paidText,
          target: targetText,
          defaultValue: `当前已累计充值 ${paidText} / ${targetText}`,
        })}
      </p>
    </div>
  );
}

/** 受邀好友注册福利（体验金 / 注册充值券） */
export function AffiliateInviteeRewards({
  detail,
}: {
  detail: AffiliateDetail;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const lines: string[] = [];
  const bal = detail.inviteeSignupBalance ?? 0;
  const lim = detail.inviteeSignupBalanceLimit ?? 0;
  if (bal > 0) {
    const amountStr = formatUsd(bal, locale);
    if (lim <= 0) {
      lines.push(
        t("luchikey.affiliate.inviteeSignupBalanceUnlimited", {
          amount: amountStr,
          defaultValue: `受邀好友注册即赠 ${amountStr} 体验余额`,
        }),
      );
    } else {
      const remaining =
        detail.inviteeSignupBalanceRemaining ??
        Math.max(lim - (detail.inviteeSignupBalanceGranted ?? 0), 0);
      if (remaining > 0) {
        lines.push(
          t("luchikey.affiliate.inviteeSignupBalanceLimited", {
            limit: lim,
            amount: amountStr,
            remaining,
            defaultValue: `前 ${lim} 位受邀好友注册各赠 ${amountStr}（剩余 ${remaining} 个名额）`,
          }),
        );
      } else {
        lines.push(
          t("luchikey.affiliate.inviteeSignupBalanceExhausted", {
            limit: lim,
            amount: amountStr,
            defaultValue: `前 ${lim} 位受邀好友注册各赠 ${amountStr}（名额已满）`,
          }),
        );
      }
    }
  }
  const c = detail.inviteeCoupon;
  if (c) {
    const minStr = formatShortPayAmount(c.minAmount, c.currency, locale);
    const days = c.validDays > 0 ? c.validDays : 30;
    if (c.kind === "fixed") {
      const valueStr = formatShortPayAmount(c.value, c.currency, locale);
      lines.push(
        t("luchikey.affiliate.inviteeCouponFixed", {
          min: minStr,
          value: valueStr,
          days,
          defaultValue: `受邀注册赠满 ${minStr} 减 ${valueStr} 充值券（${days} 天有效）`,
        }),
      );
    } else if (c.kind === "percent") {
      const isZh = locale.toLowerCase().startsWith("zh");
      const discountNumber =
        c.value > 0 && c.value < 100
          ? Math.round((100 - c.value) * 10) / 100
          : null;
      if (isZh && discountNumber !== null && discountNumber > 0) {
        const discount = String(discountNumber);
        if (c.maxDiscount > 0) {
          const maxStr = formatShortPayAmount(
            c.maxDiscount,
            c.currency,
            locale,
          );
          lines.push(
            t("luchikey.affiliate.inviteeCouponDiscountWithCap", {
              min: minStr,
              discount,
              max: maxStr,
              days,
              defaultValue: `受邀注册赠满 ${minStr} ${discount} 折充值券（最多减 ${maxStr}，${days} 天有效）`,
            }),
          );
        } else {
          lines.push(
            t("luchikey.affiliate.inviteeCouponDiscount", {
              min: minStr,
              discount,
              days,
              defaultValue: `受邀注册赠满 ${minStr} ${discount} 折充值券（${days} 天有效）`,
            }),
          );
        }
      } else {
        const percent = formatRate(c.value, locale);
        if (c.maxDiscount > 0) {
          const maxStr = formatShortPayAmount(
            c.maxDiscount,
            c.currency,
            locale,
          );
          lines.push(
            t("luchikey.affiliate.inviteeCouponPercentWithCap", {
              min: minStr,
              percent,
              max: maxStr,
              days,
              defaultValue: `受邀注册赠满 ${minStr} 立减 ${percent} 充值券（最多减 ${maxStr}，${days} 天有效）`,
            }),
          );
        } else {
          lines.push(
            t("luchikey.affiliate.inviteeCouponPercent", {
              min: minStr,
              percent,
              days,
              defaultValue: `受邀注册赠满 ${minStr} 立减 ${percent} 充值券（${days} 天有效）`,
            }),
          );
        }
      }
    } else if (c.kind === "bonus") {
      const percent = formatRate(c.value, locale);
      lines.push(
        t("luchikey.affiliate.inviteeCouponBonus", {
          min: minStr,
          percent,
          days,
          defaultValue: `受邀注册赠满 ${minStr} 加赠 ${percent} 充值券（${days} 天有效）`,
        }),
      );
    } else if (c.name) {
      lines.push(c.name);
    }
  }
  if (lines.length === 0) return null;
  return (
    <div
      data-testid="lk-affiliate-invitee-rewards"
      className="flex flex-col gap-1.5 rounded-[16px] bg-[var(--lk-status-ok-bg)] px-4 py-3 text-[var(--lk-status-ok-fg)]"
    >
      <p className="m-0 flex items-center gap-1.5 text-[12.5px] font-bold leading-5">
        <Gift aria-hidden="true" className="lk-icon h-4 w-4 shrink-0" />
        <span>
          {t("luchikey.affiliate.inviteeRewardsTitle", {
            defaultValue: "好友注册专属奖励",
          })}
        </span>
      </p>
      <ul className="m-0 flex list-disc flex-col gap-0.5 ps-5 text-[12px] leading-[18px]">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

/** 怎么得到返利（大白话）；有冻结中的额度时多一条冻结期的说明。只说「转入余额」，不说提现 */
export function AffiliateHowTo({
  detail,
  totalRecharged,
}: {
  detail: AffiliateDetail;
  totalRecharged?: number;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const rate = formatRate(detail.ratePercent, locale);
  const capUsd = detail.inviteeRebateCapUsd ?? INVITEE_REBATE_CAP_USD;
  const thresholdUsd =
    detail.inviterRechargeThresholdUsd ?? INVITER_RECHARGE_THRESHOLD_USD;
  const capText = formatUsd(capUsd, locale);
  const thresholdText = formatUsd(thresholdUsd, locale);
  const showInviteeThreshold = hasInviteeSignupRewards(detail);
  const thresholdStep = showInviteeThreshold
    ? typeof totalRecharged === "number" && Number.isFinite(totalRecharged)
      ? totalRecharged >= thresholdUsd
        ? t("luchikey.affiliate.howThresholdMet", {
            target: thresholdText,
            defaultValue: `你累计充值已满 ${thresholdText}，新邀请的好友可领取注册奖励（你自己的充值返利无此门槛）。`,
          })
        : t("luchikey.affiliate.howThresholdGap", {
            target: thresholdText,
            paid: formatUsd(Math.max(0, totalRecharged), locale),
            gap: formatUsd(Math.max(0, thresholdUsd - totalRecharged), locale),
            defaultValue: `邀请人累计充值满 ${thresholdText} 后，新邀请的好友才可领取注册奖励（当前已充 ${formatUsd(Math.max(0, totalRecharged), locale)}，还差 ${formatUsd(Math.max(0, thresholdUsd - totalRecharged), locale)}）；你自己的充值返利无此门槛。`,
          })
      : t("luchikey.affiliate.howThresholdGeneral", {
          target: thresholdText,
          defaultValue: `邀请人累计充值满 ${thresholdText} 后，新邀请的好友才可领取注册奖励；你自己的充值返利无此门槛。`,
        })
    : null;
  const steps = [
    t("luchikey.affiliate.how1"),
    t("luchikey.affiliate.how2", { rate }),
    t("luchikey.affiliate.how3"),
    t("luchikey.affiliate.howPerInviteeCap", {
      cap: capText,
      defaultValue: `每位受邀好友累计返利上限为 ${capText}，达到上限后不再继续累计。`,
    }),
    ...(thresholdStep ? [thresholdStep] : []),
    ...(detail.frozen > 0 ? [t("luchikey.affiliate.howFrozen")] : []),
  ];
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className={SECTION_TITLE_CLASS}>
        {t("luchikey.affiliate.howTitle")}
      </h3>
      <ol className="m-0 flex list-decimal flex-col gap-1 ps-5 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)] marker:font-bold marker:text-[var(--lk-ink-3)]">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
    </section>
  );
}

/**
 * 邀请到的朋友（网关最多给最近 100 位，新的在前）：打码的邮箱、用户名、注册日期，右边是
 * 这位朋友累计给你带来的返利。
 */
export function AffiliateInvitees({
  invitees,
  capUsd = INVITEE_REBATE_CAP_USD,
}: {
  invitees: readonly AffiliateInvitee[];
  capUsd?: number;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className={SECTION_TITLE_CLASS}>
          {t("luchikey.affiliate.inviteesTitle")}
        </h3>
        {invitees.length > 0 && (
          <span className="text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
            {t("luchikey.affiliate.inviteesLimit", {
              limit: AFFILIATE_INVITEES_LIMIT,
            })}
          </span>
        )}
      </div>
      {invitees.length === 0 ? (
        <p className="m-0 rounded-[16px] bg-[var(--lk-fill)] px-3 py-4 text-center text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
          {t("luchikey.affiliate.inviteesEmpty")}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {invitees.map((invitee, index) => (
            <InviteeRow
              // 网关没给 user_id 时都是 0：加上位置才唯一
              key={`${invitee.userId}:${index}`}
              invitee={invitee}
              locale={locale}
              capUsd={capUsd}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function InviteeRow({
  invitee,
  locale,
  capUsd,
}: {
  invitee: AffiliateInvitee;
  locale: string;
  capUsd: number;
}) {
  const { t } = useTranslation();
  const name = invitee.email || invitee.username || "—";
  const details = [
    invitee.email ? invitee.username : "",
    invitee.joinedAt
      ? t("luchikey.affiliate.joinedOn", {
          date: formatJoinedAt(invitee.joinedAt, locale),
        })
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="lk-row flex items-center gap-3 px-3 py-2">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] font-bold leading-5 text-[var(--lk-ink-1)]">
          {name}
        </span>
        {details && (
          <span className="truncate text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
            {details}
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <span
          className={cn(
            "lk-num text-[12.5px] font-bold leading-5",
            invitee.totalRebate > 0
              ? "text-[var(--lk-status-ok-fg)]"
              : "text-[var(--lk-ink-3)]",
          )}
        >
          {t("luchikey.affiliate.inviteeRebate", {
            amount: formatUsd(invitee.totalRebate, locale),
          })}
        </span>
        {invitee.totalRebate >= capUsd && (
          <StatusPill tone="warn" size="sm" dot={false}>
            {t("luchikey.affiliate.inviteeCapReached", {
              defaultValue: "已达上限",
            })}
          </StatusPill>
        )}
      </div>
    </li>
  );
}
