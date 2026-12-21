import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Monitor, Moon, Sun } from "lucide-react";
import { IconCircleButton } from "@/components/luchikey/kit";
import { useOptionalTheme } from "@/components/theme-provider";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverTip } from "@/components/ui/hover-tip";

/** 外观单选列表（标题条和窄窗账号溢出子菜单共用） */
export function AppearanceRadioItems({
  theme,
  onChange,
}: {
  theme: "system" | "light" | "dark";
  onChange: (next: "system" | "light" | "dark") => void;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenuRadioGroup
      value={theme}
      onValueChange={(value) => onChange(value as "system" | "light" | "dark")}
    >
      <DropdownMenuRadioItem value="system">
        {t("settings.themeSystem")}
      </DropdownMenuRadioItem>
      <DropdownMenuRadioItem value="light">
        {t("settings.themeLight")}
      </DropdownMenuRadioItem>
      <DropdownMenuRadioItem value="dark">
        {t("settings.themeDark")}
      </DropdownMenuRadioItem>
    </DropdownMenuRadioGroup>
  );
}

/** 标题条共享的外观切换菜单（系统 / 浅色 / 深色）。 */
export function AppearanceMenu({ className }: { className?: string }) {
  const { t } = useTranslation();
  const themeCtx = useOptionalTheme();
  const [systemDark, setSystemDark] = useState<boolean>(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-color-scheme: dark)")?.matches === true,
  );

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    setSystemDark(media.matches);
    const onChange = (event?: MediaQueryListEvent) => {
      setSystemDark(event?.matches ?? media.matches);
    };
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    }
    media.addListener?.(onChange);
    return () => media.removeListener?.(onChange);
  }, []);

  if (!themeCtx) return null;

  const resolvedDark =
    themeCtx.theme === "dark" || (themeCtx.theme === "system" && systemDark);
  const appearanceLabel = t("luchikey.nav.appearance");
  const appearanceIcon =
    themeCtx.theme === "system" ? Monitor : resolvedDark ? Moon : Sun;

  return (
    <DropdownMenu>
      <HoverTip content={appearanceLabel} disableHoverableContent>
        <DropdownMenuTrigger asChild>
          <IconCircleButton
            aria-label={appearanceLabel}
            title=""
            icon={appearanceIcon}
            variant="white"
            className={className}
          />
        </DropdownMenuTrigger>
      </HoverTip>
      <DropdownMenuContent align="end">
        <AppearanceRadioItems
          theme={themeCtx.theme}
          onChange={(next) => themeCtx.setTheme(next)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
