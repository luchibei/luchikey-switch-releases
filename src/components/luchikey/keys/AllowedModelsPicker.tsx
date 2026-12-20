import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { RotateCw, Search, TriangleAlert, X } from "lucide-react";
import { FIELD_CLASS, FIELD_LABEL_CLASS } from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { keyEditApi } from "@/lib/api/relayKeyEdit";
import { cn } from "@/lib/utils";

const EMPTY_MODELS: string[] = [];

export interface GroupModelsFetchResult {
  models: string[];
  failedGroupIds: number[];
  allFailed: boolean;
  supported: boolean;
}

export function groupModelsQueryKey(groupIds: readonly number[]) {
  return ["luchikey-relay", "group-models", groupIds] as const;
}

export async function fetchGroupModels(
  groupIds: readonly number[],
): Promise<GroupModelsFetchResult> {
  if (typeof keyEditApi.groupModels !== "function") {
    return {
      models: [],
      failedGroupIds: [],
      allFailed: false,
      supported: false,
    };
  }
  const settled = await Promise.allSettled(
    groupIds.map((id) => keyEditApi.groupModels(id)),
  );
  const merged = new Set<string>();
  const failedGroupIds: number[] = [];
  settled.forEach((result, index) => {
    if (result.status === "fulfilled") {
      for (const model of result.value) {
        merged.add(model);
      }
    } else {
      failedGroupIds.push(groupIds[index]);
    }
  });
  return {
    models: [...merged].sort((a, b) => a.localeCompare(b)),
    failedGroupIds,
    allFailed:
      groupIds.length > 0 && failedGroupIds.length === groupIds.length,
    supported: true,
  };
}

interface AllowedModelsPickerProps {
  /** 当前 Key 绑定的分组 ID 列表，用于动态拉取可选模型 */
  groupIds: readonly number[];
  value: readonly string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  /** 所选模型中不在当前分组可用模型列表中的项（仅在全部分组拉取成功且返回非空列表时判定） */
  onOutOfGroupChange?: (outOfGroup: readonly string[], known: boolean) => void;
}

/**
 * 密钥模型白名单选择器：按所选分组动态加载模型，支持搜索、勾选与清除。
 * 不选任何模型表示不限制（允许该分组下的全部模型）。
 */
export function AllowedModelsPicker({
  groupIds,
  value,
  onChange,
  disabled = false,
  onOutOfGroupChange,
}: AllowedModelsPickerProps) {
  const { t } = useTranslation();
  const searchId = useId();
  const [search, setSearch] = useState("");

  const normalizedGroupIds = useMemo(
    () =>
      [
        ...new Set(groupIds.filter((id) => Number.isInteger(id) && id > 0)),
      ].sort((a, b) => a - b),
    [groupIds],
  );

  const modelsQuery = useQuery({
    queryKey: groupModelsQueryKey(normalizedGroupIds),
    queryFn: () => fetchGroupModels(normalizedGroupIds),
    enabled: normalizedGroupIds.length > 0,
    staleTime: 60_000,
    retry: false,
  });

  const fetchedModels = modelsQuery.data?.models ?? EMPTY_MODELS;
  const failedGroupIds = modelsQuery.data?.failedGroupIds ?? [];
  const allFailed =
    modelsQuery.isError || Boolean(modelsQuery.data?.allFailed);
  const partialFailed = !allFailed && failedGroupIds.length > 0;

  const modelsAuthoritative = Boolean(
    modelsQuery.isSuccess &&
      modelsQuery.data?.supported &&
      !modelsQuery.data.allFailed &&
      modelsQuery.data.failedGroupIds.length === 0 &&
      fetchedModels.length > 0,
  );

  const availableSet = useMemo(() => new Set(fetchedModels), [fetchedModels]);

  const outOfGroupModels = useMemo(() => {
    if (!modelsAuthoritative || value.length === 0) return EMPTY_MODELS;
    const invalid = value.filter((model) => !availableSet.has(model));
    return invalid.length > 0 ? invalid : EMPTY_MODELS;
  }, [modelsAuthoritative, value, availableSet]);

  const outOfGroupSet = useMemo(
    () => new Set(outOfGroupModels),
    [outOfGroupModels],
  );

  useEffect(() => {
    onOutOfGroupChange?.(outOfGroupModels, modelsAuthoritative);
  }, [onOutOfGroupChange, outOfGroupModels, modelsAuthoritative]);

  const selectedSet = useMemo(() => new Set(value), [value]);

  const allModels = useMemo(() => {
    const merged = new Set([...fetchedModels, ...value]);
    return [...merged].sort((a, b) => a.localeCompare(b));
  }, [fetchedModels, value]);

  const queryLower = search.trim().toLowerCase();
  const filteredModels = useMemo(
    () =>
      queryLower
        ? allModels.filter((model) => model.toLowerCase().includes(queryLower))
        : allModels,
    [allModels, queryLower],
  );

  const toggle = (model: string, checked: boolean) => {
    if (disabled) return;
    if (checked) {
      if (!selectedSet.has(model)) onChange([...value, model]);
    } else {
      onChange(value.filter((item) => item !== model));
    }
  };

  const pruneOutOfGroup = () => {
    if (disabled) return;
    onChange(value.filter((model) => availableSet.has(model)));
  };

  return (
    <div
      data-testid="lk-allowed-models-picker"
      className="flex flex-col gap-2 rounded-[14px] border border-[var(--lk-line)] bg-[var(--lk-page)] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={searchId} className={FIELD_LABEL_CLASS}>
          {t("luchikey.keyTools.allowedModels.label")}
        </label>
        <div className="flex items-center gap-2 text-[11.5px]">
          <span className="text-[var(--lk-ink-3)]">
            {value.length > 0
              ? t("luchikey.keyTools.allowedModels.selectedCount", {
                  count: value.length,
                })
              : t("luchikey.keyTools.allowedModels.unrestricted")}
          </span>
          {value.length > 0 && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange([])}
              className="font-semibold text-[var(--lk-link)] hover:underline disabled:opacity-50"
            >
              {t("luchikey.keyTools.allowedModels.clear")}
            </button>
          )}
        </div>
      </div>

      <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
        {t("luchikey.keyTools.allowedModels.hint")}
      </p>

      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((model) => {
            const incompatible = outOfGroupSet.has(model);
            return (
              <span
                key={model}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-mono text-[11.5px]",
                  incompatible
                    ? "bg-[var(--lk-status-warn-bg)] text-[var(--lk-status-warn-fg)]"
                    : "bg-[var(--lk-fill)] text-[var(--lk-ink-1)]",
                )}
              >
                {incompatible && (
                  <TriangleAlert
                    aria-hidden="true"
                    className="h-3 w-3 shrink-0"
                  />
                )}
                <span className="max-w-[180px] truncate" title={model}>
                  {model}
                </span>
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={t("luchikey.keyTools.allowedModels.remove", {
                    model,
                  })}
                  onClick={() => toggle(model, false)}
                  className="flex h-4 w-4 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill-hover)] hover:text-[var(--lk-ink-1)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            );
          })}
        </div>
      )}

      {outOfGroupModels.length > 0 && (
        <div
          role="status"
          data-testid="lk-allowed-models-incompatible"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[var(--lk-status-warn-bg)] px-2.5 py-2 text-[12px] font-medium leading-4 text-[var(--lk-status-warn-fg)]"
        >
          <span className="flex min-w-0 flex-1 items-start gap-1.5">
            <TriangleAlert
              aria-hidden="true"
              className="mt-px h-3.5 w-3.5 shrink-0"
            />
            <span>
              {t("luchikey.keyTools.allowedModels.outOfGroupHint", {
                count: outOfGroupModels.length,
                defaultValue:
                  "有 {{count}} 个已选模型不在当前所选分组中，保存可能会被网关拒绝。",
              })}
            </span>
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={pruneOutOfGroup}
            className="shrink-0 font-semibold underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
          >
            {t("luchikey.keyTools.allowedModels.pruneIncompatible", {
              defaultValue: "移除不支持的模型",
            })}
          </button>
        </div>
      )}

      {normalizedGroupIds.length === 0 ? (
        <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
          {t("luchikey.keyTools.allowedModels.pickGroupFirst")}
        </p>
      ) : (
        <>
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--lk-ink-3)]"
            />
            <Input
              id={searchId}
              disabled={disabled}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                } else if (event.key === "Escape" && search) {
                  event.preventDefault();
                  event.stopPropagation();
                  setSearch("");
                }
              }}
              placeholder={t(
                "luchikey.keyTools.allowedModels.searchPlaceholder",
              )}
              className={cn(FIELD_CLASS, "h-8 pl-8 pr-8 text-[12.5px]")}
            />
            {search && (
              <button
                type="button"
                disabled={disabled}
                aria-label={t("luchikey.keyTools.clearSearch")}
                onClick={() => setSearch("")}
                className="absolute end-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill-hover)] hover:text-[var(--lk-ink-1)]"
              >
                <X aria-hidden="true" className="h-3 w-3" />
              </button>
            )}
          </div>

          {!modelsQuery.isLoading && (allFailed || partialFailed) && (
            <div
              role="status"
              data-testid="lk-allowed-models-fetch-error"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[var(--lk-fill)] px-2.5 py-2 text-[12px] leading-4 text-[var(--lk-ink-2)]"
            >
              <span className="min-w-0 flex-1">
                {allFailed
                  ? t("luchikey.keyTools.allowedModels.unavailable")
                  : t("luchikey.keyTools.allowedModels.partialUnavailable", {
                      count: failedGroupIds.length,
                      defaultValue:
                        "有 {{count}} 个分组的模型列表未能加载，已展示其余分组的模型。",
                    })}
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  disabled={disabled || modelsQuery.isFetching}
                  onClick={() => void modelsQuery.refetch()}
                  className="inline-flex items-center gap-1 font-semibold text-[var(--lk-link)] hover:underline disabled:opacity-50"
                >
                  <RotateCw
                    aria-hidden="true"
                    className={cn(
                      "h-3 w-3",
                      modelsQuery.isFetching && "animate-spin",
                    )}
                  />
                  {t("luchikey.home.retry")}
                </button>
                {value.length > 0 && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onChange([])}
                    className="font-semibold text-[var(--lk-link)] hover:underline disabled:opacity-50"
                  >
                    {t("luchikey.keyTools.allowedModels.clear")}
                  </button>
                )}
              </span>
            </div>
          )}

          {modelsQuery.isLoading ? (
            <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.keyTools.allowedModels.loading")}
            </p>
          ) : allFailed && allModels.length === 0 ? null : filteredModels.length ===
            0 ? (
            <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.keyTools.allowedModels.empty")}
            </p>
          ) : (
            <div className="flex max-h-[144px] flex-col gap-1 overflow-y-auto pr-1">
              {filteredModels.map((model) => {
                const checked = selectedSet.has(model);
                const incompatible = outOfGroupSet.has(model);
                return (
                  <label
                    key={model}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-[12px] text-[var(--lk-ink-1)] hover:bg-[var(--lk-fill)]"
                  >
                    <Checkbox
                      disabled={disabled}
                      checked={checked}
                      onCheckedChange={(state) => toggle(model, state === true)}
                    />
                    <span className="min-w-0 flex-1 truncate font-mono">
                      {model}
                    </span>
                    {incompatible && (
                      <span className="shrink-0 rounded bg-[var(--lk-status-warn-bg)] px-1.5 py-0.5 text-badge font-semibold text-[var(--lk-status-warn-fg)]">
                        {t("luchikey.keyTools.allowedModels.outOfGroupTag", {
                          defaultValue: "不在当前分组",
                        })}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
