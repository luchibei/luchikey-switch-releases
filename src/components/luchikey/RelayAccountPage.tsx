import { useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import {
  BookOpen,
  CalendarCheck,
  ChartColumn,
  CircleUserRound,
  CreditCard,
  Crown,
  Gift,
  KeyRound,
  LifeBuoy,
  LogOut,
  ReceiptText,
  Tag,
  Users,
  type LucideProps,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { toast } from "@/lib/toast";
import { extractErrorMessage } from "@/utils/errorUtils";
import type { RelayConsolePage } from "@/config/edition";
import { clearRelayConsoleLogin } from "@/lib/luchikey/console";
import luchikeyLogo from "@/assets/icons/luchikey-logo.png";
import { useOpenRelayConsole } from "./useOpenRelayConsole";

/** 快捷入口：控制台里用户最常去的页面（顺序即显示顺序；首页由页头的主按钮打开）。 */
const SHORTCUTS: ReadonlyArray<{
  page: Exclude<RelayConsolePage, "dashboard">;
  icon: ComponentType<LucideProps>;
}> = [
  { page: "keys", icon: KeyRound },
  { page: "purchase", icon: CreditCard },
  { page: "orders", icon: ReceiptText },
  { page: "redeem", icon: Gift },
  { page: "usage", icon: ChartColumn },
  { page: "checkin", icon: CalendarCheck },
  { page: "membershipRecharge", icon: Crown },
  { page: "affiliate", icon: Users },
  { page: "supportTickets", icon: LifeBuoy },
  { page: "price", icon: Tag },
  { page: "profile", icon: CircleUserRound },
  { page: "tutorial", icon: BookOpen },
];

/**
 * LuchiKey 版的「LuchiKey 账号」页：在应用里打开中转站控制台（登录、充值、新建 Key、看用量……
 * 都在控制台窗口里完成，和网页版一样），以及退出控制台登录。
 */
export function RelayAccountPage() {
  const { t } = useTranslation();
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const windowTitle = t("luchikey.account.windowTitle");
  const open = useOpenRelayConsole();

  const signOut = async () => {
    setSigningOut(true);
    try {
      await clearRelayConsoleLogin(windowTitle);
      toast.success(t("luchikey.account.signedOut"));
      setConfirmSignOut(false);
    } catch (error) {
      toast.error(
        t("luchikey.account.signOutFailed", {
          error: extractErrorMessage(error) || String(error),
        }),
      );
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <>
      <AppPageHeader
        icon={
          <img
            src={luchikeyLogo}
            alt=""
            className="h-5 w-5 rounded"
            draggable={false}
          />
        }
        title={t("luchikey.account.title")}
        actions={
          <Button variant="solid" onClick={() => void open("dashboard")}>
            {t("luchikey.account.openConsole")}
          </Button>
        }
      />
      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        <div className="flex max-w-4xl flex-col gap-4 px-6 pb-10 pt-4">
          <section className="rounded-panel border border-border bg-surface p-4">
            <p className="text-body text-fg-1">{t("luchikey.account.intro")}</p>
            <p className="mt-1 text-caption text-fg-3">
              {t("luchikey.account.introPrivacy")}
            </p>
          </section>

          <section aria-labelledby="luchikey-account-shortcuts">
            <h2
              id="luchikey-account-shortcuts"
              className="mb-2 text-strong text-fg-1"
            >
              {t("luchikey.account.shortcutsTitle")}
            </h2>
            <ul
              aria-label={t("luchikey.account.shortcutsTitle")}
              className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4"
            >
              {SHORTCUTS.map(({ page, icon: Icon }) => (
                <li key={page}>
                  <button
                    type="button"
                    onClick={() => void open(page)}
                    className="flex h-control w-full items-center gap-2 rounded-control border border-border bg-surface px-3 text-start text-body text-fg-1 transition-colors hover:bg-subtle focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <Icon className="h-4 w-4 shrink-0 text-fg-2" aria-hidden />
                    <span className="truncate">
                      {t(`luchikey.account.pages.${page}`)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-panel border border-border bg-surface p-4">
            <h2 className="text-strong text-fg-1">
              {t("luchikey.account.importTitle")}
            </h2>
            <ul className="mt-2 list-disc space-y-1 ps-5 text-body text-fg-2">
              <li>{t("luchikey.account.importStepConsole")}</li>
              <li>{t("luchikey.account.importStepPaste")}</li>
            </ul>
          </section>

          <section className="flex flex-wrap items-center justify-between gap-3 rounded-panel border border-border bg-surface p-4">
            <div className="min-w-0 flex-1">
              <h2 className="text-strong text-fg-1">
                {t("luchikey.account.signOutTitle")}
              </h2>
              <p className="mt-1 text-caption text-fg-3">
                {t("luchikey.account.signOutHint")}
              </p>
            </div>
            <Button
              variant="neutral"
              size="compact"
              onClick={() => setConfirmSignOut(true)}
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden />
              {t("luchikey.account.signOut")}
            </Button>
          </section>
        </div>
      </div>

      <ConfirmDialog
        isOpen={confirmSignOut}
        title={t("luchikey.account.signOutTitle")}
        message={t("luchikey.account.signOutMessage")}
        confirmText={t("luchikey.account.signOutConfirm")}
        cancelText={t("luchikey.account.signOutCancel")}
        pending={signingOut}
        onConfirm={() => void signOut()}
        onCancel={() => setConfirmSignOut(false)}
      />
    </>
  );
}
