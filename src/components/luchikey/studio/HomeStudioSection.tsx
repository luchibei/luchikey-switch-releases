import { useTranslation } from "react-i18next";
import { ArrowUpRight, MessagesSquare, Sparkles } from "lucide-react";
import { PillButton, RoundBadge } from "@/components/luchikey/kit";
import { HomeSection } from "../home/HomeSection";
import { useOpenStudio } from "./useOpenStudio";

export function HomeStudioSection() {
  const { t } = useTranslation();
  const { open, openPlain, signedIn, openingTarget } = useOpenStudio();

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
          className="lk-row flex items-center justify-between gap-3 rounded-[20px] p-4"
        >
          <div className="flex min-w-0 items-center gap-3">
            <RoundBadge tone="purple" size={40} icon={Sparkles} />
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
            disabled={openingTarget !== null}
            loading={openingTarget === "image"}
            trailingIcon={ArrowUpRight}
            onClick={() => launch("image")}
          >
            {t("luchikey.studio.openAction")}
          </PillButton>
        </div>

        <div
          data-testid="lk-studio-card-chat"
          className="lk-row flex items-center justify-between gap-3 rounded-[20px] p-4"
        >
          <div className="flex min-w-0 items-center gap-3">
            <RoundBadge tone="cyan" size={40} icon={MessagesSquare} />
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
            disabled={openingTarget !== null}
            loading={openingTarget === "chat"}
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
