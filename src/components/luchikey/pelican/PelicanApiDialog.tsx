import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Check, Code, Copy, KeyRound } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  IconCircleButton,
  PillButton,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { EDITION } from "@/config/edition";
import type { GlobalPage } from "@/lib/navigation";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  pelicanApiExamples,
  pelicanApiUrls,
  type PelicanApiExample,
} from "./pelicanApiExamples";

const NOTE_CLASS = "m-0 text-[12px] leading-[18px] text-[var(--lk-ink-3)]";

/**
 * 作品 API 的说明：两个地址、三段 curl 示例（每段一个复制按钮）、「管理 API Key」。
 * 只在网关开放了 API Key 读取作品（api_enabled）时从作品页打开。示例里只有占位符。
 */
export function PelicanApiDialog({
  open,
  onClose,
  onNavigate,
}: {
  open: boolean;
  onClose: () => void;
  onNavigate: (page: GlobalPage) => void;
}) {
  const { t } = useTranslation();
  const { status } = useRelayAccount();
  const origin = (status?.effectiveOrigin || EDITION.relayBaseUrl).replace(
    /\/+$/,
    "",
  );
  const manageKeys = () => {
    onClose();
    onNavigate("lkKeys");
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="max-h-[88vh] max-w-[min(720px,92vw)]"
        data-testid="lk-pelican-api"
      >
        <DialogHeading
          icon={Code}
          tone="purple"
          title={t("luchikey.pelican.api.title")}
          description={t("luchikey.pelican.api.intro")}
        />
        <div className="flex min-h-0 flex-auto flex-col gap-4 overflow-y-auto px-7 pt-2">
          <p className={NOTE_CLASS}>{t("luchikey.pelican.api.readOnly")}</p>
          <Endpoints origin={origin} />
          <p className={NOTE_CLASS}>{t("luchikey.pelican.api.auth")}</p>
          <section className="flex flex-col gap-3">
            <h3 className="m-0 text-[14px] font-bold leading-5 text-[var(--lk-ink-1)]">
              {t("luchikey.pelican.api.examples")}
            </h3>
            <p className={NOTE_CLASS}>{t("luchikey.pelican.api.shellNote")}</p>
            {pelicanApiExamples(origin).map((example) => (
              <ExampleBlock key={example.key} example={example} />
            ))}
          </section>
          <div className="flex flex-col gap-1 border-t border-[var(--lk-line)] pt-3">
            <p className={NOTE_CLASS}>{t("luchikey.pelican.api.polling")}</p>
            <p className={NOTE_CLASS}>{t("luchikey.pelican.api.keySafety")}</p>
          </div>
        </div>
        <DialogActions>
          <PillButton variant="outline" icon={KeyRound} onClick={manageKeys}>
            {t("luchikey.pelican.api.manageKeys")}
          </PillButton>
          <PillButton onClick={onClose}>
            {t("luchikey.pelican.api.close")}
          </PillButton>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

/** 复制一段文字：成功时图标短暂变成对勾并提示；不是密钥，不走敏感剪贴板 */
function useCopyText() {
  const { t } = useTranslation();
  const { copied, copy } = useCopyFeedback();
  const copyText = (text: string) =>
    void copy(text, {
      successMessage: t("luchikey.pelican.api.copied"),
      errorMessage: t("luchikey.pelican.api.copyFailed"),
    });
  return { copied, copyText };
}

function Endpoints({ origin }: { origin: string }) {
  const { t } = useTranslation();
  const urls = pelicanApiUrls(origin);
  const rows = [
    { key: "manifest", name: t("luchikey.pelican.api.manifestEndpoint") },
    { key: "item", name: t("luchikey.pelican.api.itemEndpoint") },
  ] as const;
  return (
    <dl className="m-0 flex flex-col gap-2.5">
      {rows.map((row) => (
        <EndpointRow key={row.key} name={row.name} url={urls[row.key]} />
      ))}
    </dl>
  );
}

function EndpointRow({ name, url }: { name: string; url: string }) {
  const { t } = useTranslation();
  const { copied, copyText } = useCopyText();
  return (
    <div className="min-w-0">
      <dt className="mb-1 text-[12px] font-semibold leading-4 text-[var(--lk-ink-3)]">
        {name}
      </dt>
      <dd className="m-0 flex min-w-0 items-center gap-2">
        <code className="min-w-0 flex-1 select-all break-all font-mono text-[12px] leading-5 text-[var(--lk-ink-1)]">
          GET {url}
        </code>
        <IconCircleButton
          size={32}
          icon={copied ? Check : Copy}
          aria-label={t("luchikey.pelican.api.copyUrl", { name })}
          onClick={() => copyText(url)}
        />
      </dd>
    </div>
  );
}

function ExampleBlock({ example }: { example: PelicanApiExample }) {
  const { t } = useTranslation();
  const headingId = useId();
  const { copied, copyText } = useCopyText();
  const name = t(`luchikey.pelican.api.${example.key}Example`);
  return (
    <div
      role="group"
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-1.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span
          id={headingId}
          className="text-[13px] font-semibold leading-5 text-[var(--lk-ink-2)]"
        >
          {name}
        </span>
        <PillButton
          size="sm"
          variant="outline"
          icon={copied ? Check : Copy}
          aria-label={t("luchikey.pelican.api.copyExample", { name })}
          onClick={() => copyText(example.command)}
        >
          {t("luchikey.pelican.api.copy")}
        </PillButton>
      </div>
      {/* 能横向滚动的代码块要能用键盘聚焦 */}
      <pre
        tabIndex={0}
        aria-labelledby={headingId}
        className="m-0 max-w-full overflow-x-auto rounded-[var(--lk-radius-inner)] bg-[var(--lk-fill)] px-3.5 py-3 font-mono text-[12px] leading-5 text-[var(--lk-ink-1)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)]"
      >
        <code data-testid={`lk-pelican-api-${example.key}`}>
          {example.command}
        </code>
      </pre>
      <p className={NOTE_CLASS}>
        {t(`luchikey.pelican.api.${example.key}Hint`)}
      </p>
    </div>
  );
}
