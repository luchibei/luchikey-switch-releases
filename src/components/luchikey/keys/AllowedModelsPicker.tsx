import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Search, X } from "lucide-react";
import { FIELD_CLASS, FIELD_LABEL_CLASS } from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { keyEditApi } from "@/lib/api/relayKeyEdit";
import { cn } from "@/lib/utils";

interface AllowedModelsPickerProps {
  /** 当前 Key 绑定的分组 ID 列表，用于动态拉取可选模型 */
  groupIds: readonly number[];
  value: readonly string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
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
    queryKey: ["luchikey-relay", "group-models", normalizedGroupIds],
    queryFn: async () => {
      if (typeof keyEditApi.groupModels !== "function") return [];
      const results = await Promise.all(
        normalizedGroupIds.map((id) => keyEditApi.groupModels(id)),
      );
      return [...new Set(results.flat())].sort((a, b) => a.localeCompare(b));
    },
    enabled: normalizedGroupIds.length > 0,
    staleTime: 60_000,
    retry: false,
  });

  const selectedSet = useMemo(() => new Set(value), [value]);

  const allModels = useMemo(() => {
    const merged = new Set([...(modelsQuery.data ?? []), ...value]);
    return [...merged].sort((a, b) => a.localeCompare(b));
  }, [modelsQuery.data, value]);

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
          {value.map((model) => (
            <span
              key={model}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--lk-fill)] px-2.5 py-0.5 font-mono text-[11.5px] text-[var(--lk-ink-1)]"
            >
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
          ))}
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
              placeholder={t(
                "luchikey.keyTools.allowedModels.searchPlaceholder",
              )}
              className={cn(FIELD_CLASS, "h-8 pl-8 pr-3 text-[12.5px]")}
            />
          </div>
          {modelsQuery.isLoading ? (
            <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.keyTools.allowedModels.loading")}
            </p>
          ) : modelsQuery.isError && allModels.length === 0 ? (
            <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.keyTools.allowedModels.unavailable")}
            </p>
          ) : filteredModels.length === 0 ? (
            <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.keyTools.allowedModels.empty")}
            </p>
          ) : (
            <div className="flex max-h-[144px] flex-col gap-1 overflow-y-auto pr-1">
              {filteredModels.map((model) => {
                const checked = selectedSet.has(model);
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
                    <span className="min-w-0 truncate font-mono">{model}</span>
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
