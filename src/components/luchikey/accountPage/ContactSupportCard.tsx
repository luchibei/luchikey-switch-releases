import { Fragment, useId } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Headset } from "lucide-react";
import { PillButton, RoundBadge } from "@/components/luchikey/kit";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/lib/toast";
import { useGatewaySettings } from "../account/queries";

/**
 * 联系方式里要能整段复制的部分：网址、邮箱、5–12 位的数字（QQ 号、群号、手机号）。
 * 网址、邮箱里有标点，双击只能选中一截；数字换行时也容易少选一位，所以单独做成「点一下复制」。
 * 顺序有讲究：先认网址、邮箱，网址里和邮箱前面的数字不再单独算。
 * 网址到空白、汉字或全角标点为止：中文里网址后面常常不空格直接接字（「官网 https://…。客服…」）。
 */
const COPYABLE =
  /(https?:\/\/[^\s<>"'\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]+)|([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})|(\d+)/g;
/** 网址后面紧跟的英文标点多半是句子的，不算网址 */
const URL_TAIL = /[.,;:!?)\]}'"]+$/;
const MIN_DIGITS = 5;
const MAX_DIGITS = 12;

interface Segment {
  readonly text: string;
  readonly copyable: boolean;
}

interface Span {
  readonly start: number;
  readonly end: number;
}

/** 认出来的可复制片段在原文里的位置（数字太短、太长的不算） */
function copyableSpans(text: string): Span[] {
  return Array.from(text.matchAll(COPYABLE)).flatMap((match) => {
    const start = match.index ?? 0;
    const token = match[1] ? match[0].replace(URL_TAIL, "") : match[0];
    const digitsOnly = match[3] !== undefined;
    if (
      digitsOnly &&
      (token.length < MIN_DIGITS || token.length > MAX_DIGITS)
    ) {
      return [];
    }
    return [{ start, end: start + token.length }];
  });
}

/** 把原文切成普通文字和可复制的片段，拼起来和原文一字不差 */
function contactSegments(text: string): Segment[] {
  const { segments, cursor } = copyableSpans(text).reduce<{
    segments: readonly Segment[];
    cursor: number;
  }>(
    (acc, span) => ({
      segments: [
        ...acc.segments,
        ...(span.start > acc.cursor
          ? [{ text: text.slice(acc.cursor, span.start), copyable: false }]
          : []),
        { text: text.slice(span.start, span.end), copyable: true },
      ],
      cursor: span.end,
    }),
    { segments: [], cursor: 0 },
  );
  return cursor < text.length
    ? [...segments, { text: text.slice(cursor), copyable: false }]
    : [...segments];
}

/** 复制并提示；剪贴板写不进去时也说一声，不悄悄失败 */
function useCopyWithToast() {
  const { t } = useTranslation();
  return async (text: string, done: string) => {
    try {
      await copyText(text);
      toast.success(done);
    } catch {
      toast.error(t("luchikey.contactSupport.copyFailed"));
    }
  };
}

/**
 * 联系客服（浅蓝的小卡）：站长在网关设置里写的联系方式，没写时整块不显示。
 * 这是站长写的自由文字：只当纯文本显示（不当 HTML、不自动变成链接），保留换行；
 * 网址、QQ 号这些点一下就整段复制，右边的「复制」复制全文。
 */
export function ContactSupportCard() {
  const { t } = useTranslation();
  const titleId = useId();
  const copy = useCopyWithToast();
  const contact = useGatewaySettings().data?.contactInfo ?? "";
  if (!contact) return null;

  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-[var(--lk-radius-card)] bg-[var(--lk-soft)] py-3 pe-3 ps-3"
    >
      <RoundBadge tone="light" size={40} icon={Headset} />
      <div className="flex min-w-0 flex-1 basis-[200px] flex-col gap-1 pt-0.5">
        <h2
          id={titleId}
          className="m-0 text-[14px] font-bold leading-[18px] text-[var(--lk-soft-fg)]"
        >
          {t("luchikey.contactSupport.title")}
        </h2>
        <p
          data-testid="lk-contact-text"
          className="m-0 whitespace-pre-wrap break-words text-[13px] leading-5 text-[var(--lk-ink-1)]"
        >
          {contactSegments(contact).map((segment, index) =>
            segment.copyable ? (
              <CopyablePart
                // 同一段文字切出来的顺序固定，用位置当键就够了
                key={index}
                text={segment.text}
                onCopy={() =>
                  void copy(
                    segment.text,
                    t("luchikey.contactSupport.partCopied"),
                  )
                }
              />
            ) : (
              <Fragment key={index}>{segment.text}</Fragment>
            ),
          )}
        </p>
      </div>
      {/* 卡片本身是浅蓝：用白色凸起的胶囊，不用浅蓝的 soft（会和底色糊在一起） */}
      <PillButton
        variant="white"
        size="sm"
        icon={Copy}
        aria-label={t("luchikey.contactSupport.copyAll")}
        onClick={() => void copy(contact, t("luchikey.contactSupport.copied"))}
      >
        {t("luchikey.contactSupport.copy")}
      </PillButton>
    </section>
  );
}

/** 文字里的一段网址、邮箱或号码：点一下复制这一整段（按钮名字里带着这段文字） */
function CopyablePart({ text, onCopy }: { text: string; onCopy: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      title={t("luchikey.contactSupport.partHint")}
      aria-label={t("luchikey.contactSupport.copyPart", { text })}
      onClick={onCopy}
      className="inline break-all rounded-[6px] px-0.5 text-start font-mono font-semibold text-[var(--lk-soft-fg)] underline decoration-dotted underline-offset-[3px] hover:bg-[var(--lk-soft-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
    >
      {text}
    </button>
  );
}
