import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { settingsApi } from "@/lib/api/settings";
import type { HelpImage } from "@/lib/luchikey/helpImage";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { NoticeMarkdown } from "../../notices/NoticeMarkdown";

const HELP_OPEN_KEY = "luchikey-topup-help-open";

function readHelpOpen(): boolean {
  try {
    return localStorage.getItem(HELP_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

function saveHelpOpen(open: boolean): void {
  try {
    localStorage.setItem(HELP_OPEN_KEY, open ? "1" : "0");
  } catch {
    // 读写失败按默认折叠处理
  }
}

function previewLine(text: string | null | undefined): string {
  if (!text) return "";
  for (const raw of text.split(/\r?\n/)) {
    const clean = raw
      .replace(/^[#>*\-\s]+/, "")
      .replace(/[*_`[\]()]/g, "")
      .trim();
    if (clean) return clean;
  }
  return "";
}

/** 充值说明（可折叠）：支持 Markdown 正文和内联/外链说明图片 */
export function TopUpHelp({
  helpText,
  helpImage,
}: {
  helpText: string | null | undefined;
  helpImage: HelpImage | null | undefined;
}) {
  const { t } = useTranslation();
  const contentId = useId();
  const [open, setOpen] = useState(readHelpOpen);
  const [previewOpen, setPreviewOpen] = useState(false);
  const thumbRef = useRef<HTMLButtonElement>(null);

  const hasText = Boolean(helpText?.trim());
  if (!hasText && !helpImage) return null;

  const preview = previewLine(helpText);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    saveHelpOpen(next);
  };

  return (
    <div className="lk-panel flex flex-col px-3.5 py-2.5">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={contentId}
        onClick={toggle}
        className="flex min-w-0 items-center gap-2 text-start text-[12.5px] font-bold leading-5 text-[var(--lk-ink-2)] hover:text-[var(--lk-ink-1)]"
      >
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "lk-icon h-4 w-4 shrink-0 text-[var(--lk-ink-3)] motion-safe:transition-transform",
            open && "rotate-180",
          )}
        />
        <span className="shrink-0">{t("luchikey.pay.helpTitle")}</span>
        {!open && preview && (
          <span className="min-w-0 flex-1 truncate font-normal text-[var(--lk-ink-3)]">
            {preview}
          </span>
        )}
      </button>
      {open && (
        <div id={contentId} className="mt-2 flex flex-col gap-2.5 ps-6">
          {hasText && helpText && (
            <NoticeMarkdown
              text={helpText}
              className="text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]"
            />
          )}
          {helpImage?.kind === "inline" && (
            <>
              <button
                ref={thumbRef}
                type="button"
                onClick={() => setPreviewOpen(true)}
                className="self-start rounded-[12px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
              >
                <img
                  src={helpImage.src}
                  alt={t("luchikey.pay.helpImageAlt")}
                  className="max-h-28 rounded-[12px] object-contain"
                />
              </button>
              <Dialog
                open={previewOpen}
                onOpenChange={(next) => {
                  setPreviewOpen(next);
                  if (!next) {
                    window.requestAnimationFrame(() =>
                      thumbRef.current?.focus(),
                    );
                  }
                }}
              >
                <DialogContent
                  zIndex="nested"
                  className="max-w-[min(90vw,720px)] p-4"
                >
                  <DialogTitle className="sr-only">
                    {t("luchikey.pay.helpImageAlt")}
                  </DialogTitle>
                  <div className="flex flex-col items-center gap-3">
                    <img
                      src={helpImage.src}
                      alt={t("luchikey.pay.helpImageAlt")}
                      className="max-h-[75vh] w-auto rounded-[12px] object-contain"
                    />
                    <PillButton
                      variant="muted"
                      size="sm"
                      onClick={() => {
                        setPreviewOpen(false);
                        window.requestAnimationFrame(() =>
                          thumbRef.current?.focus(),
                        );
                      }}
                    >
                      {t("luchikey.pay.helpImageClose")}
                    </PillButton>
                  </div>
                </DialogContent>
              </Dialog>
            </>
          )}
          {helpImage?.kind === "external" && (
            <PillButton
              variant="link"
              size="sm"
              icon={ArrowUpRight}
              className="-ms-2.5 self-start"
              onClick={() => {
                void settingsApi.openExternal(helpImage.url).catch(() => {
                  toast.error(
                    t("luchikey.pay.helpImageOpenFailed", {
                      url: helpImage.url,
                    }),
                  );
                });
              }}
            >
              {t("luchikey.pay.helpImageOpen")}
            </PillButton>
          )}
        </div>
      )}
    </div>
  );
}
