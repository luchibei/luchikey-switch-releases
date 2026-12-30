import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import heroSwitchMonolith from "@/assets/visuals/hero-switch-monolith.webp";
import {
  DialogActions,
  DialogHeading,
  NARROW_DIALOG_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type {
  LuchiKeyWhatsNewEntry,
  LuchiKeyWhatsNewLang,
} from "@/config/luchikeyWhatsNew";
import { deferPopupsThisSession } from "./notices/noticeSession";

/** 与 `src/config/luchikeyWhatsNew.ts` 保持一致，避免首屏静态引入全量历史更新说明 */
const LUCHIKEY_WHATS_NEW_STORAGE_KEY = "luchikey:last-seen-version";

function resolveWhatsNewLang(
  language: string | undefined | null,
): LuchiKeyWhatsNewLang {
  const normalized = (language ?? "").trim().toLowerCase();
  if (
    normalized === "zh-tw" ||
    normalized.startsWith("zh-tw-") ||
    normalized.startsWith("zh-hk") ||
    normalized.startsWith("zh-mo") ||
    normalized.startsWith("zh-hant")
  ) {
    return "zh-TW";
  }
  if (normalized.startsWith("zh")) {
    return "zh";
  }
  return "en";
}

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
  return (
    document.querySelector(
      '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]',
    ) !== null
  );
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
      const normalized = currentVersion.trim();
      if (!normalized) return;

      const lastSeen = safeReadLastSeenVersion();
      // 首次安装静默记录；同版本日常启动零动态加载
      if (lastSeen === null) {
        safeWriteLastSeenVersion(normalized);
        return;
      }
      if (lastSeen.trim() === normalized) {
        return;
      }

      let decision;
      try {
        const { resolveUpgradeWhatsNew } = await import(
          "@/config/luchikeyWhatsNew"
        );
        if (!active) return;
        decision = resolveUpgradeWhatsNew(normalized, lastSeen);
      } catch {
        return;
      }

      if (decision.shouldRecordSilently) {
        safeWriteLastSeenVersion(normalized);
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
      <DialogContent
        className={`${NARROW_DIALOG_CLASS} overflow-hidden`}
        onInteractOutside={() => handleClose()}
      >
        <div
          data-testid="lk-whats-new-hero"
          className="relative aspect-[16/5] w-full shrink-0 overflow-hidden bg-[#09152f]"
        >
          <img
            src={heroSwitchMonolith}
            alt=""
            draggable={false}
            className="h-full w-full object-cover"
          />
        </div>

        <DialogHeading
          icon={Sparkles}
          tone="blue"
          title={t("luchikey.whatsNew.title", {
            version: entry.version,
            defaultValue: `LuchiKey v${entry.version} 更新亮点`,
          })}
          description={t("luchikey.whatsNew.subtitle", {
            defaultValue: "已为你完成升级，以下是本次主要改进：",
          })}
          onClose={handleClose}
          closeLabel={t("common.close", { defaultValue: "关闭" })}
        />

        <ul className="m-0 min-h-0 flex-auto list-none space-y-2.5 overflow-y-auto px-7 py-4">
          {entry.items.map((item) => (
            <li
              key={item.title.en}
              className="lk-panel border border-[color:var(--lk-line-soft)] px-4 py-3"
            >
              <div className="text-[14px] font-bold leading-5 text-[var(--lk-ink-1)]">
                {item.title[lang]}
              </div>
              <div className="mt-1 text-[12.5px] leading-relaxed text-[var(--lk-ink-2)]">
                {item.detail[lang]}
              </div>
            </li>
          ))}
        </ul>

        <DialogActions>
          <PillButton type="button" variant="primary" onClick={handleClose}>
            {t("luchikey.whatsNew.confirm", { defaultValue: "知道了" })}
          </PillButton>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}
