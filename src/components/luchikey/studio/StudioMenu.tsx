import { useTranslation } from "react-i18next";
import {
  ArrowUpRight,
  ChevronDown,
  Loader2,
  MessagesSquare,
  Sparkles,
} from "lucide-react";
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
  const openingImage = isOpening("image");
  const openingChat = isOpening("chat");
  const anyOpening = openingImage || openingChat;

  const trigger = (target: "image" | "chat") => {
    if (signedIn) void open(target);
    else void openPlain(target);
  };

  return (
    <DropdownMenu>
      <HoverTip
        content={t("luchikey.studio.sectionHint")}
        disableHoverableContent
      >
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="studio-menu-trigger"
            aria-label={t("luchikey.studio.buttonLabel")}
            aria-busy={anyOpening || undefined}
            title=""
            className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-[color-mix(in_srgb,var(--lk-badge-purple-fg)_25%,transparent)] bg-[var(--lk-badge-purple-bg)] px-0 text-[13px] font-semibold text-[var(--lk-badge-purple-fg)] lk-shadow-chip motion-safe:transition-colors hover:brightness-[0.97] dark:hover:brightness-110 min-[960px]:w-auto min-[960px]:px-3"
          >
            {anyOpening ? (
              <Loader2
                className="h-3.5 w-3.5 shrink-0 motion-safe:animate-spin"
                aria-hidden="true"
              />
            ) : (
              <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="hidden min-[960px]:inline">
              {t("luchikey.studio.buttonLabel")}
            </span>
            <ChevronDown
              className="hidden h-3 w-3 shrink-0 opacity-75 min-[960px]:inline"
              aria-hidden="true"
            />
          </button>
        </DropdownMenuTrigger>
      </HoverTip>
      <DropdownMenuContent align="end" className="min-w-[230px]">
        <DropdownMenuLabel className="text-[12px] font-semibold text-fg-2">
          {t("luchikey.studio.sectionTitle")}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={openingImage}
          onSelect={() => trigger("image")}
        >
          {openingImage ? (
            <Loader2
              className="me-2 h-4 w-4 text-[var(--lk-badge-purple-fg)] motion-safe:animate-spin"
              aria-hidden="true"
            />
          ) : (
            <Sparkles
              className="me-2 h-4 w-4 text-[var(--lk-badge-purple-fg)]"
              aria-hidden="true"
            />
          )}
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold">
              {t("luchikey.studio.imageTitle")}
            </div>
            <div className="text-[11px] text-fg-2">
              {openingImage
                ? t("luchikey.studio.opening")
                : studioTargetHost("image", relayOrigin)}
            </div>
          </div>
          <ArrowUpRight
            className="ms-2 h-3.5 w-3.5 text-fg-2"
            aria-hidden="true"
          />
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={openingChat}
          onSelect={() => trigger("chat")}
        >
          {openingChat ? (
            <Loader2
              className="me-2 h-4 w-4 text-[var(--lk-badge-cyan-fg)] motion-safe:animate-spin"
              aria-hidden="true"
            />
          ) : (
            <MessagesSquare
              className="me-2 h-4 w-4 text-[var(--lk-badge-cyan-fg)]"
              aria-hidden="true"
            />
          )}
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold">
              {t("luchikey.studio.chatTitle")}
            </div>
            <div className="text-[11px] text-fg-2">
              {openingChat
                ? t("luchikey.studio.opening")
                : studioTargetHost("chat", relayOrigin)}
            </div>
          </div>
          <ArrowUpRight
            className="ms-2 h-3.5 w-3.5 text-fg-2"
            aria-hidden="true"
          />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
