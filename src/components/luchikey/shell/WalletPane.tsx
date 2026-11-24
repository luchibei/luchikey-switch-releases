import { useTranslation } from "react-i18next";
import type { AppId } from "@/lib/api";
import type { GlobalPage, View } from "@/lib/navigation";
import type { VisibleApps } from "@/types";
import { ExtensionsMenu } from "./ExtensionsMenu";
import { NavPills } from "./NavPills";
import { QuickActions } from "./QuickActions";
import { ToolDock } from "./ToolDock";
import { WalletCard } from "./WalletCard";

export interface WalletPaneProps {
  view: View;
  activeApp: AppId;
  /** 「更多工具」页里打开显示的工具才列出来 */
  visibleApps: VisibleApps;
  onSelectApp: (app: AppId) => void;
  onSelectPage: (page: GlobalPage | "settings") => void;
  /** 打开了「启动时检查应用更新」并且查到了新版本 */
  appsUpdateAvailable?: boolean;
}

/**
 * 左边的钱包栏（宽 280）：会员卡 → 2×2 快捷操作 → 导航胶囊 →「接入工具」圆钮 →「扩展」。
 * 窗口矮时整列换紧凑尺寸（shell.css）；实在放不下才滚动。外层的负边距 + 内边距让卡片的
 * 悬停上浮、阴影和焦点框不被滚动区裁掉。
 */
export function WalletPane({
  view,
  activeApp,
  visibleApps,
  onSelectApp,
  onSelectPage,
  appsUpdateAvailable = false,
}: WalletPaneProps) {
  const { t } = useTranslation();
  return (
    <nav
      aria-label={t("nav.mainLabel")}
      className="lk-pane -mx-2 -mb-2 -mt-1 flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden px-2 pb-2 pt-1"
    >
      <div className="shrink-0">
        <WalletCard onOpenWallet={() => onSelectPage("lkWallet")} />
      </div>
      <QuickActions onSelectPage={onSelectPage} />
      <NavPills view={view} onSelectPage={onSelectPage} />
      <ToolDock
        view={view}
        activeApp={activeApp}
        visibleApps={visibleApps}
        onSelectApp={onSelectApp}
        onSelectPage={onSelectPage}
        appsUpdateAvailable={appsUpdateAvailable}
      />
      <ExtensionsMenu view={view} onSelectPage={onSelectPage} />
    </nav>
  );
}
