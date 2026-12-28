import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  LUCHIKEY_WHATS_NEW_STORAGE_KEY,
  resolveUpgradeWhatsNew,
  resolveWhatsNewLang,
  type LuchiKeyWhatsNewEntry,
} from "@/config/luchikeyWhatsNew";
import { deferPopupsThisSession } from "./notices/noticeSession";

function safeReadLastSeenVersion(): string | null {
  try {
    return window.localStorage.getItem(LUCHIKEY_WHATS_NEW_STORAGE_KEY);
  } catch {
    return null;
  }
}

function safeWriteLastSeenVersion(version: string): void {
  try {
    window.localStorage.setItem(LUCHIKEY_WHATS_NEW_STORAGE_KEY, version);
  } catch {
    // 忽略存储不可用（例如隐私模式受限）
  }
}

function hasAnotherOpenDialog(): boolean {
  if (typeof document === "undefined") return false;
  return document.querySelector('[role="dialog"][data-state="open"]') !== null;
}

const WHATS_NEW_DEFER_COOLDOWN_MS = 450;

export function LuchiKeyWhatsNewDialog({
  deferred = false,
  waitForDeferred = false,
  onOpenChange,
}: {
  deferred?: boolean;
  waitForDeferred?: boolean;
  onOpenChange?: (open: boolean) => void;
} = {}) {
  const { t, i18n } = useTranslation();
  const [entry, setEntry] = useState<LuchiKeyWhatsNewEntry | null>(null);
  const [open, setOpen] = useState(false);
  const [cooldownActive, setCooldownActive] = useState(false);
  const prevDeferredRef = useRef(deferred);
  const hasShownRef = useRef(false);

  useEffect(() => {
    const wasDeferred = prevDeferredRef.current;
    prevDeferredRef.current = deferred;
    if (wasDeferred && !deferred && !hasShownRef.current) {
      setCooldownActive(true);
      const timer = window.setTimeout(() => {
        setCooldownActive(false);
      }, WHATS_NEW_DEFER_COOLDOWN_MS);
      return () => window.clearTimeout(timer);
    }
  }, [deferred]);

  const justReleased =
    prevDeferredRef.current && !deferred && !hasShownRef.current;

  const visible =
    open &&
    (hasShownRef.current ||
      (!deferred && !waitForDeferred && !cooldownActive && !justReleased));

  useEffect(() => {
    if (visible) {
      hasShownRef.current = true;
      deferPopupsThisSession();
    }
    onOpenChange?.(visible);
  }, [onOpenChange, visible]);

  useEffect(() => {
    return () => {
      onOpenChange?.(false);
    };
  }, [onOpenChange]);

  useEffect(() => {
    let active = true;
    void (async () => {
      let currentVersion = "";
      try {
        currentVersion = await getVersion();
      } catch {
        return;
      }
      if (!active) return;
      const decision = resolveUpgradeWhatsNew(
        currentVersion,
        safeReadLastSeenVersion(),
      );
      if (decision.shouldRecordSilently) {
        safeWriteLastSeenVersion(currentVersion.trim());
        return;
      }
      if (decision.shouldShow && decision.entry) {
        if (hasAnotherOpenDialog()) return;
        setEntry(decision.entry);
        setOpen(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  if (!entry) return null;

  const lang = resolveWhatsNewLang(i18n.resolvedLanguage ?? i18n.language);

  const handleClose = () => {
    safeWriteLastSeenVersion(entry.version);
    setOpen(false);
  };

  return (
    <Dialog
      open={visible}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) handleClose();
      }}
    >
      <DialogContent className="max-w-md gap-4">
        <DialogHeader className="gap-1.5 text-left">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Sparkles className="h-4 w-4 shrink-0 text-primary" />
            <span>
              {t("luchikey.whatsNew.title", {
                version: entry.version,
                defaultValue: `LuchiKey v${entry.version} 更新亮点`,
              })}
            </span>
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {t("luchikey.whatsNew.subtitle", {
              defaultValue: "已为你完成升级，以下是本次主要改进：",
            })}
          </DialogDescription>
        </DialogHeader>

        <ul className="min-h-0 flex-auto space-y-3 overflow-y-auto px-6 py-1">
          {entry.items.map((item) => (
            <li
              key={item.title.en}
              className="rounded-lg border border-border/70 bg-muted/40 px-3.5 py-2.5"
            >
              <div className="text-sm font-medium text-foreground">
                {item.title[lang]}
              </div>
              <div className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {item.detail[lang]}
              </div>
            </li>
          ))}
        </ul>

        <DialogFooter>
          <Button type="button" onClick={handleClose}>
            {t("luchikey.whatsNew.confirm", { defaultValue: "知道了" })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
