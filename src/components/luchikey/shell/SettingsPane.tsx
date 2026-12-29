import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import {
  ArrowLeft,
  Database,
  Folder,
  Globe,
  Info,
  Route,
  SlidersHorizontal,
} from "lucide-react";
import {
  IconCircleButton,
  PillButton,
  type BadgeTone,
  type KitIcon,
} from "@/components/luchikey/kit";
import { HoverTip } from "@/components/ui/hover-tip";
import { EDITION } from "@/config/edition";
import { useUpdate } from "@/contexts/UpdateContext";
import { SETTINGS_SECTIONS, type SettingsSection } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { NavPill } from "./NavPill";
import { useShellRail } from "./rail";

/** 和设置页页头的图标一样（SettingsPage 的 SECTION_ICON；那个文件是懒加载的，不从它引） */
const SECTION_ICON: Record<SettingsSection, KitIcon> = {
  general: SlidersHorizontal,
  appConfig: Folder,
  routing: Route,
  network: Globe,
  data: Database,
  about: Info,
};

const SECTION_TONE: Record<SettingsSection, BadgeTone> = {
  general: "blue",
  appConfig: "amber",
  routing: "cyan",
  network: "green",
  data: "purple",
  about: "navy",
};

export interface SettingsPaneProps {
  settingsSection: SettingsSection;
  onSelectSettingsSection: (section: SettingsSection) => void;
  onExitSettings: () => void;
}

/** 进了设置后左边换成设置目录：「返回」、六个分组（当前的是藏青胶囊），底部是版本号。 */
export function SettingsPane({
  settingsSection,
  onSelectSettingsSection,
  onExitSettings,
}: SettingsPaneProps) {
  const { t } = useTranslation();
  const captionId = useId();
  const { hasUpdate, isDismissed } = useUpdate();
  const rail = useShellRail();
  // 读不到版本号（极少见）时底部不写，不影响设置本身
  const { data: version } = useQuery({
    queryKey: ["app-version"],
    queryFn: () => getVersion(),
    staleTime: Infinity,
  });

  return (
    <nav
      aria-label={t("nav.mainLabel")}
      className="lk-pane -mx-2 -mb-2 -mt-1 flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden px-2 pb-2 pt-1"
    >
      {rail ? (
        // 图标轨：只剩圆形的「返回」，名字在悬停提示里
        <HoverTip content={t("nav.back")} side="right" disableHoverableContent>
          <IconCircleButton
            aria-label={t("nav.back")}
            // 悬停提示已经有了，不要再叠一个系统的 title 提示
            title=""
            icon={ArrowLeft}
            variant="white"
            className="self-center"
            onClick={onExitSettings}
          />
        </HoverTip>
      ) : (
        <PillButton
          variant="white"
          icon={ArrowLeft}
          className="self-start"
          onClick={onExitSettings}
        >
          {t("nav.back")}
        </PillButton>
      )}
      <div
        id={captionId}
        className={
          rail
            ? "sr-only"
            : "mt-5 ps-2 text-[12px] font-bold leading-4 tracking-[0.04em] text-[var(--lk-ink-3)]"
        }
      >
        {t("nav.settings")}
      </div>
      <div
        role="group"
        aria-labelledby={captionId}
        className={cn("flex shrink-0 flex-col gap-0.5", rail ? "mt-4" : "mt-2")}
      >
        {SETTINGS_SECTIONS.map((section) => {
          const updateDot = section === "about" && hasUpdate && !isDismissed;
          return (
            <NavPill
              key={section}
              label={t(`settings.sections.${section}`)}
              icon={SECTION_ICON[section]}
              tone={SECTION_TONE[section]}
              current={settingsSection === section}
              dot={updateDot}
              hint={updateDot ? t("nav.settingsHasUpdate") : undefined}
              onClick={() => onSelectSettingsSection(section)}
            />
          );
        })}
      </div>
      {version && !rail && (
        <p className="m-0 mt-auto shrink-0 ps-2 pt-4 text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {EDITION.appName} v{version}
        </p>
      )}
    </nav>
  );
}
