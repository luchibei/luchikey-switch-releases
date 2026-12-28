import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  FieldError,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  invoicesApi,
  type Invoice,
  type InvoiceProfile,
} from "@/lib/api/relayInvoices";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayErrorReporter } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import {
  isValidTaxNo,
  normalizeInvoiceTitle,
  normalizeTaxNo,
  parsePastedInvoiceHeader,
  runeLength,
} from "./invoiceFormat";
import { invoiceQueryKeys, useInvoiceProfiles } from "./invoiceQueries";

interface InvoiceEditDialogProps {
  invoice: Invoice | null;
  itemSuggestions?: readonly string[];
  onClose: () => void;
  onUpdated?: (updated: Invoice) => void;
}

export function InvoiceEditDialog({
  invoice,
  itemSuggestions = [],
  onClose,
  onUpdated,
}: InvoiceEditDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const open = invoice !== null;
  const profilesQuery = useInvoiceProfiles(open);
  const profiles = profilesQuery.data ?? [];

  const [title, setTitle] = useState("");
  const [taxNo, setTaxNo] = useState("");
  const [itemName, setItemName] = useState("");
  const [spec, setSpec] = useState("");
  const [unit, setUnit] = useState("");
  const [remark, setRemark] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    title?: string;
    taxNo?: string;
    itemName?: string;
  }>({});
  const mountedRef = useRef(true);
  const savingRef = useRef(false);
  const activeInvoiceIdRef = useRef<number | null>(invoice?.id ?? null);
  activeInvoiceIdRef.current = invoice?.id ?? null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const ids = {
    title: useId(),
    titleErr: useId(),
    taxNo: useId(),
    taxNoErr: useId(),
    itemName: useId(),
    itemNameErr: useId(),
    itemList: useId(),
    spec: useId(),
    unit: useId(),
    remark: useId(),
  };

  useEffect(() => {
    if (!invoice) return;
    setTitle(invoice.title);
    setTaxNo(invoice.taxNo);
    setItemName(invoice.itemName);
    setSpec(invoice.spec);
    setUnit(invoice.unit);
    setRemark(invoice.remark);
    setFormError(null);
    setFieldErrors({});
  }, [invoice]);

  const applyProfile = (profile: InvoiceProfile) => {
    setTitle(profile.title);
    setTaxNo(profile.taxNo);
    setFieldErrors((prev) => ({
      ...prev,
      title: undefined,
      taxNo: undefined,
    }));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!invoice || savingRef.current || saving) return;

    const trimmedTitle = normalizeInvoiceTitle(title);
    const normalizedTax = normalizeTaxNo(taxNo);
    const trimmedItem = itemName.trim();
    const nextErrors: { title?: string; taxNo?: string; itemName?: string } =
      {};

    if (!trimmedTitle) {
      nextErrors.title = t("luchikey.invoices.apply.validationTitle", {
        defaultValue: "请填写发票抬头",
      });
    } else if (runeLength(trimmedTitle) > 100) {
      nextErrors.title = t("luchikey.invoices.errors.INVOICE_TEXT_TOO_LONG", {
        defaultValue: "填写的内容超出字数限制，请精简后重试",
      });
    }
    if (invoice.type === "special" && !normalizedTax) {
      nextErrors.taxNo = t("luchikey.invoices.apply.validationTaxRequired", {
        defaultValue: "专用发票必须填写纳税人识别号",
      });
    } else if (normalizedTax && !isValidTaxNo(normalizedTax)) {
      nextErrors.taxNo = t("luchikey.invoices.apply.taxNoInvalid", {
        defaultValue: "税号需为 15–20 位数字或大写字母",
      });
    }
    if (!trimmedItem) {
      nextErrors.itemName = t("luchikey.invoices.apply.validationItem", {
        defaultValue: "请填写开票类目",
      });
    } else if (runeLength(trimmedItem) > 100) {
      nextErrors.itemName = t(
        "luchikey.invoices.errors.INVOICE_TEXT_TOO_LONG",
        { defaultValue: "填写的内容超出字数限制，请精简后重试" },
      );
    }

    if (nextErrors.title || nextErrors.taxNo || nextErrors.itemName) {
      setFieldErrors(nextErrors);
      return;
    }

    const targetInvoiceId = invoice.id;
    const sessionTarget = captureProfileTarget(queryClient);
    savingRef.current = true;
    setSaving(true);
    setFormError(null);
    setFieldErrors({});
    try {
      const updated = await invoicesApi.updateHeader(targetInvoiceId, {
        title: trimmedTitle,
        taxNo: normalizedTax,
        itemName: trimmedItem,
        spec: spec.trim(),
        unit: unit.trim(),
        remark: remark.trim(),
      });
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: invoiceQueryKeys.listAll }),
        queryClient.invalidateQueries({
          queryKey: invoiceQueryKeys.detail(targetInvoiceId),
        }),
      ]);
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      toast.success(
        t("luchikey.invoices.edit.savedToast", {
          defaultValue: "发票抬头已更新",
        }),
      );
      if (!mountedRef.current || activeInvoiceIdRef.current !== targetInvoiceId)
        return;
      onUpdated?.(updated);
      onClose();
    } catch (error) {
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      if (
        mountedRef.current &&
        activeInvoiceIdRef.current === targetInvoiceId
      ) {
        setFormError(relayErrorMessage(t, error));
      }
      reportError(error);
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !saving) onClose();
      }}
    >
      <DialogContent
        className="max-w-[540px]"
        data-testid="lk-invoice-edit-dialog"
      >
        <form
          className="flex min-h-0 flex-auto flex-col"
          onSubmit={(e) => void handleSubmit(e)}
          noValidate
        >
          <DialogHeading
            icon={Pencil}
            tone="blue"
            title={t("luchikey.invoices.edit.title", {
              defaultValue: "修改发票抬头",
            })}
            description={
              invoice
                ? `${invoice.invoiceNo} · ${t("luchikey.invoices.edit.subtitle", { defaultValue: "仅待支付手续费或待审核状态下可修改抬头与开票信息" })}`
                : ""
            }
          />

          <div className="flex min-h-0 flex-auto flex-col gap-3.5 overflow-y-auto px-7 py-2">
            {profiles.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className={FIELD_LABEL_CLASS}>
                  {t("luchikey.invoices.apply.savedProfiles", {
                    defaultValue: "常用抬头快速填充",
                  })}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {profiles.map((profile) => (
                    <PillButton
                      key={profile.id}
                      size="sm"
                      variant="outline"
                      disabled={saving}
                      onClick={() => applyProfile(profile)}
                    >
                      {profile.title}
                    </PillButton>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.title} className={FIELD_LABEL_CLASS}>
                {t("luchikey.invoices.apply.headerTitle", {
                  defaultValue: "发票抬头",
                })}{" "}
                *
              </Label>
              <Input
                id={ids.title}
                className={FIELD_CLASS}
                value={title}
                maxLength={100}
                disabled={saving}
                aria-invalid={fieldErrors.title ? true : undefined}
                aria-describedby={fieldErrors.title ? ids.titleErr : undefined}
                onPaste={(e) => {
                  const pasted = e.clipboardData?.getData("text") ?? "";
                  if (!pasted) return;
                  const parsed = parsePastedInvoiceHeader(pasted);
                  if (parsed?.title && parsed?.taxNo) {
                    e.preventDefault();
                    setTitle(parsed.title.slice(0, 100));
                    setTaxNo(parsed.taxNo);
                    setFieldErrors((p) => ({
                      ...p,
                      title: undefined,
                      taxNo: undefined,
                    }));
                    return;
                  }
                  const cleaned = normalizeInvoiceTitle(pasted);
                  if (cleaned && cleaned !== pasted) {
                    e.preventDefault();
                    setTitle(cleaned.slice(0, 100));
                    setFieldErrors((p) => ({ ...p, title: undefined }));
                  }
                }}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setFieldErrors((p) => ({ ...p, title: undefined }));
                }}
              />
              {fieldErrors.title && (
                <FieldError id={ids.titleErr}>{fieldErrors.title}</FieldError>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.taxNo} className={FIELD_LABEL_CLASS}>
                {t("luchikey.invoices.apply.taxNo", {
                  defaultValue: "纳税人识别号 / 统一社会信用代码",
                })}
                {invoice?.type === "special" ? " *" : ""}
              </Label>
              <Input
                id={ids.taxNo}
                className={`${FIELD_CLASS} lk-num uppercase`}
                value={taxNo}
                maxLength={80}
                disabled={saving}
                aria-invalid={fieldErrors.taxNo ? true : undefined}
                aria-describedby={fieldErrors.taxNo ? ids.taxNoErr : undefined}
                placeholder={
                  invoice?.type === "special"
                    ? t("luchikey.invoices.apply.taxNoRequiredHint", {
                        defaultValue: "专票必填，15–20 位数字或大写字母",
                      })
                    : t("luchikey.invoices.apply.taxNoOptionalHint", {
                        defaultValue: "普票选填，企业报销建议填写",
                      })
                }
                onPaste={(e) => {
                  const pasted = e.clipboardData?.getData("text") ?? "";
                  if (!pasted) return;
                  const parsed = parsePastedInvoiceHeader(pasted);
                  if (parsed?.taxNo && parsed?.title) {
                    e.preventDefault();
                    setTaxNo(parsed.taxNo);
                    if (!title.trim()) {
                      setTitle(parsed.title.slice(0, 100));
                    }
                    setFieldErrors((p) => ({
                      ...p,
                      title: undefined,
                      taxNo: undefined,
                    }));
                    return;
                  }
                  const cleaned = normalizeTaxNo(pasted);
                  if (cleaned && cleaned !== pasted) {
                    e.preventDefault();
                    setTaxNo(cleaned);
                    setFieldErrors((p) => ({ ...p, taxNo: undefined }));
                  }
                }}
                onChange={(e) => {
                  setTaxNo(e.target.value);
                  setFieldErrors((p) => ({ ...p, taxNo: undefined }));
                }}
              />
              {fieldErrors.taxNo && (
                <FieldError id={ids.taxNoErr}>{fieldErrors.taxNo}</FieldError>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.itemName} className={FIELD_LABEL_CLASS}>
                {t("luchikey.invoices.apply.itemName", {
                  defaultValue: "开票类目",
                })}{" "}
                *
              </Label>
              <Input
                id={ids.itemName}
                list={itemSuggestions.length > 0 ? ids.itemList : undefined}
                className={FIELD_CLASS}
                value={itemName}
                maxLength={100}
                disabled={saving}
                aria-invalid={fieldErrors.itemName ? true : undefined}
                aria-describedby={
                  fieldErrors.itemName ? ids.itemNameErr : undefined
                }
                onChange={(e) => {
                  setItemName(e.target.value);
                  setFieldErrors((p) => ({ ...p, itemName: undefined }));
                }}
              />
              {itemSuggestions.length > 0 && (
                <datalist id={ids.itemList}>
                  {itemSuggestions.map((item) => (
                    <option key={item} value={item} />
                  ))}
                </datalist>
              )}
              {fieldErrors.itemName && (
                <FieldError id={ids.itemNameErr}>
                  {fieldErrors.itemName}
                </FieldError>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={ids.spec} className={FIELD_LABEL_CLASS}>
                  {t("luchikey.invoices.apply.spec", {
                    defaultValue: "规格型号",
                  })}
                </Label>
                <Input
                  id={ids.spec}
                  className={FIELD_CLASS}
                  value={spec}
                  maxLength={100}
                  disabled={saving}
                  onChange={(e) => setSpec(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={ids.unit} className={FIELD_LABEL_CLASS}>
                  {t("luchikey.invoices.apply.unit", { defaultValue: "单位" })}
                </Label>
                <Input
                  id={ids.unit}
                  className={FIELD_CLASS}
                  value={unit}
                  maxLength={20}
                  disabled={saving}
                  onChange={(e) => setUnit(e.target.value)}
                />
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.remark} className={FIELD_LABEL_CLASS}>
                {t("luchikey.invoices.apply.remark", { defaultValue: "备注" })}
              </Label>
              <Input
                id={ids.remark}
                className={FIELD_CLASS}
                value={remark}
                maxLength={200}
                disabled={saving}
                onChange={(e) => setRemark(e.target.value)}
              />
            </div>
          </div>

          <DialogActions error={formError}>
            <PillButton variant="muted" disabled={saving} onClick={onClose}>
              {t("common.cancel")}
            </PillButton>
            <PillButton type="submit" loading={saving}>
              {saving
                ? t("luchikey.invoices.edit.saving", {
                    defaultValue: "保存中…",
                  })
                : t("luchikey.invoices.edit.save", {
                    defaultValue: "保存修改",
                  })}
            </PillButton>
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
}
