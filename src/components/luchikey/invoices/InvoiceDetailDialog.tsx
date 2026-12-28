import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  Check,
  Copy,
  Download,
  FileText,
  Pencil,
  RotateCw,
  TriangleAlert,
} from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  PillButton,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  downloadInvoiceFile,
  openSavedInvoiceFile,
} from "@/lib/api/relayAccount";
import type { Invoice, InvoiceFileKind } from "@/lib/api/relayInvoices";
import { copyText } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayErrorReporter } from "../account/RelayAccountProvider";
import { formatCny, formatFeeRefundNote } from "./invoiceFormat";
import { useInvoiceDetail } from "./invoiceQueries";
import {
  FeeRefundStatusPill,
  InvoiceSourceBadge,
  InvoiceStatusPill,
} from "./InvoiceStatusPill";

async function openOrCopySavedPath(
  t: TFunction,
  path: string,
  mode: "open" | "reveal",
): Promise<void> {
  try {
    await openSavedInvoiceFile(path, mode === "reveal");
  } catch {
    try {
      await copyText(path);
      toast.info(
        t("luchikey.invoices.list.pathCopied", {
          path,
          defaultValue: `已复制文件路径：${path}`,
        }),
      );
    } catch {
      toast.error(
        t("luchikey.invoices.list.pathCopyFailed", {
          path,
          defaultValue: `打不开文件且无法复制路径，请手动前往：${path}`,
        }),
      );
    }
  }
}

/** 供列表与详情共用的原生发票文件下载 + 含「打开文件 / 在文件夹中显示」操作按钮的提示 */
export async function runInvoiceFileDownload(
  t: TFunction,
  invoiceId: number,
  kind: InvoiceFileKind,
  onError?: (error: unknown) => void,
): Promise<void> {
  try {
    const res = await downloadInvoiceFile(invoiceId, kind);
    if (!res.saved) return;
    const savedPath = res.path;
    toast.success(
      t("luchikey.invoices.list.downloadedToast", {
        filename: res.filename,
        defaultValue: `已保存 ${res.filename}`,
      }),
      {
        description: savedPath,
        duration: 8000,
        ...(savedPath
          ? {
              action: {
                label: t("luchikey.invoices.list.openFile", {
                  defaultValue: "打开文件",
                }),
                onClick: () => void openOrCopySavedPath(t, savedPath, "open"),
              },
              cancel: {
                label: t("luchikey.invoices.list.revealFolder", {
                  defaultValue: "在文件夹中显示",
                }),
                onClick: () => void openOrCopySavedPath(t, savedPath, "reveal"),
              },
            }
          : {}),
      },
    );
  } catch (error) {
    toast.error(relayErrorMessage(t, error));
    onError?.(error);
  }
}

interface InvoiceDetailDialogProps {
  invoiceId: number | null;
  summaryRow?: Invoice | null;
  cancelling?: boolean;
  onClose: () => void;
  onPayFee?: (invoice: Invoice) => void;
  onEditHeader?: (invoice: Invoice) => void;
  onCancel?: (invoice: Invoice) => void;
}

export function InvoiceDetailDialog({
  invoiceId,
  summaryRow,
  cancelling = false,
  onClose,
  onPayFee,
  onEditHeader,
  onCancel,
}: InvoiceDetailDialogProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const reportError = useRelayErrorReporter();
  const open = invoiceId !== null;
  const detailQuery = useInvoiceDetail(invoiceId, open);
  const invoice = detailQuery.data ?? summaryRow ?? null;
  const [downloadingKind, setDownloadingKind] =
    useState<InvoiceFileKind | null>(null);

  const handleDownload = async (kind: InvoiceFileKind) => {
    if (!invoice || downloadingKind !== null) return;
    setDownloadingKind(kind);
    try {
      await runInvoiceFileDownload(t, invoice.id, kind, reportError);
    } finally {
      setDownloadingKind(null);
    }
  };

  const canEdit =
    invoice?.status === "awaiting_fee_payment" || invoice?.status === "pending";
  const canPayFee = invoice?.status === "awaiting_fee_payment";
  const canDownload = invoice?.status === "issued";
  const formattedRefundNote = formatFeeRefundNote(t, invoice?.feeRefundNote);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="max-w-[600px]"
        data-testid="lk-invoice-detail-dialog"
      >
        <DialogHeading
          icon={FileText}
          tone="blue"
          title={t("luchikey.invoices.detail.title", {
            defaultValue: "发票详情",
          })}
          description={
            invoice
              ? invoice.invoiceNo
              : t("luchikey.invoices.detail.subtitle", {
                  defaultValue: "查看开票信息、关联订单与文件下载",
                })
          }
        />

        <div className="flex max-h-[min(62vh,520px)] flex-col gap-3.5 overflow-y-auto px-7 py-2">
          {detailQuery.isError && !invoice ? (
            <div className="flex flex-col gap-2">
              <FormErrorAlert>
                {relayErrorMessage(t, detailQuery.error)}
              </FormErrorAlert>
              <PillButton
                size="sm"
                variant="outline"
                icon={RotateCw}
                className="self-start"
                loading={detailQuery.isFetching}
                onClick={() => void detailQuery.refetch()}
              >
                {t("common.retry")}
              </PillButton>
            </div>
          ) : !invoice ? (
            <div
              aria-hidden="true"
              className="h-[200px] rounded-[18px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <InvoiceStatusPill status={invoice.status} size="md" />
                <InvoiceSourceBadge source={invoice.sourceType} size="md" />
                {invoice.includeFee && (
                  <span className="rounded-full bg-[var(--lk-fill)] px-2.5 py-0.5 text-[11.5px] font-semibold text-[var(--lk-ink-2)]">
                    {t("luchikey.invoices.list.includeFeeBadge", {
                      defaultValue: "含手续费",
                    })}
                  </span>
                )}
                <FeeRefundStatusPill
                  status={invoice.feeRefundStatus}
                  size="md"
                />
              </div>

              {invoice.reason && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[14px] bg-[var(--lk-danger-bg)] px-3.5 py-2.5 text-[12.5px] leading-5 text-[var(--lk-danger-fg)]"
                >
                  <TriangleAlert
                    aria-hidden="true"
                    className="mt-0.5 h-4 w-4 shrink-0"
                  />
                  <div className="min-w-0">
                    <div className="font-bold">
                      {t("luchikey.invoices.detail.reasonTitle", {
                        defaultValue: "驳回 / 作废原因",
                      })}
                    </div>
                    <p className="m-0 mt-0.5">{invoice.reason}</p>
                  </div>
                </div>
              )}

              {invoice.feeRefundStatus !== "none" && (
                <div className="lk-panel flex flex-col gap-1 px-4 py-3 text-[12.5px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[var(--lk-ink-1)]">
                      {t("luchikey.invoices.detail.feeRefundTitle", {
                        defaultValue: "手续费退款进度",
                      })}
                    </span>
                    <FeeRefundStatusPill status={invoice.feeRefundStatus} />
                  </div>
                  {invoice.feeRefundRef && (
                    <span className="lk-num text-[var(--lk-ink-2)]">
                      {t("luchikey.invoices.detail.feeRefundRefLine", {
                        ref: invoice.feeRefundRef,
                        defaultValue: `退款单号：${invoice.feeRefundRef}`,
                      })}
                    </span>
                  )}
                  {formattedRefundNote && (
                    <span className="text-[var(--lk-ink-3)]">
                      {t("luchikey.invoices.detail.feeRefundNoteLine", {
                        note: formattedRefundNote,
                        defaultValue: `退款说明：${formattedRefundNote}`,
                      })}
                    </span>
                  )}
                </div>
              )}

              <div className="lk-panel px-4 py-3">
                <dl className="m-0 grid grid-cols-[110px_1fr] items-baseline gap-x-3 gap-y-2 text-[12.5px]">
                  <CopyMetaRow
                    label={t("luchikey.invoices.detail.invoiceNo", {
                      defaultValue: "申请单号",
                    })}
                    value={invoice.invoiceNo}
                    mono
                  />
                  {invoice.officialNo && (
                    <CopyMetaRow
                      label={t("luchikey.invoices.detail.officialNo", {
                        defaultValue: "发票号码",
                      })}
                      value={invoice.officialNo}
                      mono
                    />
                  )}
                  <MetaRow
                    label={t("luchikey.invoices.detail.type", {
                      defaultValue: "发票类型",
                    })}
                    value={`${t(`luchikey.invoices.types.${invoice.type}`, { defaultValue: invoice.type === "special" ? "专用发票" : "普通发票" })}${invoice.taxLabel ? ` · ${invoice.taxLabel}` : ""}`}
                  />
                  <MetaRow
                    label={t("luchikey.invoices.detail.entity", {
                      defaultValue: "开票主体",
                    })}
                    value={invoice.entity}
                  />
                  <CopyMetaRow
                    label={t("luchikey.invoices.detail.titleField", {
                      defaultValue: "发票抬头",
                    })}
                    value={invoice.title}
                  />
                  {invoice.taxNo && (
                    <CopyMetaRow
                      label={t("luchikey.invoices.detail.taxNo", {
                        defaultValue: "纳税人识别号",
                      })}
                      value={invoice.taxNo}
                      mono
                    />
                  )}
                  <MetaRow
                    label={t("luchikey.invoices.detail.itemName", {
                      defaultValue: "开票类目",
                    })}
                    value={invoice.itemName}
                  />
                  {invoice.spec && (
                    <MetaRow
                      label={t("luchikey.invoices.detail.spec", {
                        defaultValue: "规格型号",
                      })}
                      value={invoice.spec}
                    />
                  )}
                  {invoice.unit && (
                    <MetaRow
                      label={t("luchikey.invoices.detail.unit", {
                        defaultValue: "单位",
                      })}
                      value={invoice.unit}
                    />
                  )}
                  {invoice.remark && (
                    <MetaRow
                      label={t("luchikey.invoices.detail.remark", {
                        defaultValue: "备注",
                      })}
                      value={invoice.remark}
                    />
                  )}
                  <MetaRow
                    label={t("luchikey.invoices.detail.orderAmount", {
                      defaultValue: "订单合计",
                    })}
                    value={formatCny(invoice.orderAmount, locale)}
                    mono
                  />
                  <CopyMetaRow
                    label={t("luchikey.invoices.detail.invoiceAmount", {
                      defaultValue: "票面金额",
                    })}
                    value={formatCny(invoice.amount, locale)}
                    copyValue={invoice.amount.toFixed(2)}
                    mono
                    strong
                  />
                  <MetaRow
                    label={t("luchikey.invoices.detail.fee", {
                      defaultValue: "手续费",
                    })}
                    value={
                      invoice.fee > 0
                        ? `${formatCny(invoice.fee, locale)} (${invoice.feeRate}%)`
                        : t("luchikey.invoices.apply.freeLabel", {
                            defaultValue: "免费",
                          })
                    }
                    mono
                  />
                  <MetaRow
                    label={t("luchikey.invoices.detail.feeMode", {
                      defaultValue: "收费方式",
                    })}
                    value={
                      invoice.feePaymentMode === "direct"
                        ? t("luchikey.invoices.detail.feeModeDirect", {
                            defaultValue: "支付宝直付",
                          })
                        : invoice.feePaymentMode === "balance"
                          ? t("luchikey.invoices.detail.feeModeBalance", {
                              defaultValue: "余额抵扣",
                            })
                          : t("luchikey.invoices.detail.feeModeFree", {
                              defaultValue: "免费",
                            })
                    }
                  />
                  {invoice.feePaymentOrderNo && (
                    <CopyMetaRow
                      label={t("luchikey.invoices.detail.feePaymentOrderNo", {
                        defaultValue: "手续费单号",
                      })}
                      value={invoice.feePaymentOrderNo}
                      mono
                    />
                  )}
                  <MetaRow
                    label={t("luchikey.invoices.detail.createdAt", {
                      defaultValue: "申请时间",
                    })}
                    value={formatDateTime(invoice.createdAt, locale)}
                    mono
                  />
                  {invoice.feePaidAt && (
                    <MetaRow
                      label={t("luchikey.invoices.detail.feePaidAt", {
                        defaultValue: "手续费支付时间",
                      })}
                      value={formatDateTime(invoice.feePaidAt, locale)}
                      mono
                    />
                  )}
                  {invoice.issuedAt && (
                    <MetaRow
                      label={t("luchikey.invoices.detail.issuedAt", {
                        defaultValue: "开具时间",
                      })}
                      value={formatDateTime(invoice.issuedAt, locale)}
                      mono
                    />
                  )}
                  {invoice.closedAt && (
                    <MetaRow
                      label={t("luchikey.invoices.detail.closedAt", {
                        defaultValue: "关闭时间",
                      })}
                      value={formatDateTime(invoice.closedAt, locale)}
                      mono
                    />
                  )}
                </dl>
              </div>

              {canDownload && invoice.files.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  {invoice.files.includes("pdf") && (
                    <PillButton
                      icon={Download}
                      loading={downloadingKind === "pdf"}
                      disabled={downloadingKind !== null}
                      onClick={() => void handleDownload("pdf")}
                    >
                      {t("luchikey.invoices.list.downloadPdf", {
                        defaultValue: "下载 PDF",
                      })}
                    </PillButton>
                  )}
                  {invoice.files.includes("original") && (
                    <PillButton
                      variant="outline"
                      icon={Download}
                      loading={downloadingKind === "original"}
                      disabled={downloadingKind !== null}
                      onClick={() => void handleDownload("original")}
                    >
                      {t("luchikey.invoices.list.downloadOriginal", {
                        defaultValue: "下载原件",
                      })}
                    </PillButton>
                  )}
                </div>
              )}

              {(invoice.orders.length > 0 ||
                invoice.externalOrders.length > 0) && (
                <div className="flex flex-col gap-2">
                  <h3 className="m-0 text-[13px] font-bold text-[var(--lk-ink-1)]">
                    {t("luchikey.invoices.detail.linkedOrders", {
                      count:
                        invoice.orders.length + invoice.externalOrders.length,
                      defaultValue: `关联订单（${invoice.orders.length + invoice.externalOrders.length} 笔）`,
                    })}
                  </h3>
                  <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                    {invoice.orders.map((o) => (
                      <li
                        key={`gw-${o.id}-${o.outTradeNo}`}
                        className="lk-row flex items-center justify-between gap-3 px-3 py-2 text-[12.5px]"
                      >
                        <div className="flex min-w-0 flex-col">
                          <span className="lk-num truncate font-semibold text-[var(--lk-ink-1)]">
                            #{o.id} · {o.outTradeNo}
                          </span>
                          <span className="lk-num text-[11.5px] text-[var(--lk-ink-3)]">
                            {formatDateTime(o.paidAt ?? o.createdAt, locale)}
                          </span>
                        </div>
                        <span className="lk-num shrink-0 font-bold text-[var(--lk-ink-1)]">
                          {formatCny(o.payAmount, locale)}
                        </span>
                      </li>
                    ))}
                    {invoice.externalOrders.map((o, idx) => (
                      <li
                        key={`shop-${o.orderNo || idx}`}
                        className="lk-row flex items-center justify-between gap-3 px-3 py-2 text-[12.5px]"
                      >
                        <div className="flex min-w-0 flex-col">
                          <span className="lk-num truncate font-semibold text-[var(--lk-ink-1)]">
                            {o.orderNo}
                          </span>
                          <span className="truncate text-[11.5px] text-[var(--lk-ink-3)]">
                            {o.summary ||
                              (o.paidAt || o.createdAt
                                ? formatDateTime(
                                    o.paidAt ?? o.createdAt ?? "",
                                    locale,
                                  )
                                : "")}
                          </span>
                        </div>
                        <span className="lk-num shrink-0 font-bold text-[var(--lk-ink-1)]">
                          {formatCny(o.amount, locale)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>

        <DialogActions>
          {canEdit && onCancel && invoice && (
            <PillButton
              variant="danger"
              className="me-auto"
              loading={cancelling}
              disabled={cancelling}
              onClick={() => onCancel(invoice)}
            >
              {invoice.status === "awaiting_fee_payment"
                ? t("luchikey.invoices.list.cancelAction", {
                    defaultValue: "取消申请",
                  })
                : t("luchikey.invoices.list.withdrawAction", {
                    defaultValue: "撤回",
                  })}
            </PillButton>
          )}
          <PillButton variant="muted" onClick={onClose}>
            {t("common.close")}
          </PillButton>
          {canEdit && onEditHeader && invoice && (
            <PillButton
              variant="outline"
              icon={Pencil}
              onClick={() => onEditHeader(invoice)}
            >
              {t("luchikey.invoices.list.editAction", {
                defaultValue: "修改抬头",
              })}
            </PillButton>
          )}
          {canPayFee && onPayFee && invoice && (
            <PillButton onClick={() => onPayFee(invoice)}>
              {t("luchikey.invoices.list.payFeeAction", {
                defaultValue: "继续支付手续费",
              })}
            </PillButton>
          )}
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

function MetaRow({
  label,
  value,
  mono,
  strong,
}: {
  label: string;
  value: string;
  mono?: boolean;
  strong?: boolean;
}) {
  return (
    <>
      <dt className="text-[var(--lk-ink-3)]">{label}</dt>
      <dd
        className={`m-0 break-words text-[var(--lk-ink-1)] ${mono ? "lk-num" : ""} ${strong ? "font-extrabold" : "font-medium"}`}
      >
        {value}
      </dd>
    </>
  );
}

function CopyMetaRow({
  label,
  value,
  copyValue,
  mono,
  strong,
}: {
  label: string;
  value: string;
  copyValue?: string;
  mono?: boolean;
  strong?: boolean;
}) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyFeedback();
  const textToCopy = copyValue ?? value;
  return (
    <>
      <dt className="text-[var(--lk-ink-3)]">{label}</dt>
      <dd className="m-0 flex min-w-0 items-center gap-1.5 font-medium text-[var(--lk-ink-1)]">
        <span
          className={`break-all ${mono ? "lk-num" : ""} ${strong ? "font-extrabold" : ""}`}
        >
          {value}
        </span>
        <button
          type="button"
          aria-label={t("luchikey.invoices.detail.copyField", {
            label,
            defaultValue: `复制${label}`,
          })}
          onClick={() =>
            void copy(textToCopy, {
              successMessage: t("luchikey.invoices.detail.copied", {
                defaultValue: "已复制到剪贴板",
              }),
              errorMessage: t("luchikey.invoices.detail.copyFailed", {
                defaultValue: "复制失败",
              }),
            })
          }
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill)] hover:text-[var(--lk-ink-1)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)]"
        >
          {copied ? (
            <Check aria-hidden="true" className="h-3.5 w-3.5" />
          ) : (
            <Copy aria-hidden="true" className="h-3.5 w-3.5" />
          )}
        </button>
      </dd>
    </>
  );
}
