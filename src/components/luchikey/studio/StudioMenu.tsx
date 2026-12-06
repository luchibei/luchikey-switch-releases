import { useTranslation } from "react-i18next";
import { ArrowUpRight, MessagesSquare, Sparkles } from "lucide-react";
import { IconCircleButton } from "@/components/luchikey/kit";
import { HoverTip } from "@/components/ui/hover-tip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { studioTargetHost, useOpenStudio } from "./useOpenStudio";

export function StudioMenu() {
  const { t } = useTranslation();
  const { status } = useRelayAccount();
  const { open, openPlain, signedIn, isOpening } = useOpenStudio();
  const relayOrigin = status?.effectiveOrigin ?? status?.host;

  const trigger = (target: "image" | "chat") => {
    if (signedIn) void open(target);
    else void openPlain(target);
  };

  return (
    <DropdownMenu>
      <HoverTip
        content={t("luchikey.studio.menuLabel")}
        disableHoverableContent
      >
        <DropdownMenuTrigger asChild>
          <IconCircleButton
            aria-label={t("luchikey.studio.menuLabel")}
            title=""
            icon={Sparkles}
            variant="white"
          />
        </DropdownMenuTrigger>
      </HoverTip>
      <DropdownMenuContent align="end" className="min-w-[230px]">
        <DropdownMenuLabel className="text-[12px] font-semibold text-fg-2">
          {t("luchikey.studio.sectionTitle")}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={isOpening("image")}
          onSelect={() => trigger("image")}
        >
          <Sparkles className="me-2 h-4 w-4 text-[var(--lk-badge-purple-fg)]" />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold">
              {t("luchikey.studio.imageTitle")}
            </div>
            <div className="text-[11px] text-fg-2">
              {studioTargetHost("image", relayOrigin)}
            </div>
          </div>
          <ArrowUpRight className="ms-2 h-3.5 w-3.5 text-fg-2" />
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={isOpening("chat")}
          onSelect={() => trigger("chat")}
        >
          <MessagesSquare className="me-2 h-4 w-4 text-[var(--lk-badge-cyan-fg)]" />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold">
              {t("luchikey.studio.chatTitle")}
            </div>
            <div className="text-[11px] text-fg-2">
              {studioTargetHost("chat", relayOrigin)}
            </div>
          </div>
          <ArrowUpRight className="ms-2 h-3.5 w-3.5 text-fg-2" />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
