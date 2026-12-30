import { useTranslation } from "react-i18next";
import { ArrowUpRight, MessagesSquare } from "lucide-react";
import studioLosslessLens from "@/assets/visuals/studio-lossless-lens.webp";
import { PillButton, RoundBadge } from "@/components/luchikey/kit";
import { HomeSection } from "../home/HomeSection";
import { useOpenStudio } from "./useOpenStudio";

export function HomeStudioSection() {
  const { t } = useTranslation();
  const { open, openPlain, signedIn, isOpening } = useOpenStudio();

  const launch = (target: "image" | "chat") => {
    if (signedIn) void open(target);
    else void openPlain(target);
  };

  return (
    <HomeSection
      id="lk-home-studio"
      title={t("luchikey.studio.sectionTitle")}
      aside={
        <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
          {t("luchikey.studio.sectionHint")}
        </p>
      }
    >
      <div className="grid gap-3.5 sm:grid-cols-2">
        <div
          data-testid="lk-studio-card-image"
          className="lk-row flex items-center justify-between gap-3 rounded-[20px] p-4 motion-safe:transition-[box-shadow,border-color,transform] motion-safe:duration-150 hover:shadow-[var(--lk-shadow-raised)]"
        >
          <div className="flex min-w-0 items-center gap-3">
            <span
              data-testid="lk-studio-image-visual"
              aria-hidden="true"
              className="relative h-11 w-11 shrink-0 overflow-hidden rounded-[13px] bg-[#09152f] ring-1 ring-inset ring-black/10 dark:ring-white/15"
            >
              <img
                src={studioLosslessLens}
                alt=""
                draggable={false}
                className="h-full w-full object-cover"
              />
            </span>
            <div className="min-w-0">
              <div
                title={t("luchikey.studio.imageTitle")}
                className="truncate text-[14.5px] font-bold text-[var(--lk-ink-1)]"
              >
                {t("luchikey.studio.imageTitle")}
              </div>
              <div
                title={t("luchikey.studio.imageDesc")}
                className="line-clamp-2 text-[12px] leading-4 text-[var(--lk-ink-3)]"
              >
                {t("luchikey.studio.imageDesc")}
              </div>
            </div>
          </div>
          <PillButton
            size="sm"
            variant="outline"
            disabled={isOpening("image")}
            loading={isOpening("image")}
            trailingIcon={ArrowUpRight}
            onClick={() => launch("image")}
          >
            {t("luchikey.studio.openAction")}
          </PillButton>
        </div>

        <div
          data-testid="lk-studio-card-chat"
          className="lk-row flex items-center justify-between gap-3 rounded-[20px] p-4 motion-safe:transition-[box-shadow,border-color,transform] motion-safe:duration-150 hover:shadow-[var(--lk-shadow-raised)]"
        >
          <div className="flex min-w-0 items-center gap-3">
            <RoundBadge tone="cyan" size={44} icon={MessagesSquare} />
            <div className="min-w-0">
              <div
                title={t("luchikey.studio.chatTitle")}
                className="truncate text-[14.5px] font-bold text-[var(--lk-ink-1)]"
              >
                {t("luchikey.studio.chatTitle")}
              </div>
              <div
                title={t("luchikey.studio.chatDesc")}
                className="line-clamp-2 text-[12px] leading-4 text-[var(--lk-ink-3)]"
              >
                {t("luchikey.studio.chatDesc")}
              </div>
            </div>
          </div>
          <PillButton
            size="sm"
            variant="outline"
            disabled={isOpening("chat")}
            loading={isOpening("chat")}
            trailingIcon={ArrowUpRight}
            onClick={() => launch("chat")}
          >
            {t("luchikey.studio.openAction")}
          </PillButton>
        </div>
      </div>
    </HomeSection>
  );
}
