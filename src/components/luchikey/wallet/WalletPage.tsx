import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChartColumn,
  CreditCard,
  Crown,
  Gift,
  LifeBuoy,
  Loader2,
  LogIn,
  ReceiptText,
  Users,
  Wallet,
} from "lucide-react";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  relayAccountApi,
  type RelayRedeemResult,
} from "@/lib/api/relayAccount";
import { toast } from "@/lib/toast";
import type { RelayConsolePage } from "@/config/edition";
import { formatUsd } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { relayQueryKeys, useRelayDashboard } from "../account/queries";

const MORE_LINKS: ReadonlyArray<{
  page: RelayConsolePage;
  labelKey: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { page: "orders", labelKey: "luchikey.wallet.orders", icon: ReceiptText },
  {
    page: "usage",
    labelKey: "luchikey.wallet.usageRecords",
    icon: ChartColumn,
  },
  { page: "affiliate", labelKey: "luchikey.wallet.affiliate", icon: Users },
  {
    page: "membershipRecharge",
    labelKey: "luchikey.wallet.membership",
    icon: Crown,
  },
  {
    page: "supportTickets",
    labelKey: "luchikey.wallet.support",
    icon: LifeBuoy,
  },
];

/** 钱包：余额、充值（控制台窗口）、兑换码（原生）、订单等入口。 */
export function WalletPage() {
  const { t, i18n } = useTranslation();
  const { signedIn, openLogin, watchRecharge } = useRelayAccount();
  const openConsole = useOpenRelayConsole();
  const dashboard = useRelayDashboard();

  const recharge = () => {
    watchRecharge();
    void openConsole("purchase");
  };

  return (
    <>
      <AppPageHeader
        icon={<Wallet className="h-5 w-5" strokeWidth={1.5} />}
        title={t("luchikey.wallet.title")}
      />
      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        <div className="mx-auto flex max-w-[1080px] flex-col gap-4 px-6 pb-10 pt-5">
          {!signedIn ? (
            <section className="lk-card flex flex-wrap items-center justify-between gap-4 p-6">
              <p className="text-body text-fg-2">
                {t("luchikey.home.signedOutTitle")}
              </p>
              <Button
                className="lk-primary-button rounded-xl"
                onClick={openLogin}
              >
                <LogIn className="me-1.5 h-4 w-4" />
                {t("luchikey.home.signIn")}
              </Button>
            </section>
          ) : (
            <>
              <div className="grid gap-4 lg:grid-cols-2">
                <section className="lk-hero flex flex-col justify-between gap-4 p-6">
                  <div>
                    <div className="text-body text-white/80">
                      {t("luchikey.wallet.balance")}
                    </div>
                    <div className="lk-num mt-1 text-[40px] font-semibold leading-[48px]">
                      {dashboard.data
                        ? formatUsd(
                            dashboard.data.availableBalance,
                            i18n.language,
                          )
                        : "—"}
                    </div>
                    <p className="mt-2 text-caption text-white/80">
                      {t("luchikey.wallet.rechargeHint")}
                    </p>
                  </div>
                  <div>
                    <Button
                      className="rounded-xl bg-white text-[#1d4ed8] hover:bg-white/90"
                      onClick={recharge}
                    >
                      <CreditCard className="me-1.5 h-4 w-4" />
                      {t("luchikey.wallet.recharge")}
                    </Button>
                  </div>
                </section>
                <RedeemCard />
              </div>

              <section aria-labelledby="lk-wallet-more">
                <h2
                  id="lk-wallet-more"
                  className="mb-2 px-1 text-strong font-semibold text-fg-1"
                >
                  {t("luchikey.wallet.moreTitle")}
                </h2>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
                  {MORE_LINKS.map(({ page, labelKey, icon: Icon }) => (
                    <button
                      key={page}
                      type="button"
                      onClick={() => void openConsole(page)}
                      title={
                        page === "membershipRecharge"
                          ? t("luchikey.wallet.membershipHint")
                          : undefined
                      }
                      className="lk-card flex items-center gap-3 p-4 text-start text-body font-medium text-fg-1 transition-transform hover:-translate-y-0.5"
                    >
                      <span className="lk-tile flex h-9 w-9 shrink-0 items-center justify-center text-action-text">
                        <Icon className="h-4 w-4" />
                      </span>
                      <span className="truncate">{t(labelKey)}</span>
                    </button>
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </>
  );
}

function redeemedMessage(
  t: ReturnType<typeof useTranslation>["t"],
  result: RelayRedeemResult,
  locale: string,
): string {
  switch (result.type) {
    case "balance":
      return t("luchikey.wallet.redeemedBalance", {
        amount: formatUsd(result.value, locale),
      });
    case "concurrency":
      return t("luchikey.wallet.redeemedConcurrency", { value: result.value });
    case "subscription":
      return t("luchikey.wallet.redeemedSubscription", {
        group: result.group?.name ?? "",
        days: result.validityDays,
      });
    default:
      return t("luchikey.wallet.redeemedOther");
  }
}

function RedeemCard() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const { reportError } = useRelayAccount();
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!code.trim() || pending) return;
    setPending(true);
    setError(null);
    try {
      const result = await relayAccountApi.redeem(code.trim());
      toast.success(redeemedMessage(t, result, i18n.language));
      setCode("");
      await queryClient.invalidateQueries({
        queryKey: relayQueryKeys.dashboard,
      });
    } catch (err) {
      setError(relayErrorMessage(t, err));
      reportError(err);
    } finally {
      setPending(false);
    }
  };

  return (
    <section className="lk-card flex flex-col gap-3 p-6">
      <h2 className="flex items-center gap-2 text-section font-semibold text-fg-1">
        <Gift className="h-5 w-5 text-action-text" aria-hidden />
        {t("luchikey.wallet.redeemTitle")}
      </h2>
      <form className="flex gap-2" onSubmit={submit}>
        <Input
          aria-label={t("luchikey.wallet.redeemTitle")}
          className="lk-input h-10 flex-1"
          placeholder={t("luchikey.wallet.redeemPlaceholder")}
          value={code}
          maxLength={128}
          onChange={(event) => setCode(event.target.value)}
        />
        <Button
          type="submit"
          className="lk-primary-button h-10 rounded-xl"
          disabled={pending || !code.trim()}
        >
          {pending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
          {pending
            ? t("luchikey.wallet.redeeming")
            : t("luchikey.wallet.redeemSubmit")}
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
