import { useTranslation } from "react-i18next";
import { CircleDollarSign } from "lucide-react";
import { DialogHeading } from "@/components/luchikey/kit";

/** 充值对话框的标题（选金额这一步和它加载、出错时共用） */
export function TopUpHeading() {
  const { t } = useTranslation();
  return (
    <DialogHeading
      icon={CircleDollarSign}
      tone="green"
      title={t("luchikey.pay.title")}
      description={t("luchikey.pay.subtitle")}
    />
  );
}
