import { useTranslation } from "react-i18next";
import { Languages } from "lucide-react";
import { IconCircleButton } from "@/components/luchikey/kit";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverTip } from "@/components/ui/hover-tip";
import { LANGUAGES, type Language } from "@/i18n/languages";
import { useQuickLanguage } from "./useQuickLanguage";

/** 语言单选列表（标题条和窄窗账号溢出子菜单共用） */
export function LanguageRadioItems({
  language,
  changing,
  onChange,
}: {
  language: Language;
  changing: boolean;
  onChange: (next: Language) => void;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenuRadioGroup
      value={language}
      onValueChange={(value) => onChange(value as Language)}
    >
      {LANGUAGES.map((item) => (
        <DropdownMenuRadioItem
          key={item.id}
          value={item.id}
          lang={item.locale}
          disabled={changing}
        >
          {t(item.labelKey)}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

/** 标题条语言切换菜单（8 种语言，均显示本族名） */
export function LanguageMenu({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { language, changing, change } = useQuickLanguage();
  const currentEntry =
    LANGUAGES.find((item) => item.id === language) ?? LANGUAGES[0];
  const label = t("luchikey.nav.languageCurrent", {
    name: t(currentEntry.labelKey),
  });

  return (
    <DropdownMenu>
      <HoverTip content={label} disableHoverableContent>
        <DropdownMenuTrigger asChild>
          <IconCircleButton
            aria-label={label}
            title=""
            icon={Languages}
            variant="white"
            className={className}
          />
        </DropdownMenuTrigger>
      </HoverTip>
      <DropdownMenuContent align="end">
        <LanguageRadioItems
          language={language}
          changing={changing}
          onChange={(next) => void change(next)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
