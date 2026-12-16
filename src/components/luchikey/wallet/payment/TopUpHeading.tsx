import { useTranslation } from "react-i18next";
import { CircleDollarSign } from "lucide-react";
import { DialogHeading, maskEmail } from "@/components/luchikey/kit";
import { formatUsd } from "@/lib/luchikey/format";
import { useRelayDashboard } from "../../account/queries";
import { useRelayAccount } from "../../account/RelayAccountProvider";

/** 充值对话框的标题（选金额这一步和它加载、出错时共用），带出当前账号和可用余额 */
export function TopUpHeading() {
  const { t, i18n } = useTranslation();
  const { status } = useRelayAccount();
  const dashboard = useRelayDashboard();
  const user = status?.user;
  const account = user?.email
    ? maskEmail(user.email)
    : user?.username?.trim() || "";
  const balance = dashboard.data
    ? formatUsd(dashboard.data.availableBalance, i18n.language)
    : null;

  const description = account ? (
    <span className="lk-num">
      {balance
        ? t("luchikey.pay.accountLine", { account, balance })
        : t("luchikey.pay.accountOnly", { account })}
    </span>
  ) : (
    t("luchikey.pay.subtitle")
  );

  return (
    <DialogHeading
      icon={CircleDollarSign}
      tone="green"
      title={t("luchikey.pay.title")}
      description={description}
    />
  );
}
