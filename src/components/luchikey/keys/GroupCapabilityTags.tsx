import { useTranslation } from "react-i18next";
import type { RelayGroup } from "@/lib/api/relayAccount";
import { cn } from "@/lib/utils";
import { usePublicSettings } from "../account/queries";
import { groupCapabilities, type CapabilityTone } from "./groupCapabilities";

const TONE_CLASS: Record<CapabilityTone, string> = {
  amber: "bg-[var(--lk-badge-amber-bg)] text-[var(--lk-badge-amber-fg)]",
  purple: "bg-[var(--lk-badge-purple-bg)] text-[var(--lk-badge-purple-fg)]",
  blue: "bg-[var(--lk-badge-blue-bg)] text-[var(--lk-badge-blue-fg)]",
  slate: "bg-[var(--lk-badge-slate-bg)] text-[var(--lk-badge-slate-fg)]",
};

export function GroupCapabilityTags({
  group,
  max,
  className,
}: {
  group: RelayGroup | null | undefined;
  max?: number;
  className?: string;
}) {
  const { t } = useTranslation();
  const settings = usePublicSettings();
  const caps = groupCapabilities(t, group, settings.data?.serverUtcOffset);
  if (caps.length === 0) return null;

  const shown =
    max !== undefined && caps.length > max ? caps.slice(0, max) : caps;
  const hidden = max !== undefined && caps.length > max ? caps.slice(max) : [];

  return (
    <span className={cn("inline-flex flex-wrap items-center gap-1", className)}>
      {shown.map((cap) => (
        <span
          key={cap.id}
          title={cap.title}
          className={cn(
            "rounded-md px-1.5 py-0.5 text-[11px] font-semibold leading-[14px]",
            TONE_CLASS[cap.tone],
          )}
        >
          {cap.label}
        </span>
      ))}
      {hidden.length > 0 && (
        <span
          title={hidden.map((cap) => cap.label).join(" · ")}
          className={cn(
            "rounded-md px-1.5 py-0.5 text-[11px] font-semibold leading-[14px]",
            TONE_CLASS.slate,
          )}
        >
          +{hidden.length}
        </span>
      )}
    </span>
  );
}
