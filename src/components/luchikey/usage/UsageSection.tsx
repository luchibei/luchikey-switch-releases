import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { SegmentedSwitch } from "@/components/luchikey/kit";
import { ShellHeaderAddonContext } from "@/components/shell/AppPageHeader";
import { toast } from "@/lib/toast";
import { AccountUsagePage } from "./AccountUsagePage";
import { ExportBusyContext } from "./useAccountUsage";

export type UsageTab = "account" | "local";

interface UsageSectionProps {
  tab: UsageTab;
  onTabChange: (tab: UsageTab) => void;
  /** 本机统计（上游的用量页） */
  local: ReactNode;
}

/**
 * 承载常驻 Portal 宿主节点：在账户用量 / 本机统计两条分支的页头之间搬运同一个
 * SegmentedSwitch DOM 容器，避免切 Tab 时卸载重建导致滑块瞬跳。
 */
function SwitcherSlot({
  host,
  onAttachedChange,
}: {
  host: HTMLSpanElement | null;
  onAttachedChange: (attached: boolean) => void;
}) {
  const slotRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (!slot || !host) return;
    slot.appendChild(host);
    onAttachedChange(true);
    return () => {
      if (host.parentNode === slot) {
        slot.removeChild(host);
        onAttachedChange(false);
      }
    };
  }, [host, onAttachedChange]);
  return <span ref={slotRef} className="inline-flex shrink-0" />;
}

/**
 * 外壳里的「用量」：默认是账户用量（网关的记录，原生页面），第二个页签是本机统计
 * （上游的用量页，读本机日志）。切换放在两边页头标题的后面，位置一样。
 */
export function UsageSection({ tab, onTabChange, local }: UsageSectionProps) {
  const { t } = useTranslation();
  const [exportBusy, setExportBusy] = useState(false);
  const [portalHost] = useState<HTMLSpanElement | null>(() => {
    if (typeof document === "undefined") return null;
    const node = document.createElement("span");
    node.className = "inline-flex shrink-0";
    return node;
  });
  const [mountedInSlot, setMountedInSlot] = useState(false);

  const handleTabChange = (next: UsageTab) => {
    if (next !== tab && exportBusy) {
      toast.warning(t("luchikey.usage.export.busySwitchTab"));
      return;
    }
    onTabChange(next);
  };

  const slot = useMemo(
    () => (
      <SwitcherSlot host={portalHost} onAttachedChange={setMountedInSlot} />
    ),
    [portalHost],
  );

  const switcher = (
    <SegmentedSwitch<UsageTab>
      ariaLabel={t("luchikey.usage.tabsLabel")}
      value={tab}
      onChange={handleTabChange}
      options={[
        { value: "account", label: t("luchikey.usage.tabAccount") },
        { value: "local", label: t("luchikey.usage.tabLocal") },
      ]}
    />
  );

  return (
    <>
      {tab === "local" ? (
        <ShellHeaderAddonContext.Provider value={slot}>
          {local}
        </ShellHeaderAddonContext.Provider>
      ) : (
        <ExportBusyContext.Provider value={setExportBusy}>
          <AccountUsagePage switcher={slot} />
        </ExportBusyContext.Provider>
      )}
      {portalHost && mountedInSlot ? createPortal(switcher, portalHost) : null}
    </>
  );
}
