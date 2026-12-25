import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RotateCw } from "lucide-react";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  FormErrorAlert,
  PillButton,
  StatusPill,
} from "@/components/luchikey/kit";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DEFAULT_ERROR_SORT,
  ERROR_CATEGORIES,
  ERROR_STATUS_CODES,
  ERROR_STATUS_STREAM_FAILURE,
  type ErrorCategory,
  type ErrorQuery,
  type ErrorSort,
  type ErrorSortField,
  type UsageQuery,
} from "@/lib/api/relayUsage";
import { formatCount, formatDateTime } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { ErrorDetailDialog } from "./ErrorDetailDialog";
import { useUsageErrors } from "./useAccountUsage";
import {
  errorRequestType,
  formatErrorMessageForStatus,
  formatErrorStatusLabel,
  sanitizeClientVisibleErrorText,
  statusTone,
  transportMessage,
  uniqueById,
} from "./usageText";

const ALL = "all";
const SELECT_CONTENT_CLASS = "rounded-2xl p-1 shadow-v7-lg";
const SELECT_ITEM_CLASS = "rounded-xl py-2";
/** 模型名停顿多久再查（打字时不每个字查一次） */
const MODEL_DEBOUNCE_MS = 400;
const MAX_MODEL_CHARS = 200;

const ERROR_SORT_OPTIONS: ReadonlyArray<{
  value: string;
  sort: ErrorSort;
  labelKey: string;
}> = [
  {
    value: "created_at:desc",
    sort: { by: "created_at", order: "desc" },
    labelKey: "luchikey.usageErrors.sort.newest",
  },
  {
    value: "created_at:asc",
    sort: { by: "created_at", order: "asc" },
    labelKey: "luchikey.usageErrors.sort.oldest",
  },
  {
    value: "status_code:desc",
    sort: { by: "status_code", order: "desc" },
    labelKey: "luchikey.usageErrors.sort.statusDesc",
  },
  {
    value: "status_code:asc",
    sort: { by: "status_code", order: "asc" },
    labelKey: "luchikey.usageErrors.sort.statusAsc",
  },
  {
    value: "model:asc",
    sort: { by: "model", order: "asc" },
    labelKey: "luchikey.usageErrors.sort.modelAsc",
  },
  {
    value: "model:desc",
    sort: { by: "model", order: "desc" },
    labelKey: "luchikey.usageErrors.sort.modelDesc",
  },
];

/**
 * 错误请求：时间段和 Key 跟着上面的筛选；这里再按类别、状态码、模型（模糊）筛。
 * 点一行看详情（返回内容、可能的原因、请求 ID）。
 */
export function ErrorRequestList({
  base,
  modelSuggestions = [],
  onErrorQueryChange,
}: {
  base: UsageQuery | null;
  modelSuggestions?: readonly string[];
  onErrorQueryChange?: (query: ErrorQuery | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const categoryLabelId = useId();
  const statusLabelId = useId();
  const modelId = useId();
  const modelListId = useId();
  const sortLabelId = useId();
  const [category, setCategory] = useState<ErrorCategory | null>(null);
  const [statusCode, setStatusCode] = useState<number | null>(null);
  const [modelText, setModelText] = useState("");
  const [model, setModel] = useState<string | null>(null);
  const [sort, setSort] = useState<ErrorSort>(DEFAULT_ERROR_SORT);
  const [openId, setOpenId] = useState<number | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(
      () => setModel(modelText.trim() || null),
      MODEL_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [modelText]);

  const query: ErrorQuery | null = base
    ? {
        startDate: base.startDate,
        endDate: base.endDate,
        timezone: base.timezone,
        apiKeyId: base.apiKeyId,
        model,
        category,
        statusCode,
        sort,
      }
    : null;
  const onErrorQueryChangeRef = useRef(onErrorQueryChange);
  onErrorQueryChangeRef.current = onErrorQueryChange;
  useEffect(() => {
    onErrorQueryChangeRef.current?.(query);
  }, [
    base?.startDate,
    base?.endDate,
    base?.timezone,
    base?.apiKeyId,
    model,
    category,
    statusCode,
    sort.by,
    sort.order,
  ]);
  useEffect(() => {
    return () => {
      onErrorQueryChangeRef.current?.(null);
    };
  }, []);
  const errors = useUsageErrors(query, true);
  const pages = errors.data?.pages;
  // 分页按偏移量：翻页之间有新记录时同一条会出现两次，按 id 去掉
  const items = useMemo(
    () => uniqueById((pages ?? []).flatMap((page) => page.items)),
    [pages],
  );
  const total = pages?.[0]?.total ?? 0;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1.5">
          <span id={categoryLabelId} className={FIELD_LABEL_CLASS}>
            {t("luchikey.usage.errors.category")}
          </span>
          <Select
            value={category ?? ALL}
            onValueChange={(value) =>
              setCategory(value === ALL ? null : (value as ErrorCategory))
            }
          >
            <SelectTrigger
              aria-labelledby={categoryLabelId}
              className={cn(FIELD_CLASS, "w-[170px]")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={SELECT_CONTENT_CLASS}>
              <SelectItem value={ALL} className={SELECT_ITEM_CLASS}>
                {t("luchikey.usage.errors.anyCategory")}
              </SelectItem>
              {ERROR_CATEGORIES.map((value) => (
                <SelectItem
                  key={value}
                  value={value}
                  className={SELECT_ITEM_CLASS}
                >
                  {t(`luchikey.usage.errors.categories.${value}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <span id={statusLabelId} className={FIELD_LABEL_CLASS}>
            {t("luchikey.usage.errors.status")}
          </span>
          <Select
            value={statusCode === null ? ALL : String(statusCode)}
            onValueChange={(value) =>
              setStatusCode(value === ALL ? null : Number(value))
            }
          >
            <SelectTrigger
              aria-labelledby={statusLabelId}
              className={cn(FIELD_CLASS, "w-[150px]")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={SELECT_CONTENT_CLASS}>
              <SelectItem value={ALL} className={SELECT_ITEM_CLASS}>
                {t("luchikey.usage.errors.anyStatus")}
              </SelectItem>
              <SelectItem
                value={String(ERROR_STATUS_STREAM_FAILURE)}
                className={SELECT_ITEM_CLASS}
              >
                {t("luchikey.usageErrors.status200")}
              </SelectItem>
              {ERROR_STATUS_CODES.map((code) => (
                <SelectItem
                  key={code}
                  value={String(code)}
                  className={SELECT_ITEM_CLASS}
                >
                  {formatErrorStatusLabel(code, t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={modelId} className={FIELD_LABEL_CLASS}>
            {t("luchikey.usage.errors.model")}
          </label>
          <Input
            id={modelId}
            list={modelSuggestions.length > 0 ? modelListId : undefined}
            value={modelText}
            maxLength={MAX_MODEL_CHARS}
            placeholder={t("luchikey.usage.errors.modelPlaceholder")}
            onChange={(event) => setModelText(event.target.value)}
            className={cn(FIELD_CLASS, "w-[220px]")}
          />
          {modelSuggestions.length > 0 && (
            <datalist id={modelListId}>
              {modelSuggestions.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <span id={sortLabelId} className={FIELD_LABEL_CLASS}>
            {t("luchikey.usageErrors.sort.label")}
          </span>
          <Select
            value={`${sort.by}:${sort.order}`}
            onValueChange={(value) => {
              const [by, order] = value.split(":") as [
                ErrorSortField,
                "asc" | "desc",
              ];
              setSort({ by, order });
            }}
          >
            <SelectTrigger
              aria-labelledby={sortLabelId}
              className={cn(FIELD_CLASS, "w-[170px]")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={SELECT_CONTENT_CLASS}>
              {ERROR_SORT_OPTIONS.map((option) => (
                <SelectItem
                  key={option.value}
                  value={option.value}
                  className={SELECT_ITEM_CLASS}
                >
                  {t(option.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* 还没有数据，或者手上只有一页空的、重取又失败了：说失败、给重试，别说「没有错误请求」 */}
      {!errors.data || (errors.isError && items.length === 0) ? (
        errors.isError ? (
          <div className="flex flex-wrap items-center gap-3">
            <FormErrorAlert>
              {t("luchikey.usage.errors.loadFailed", {
                error: relayErrorMessage(t, errors.error),
              })}
            </FormErrorAlert>
            <PillButton
              variant="outline"
              icon={RotateCw}
              loading={errors.isFetching}
              onClick={() => void errors.refetch()}
            >
              {t("luchikey.home.retry")}
            </PillButton>
          </div>
        ) : (
          <div aria-hidden="true" className="flex flex-col gap-2">
            {[0, 1, 2].map((index) => (
              <div
                key={index}
                className="h-[58px] rounded-[16px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
              />
            ))}
          </div>
        )
      ) : items.length === 0 ? (
        <p className="m-0 py-8 text-center text-[13px] text-[var(--lk-ink-3)]">
          {t("luchikey.usage.errors.empty")}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
            {t("luchikey.usage.records.total", {
              total: formatCount(total, locale),
            })}
          </p>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {items.map((error) => {
              const reqType = errorRequestType(error.requestType, error.stream);
              const metaLine = [
                reqType ? t(`luchikey.usage.requestType.${reqType}`) : null,
                error.endpoint,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <li key={error.id}>
                  <button
                    type="button"
                    onClick={() => setOpenId(error.id)}
                    className="lk-row flex w-full min-w-0 items-start gap-3 px-3 py-2 text-start"
                  >
                    <StatusPill tone={statusTone(error.statusCode)} size="sm">
                      {formatErrorStatusLabel(error.statusCode, t)}
                    </StatusPill>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[13px] font-bold leading-5 text-[var(--lk-ink-1)]">
                        {[
                          error.model || "—",
                          t(
                            `luchikey.usage.errors.categories.${error.category}`,
                            {
                              defaultValue: error.category,
                            },
                          ),
                        ].join(" · ")}
                      </span>
                      {metaLine && (
                        <span
                          title={metaLine}
                          className="truncate text-[11.5px] leading-4 text-[var(--lk-ink-3)]"
                        >
                          {metaLine}
                        </span>
                      )}
                      <span className="line-clamp-2 text-[12px] leading-4 text-[var(--lk-ink-2)]">
                        {formatErrorMessageForStatus(
                          error.statusCode,
                          error.category === "transport_error"
                            ? transportMessage(t, error)
                            : sanitizeClientVisibleErrorText(
                                transportMessage(t, error),
                                error.category,
                              ),
                          t,
                        )}
                      </span>
                      <span className="truncate text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                        {[
                          formatDateTime(error.createdAt, locale),
                          error.keyName && error.keyDeleted
                            ? t("luchikey.usage.errors.keyDeleted", {
                                name: error.keyName,
                              })
                            : error.keyName,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {errors.hasNextPage && (
            <PillButton
              variant="link"
              className="self-center"
              loading={errors.isFetchingNextPage}
              onClick={() => void errors.fetchNextPage()}
            >
              {t("luchikey.usage.records.more")}
            </PillButton>
          )}
          {/* 已有数据时「加载更多」或重取失败：照样说出来，免得用户以为点了没反应 */}
          {errors.isError && (
            <div className="flex flex-wrap items-center gap-3">
              <FormErrorAlert>
                {t("luchikey.usage.errors.loadFailed", {
                  error: relayErrorMessage(t, errors.error),
                })}
              </FormErrorAlert>
              <PillButton
                variant="outline"
                size="sm"
                icon={RotateCw}
                loading={errors.isFetching || errors.isFetchingNextPage}
                onClick={() =>
                  void (errors.isFetchNextPageError
                    ? errors.fetchNextPage()
                    : errors.refetch())
                }
              >
                {t("luchikey.home.retry")}
              </PillButton>
            </div>
          )}
        </div>
      )}
      <ErrorDetailDialog id={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}
