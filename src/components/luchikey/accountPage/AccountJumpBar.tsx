import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { PillButton } from "@/components/luchikey/kit";
import { useQqBinding } from "../account/accountQueries";
import { useGatewaySettings } from "../account/queries";
import {
  ACCOUNT_SECTION_HEADING_IDS,
  scrollToAccountSection,
  type AccountSectionId,
} from "./accountSections";

/** 账号页顶部的本页目录：点击直达对应分区并聚焦标题，随滚动高亮当前所在分区 */
export function AccountJumpBar() {
  const { t } = useTranslation();
  const settings = useGatewaySettings();
  const qqBinding = useQqBinding();
  const mcpEnabled = settings.data?.mcpEnabled === true;
  const qqBotVisible = Boolean(
    qqBinding.data && (qqBinding.data.enabled || qqBinding.data.binding),
  );

  const items = useMemo<{ id: AccountSectionId; label: string }[]>(
    () => [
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
      ...(qqBotVisible
        ? [
            {
              id: "qqbot" as const,
              label: t("luchikey.accountPage.jump.qqbot"),
            },
          ]
        : []),
      { id: "records", label: t("luchikey.accountPage.jump.records") },
      { id: "sessions", label: t("luchikey.accountPage.jump.sessions") },
    ],
    [mcpEnabled, qqBotVisible, t],
  );

  const [activeId, setActiveId] = useState<AccountSectionId>("profile");

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const root = document.getElementById("main-content");
    const headingToSection = new Map<Element, AccountSectionId>();
    for (const item of items) {
      const el = document.getElementById(ACCOUNT_SECTION_HEADING_IDS[item.id]);
      if (el) headingToSection.set(el, item.id);
    }
    if (headingToSection.size === 0) return;

    const visible = new Set<AccountSectionId>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const sectionId = headingToSection.get(entry.target);
          if (!sectionId) continue;
          if (entry.isIntersecting) visible.add(sectionId);
          else visible.delete(sectionId);
        }
        const firstVisible = items.find((item) => visible.has(item.id));
        if (firstVisible) {
          setActiveId(firstVisible.id);
        }
      },
      {
        root,
        rootMargin: "-8% 0px -60% 0px",
        threshold: 0,
      },
    );
    for (const el of headingToSection.keys()) {
      observer.observe(el);
    }
    return () => observer.disconnect();
  }, [items]);

  const effectiveActive = items.some((i) => i.id === activeId)
    ? activeId
    : "profile";

  return (
    <nav
      aria-label={t("luchikey.accountPage.jumpLabel")}
      className="sticky top-0 z-10 -mx-2 flex flex-wrap items-center gap-1.5 bg-[color-mix(in_srgb,var(--lk-page)_92%,transparent)] px-2 py-2 backdrop-blur-sm [@media(prefers-reduced-transparency:reduce)]:bg-[var(--lk-page)] [@media(prefers-reduced-transparency:reduce)]:backdrop-blur-none"
    >
      {items.map((item) => {
        const active = item.id === effectiveActive;
        return (
          <PillButton
            key={item.id}
            size="sm"
            variant={active ? "soft" : "muted"}
            aria-current={active ? "location" : undefined}
            onClick={() => {
              setActiveId(item.id);
              scrollToAccountSection(item.id);
            }}
          >
            {item.label}
          </PillButton>
        );
      })}
    </nav>
  );
}
