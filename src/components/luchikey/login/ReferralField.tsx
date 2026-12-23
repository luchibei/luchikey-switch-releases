import { forwardRef, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, ClipboardPaste } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { useOptionalRelayAccount } from "../account/RelayAccountProvider";
import { useOpenRelayConsolePath } from "../useOpenRelayConsole";
import { affCodeFrom } from "./authRules";
import { FieldNote } from "./FieldNotes";
import {
  affCodeShaped,
  consoleRegisterPath,
  extractLabeledAffCode,
  parseInviteLink,
} from "./inviteLink";

export interface InviteParams {
  aff: string;
  promo: string | null;
  lotteryInvite: string | null;
}

interface ReferralFieldProps {
  value: string;
  onValueChange: (value: string) => void;
  onInvite?: (invite: InviteParams) => void;
  promoNotice?: string | null;
  error?: string;
  disabled?: boolean;
}

type PasteStatus =
  | { tone: "ok"; text: string }
  | { tone: "error"; text: string }
  | { tone: "hint"; text: string };

/**
 * 推荐人的邀请码（默认展开，支持一键粘贴本站邀请链接并提取 aff / promo / lottery_invite）。
 */
export const ReferralField = forwardRef<HTMLInputElement, ReferralFieldProps>(
  function ReferralField(
    { value, onValueChange, onInvite, promoNotice, error, disabled = false },
    ref,
  ) {
    const { t } = useTranslation();
    const id = useId();
    const errorId = useId();
    const inputRef = useRef<HTMLInputElement | null>(null);
    const relayHost = useOptionalRelayAccount()?.status?.host;
    const openConsolePath = useOpenRelayConsolePath();

    const [pasteStatus, setPasteStatus] = useState<PasteStatus | null>(null);
    const [lotteryInvite, setLotteryInvite] = useState<string | null>(null);
    const [pasting, setPasting] = useState(false);

    const setMergedRef = (node: HTMLInputElement | null) => {
      inputRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    };

    const handleChange = (raw: string) => {
      setPasteStatus(null);
      const parsed = parseInviteLink(raw, relayHost);
      if (parsed?.kind === "ok") {
        onValueChange(parsed.aff);
        setLotteryInvite(parsed.lotteryInvite);
        onInvite?.({
          aff: parsed.aff,
          promo: parsed.promo,
          lotteryInvite: parsed.lotteryInvite,
        });
        return;
      }
      setLotteryInvite(null);
      onValueChange(affCodeFrom(raw, relayHost));
    };

    const handlePaste = async () => {
      if (pasting || disabled) return;
      setPasting(true);
      try {
        const text = await navigator.clipboard.readText();
        const trimmed = text.trim();
        const parsed = parseInviteLink(trimmed, relayHost);
        if (!parsed) {
          onValueChange(trimmed);
          setLotteryInvite(null);
          setPasteStatus(null);
          return;
        }
        if (parsed.kind === "ok") {
          onValueChange(parsed.aff);
          setLotteryInvite(parsed.lotteryInvite);
          setPasteStatus({
            tone: "ok",
            text: t("luchikey.auth.register.affFromLink", {
              code: parsed.aff,
            }),
          });
          onInvite?.({
            aff: parsed.aff,
            promo: parsed.promo,
            lotteryInvite: parsed.lotteryInvite,
          });
        } else if (parsed.kind === "noCode") {
          setLotteryInvite(parsed.lotteryInvite);
          setPasteStatus({
            tone: "error",
            text: t("luchikey.auth.register.affLinkNoCode"),
          });
        } else if (parsed.kind === "foreign") {
          setPasteStatus({
            tone: "error",
            text: t("luchikey.auth.register.affForeignLink"),
          });
        } else {
          const labeled = extractLabeledAffCode(trimmed);
          onValueChange(labeled ?? trimmed);
          setLotteryInvite(null);
          setPasteStatus(
            labeled
              ? {
                  tone: "ok",
                  text: t("luchikey.auth.register.affFromLink", {
                    code: labeled,
                  }),
                }
              : null,
          );
        }
      } catch {
        setPasteStatus({
          tone: "hint",
          text: t("luchikey.auth.reset.pasteFailed"),
        });
        inputRef.current?.focus();
      } finally {
        setPasting(false);
      }
    };

    const note = error ? { tone: "error" as const, text: error } : pasteStatus;

    return (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id} className={FIELD_LABEL_CLASS}>
          {t("luchikey.auth.register.affCode")}
        </Label>
        <div className="flex gap-2">
          <Input
            ref={setMergedRef}
            id={id}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            className={`${FIELD_CLASS} min-w-0 flex-1`}
            placeholder={t("luchikey.auth.register.affPlaceholder")}
            value={value}
            aria-invalid={error ? true : undefined}
            aria-describedby={note ? errorId : undefined}
            onChange={(event) => handleChange(event.target.value)}
          />
          <PillButton
            type="button"
            variant="soft"
            icon={ClipboardPaste}
            className="h-10 shrink-0"
            disabled={disabled || pasting}
            onClick={() => void handlePaste()}
          >
            {t("luchikey.auth.reset.paste")}
          </PillButton>
        </div>
        {note && (
          <FieldNote id={errorId} tone={note.tone}>
            {note.text}
          </FieldNote>
        )}
        {promoNotice && <FieldNote tone="ok">{promoNotice}</FieldNote>}
        {lotteryInvite && (
          <div className="flex flex-col items-start gap-0.5">
            <FieldNote tone="hint">
              {t("luchikey.auth.register.lotteryInvite")}
            </FieldNote>
            <PillButton
              type="button"
              variant="link"
              size="sm"
              trailingIcon={ArrowUpRight}
              disabled={disabled}
              className="-ms-2 h-auto px-2 py-0.5 text-[12px]"
              onClick={() =>
                void openConsolePath(
                  consoleRegisterPath({
                    aff: affCodeShaped(value) ? value : undefined,
                    lotteryInvite,
                  }),
                )
              }
            >
              {t("luchikey.auth.register.lotteryInviteOpen")}
            </PillButton>
          </div>
        )}
      </div>
    );
  },
);
