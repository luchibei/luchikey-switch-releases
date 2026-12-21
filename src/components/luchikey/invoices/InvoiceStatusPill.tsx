import { useTranslation } from "react-i18next";
import { StatusPill } from "@/components/luchikey/kit";
import type { StatusPillSize } from "@/components/luchikey/kit/StatusPill";
import type {
  InvoiceFeeRefundStatus,
  InvoiceSourceType,
} from "@/lib/api/relayInvoices";
import {
  feeRefundStatusLabel,
  feeRefundStatusTone,
  invoiceStatusLabel,
  invoiceStatusTone,
} from "./invoiceFormat";

export function InvoiceStatusPill({
  status,
  size = "sm",
  className,
}: {
  status: string;
  size?: StatusPillSize;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <StatusPill
      tone={invoiceStatusTone(status)}
      size={size}
      className={className}
    >
      {invoiceStatusLabel(t, status)}
    </StatusPill>
  );
}

export function FeeRefundStatusPill({
  status,
  size = "sm",
  className,
}: {
  status: InvoiceFeeRefundStatus;
  size?: StatusPillSize;
  className?: string;
}) {
  const { t } = useTranslation();
  if (status === "none") return null;
  return (
    <StatusPill
      tone={feeRefundStatusTone(status)}
      size={size}
      className={className}
    >
      {feeRefundStatusLabel(t, status)}
    </StatusPill>
  );
}

export function InvoiceSourceBadge({
  source,
  size = "sm",
}: {
  source: InvoiceSourceType;
  size?: StatusPillSize;
}) {
  const { t } = useTranslation();
  return (
    <StatusPill
      tone={source === "shop" ? "info" : "cyan"}
      dot={false}
      size={size}
    >
      {source === "shop"
        ? t("luchikey.invoices.sources.shopShort", { defaultValue: "官方代充" })
        : t("luchikey.invoices.sources.gatewayShort", {
            defaultValue: "中转站",
          })}
    </StatusPill>
  );
}
