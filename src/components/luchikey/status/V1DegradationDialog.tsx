import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Code2, Eye, History, RotateCw } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  PillButton,
  StatusPill,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { isRelayError } from "@/lib/api/relayAccount";
import { statusApi, type V1ListData } from "@/lib/api/relayStatus";
import { formatDateTime } from "@/lib/luchikey/format";
import { preparePelicanArtwork } from "@/lib/luchikey/pelicanHtml";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { relayQueryKeys, useRelaySignedIn } from "../account/queries";
import { TONE_FOR_HEALTH, formatLatency } from "./statusFormat";
import { v1HealthReasonText } from "./v1Format";

type V1Item = V1ListData["items"][number];

const ALL_MODELS_VALUE = "__all__";
const MODEL_OPTION_PREFIX = "model:";
const SELECT_CONTENT_CLASS = "rounded-2xl p-1 shadow-v7-lg";
const SELECT_ITEM_CLASS = "rounded-xl py-2";

function isUnsupportedError(error: unknown): boolean {
  return (
    isRelayError(error) &&
    (error.status === 404 || error.kind === "notFound" || error.status === 501)
  );
}

/** V1 渠道降级检查历史弹窗（monitor.v1DegradationChecks，支持按需加载完整回答、题面与沙箱 HTML 预览） */
export function V1DegradationDialog({
  item,
  open,
  locale,
  onOpenChange,
}: {
  item: V1Item;
  open: boolean;
  locale: string;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const modelFilterId = useId();
  const signedIn = useRelaySignedIn();
  const [fullMode, setFullMode] = useState(false);
  const [selectedModel, setSelectedModel] = useState("all");
  const [rawByKey, setRawByKey] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!open) {
      setFullMode(false);
      setSelectedModel("all");
      setRawByKey({});
    }
  }, [open, item.id]);

  const query = useQuery({
    queryKey: [
      ...relayQueryKeys.channelStatus,
      "v1-degradation",
      item.id,
      fullMode ? "full" : "summary",
    ],
    queryFn: () =>
      statusApi.v1DegradationChecks(item.id, {
        summary: fullMode ? "0" : "1",
      }),
    enabled: signedIn && open && item.id > 0,
    staleTime: 60_000,
    retry: false,
  });

  const items = query.data?.items ?? [];

  const modelOptions = useMemo(() => {
    const set = new Set<string>();
    for (const model of item.degradationCheckModels ?? []) {
      const trimmed = model.trim();
      if (trimmed) set.add(trimmed);
    }
    for (const check of items) {
      const trimmed = check.model?.trim();
      if (trimmed) set.add(trimmed);
    }
    return Array.from(set);
  }, [item.degradationCheckModels, items]);

  const filteredItems = useMemo(
    () =>
      selectedModel === "all"
        ? items
        : items.filter((check) => check.model?.trim() === selectedModel),
    [items, selectedModel],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-[680px]">
        <DialogHeading
          icon={History}
          tone="amber"
          title={t("luchikey.status.degradation.title", { name: item.name })}
          description={t("luchikey.status.degradation.subtitle")}
        />
        <div className="flex flex-wrap items-center justify-between gap-2 px-7 pb-1">
          <div className="flex flex-wrap items-center gap-2">
            {modelOptions.length > 1 && (
              <div className="inline-flex items-center gap-1.5 text-[12px] text-[var(--lk-ink-3)]">
                <label htmlFor={modelFilterId}>
                  {t("luchikey.status.degradation.modelFilter")}
                </label>
                <Select
                  value={
                    selectedModel === "all"
                      ? ALL_MODELS_VALUE
                      : `${MODEL_OPTION_PREFIX}${selectedModel}`
                  }
                  onValueChange={(next) =>
                    setSelectedModel(
                      next === ALL_MODELS_VALUE
                        ? "all"
                        : next.slice(MODEL_OPTION_PREFIX.length),
                    )
                  }
                >
                  <SelectTrigger
                    id={modelFilterId}
                    className="h-7 w-auto min-w-[116px] gap-1.5 rounded-full border border-[color:var(--lk-control-border)] bg-[var(--lk-page)] px-2.5 text-[12px] text-[var(--lk-ink-1)] hover:border-[color:var(--lk-ink-3)]"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className={SELECT_CONTENT_CLASS}>
                    <SelectItem
                      value={ALL_MODELS_VALUE}
                      className={SELECT_ITEM_CLASS}
                    >
                      {t("luchikey.status.degradation.allModels")}
                    </SelectItem>
                    {modelOptions.map((model) => (
                      <SelectItem
                        key={model}
                        value={`${MODEL_OPTION_PREFIX}${model}`}
                        className={SELECT_ITEM_CLASS}
                      >
                        {model}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          <PillButton
            size="sm"
            variant={fullMode ? "muted" : "outline"}
            icon={fullMode ? Code2 : Eye}
            loading={query.isFetching}
            onClick={() => setFullMode((prev) => !prev)}
          >
            {fullMode
              ? t("luchikey.status.degradation.showSummary")
              : t("luchikey.status.degradation.loadFull")}
          </PillButton>
        </div>
        <div className="min-h-0 flex-auto overflow-y-auto px-7 py-2">
          {query.isLoading ? (
            <p
              role="status"
              className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]"
            >
              {t("luchikey.status.degradation.loading")}
            </p>
          ) : query.isError ? (
            isUnsupportedError(query.error) ? (
              <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
                {t("luchikey.status.degradation.unsupported")}
              </p>
            ) : (
              <div className="flex flex-col items-center gap-3 py-6 text-center">
                <p className="m-0 text-[13px] text-[var(--lk-status-exhausted-fg)]">
                  {t("luchikey.status.degradation.loadFailed", {
                    error: relayErrorMessage(t, query.error),
                  })}
                </p>
                <PillButton
                  size="sm"
                  variant="outline"
                  icon={RotateCw}
                  loading={query.isFetching}
                  onClick={() => void query.refetch()}
                >
                  {t("luchikey.status.retry")}
                </PillButton>
              </div>
            )
          ) : filteredItems.length === 0 ? (
            <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
              {t("luchikey.status.degradation.empty")}
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
              {filteredItems.map((check, index) => {
                const rowKey = String(
                  check.id ?? `${check.checkedAt ?? "row"}-${index}`,
                );
                const reasonText =
                  v1HealthReasonText(t, check.reason) ?? check.reason;
                const responseText = check.responseText?.trim() ?? "";
                const artwork = responseText
                  ? preparePelicanArtwork(responseText)
                  : null;
                const hasHtmlPreview = Boolean(
                  artwork && artwork.problem === null && artwork.doc,
                );
                const showRaw = Boolean(rawByKey[rowKey]);

                return (
                  <li
                    key={rowKey}
                    className="lk-panel flex flex-col gap-1.5 rounded-[14px] px-3.5 py-2.5 text-[12.5px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <StatusPill
                          tone={TONE_FOR_HEALTH[check.health]}
                          size="sm"
                        >
                          {t(`luchikey.statusV2.health.${check.health}`)}
                        </StatusPill>
                        {check.model && (
                          <span className="truncate font-semibold text-[var(--lk-ink-1)]">
                            {check.model}
                          </span>
                        )}
                        {check.questionTitle && (
                          <span className="truncate text-[11.5px] text-[var(--lk-ink-3)]">
                            {check.questionTitle}
                          </span>
                        )}
                        {check.outputTruncated && (
                          <StatusPill tone="warn" size="sm" dot={false}>
                            {t("luchikey.status.degradation.truncated")}
                          </StatusPill>
                        )}
                      </div>
                      <div className="lk-num flex items-center gap-2 text-[12px] text-[var(--lk-ink-3)]">
                        {check.latencyMs !== null && (
                          <span>
                            {t("luchikey.status.degradation.latencyLabel")}{" "}
                            {formatLatency(check.latencyMs)}
                          </span>
                        )}
                        {check.checkedAt && (
                          <span>{formatDateTime(check.checkedAt, locale)}</span>
                        )}
                      </div>
                    </div>
                    {reasonText && (
                      <p className="m-0 text-[12px] text-[var(--lk-ink-2)]">
                        <span className="text-[var(--lk-ink-3)]">
                          {t("luchikey.status.degradation.reasonPrefix", {
                            label: t("luchikey.status.degradation.reasonLabel"),
                            defaultValue: locale.toLowerCase().startsWith("zh")
                              ? "{{label}}："
                              : "{{label}}: ",
                          })}
                        </span>
                        {reasonText}
                      </p>
                    )}
                    {check.message && (
                      <p
                        className={
                          check.health === "down"
                            ? "m-0 break-words text-[12px] leading-4 text-[var(--lk-status-exhausted-fg)]"
                            : "m-0 break-words text-[12px] leading-4 text-[var(--lk-ink-3)]"
                        }
                      >
                        {check.message}
                      </p>
                    )}
                    {check.questionPrompt && (
                      <details className="rounded-xl bg-[var(--lk-fill)] px-2.5 py-1.5 text-[11.5px]">
                        <summary className="cursor-pointer font-medium text-[var(--lk-ink-2)]">
                          {t("luchikey.status.degradation.questionPrompt")}
                        </summary>
                        <pre className="m-0 mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-[var(--lk-ink-2)]">
                          {check.questionPrompt}
                        </pre>
                      </details>
                    )}
                    {responseText && (
                      <div className="mt-1 flex flex-col gap-1.5">
                        {hasHtmlPreview && (
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <PillButton
                                size="sm"
                                variant={!showRaw ? "primary" : "ghost"}
                                icon={Eye}
                                onClick={() =>
                                  setRawByKey((prev) => ({
                                    ...prev,
                                    [rowKey]: false,
                                  }))
                                }
                              >
                                {t("luchikey.status.degradation.viewPreview")}
                              </PillButton>
                              <PillButton
                                size="sm"
                                variant={showRaw ? "primary" : "ghost"}
                                icon={Code2}
                                onClick={() =>
                                  setRawByKey((prev) => ({
                                    ...prev,
                                    [rowKey]: true,
                                  }))
                                }
                              >
                                {t("luchikey.status.degradation.viewRaw")}
                              </PillButton>
                            </div>
                            {!showRaw && (
                              <span className="text-[11px] text-[var(--lk-ink-3)]">
                                {t("luchikey.status.degradation.rawHint")}
                              </span>
                            )}
                          </div>
                        )}
                        {hasHtmlPreview && !showRaw && artwork ? (
                          <iframe
                            sandbox=""
                            srcDoc={artwork.doc}
                            title={
                              check.questionTitle || check.model || item.name
                            }
                            className="h-56 w-full rounded-xl border border-[var(--lk-line)] bg-white"
                          />
                        ) : (
                          <pre className="m-0 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-[var(--lk-fill)] p-2.5 font-mono text-[11.5px] text-[var(--lk-ink-2)]">
                            {responseText}
                          </pre>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <DialogActions>
          <PillButton variant="muted" onClick={() => onOpenChange(false)}>
            {t("luchikey.status.degradation.close")}
          </PillButton>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}
