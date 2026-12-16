import type { MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Check, Copy, Image as ImageIcon } from "lucide-react";
import { IconCircleButton, useCopyFeedback } from "@/components/luchikey/kit";
import { settingsApi } from "@/lib/api/settings";
import { toast } from "@/lib/toast";
import { hostOf } from "./noticeLinks";

/*
 * 公告正文里能点的东西：链接、图片按钮、代码块的复制。链接和图片都交给系统浏览器打开
 * （settingsApi.openExternal 只放行 http/https），应用里不跳转、不加载远程图片。
 */

/** 用系统浏览器打开；打不开时提示地址，方便用户自己复制 */
async function openInBrowser(url: string, failText: string): Promise<void> {
  try {
    await settingsApi.openExternal(url);
  } catch {
    toast.error(failText);
  }
}

const LINK_CLASS =
  "rounded-[3px] font-semibold text-[var(--lk-link)] underline underline-offset-2 hover:text-[var(--lk-link-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]";

/** 链接：留着 href 让读屏认得是链接，点击时拦下，交给系统浏览器；悬停看得到会打开哪个网站 */
export function NoticeLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    void openInBrowser(href, t("luchikey.notices.openFailed", { url: href }));
  };
  return (
    <a
      href={href}
      title={t("luchikey.notices.openLink", { host: hostOf(href) })}
      rel="noopener noreferrer"
      onClick={open}
      // 中键、拖拽都不让应用窗口自己去打开
      onAuxClick={(event) => event.preventDefault()}
      onDragStart={(event) => event.preventDefault()}
      className={LINK_CLASS}
    >
      {children}
      <ArrowUpRight
        aria-hidden="true"
        className="ms-0.5 inline h-3 w-3 align-[-1px] opacity-70"
      />
    </a>
  );
}

/**
 * 图片：不自动加载（加载远程图片会把用户的 IP 告诉对方），画成一个按钮，点了在浏览器里看。
 * 地址不是 http(s)、或者在链接里面时，只显示说明文字。
 */
export function NoticeImage({
  src,
  alt,
  inLink,
}: {
  src: string | null;
  alt: string;
  inLink: boolean;
}) {
  const { t } = useTranslation();
  if (!src || inLink) {
    if (alt) return <>{alt}</>;
    return inLink ? <>{t("luchikey.notices.image")}</> : null;
  }
  return (
    <button
      type="button"
      title={t("luchikey.notices.openImage", { host: hostOf(src) })}
      onClick={() =>
        void openInBrowser(src, t("luchikey.notices.openFailed", { url: src }))
      }
      className="mx-0.5 inline-flex max-w-full items-center gap-1.5 rounded-full bg-[var(--lk-fill)] px-2.5 py-0.5 align-middle text-[12.5px] font-semibold leading-5 text-[var(--lk-link)] hover:bg-[var(--lk-fill-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
    >
      <ImageIcon aria-hidden="true" className="lk-icon h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 truncate">
        {alt
          ? t("luchikey.notices.imageNamed", { alt })
          : t("luchikey.notices.image")}
      </span>
      <ArrowUpRight
        aria-hidden="true"
        className="h-3 w-3 shrink-0 opacity-70"
      />
    </button>
  );
}

/** 代码块：等宽、横向滚动，右上角一键复制（配置、命令照着粘贴） */
export function NoticeCodeBlock({
  code,
  lang,
}: {
  code: string;
  lang: string;
}) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyFeedback();
  return (
    <div className="relative my-2 first:mt-0 last:mb-0">
      <pre className="m-0 overflow-x-auto rounded-[12px] bg-[var(--lk-fill)] py-2.5 pe-11 ps-3 font-mono text-[12px] leading-[18px] text-[var(--lk-ink-1)]">
        {lang && (
          <span className="mb-1 block select-none font-sans text-[11px] font-semibold text-[var(--lk-ink-3)]">
            {lang}
          </span>
        )}
        <code className="whitespace-pre">{code}</code>
      </pre>
      <IconCircleButton
        aria-label={t("luchikey.notices.copyCode")}
        icon={copied ? Check : Copy}
        variant="ghost"
        size={32}
        className="absolute end-1.5 top-1.5 bg-[var(--lk-fill)] hover:bg-[var(--lk-fill-hover)]"
        onClick={() =>
          void copy(code, {
            successMessage: t("luchikey.notices.codeCopied"),
            errorMessage: t("luchikey.notices.copyFailed"),
          })
        }
      />
    </div>
  );
}
