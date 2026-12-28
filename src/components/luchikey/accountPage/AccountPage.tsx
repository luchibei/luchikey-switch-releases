import { Fragment, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  LogIn,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  UserRound,
  WifiOff,
} from "lucide-react";
import { PillButton, SheetHeader } from "@/components/luchikey/kit";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useProfile, useSecuritySummary } from "../account/accountQueries";
import { relayQueryKeys } from "../account/queries";
import { staleText } from "../account/staleText";
import {
  useRelayAccount,
  useRelayAccountActions,
} from "../account/RelayAccountProvider";
import { AccountJumpBar } from "./AccountJumpBar";
import {
  scrollToAccountSection,
  subscribeAccountSectionIntent,
  takeAccountSectionIntent,
  type AccountSectionId,
} from "./accountSections";
import {
  ACCOUNT_AUTO_CREDIT_QUERY_KEY,
  AutoCreditCard,
} from "./AutoCreditCard";
import { BalanceNotifySection } from "./BalanceNotifySection";
import { ContactSupportCard } from "./ContactSupportCard";
import { LoginEmailRow } from "./LoginEmailRow";
import { McpSection } from "./mcp/McpSection";
import { AccountSection } from "./parts";
import { PasskeysRow } from "./PasskeysRow";
import { PasswordRow } from "./PasswordRow";
import { ProfileSection } from "./ProfileSection";
import { QqBotSection } from "./QqBotSection";
import { SecurityRecordsSection } from "./SecurityRecordsSection";
import { SessionsSection } from "./SessionsSection";
import { ThirdPartyBindingsRow } from "./ThirdPartyBindingsRow";
import { TwoFactorRow } from "./TwoFactorRow";

/**
 * 账号与安全（第 4 批，风格 D）：个人资料、联系客服、登录与安全（密码、登录邮箱、两步验证、
 * 通行密钥）、余额不足提醒、QQ 群账号绑定、安全记录、退出所有设备。网页控制台「个人设置」里的事
 * 都在这里做完。
 * 页头固定在白纸顶上，下面的内容自己滚动；留白和钱包页一致。
 */
export function AccountPage() {
  const { t, i18n } = useTranslation();
  const { signedIn, loading } = useRelayAccount();
  const profile = useProfile();
  const securitySummary = useSecuritySummary();
  const queryClient = useQueryClient();
  const profileStale =
    signedIn && profile.isError && profile.data
      ? staleText(t, profile, i18n.language)
      : undefined;

  const [pendingSection, setPendingSection] = useState<AccountSectionId | null>(
    () => takeAccountSectionIntent(),
  );

  useEffect(() => {
    return subscribeAccountSectionIntent(() => {
      const next = takeAccountSectionIntent();
      if (next) setPendingSection(next);
    });
  }, []);

  useEffect(() => {
    if (!signedIn || !profile.data || !pendingSection) return;
    const id = window.requestAnimationFrame(() => {
      scrollToAccountSection(pendingSection);
      setPendingSection(null);
    });
    return () => window.cancelAnimationFrame(id);
  }, [signedIn, profile.data, pendingSection]);

  const jumpToSecurityRecords = () => {
    scrollToAccountSection("records");
  };

  // 刷新：资料、两步验证状态、通行密钥、MCP、公开设置一起（在网页上改过也能看到）
  const refresh = () => {
    void profile.refetch();
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.totpStatus });
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.passkeys });
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.security });
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.qqBinding });
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.mcpConfig });
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.mcpGrants });
    void queryClient.invalidateQueries({
      queryKey: ["mcp", "all"],
    });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.publicSettings,
    });
    void queryClient.invalidateQueries({
      queryKey: ACCOUNT_AUTO_CREDIT_QUERY_KEY,
    });
  };

  return (
    <>
      <SheetHeader
        className="px-[30px] pt-6"
        icon={UserRound}
        tone="navy"
        title={t("luchikey.accountPage.title")}
        subtitle={t("luchikey.accountPage.subtitle")}
        actions={
          signedIn ? (
            <PillButton
              variant="muted"
              icon={RefreshCw}
              loading={profile.isFetching}
              onClick={refresh}
            >
              {t("luchikey.home.refresh")}
            </PillButton>
          ) : undefined
        }
      />
      <div
        id="main-content"
        className="lk-page-scroll min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        {/* 右边少 8px：常显的滚动条槽占着 8px，内容右边和页头右边对齐 */}
        <div className="mx-auto flex w-full max-w-[960px] flex-col gap-[26px] pb-6 pe-[22px] ps-[30px] pt-[22px]">
          {!signedIn && !loading && <SignedOutAccount />}
          {signedIn && profile.isPending && (
            <div role="status" className="flex flex-col gap-3">
              <p className="m-0 text-[13px] text-[var(--lk-ink-3)]">
                {t("luchikey.accountPage.loading")}
              </p>
              <div
                aria-hidden="true"
                className="lk-row h-24 rounded-[20px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
              />
              <div
                aria-hidden="true"
                className="lk-row h-28 rounded-[20px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
              />
            </div>
          )}
          {signedIn && profile.isError && !profile.data && (
            <div
              role="alert"
              className="lk-row flex flex-wrap items-center gap-3 px-4 py-3"
            >
              <p className="m-0 min-w-0 flex-1 text-[13px] text-[var(--lk-ink-2)]">
                {t("luchikey.accountPage.loadFailed", {
                  reason: relayErrorMessage(t, profile.error),
                })}
              </p>
              <PillButton
                variant="outline"
                size="sm"
                icon={RotateCw}
                loading={profile.isFetching}
                onClick={() => void profile.refetch()}
              >
                {t("luchikey.accountPage.retry")}
              </PillButton>
            </div>
          )}
          {profileStale && (
            <div
              role="alert"
              className="lk-row flex flex-wrap items-center gap-3 px-4 py-3"
            >
              <WifiOff
                aria-hidden="true"
                className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-status-warn-fg)]"
              />
              <p className="m-0 min-w-0 flex-1 text-[13px] text-[var(--lk-ink-2)]">
                {profileStale}
              </p>
              <PillButton
                variant="outline"
                size="sm"
                icon={RotateCw}
                loading={profile.isFetching}
                onClick={() => void profile.refetch()}
              >
                {t("luchikey.accountPage.retry")}
              </PillButton>
            </div>
          )}
          {signedIn && profile.data && (
            <Fragment key={profile.data.id}>
              <AccountJumpBar />
              {!securitySummary.isError && securitySummary.data?.restricted && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center gap-3 rounded-[var(--lk-radius-card)] bg-[var(--lk-status-warn-bg)] px-4 py-3 text-[var(--lk-status-warn-fg)]"
                >
                  <ShieldAlert
                    aria-hidden="true"
                    className="lk-icon h-4 w-4 shrink-0"
                  />
                  <p className="m-0 min-w-0 flex-1 text-[13px] font-semibold leading-[19px]">
                    {t("luchikey.securityRecords.restricted")}
                  </p>
                  <PillButton
                    variant="outline"
                    size="sm"
                    onClick={jumpToSecurityRecords}
                  >
                    {t("luchikey.securityRecords.viewRecords")}
                  </PillButton>
                </div>
              )}
              <ProfileSection profile={profile.data} />
              <AutoCreditCard />
              <ContactSupportCard />
              <AccountSection
                id="lk-account-security"
                title={t("luchikey.accountPage.securityTitle")}
                description={t("luchikey.accountPage.securityHint")}
              >
                <PasswordRow profile={profile.data} />
                <LoginEmailRow profile={profile.data} />
                <TwoFactorRow />
                <PasskeysRow profile={profile.data} />
                <ThirdPartyBindingsRow profile={profile.data} />
              </AccountSection>
              <McpSection isAdmin={profile.data.role === "admin"} />
              <BalanceNotifySection profile={profile.data} />
              <QqBotSection />
              <SecurityRecordsSection />
              <SessionsSection
                email={profile.data.emailBound ? profile.data.email : ""}
              />
            </Fragment>
          )}
        </div>
      </div>
    </>
  );
}

/** 没登录：一句说明 + 登录按钮 */
function SignedOutAccount() {
  const { t } = useTranslation();
  const { openLogin } = useRelayAccountActions();
  return (
    <div className="lk-row flex flex-wrap items-center gap-4 px-5 py-4">
      <p className="m-0 min-w-0 flex-1 text-[13.5px] leading-[21px] text-[var(--lk-ink-2)]">
        {t("luchikey.accountPage.signedOut")}
      </p>
      <PillButton icon={LogIn} onClick={openLogin}>
        {t("luchikey.home.signIn")}
      </PillButton>
    </div>
  );
}
