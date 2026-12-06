import { useTranslation } from "react-i18next";
import { NoticeMarkdown } from "../notices/NoticeMarkdown";

/** 站点价格 Markdown 说明（无内容时不占空间） */
export function PriceDescription({ text }: { text: string }) {
  const { t } = useTranslation();
  const trimmed = text.trim();
  if (!trimmed) return null;
  return (
    <section
      aria-label={t("luchikey.pricing.descriptionTitle")}
      className="lk-row rounded-2xl px-4 py-3"
    >
      <NoticeMarkdown
        text={trimmed}
        className="text-[12.5px] leading-[19px] text-[var(--lk-ink-2)]"
      />
    </section>
  );
}
