import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SegmentedSwitch } from "@/components/luchikey/kit";
import { ShellHeaderAddonContext } from "@/components/shell/AppPageHeader";
import { AccountUsagePage } from "./AccountUsagePage";

export type UsageTab = "account" | "local";

interface UsageSectionProps {
  tab: UsageTab;
  onTabChange: (tab: UsageTab) => void;
  /** 本机统计（上游的用量页） */
  local: ReactNode;
}

/**
 * 外壳里的「用量」：默认是账户用量（网关的记录，原生页面），第二个页签是本机统计
 * （上游的用量页，读本机日志）。切换放在两边页头标题的后面，位置一样。
 */
export function UsageSection({ tab, onTabChange, local }: UsageSectionProps) {
  const { t } = useTranslation();
  const switcher = (
    <SegmentedSwitch<UsageTab>
      ariaLabel={t("luchikey.usage.tabsLabel")}
      value={tab}
      onChange={onTabChange}
      options={[
        { value: "account", label: t("luchikey.usage.tabAccount") },
        { value: "local", label: t("luchikey.usage.tabLocal") },
      ]}
    />
  );

  if (tab === "local") {
    return (
      <ShellHeaderAddonContext.Provider value={switcher}>
        {local}
      </ShellHeaderAddonContext.Provider>
    );
  }
  return <AccountUsagePage switcher={switcher} />;
}
