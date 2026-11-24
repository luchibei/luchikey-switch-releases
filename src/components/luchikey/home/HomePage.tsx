import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  CalendarCheck,
  CreditCard,
  Gift,
  House,
  KeyRound,
  LogIn,
  Plus,
  RefreshCw,
} from "lucide-react";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { Button } from "@/components/ui/button";
import { RELAY_APPS, type RelayAppId } from "@/config/edition";
import type { GlobalPage } from "@/lib/navigation";
import type { VisibleApps } from "@/types";
import { formatCount, formatDate, formatUsd } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { RelaySetupDialog } from "../RelaySetupDialog";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useRelayDashboard, useRelayKeys } from "../account/queries";
import { requestCreateKey } from "../keys/createKeyIntent";
import { ToolCard } from "./ToolCard";

interface HomePageProps {
  /** 从侧栏隐藏了的工具不给「高级设置」入口（它的页面打不开） */
  visibleApps: VisibleApps;
  onNavigate: (page: GlobalPage) => void;
  onOpenApp: (app: RelayAppId) => void;
}

/** 客户端首页：余额、今日用量、三个工具的状态与切换、常用操作。 */
export function HomePage({
  visibleApps,
  onNavigate,
  onOpenApp,
}: HomePageProps) {
  const { t } = useTranslation();
  const { signedIn, sessionExpired, sessionError, openLogin, watchRecharge } =
    useRelayAccount();
  const openConsole = useOpenRelayConsole();
  const keysQuery = useRelayKeys();
  const dashboardQuery = useRelayDashboard();
  const [setupApp, setSetupApp] = useState<RelayAppId | null>(null);

  const createKey = () => {
    requestCreateKey();
    onNavigate("lkKeys");
  };
  const recharge = () => {
    watchRecharge();
    void openConsole("purchase");
  };

  return (
    <>
      <AppPageHeader
        icon={<House className="h-5 w-5" strokeWidth={1.5} />}
        title={t("luchikey.nav.home")}
        actions={
          signedIn ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={dashboardQuery.isFetching}
              onClick={() => {
                void dashboardQuery.refetch();
                void keysQuery.refetch();
              }}
            >
              <RefreshCw
                className={cn(
                  "me-1.5 h-3.5 w-3.5",
                  dashboardQuery.isFetching && "animate-spin",
                )}
              />
              {t("luchikey.home.refresh")}
            </Button>
          ) : undefined
        }
      />
      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        <div className="mx-auto flex max-w-[1080px] flex-col gap-4 px-6 pb-10 pt-5">
          {sessionExpired && (
            <div className="lk-notice flex items-center justify-between gap-3 px-4 py-3 text-body">
              <span>
                {sessionError?.reason === "USER_NOT_ACTIVE" ||
                sessionError?.reason === "USER_INACTIVE"
                  ? relayErrorMessage(t, sessionError)
                  : t("luchikey.home.expiredBanner")}
              </span>
              <Button size="sm" onClick={openLogin}>
                {t("luchikey.home.reSignIn")}
              </Button>
            </div>
          )}

          {signedIn ? (
            <BalanceSection
              onRecharge={recharge}
              onRedeem={() => onNavigate("lkWallet")}
            />
          ) : (
            <section className="lk-card flex flex-wrap items-center justify-between gap-4 p-6">
              <div className="min-w-0 flex-1">
                <h2 className="text-section font-semibold text-fg-1">
                  {t("luchikey.home.signedOutTitle")}
                </h2>
                <p className="mt-1 text-body text-fg-3">
                  {t("luchikey.home.signedOutBody")}
                </p>
              </div>
              <Button
                className="lk-primary-button rounded-xl"
                onClick={openLogin}
              >
                <LogIn className="me-1.5 h-4 w-4" />
                {t("luchikey.home.signIn")}
              </Button>
            </section>
          )}

          <section aria-labelledby="lk-home-tools">
            <h2
              id="lk-home-tools"
              className="mb-2 px-1 text-strong font-semibold text-fg-1"
            >
              {t("luchikey.home.toolsTitle")}
            </h2>
            <div className="grid gap-4 md:grid-cols-3">
              {RELAY_APPS.map((appId) => (
                <ToolCard
                  key={appId}
                  appId={appId}
                  accountKeys={signedIn ? keysQuery.data : undefined}
                  onOpenToolPage={visibleApps[appId] ? onOpenApp : undefined}
                  onSetUp={(app) =>
                    signedIn ? onNavigate("lkKeys") : setSetupApp(app)
                  }
                  onFixKey={() => onNavigate("lkKeys")}
                />
              ))}
            </div>
          </section>

          {signedIn && (
            <section aria-labelledby="lk-home-quick">
              <h2
                id="lk-home-quick"
                className="mb-2 px-1 text-strong font-semibold text-fg-1"
              >
                {t("luchikey.home.quickTitle")}
              </h2>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <QuickAction
                  icon={Plus}
                  label={t("luchikey.home.newKey")}
                  onClick={createKey}
                />
                <QuickAction
                  icon={CreditCard}
                  label={t("luchikey.home.recharge")}
                  onClick={recharge}
                />
                <QuickAction
                  icon={Gift}
                  label={t("luchikey.home.redeem")}
                  onClick={() => onNavigate("lkWallet")}
                />
                <QuickAction
                  icon={CalendarCheck}
                  label={t("luchikey.home.checkin")}
                  onClick={() => void openConsole("checkin")}
                />
              </div>
            </section>
          )}
        </div>
      </div>

      {setupApp && (
        <RelaySetupDialog
          open
          initialApp={setupApp}
          onOpenChange={(open) => !open && setSetupApp(null)}
        />
      )}
    </>
  );
}

function BalanceSection({
  onRecharge,
  onRedeem,
}: {
  onRecharge: () => void;
  onRedeem: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { data, error, isLoading, isError, dataUpdatedAt, refetch } =
    useRelayDashboard();

  if (isLoading && !data) {
    return <section className="lk-hero h-[168px] animate-pulse opacity-70" />;
  }
  if (!data) {
    return (
      <section className="lk-card flex items-center justify-between gap-3 p-6 text-body text-fg-2">
        <span>
          {t("luchikey.home.loadFailed", {
            error: relayErrorMessage(t, error),
          })}
        </span>
        <Button size="sm" variant="outline" onClick={() => void refetch()}>
          {t("luchikey.home.retry")}
        </Button>
      </section>
    );
  }

  const stale = isError;
  const bonus = data.activeTemporaryBalance;
  return (
    <section className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <div
        className={cn(
          "lk-hero flex flex-col justify-between p-6",
          stale && "opacity-70",
        )}
      >
        <div>
          <div className="text-body text-white/80">
            {t("luchikey.home.balanceLabel")}
          </div>
          <div className="lk-num mt-1 text-[44px] font-semibold leading-[52px]">
            {formatUsd(data.availableBalance, locale)}
          </div>
          {bonus > 0 && (
            <div className="mt-1 text-caption text-white/80">
              {data.temporaryBalanceExpiresAt
                ? t("luchikey.home.bonusLine", {
                    amount: formatUsd(bonus, locale),
                    date: formatDate(data.temporaryBalanceExpiresAt, locale),
                  })
                : t("luchikey.home.bonusLineNoDate", {
                    amount: formatUsd(bonus, locale),
                  })}
            </div>
          )}
          {stale && (
            <div className="mt-1 text-caption text-white/80">
              {t("luchikey.home.staleData", {
                time: new Date(dataUpdatedAt).toLocaleTimeString(locale),
              })}
            </div>
          )}
        </div>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button
            className="rounded-xl bg-white text-[#1d4ed8] hover:bg-white/90"
            onClick={onRecharge}
          >
            <CreditCard className="me-1.5 h-4 w-4" />
            {t("luchikey.home.recharge")}
          </Button>
          <Button
            variant="ghost"
            className="rounded-xl bg-white/15 text-white hover:bg-white/25 hover:text-white"
            onClick={onRedeem}
          >
            <Gift className="me-1.5 h-4 w-4" />
            {t("luchikey.home.redeem")}
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <Stat
          label={t("luchikey.home.todayCost")}
          value={formatUsd(data.todayActualCost, locale)}
        />
        <Stat
          label={t("luchikey.home.todayRequests")}
          value={formatCount(data.todayRequests, locale)}
        />
        <Stat
          label={t("luchikey.home.totalCost")}
          value={formatUsd(data.totalActualCost, locale)}
        />
        <Stat
          label={t("luchikey.home.activeKeys")}
          value={t("luchikey.home.keysValue", {
            active: formatCount(data.activeApiKeys, locale),
            total: formatCount(data.totalApiKeys, locale),
          })}
          icon={KeyRound}
        />
      </div>
    </section>
  );
}

function Stat({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: string;
  icon?: React.ComponentType<{ className?: string }>;
}) {
  return (
    <div className="lk-card flex flex-col justify-between p-4">
      <div className="flex items-center gap-1.5 text-caption text-fg-3">
        {Icon && <Icon className="h-3.5 w-3.5" aria-hidden />}
        {label}
      </div>
      <div className="lk-num mt-2 truncate text-[26px] font-semibold leading-[32px] text-fg-1">
        {value}
      </div>
    </div>
  );
}

function QuickAction({
  icon: Icon,
  label,
  onClick,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="lk-card flex items-center gap-3 p-4 text-start text-body font-medium text-fg-1 transition-transform hover:-translate-y-0.5"
    >
      <span className="lk-tile flex h-9 w-9 items-center justify-center text-action-text">
        <Icon className="h-4 w-4" />
      </span>
      {label}
    </button>
  );
}
