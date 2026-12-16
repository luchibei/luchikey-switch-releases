import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import {
  BadgePercent,
  Copy,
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
} from "@/components/luchikey/kit";
import {
  AFFILIATE_INVITEES_LIMIT,
  inviteLink,
  type AffiliateDetail,
  type AffiliateInvitee,
} from "@/lib/api/relayAffiliate";
import { qrApi } from "@/lib/api/relayQr";
import { copyText } from "@/lib/clipboard";
import { formatCount, formatUsd } from "@/lib/luchikey/format";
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

/** 怎么得到返利（大白话）；有冻结中的额度时多一条冻结期的说明。只说「转入余额」，不说提现 */
export function AffiliateHowTo({ detail }: { detail: AffiliateDetail }) {
  const { t, i18n } = useTranslation();
  const rate = formatRate(detail.ratePercent, i18n.language);
  const steps = [
    t("luchikey.affiliate.how1"),
    t("luchikey.affiliate.how2", { rate }),
    t("luchikey.affiliate.how3"),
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
}: {
  invitees: readonly AffiliateInvitee[];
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
}: {
  invitee: AffiliateInvitee;
  locale: string;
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
      <span
        className={cn(
          "lk-num shrink-0 text-[12.5px] font-bold leading-5",
          invitee.totalRebate > 0
            ? "text-[var(--lk-status-ok-fg)]"
            : "text-[var(--lk-ink-3)]",
        )}
      >
        {t("luchikey.affiliate.inviteeRebate", {
          amount: formatUsd(invitee.totalRebate, locale),
        })}
      </span>
    </li>
  );
}
