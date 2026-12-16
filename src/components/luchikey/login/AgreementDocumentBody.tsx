import type { RelayAgreementDocument } from "@/lib/api/relayAccount";
import { NoticeMarkdown } from "../notices/NoticeMarkdown";

interface AgreementDocumentBodyProps {
  document: RelayAgreementDocument;
  title: string;
}

/** 协议正文容器：使用 NoticeMarkdown 安全渲染，支持键盘滚动聚焦 */
export function AgreementDocumentBody({
  document,
  title,
}: AgreementDocumentBodyProps) {
  return (
    <div
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 滚动正文区需要键盘聚焦滚动
      tabIndex={0}
      aria-label={title}
      className="max-h-[55vh] overflow-y-auto px-6 py-2 text-[var(--lk-ink-2)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)]"
    >
      <NoticeMarkdown text={document.contentMd} />
    </div>
  );
}
