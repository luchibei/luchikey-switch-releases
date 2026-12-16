import { useTranslation } from "react-i18next";
import { PillButton } from "@/components/luchikey/kit";
import { useGatewaySettings } from "../account/queries";
import {
  scrollToAccountSection,
  type AccountSectionId,
} from "./accountSections";

/** 账号页顶部的本页目录：点击直达对应分区并聚焦标题 */
export function AccountJumpBar() {
  const { t } = useTranslation();
  const settings = useGatewaySettings();
  const mcpEnabled = settings.data?.mcpEnabled === true;

  const items: { id: AccountSectionId; label: string }[] = [
    { id: "profile", label: t("luchikey.accountPage.jump.profile") },
    { id: "security", label: t("luchikey.accountPage.jump.security") },
    ...(mcpEnabled
      ? [
          {
            id: "mcp" as const,
            label: t("luchikey.accountPage.jump.mcp"),
          },
        ]
      : []),
    { id: "notify", label: t("luchikey.accountPage.jump.notify") },
    { id: "records", label: t("luchikey.accountPage.jump.records") },
    { id: "sessions", label: t("luchikey.accountPage.jump.sessions") },
  ];

  return (
    <nav
      aria-label={t("luchikey.accountPage.jumpLabel")}
      className="flex flex-wrap items-center gap-1.5"
    >
      {items.map((item) => (
        <PillButton
          key={item.id}
          size="sm"
          variant="muted"
          onClick={() => scrollToAccountSection(item.id)}
        >
          {item.label}
        </PillButton>
      ))}
    </nav>
  );
}
