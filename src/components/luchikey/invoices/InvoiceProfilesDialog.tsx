import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Bookmark, Pencil, Plus, Star, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  DialogActions,
  DialogHeading,
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  FieldError,
  FormErrorAlert,
  PillButton,
  StatusPill,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  INVOICE_PROFILES_MAX,
  invoicesApi,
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

interface InvoiceProfilesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function InvoiceProfilesDialog({
  open,
  onOpenChange,
}: InvoiceProfilesDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const profilesQuery = useInvoiceProfiles(open);
  const profiles = profilesQuery.data ?? [];

  const [editing, setEditing] = useState<InvoiceProfile | "new" | null>(null);
  const [title, setTitle] = useState("");
  const [taxNo, setTaxNo] = useState("");
  const [isDefault, setIsDefault] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<{
    title?: string;
    taxNo?: string;
  }>({});
  const [deleting, setDeleting] = useState<InvoiceProfile | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const mountedRef = useRef(true);
  const savingRef = useRef(false);
  const busyRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (open) return;
    setEditing(null);
    setTitle("");
    setTaxNo("");
    setIsDefault(false);
    setFormError(null);
    setFieldError({});
    setDeleting(null);
  }, [open]);

  const ids = {
    title: useId(),
    titleErr: useId(),
    taxNo: useId(),
    taxNoErr: useId(),
    isDefault: useId(),
  };

  const resetForm = () => {
    setEditing(null);
    setTitle("");
    setTaxNo("");
    setIsDefault(false);
    setFormError(null);
    setFieldError({});
  };

  const startNew = () => {
    setEditing("new");
    setTitle("");
    setTaxNo("");
    setIsDefault(profiles.length === 0);
    setFormError(null);
    setFieldError({});
  };

  const startEdit = (profile: InvoiceProfile) => {
    setEditing(profile);
    setTitle(profile.title);
    setTaxNo(profile.taxNo);
    setIsDefault(profile.isDefault);
    setFormError(null);
    setFieldError({});
  };

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: invoiceQueryKeys.profiles });

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    if (savingRef.current || saving || editing === null) return;
    const trimmedTitle = normalizeInvoiceTitle(title);
    const normalizedTax = normalizeTaxNo(taxNo);
    const nextErrors: { title?: string; taxNo?: string } = {};
    if (!trimmedTitle) {
      nextErrors.title = t("luchikey.invoices.apply.validationTitle", {
        defaultValue: "请填写发票抬头",
      });
    } else if (runeLength(trimmedTitle) > 100) {
      nextErrors.title = t("luchikey.invoices.errors.INVOICE_TEXT_TOO_LONG", {
        defaultValue: "填写的内容超出字数限制，请精简后重试",
      });
    }
    if (normalizedTax && !isValidTaxNo(normalizedTax)) {
      nextErrors.taxNo = t("luchikey.invoices.apply.taxNoInvalid", {
        defaultValue: "税号需为 15–20 位数字或大写字母",
      });
    }
    if (nextErrors.title || nextErrors.taxNo) {
      setFieldError(nextErrors);
      return;
    }

    const sessionTarget = captureProfileTarget(queryClient);
    savingRef.current = true;
    setSaving(true);
    setFormError(null);
    setFieldError({});
    try {
      const payload = {
        title: trimmedTitle,
        taxNo: normalizedTax,
        isDefault,
      };
      if (editing === "new") {
        await invoicesApi.createProfile(payload);
      } else {
        await invoicesApi.updateProfile(editing.id, payload);
      }
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      await invalidate();
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      toast.success(
        t("luchikey.invoices.profiles.savedToast", {
          defaultValue: "常用抬头已保存",
        }),
      );
      if (mountedRef.current) resetForm();
    } catch (error) {
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      if (mountedRef.current) setFormError(relayErrorMessage(t, error));
      reportError(error);
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleSetDefault = async (profile: InvoiceProfile) => {
    if (busyRef.current || busyId !== null) return;
    const sessionTarget = captureProfileTarget(queryClient);
    busyRef.current = true;
    setBusyId(profile.id);
    setFormError(null);
    try {
      await invoicesApi.updateProfile(profile.id, {
        title: profile.title,
        taxNo: profile.taxNo,
        isDefault: true,
      });
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      await invalidate();
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      toast.success(
        t("luchikey.invoices.profiles.savedToast", {
          defaultValue: "常用抬头已保存",
        }),
      );
    } catch (error) {
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      if (mountedRef.current) setFormError(relayErrorMessage(t, error));
      reportError(error);
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusyId(null);
    }
  };

  const handleDelete = async (profile: InvoiceProfile) => {
    if (busyRef.current || busyId !== null) return;
    const sessionTarget = captureProfileTarget(queryClient);
    busyRef.current = true;
    setBusyId(profile.id);
    setFormError(null);
    try {
      await invoicesApi.deleteProfile(profile.id);
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      await invalidate();
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      if (mountedRef.current) {
        if (editing && editing !== "new" && editing.id === profile.id) {
          resetForm();
        }
        setDeleting(null);
      }
      toast.success(
        t("luchikey.invoices.profiles.deletedToast", {
          defaultValue: "已删除常用抬头",
        }),
      );
    } catch (error) {
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      if (mountedRef.current) {
        setDeleting(null);
        setFormError(relayErrorMessage(t, error));
      }
      reportError(error);
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusyId(null);
    }
  };

  const atLimit = profiles.length >= INVOICE_PROFILES_MAX;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && (saving || busyId !== null)) return;
        if (!next) resetForm();
        onOpenChange(next);
      }}
    >
      <DialogContent
        className="max-w-[540px]"
        data-testid="lk-invoice-profiles-dialog"
      >
        <DialogHeading
          icon={Bookmark}
          tone="blue"
          title={t("luchikey.invoices.profiles.title", {
            defaultValue: "常用抬头管理",
          })}
          description={t("luchikey.invoices.profiles.subtitle", {
            max: INVOICE_PROFILES_MAX,
            defaultValue: `最多保存 ${INVOICE_PROFILES_MAX} 条抬头信息，申请开票时一键填充`,
          })}
        />

        <div className="flex max-h-[min(60vh,500px)] flex-col gap-3 overflow-y-auto px-7 py-2">
          {formError && <FormErrorAlert>{formError}</FormErrorAlert>}

          {editing !== null ? (
            <form
              onSubmit={(e) => void handleSave(e)}
              className="lk-panel flex flex-col gap-3 p-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="m-0 text-[14px] font-bold text-[var(--lk-ink-1)]">
                  {editing === "new"
                    ? t("luchikey.invoices.profiles.addNew", {
                        defaultValue: "新增抬头",
                      })
                    : t("luchikey.invoices.profiles.editTitle", {
                        defaultValue: "编辑抬头",
                      })}
                </h3>
              </div>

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
                  aria-invalid={fieldError.title ? true : undefined}
                  aria-describedby={fieldError.title ? ids.titleErr : undefined}
                  placeholder={t(
                    "luchikey.invoices.apply.headerTitlePlaceholder",
                    { defaultValue: "个人姓名或企业全称" },
                  )}
                  onPaste={(e) => {
                    const pasted = e.clipboardData?.getData("text") ?? "";
                    if (!pasted) return;
                    const parsed = parsePastedInvoiceHeader(pasted);
                    if (parsed?.title && parsed?.taxNo) {
                      e.preventDefault();
                      setTitle(parsed.title.slice(0, 100));
                      setTaxNo(parsed.taxNo);
                      setFieldError({});
                      return;
                    }
                    const cleaned = normalizeInvoiceTitle(pasted);
                    if (cleaned && cleaned !== pasted) {
                      e.preventDefault();
                      setTitle(cleaned.slice(0, 100));
                      setFieldError((prev) => ({ ...prev, title: undefined }));
                    }
                  }}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setFieldError((prev) => ({ ...prev, title: undefined }));
                  }}
                />
                {fieldError.title && (
                  <FieldError id={ids.titleErr}>{fieldError.title}</FieldError>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={ids.taxNo} className={FIELD_LABEL_CLASS}>
                  {t("luchikey.invoices.apply.taxNo", {
                    defaultValue: "纳税人识别号 / 统一社会信用代码",
                  })}
                </Label>
                <Input
                  id={ids.taxNo}
                  className={`${FIELD_CLASS} lk-num uppercase`}
                  value={taxNo}
                  maxLength={80}
                  disabled={saving}
                  aria-invalid={fieldError.taxNo ? true : undefined}
                  aria-describedby={fieldError.taxNo ? ids.taxNoErr : undefined}
                  placeholder={t("luchikey.invoices.apply.taxNoOptionalHint", {
                    defaultValue: "普票选填，企业报销建议填写",
                  })}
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
                      setFieldError({});
                      return;
                    }
                    const cleaned = normalizeTaxNo(pasted);
                    if (cleaned && cleaned !== pasted) {
                      e.preventDefault();
                      setTaxNo(cleaned);
                      setFieldError((prev) => ({ ...prev, taxNo: undefined }));
                    }
                  }}
                  onChange={(e) => {
                    setTaxNo(e.target.value);
                    setFieldError((prev) => ({ ...prev, taxNo: undefined }));
                  }}
                />
                {fieldError.taxNo && (
                  <FieldError id={ids.taxNoErr}>{fieldError.taxNo}</FieldError>
                )}
              </div>

              <label
                htmlFor={ids.isDefault}
                className="flex cursor-pointer items-center gap-2 text-[13px] text-[var(--lk-ink-2)]"
              >
                <input
                  id={ids.isDefault}
                  type="checkbox"
                  checked={isDefault}
                  disabled={saving}
                  onChange={(e) => setIsDefault(e.target.checked)}
                  className="ui-checkbox shrink-0"
                />
                <span>
                  {t("luchikey.invoices.profiles.setDefault", {
                    defaultValue: "设为默认",
                  })}
                </span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-1">
                <PillButton
                  variant="muted"
                  size="sm"
                  disabled={saving}
                  onClick={resetForm}
                >
                  {t("common.cancel")}
                </PillButton>
                <PillButton type="submit" size="sm" loading={saving}>
                  {t("luchikey.invoices.edit.save", {
                    defaultValue: "保存修改",
                  })}
                </PillButton>
              </div>
            </form>
          ) : (
            <div className="flex items-center justify-between">
              <span className="lk-num text-[12px] text-[var(--lk-ink-3)]">
                {profiles.length} / {INVOICE_PROFILES_MAX}
              </span>
              <PillButton
                size="sm"
                variant="soft"
                icon={Plus}
                disabled={atLimit}
                title={
                  atLimit
                    ? t("luchikey.invoices.profiles.limitReached", {
                        max: INVOICE_PROFILES_MAX,
                        defaultValue: `已达常用抬头数量上限（${INVOICE_PROFILES_MAX} 条）`,
                      })
                    : undefined
                }
                onClick={startNew}
              >
                {t("luchikey.invoices.profiles.addNew", {
                  defaultValue: "新增抬头",
                })}
              </PillButton>
            </div>
          )}

          {profilesQuery.isError ? (
            <div className="flex flex-col gap-2">
              <FormErrorAlert>
                {relayErrorMessage(t, profilesQuery.error)}
              </FormErrorAlert>
              <PillButton
                size="sm"
                variant="outline"
                className="self-start"
                loading={profilesQuery.isFetching}
                onClick={() => void profilesQuery.refetch()}
              >
                {t("common.retry")}
              </PillButton>
            </div>
          ) : profilesQuery.isLoading ? (
            <div aria-hidden="true" className="flex flex-col gap-2">
              {[0, 1].map((i) => (
                <div
                  key={i}
                  className="h-[58px] rounded-[16px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
                />
              ))}
            </div>
          ) : profiles.length === 0 ? (
            <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
              {t("luchikey.invoices.profiles.empty", {
                defaultValue: "还没有保存常用抬头",
              })}
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {profiles.map((profile) => {
                const isBusy = busyId === profile.id;
                return (
                  <li
                    key={profile.id}
                    className="lk-row flex flex-wrap items-center gap-2.5 px-3.5 py-2.5"
                  >
                    <div className="flex min-w-0 flex-1 flex-col">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13.5px] font-bold text-[var(--lk-ink-1)]">
                          {profile.title}
                        </span>
                        {profile.isDefault && (
                          <StatusPill tone="ok" dot={false} size="sm">
                            {t("luchikey.invoices.profiles.defaultBadge", {
                              defaultValue: "默认",
                            })}
                          </StatusPill>
                        )}
                      </div>
                      {profile.taxNo && (
                        <span className="lk-num truncate text-[12px] text-[var(--lk-ink-3)]">
                          {profile.taxNo}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      {!profile.isDefault && (
                        <PillButton
                          size="sm"
                          variant="ghost"
                          icon={Star}
                          loading={isBusy}
                          disabled={busyId !== null}
                          onClick={() => void handleSetDefault(profile)}
                        >
                          {t("luchikey.invoices.profiles.setDefault", {
                            defaultValue: "设为默认",
                          })}
                        </PillButton>
                      )}
                      <PillButton
                        size="sm"
                        variant="ghost"
                        icon={Pencil}
                        disabled={busyId !== null}
                        onClick={() => startEdit(profile)}
                      >
                        {t("luchikey.invoices.profiles.edit", {
                          defaultValue: "编辑",
                        })}
                      </PillButton>
                      <PillButton
                        size="sm"
                        variant="ghost"
                        icon={Trash2}
                        disabled={busyId !== null}
                        onClick={() => setDeleting(profile)}
                      >
                        {t("luchikey.invoices.profiles.delete", {
                          defaultValue: "删除",
                        })}
                      </PillButton>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <DialogActions>
          <PillButton
            variant="muted"
            disabled={saving || busyId !== null}
            onClick={() => {
              resetForm();
              onOpenChange(false);
            }}
          >
            {t("common.close")}
          </PillButton>
        </DialogActions>

        <ConfirmDialog
          isOpen={deleting !== null}
          title={t("luchikey.invoices.profiles.deleteTitle", {
            defaultValue: "删除常用抬头？",
          })}
          message={t("luchikey.invoices.profiles.deleteMessage", {
            title: deleting?.title ?? "",
            defaultValue: `确定删除抬头「${deleting?.title ?? ""}」吗？不影响已提交的开票记录。`,
          })}
          confirmText={t("luchikey.invoices.profiles.deleteConfirm", {
            defaultValue: "确认删除",
          })}
          cancelText={t("common.cancel")}
          variant="destructive"
          zIndex="top"
          pending={busyId !== null}
          onConfirm={async () => {
            if (deleting) await handleDelete(deleting);
          }}
          onCancel={() => {
            if (busyId === null) setDeleting(null);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
