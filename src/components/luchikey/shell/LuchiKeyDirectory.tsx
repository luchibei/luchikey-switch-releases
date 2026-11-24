import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  BookOpen,
  ChartColumn,
  History,
  House,
  KeyRound,
  LayoutGrid,
  LogIn,
  LogOut,
  Puzzle,
  Server,
  Settings,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { AppNavItem, NavItem } from "@/components/shell/Sidebar";
import { SkillsIcon } from "@/components/BrandIcons";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverTip } from "@/components/ui/hover-tip";
import { useSidebarStatus } from "@/hooks/useSidebarStatus";
import { orderAppIds } from "@/config/appConfig";
import { useSettingsQuery } from "@/lib/query";
import type { VisibleApps } from "@/types";
import type { AppId } from "@/lib/api";
import type { GlobalPage, View } from "@/lib/navigation";
import { isAppPage } from "@/lib/navigation";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { isRelayApp } from "@/config/edition";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useRelayAccount } from "../account/RelayAccountProvider";

interface LuchiKeyDirectoryProps {
  collapsed: boolean;
  view: View;
  activeApp: AppId;
  /** 「更多工具」页里打开显示的工具才列出来（和上游侧栏一样） */
  visibleApps: VisibleApps;
  onSelectApp: (app: AppId) => void;
  onSelectPage: (page: GlobalPage | "settings") => void;
  /** 打开了「启动时检查应用更新」并且查到了新版本 */
  appsUpdateAvailable?: boolean;
}

/**
 * LuchiKey 客户端的侧栏目录：账户（首页、API Key、钱包、用量）→ 接入工具（显示着的工具，
 * 中转站支持的三个排前面；官方账号；更多工具）→ 扩展（上游的技能、MCP 等）；底部是账号和
 * 设置。顶条、收起、设置目录沿用上游。
 */
export function LuchiKeyDirectory({
  collapsed,
  view,
  activeApp,
  visibleApps,
  onSelectApp,
  onSelectPage,
  appsUpdateAvailable = false,
}: LuchiKeyDirectoryProps) {
  const { t } = useTranslation();
  const { appStatus, authNeedsAttention } = useSidebarStatus();
  const { data: settings } = useSettingsQuery();
  // 用户在「更多工具」里排的顺序；中转站支持的三个排在最前
  const ordered = orderAppIds(settings?.appOrder).filter(
    (app) => visibleApps[app],
  );
  const tools = [
    ...ordered.filter((app) => isRelayApp(app)),
    ...ordered.filter((app) => !isRelayApp(app)),
  ];
  const onAppPage = isAppPage(view);

  const page = (
    target: GlobalPage,
    label: string,
    icon: React.ComponentType<{ className?: string }>,
    extra: { alert?: string } = {},
  ) => (
    <NavItem
      key={target}
      collapsed={collapsed}
      selected={
        view === target || (target === "skills" && view === "skillsDiscovery")
      }
      icon={icon}
      label={label}
      alert={extra.alert}
      onClick={() => onSelectPage(target)}
    />
  );

  return (
    <>
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden pb-2 pt-0.5",
          collapsed && "no-scrollbar",
        )}
      >
        <div role="group" className="flex shrink-0 flex-col">
          {page("lkHome", t("luchikey.nav.home"), House)}
          {page("lkKeys", t("luchikey.nav.keys"), KeyRound)}
          {page("lkWallet", t("luchikey.nav.wallet"), Wallet)}
          {page("usage", t("luchikey.nav.usage"), ChartColumn)}
        </div>

        <GroupLabel
          collapsed={collapsed}
          label={t("luchikey.nav.toolsGroup")}
        />
        <div
          role="group"
          aria-label={t("luchikey.nav.toolsGroup")}
          className="flex shrink-0 flex-col"
        >
          {tools.map((app) => (
            <AppNavItem
              key={app}
              app={app}
              collapsed={collapsed}
              selected={onAppPage && activeApp === app}
              status={appStatus(app)}
              onSelect={() => onSelectApp(app)}
            />
          ))}
          {page("auth", t("luchikey.nav.officialAccounts"), ShieldCheck, {
            alert: authNeedsAttention ? t("nav.authNeedsReauth") : undefined,
          })}
          <NavItem
            collapsed={collapsed}
            selected={view === "apps"}
            icon={LayoutGrid}
            label={t("luchikey.nav.moreTools")}
            title={
              appsUpdateAvailable ? t("nav.appsHasUpdate") : t("nav.appsTitle")
            }
            dot={appsUpdateAvailable}
            onClick={() => onSelectPage("apps")}
          />
        </div>

        <GroupLabel
          collapsed={collapsed}
          label={t("luchikey.nav.extensionsGroup")}
        />
        <div
          role="group"
          aria-label={t("luchikey.nav.extensionsGroup")}
          className="flex shrink-0 flex-col"
        >
          {page("skills", t("nav.skills"), SkillsIcon)}
          {page("mcp", "MCP", Server)}
          {page("prompts", t("nav.prompts"), BookOpen)}
          {page("sessions", t("nav.sessions"), History)}
          {page("plugins", t("nav.plugins"), Puzzle)}
        </div>
      </div>

      <div
        className={cn(
          "my-1.5 h-px shrink-0 bg-border",
          collapsed ? "mx-[18px]" : "mx-4",
        )}
      />
      <div
        className={cn(
          "flex shrink-0 pb-2",
          collapsed ? "flex-col" : "items-center gap-1 px-2",
        )}
      >
        <AccountButton collapsed={collapsed} />
        <NavItem
          collapsed={collapsed}
          compact={!collapsed}
          selected={false}
          icon={Settings}
          label={t("nav.settings")}
          onClick={() => onSelectPage("settings")}
        />
      </div>
    </>
  );
}

function GroupLabel({
  collapsed,
  label,
}: {
  collapsed: boolean;
  label: string;
}) {
  if (collapsed) {
    return <div className="mx-[18px] my-1.5 h-px shrink-0 bg-border" />;
  }
  return (
    <div className="shrink-0 px-4 pb-1 pt-3 text-badge font-medium text-fg-3">
      {label}
    </div>
  );
}

/** 底部的账号：没登录点了去登录；登录了弹出菜单（账号、退出登录）。 */
function AccountButton({ collapsed }: { collapsed: boolean }) {
  const { t } = useTranslation();
  const { signedIn, status, openLogin, signOut } = useRelayAccount();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const email = status?.user?.email ?? "";

  if (!signedIn) {
    return (
      <NavItem
        collapsed={collapsed}
        compact={!collapsed}
        selected={false}
        icon={LogIn}
        label={t("luchikey.nav.signIn")}
        onClick={openLogin}
      />
    );
  }

  const initial = (email.trim()[0] ?? "?").toUpperCase();
  const avatar = (
    <span
      aria-hidden="true"
      className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-action text-[11px] font-semibold text-action-fg"
    >
      {initial}
    </span>
  );
  const trigger = (
    <button
      type="button"
      aria-label={t("luchikey.nav.signedInAs", { email })}
      className={cn(
        "flex h-nav-row items-center gap-2 rounded-control text-start transition-colors hover:bg-subtle",
        collapsed
          ? "mx-auto w-10 justify-center"
          : "min-w-0 flex-auto shrink px-2",
      )}
    >
      {avatar}
      {!collapsed && (
        <span className="min-w-0 truncate text-body text-fg-1">{email}</span>
      )}
    </button>
  );

  const handleSignOut = async () => {
    setPending(true);
    try {
      await signOut();
      toast.success(t("luchikey.nav.signedOut"));
      setConfirming(false);
    } catch (error) {
      toast.error(relayErrorMessage(t, error));
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <DropdownMenu>
        {collapsed ? (
          <HoverTip
            content={t("luchikey.nav.signedInAs", { email })}
            side="right"
            disableHoverableContent
          >
            <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
          </HoverTip>
        ) : (
          <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        )}
        <DropdownMenuContent side="top" align="start" className="min-w-[220px]">
          <DropdownMenuLabel className="truncate font-normal text-fg-2">
            {t("luchikey.nav.signedInAs", { email })}
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setConfirming(true)}>
            <LogOut className="me-2 h-4 w-4" aria-hidden />
            {t("luchikey.nav.signOut")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        isOpen={confirming}
        title={t("luchikey.nav.signOutTitle")}
        message={t("luchikey.nav.signOutMessage")}
        confirmText={t("luchikey.nav.signOut")}
        variant="info"
        pending={pending}
        onConfirm={() => void handleSignOut()}
        onCancel={() => setConfirming(false)}
      />
    </>
  );
}
