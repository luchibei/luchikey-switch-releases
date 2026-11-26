import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { USAGE_BILLING_MODES, USAGE_REQUEST_TYPES } from "@/lib/api/relayUsage";
import {
  DEFAULT_USAGE_FILTERS,
  activeFilterCount,
  type UsageFilters,
} from "@/lib/luchikey/usageFilters";
import {
  MAX_SPAN_DAYS,
  USAGE_RANGES,
  localDay,
  spanFor,
  spanProblem,
  type UsageRange,
} from "@/lib/luchikey/usageRange";
import { cn } from "@/lib/utils";

/** Radix 的下拉框不认空值：「全部」用这个 */
const ALL = "all";
const SELECT_CONTENT_CLASS = "rounded-2xl p-1 shadow-v7-lg";
const SELECT_ITEM_CLASS = "rounded-xl py-2";

interface UsageFilterBarProps {
  filters: UsageFilters;
  onChange: (filters: UsageFilters) => void;
  now: Date;
  keys: readonly RelayApiKey[];
  groups: readonly RelayGroup[];
  /** 这段时间里出现过的模型 */
  models: readonly string[];
  /** 开启订阅时显示计费来源（余额 / 订阅）筛选 */
  showBillingType?: boolean;
}

/** 时间段（快捷范围 / 自定义日期）、Key、模型；「更多筛选」里是分组、请求方式、计费方式 */
export function UsageFilterBar({
  filters,
  onChange,
  now,
  keys,
  groups,
  models,
  showBillingType = false,
}: UsageFilterBarProps) {
  const { t } = useTranslation();
  const [moreOpen, setMoreOpen] = useState(false);
  const panelId = useId();
  const extraFilters = showBillingType
    ? filters
    : { ...filters, billingType: null };
  const extra = activeFilterCount({
    ...extraFilters,
    apiKeyId: null,
    model: null,
  });
  const anyFilter = activeFilterCount(extraFilters) > 0;
  const set = (patch: Partial<UsageFilters>) =>
    onChange({ ...filters, ...patch });

  const chooseRange = (range: UsageRange) => {
    if (range !== "custom") {
      set({ range });
      return;
    }
    // 自定义从当前时间段开始改
    const current =
      filters.range === "custom" && filters.custom
        ? filters.custom
        : spanFor(filters.range === "custom" ? "7d" : filters.range, now);
    set({ range, custom: current });
  };

  const modelOptions =
    filters.model && !models.includes(filters.model)
      ? [filters.model, ...models]
      : models;

  return (
    <section className="flex flex-col gap-3">
      <div
        role="group"
        aria-label={t("luchikey.usage.range.label")}
        className="flex flex-wrap gap-1.5"
      >
        {USAGE_RANGES.map((range) => (
          <button
            key={range}
            type="button"
            aria-pressed={filters.range === range}
            onClick={() => chooseRange(range)}
            className={cn(
              "h-8 rounded-full px-3.5 text-[12.5px] font-bold motion-safe:transition-colors",
              filters.range === range
                ? "bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
                : "bg-[var(--lk-fill)] text-[var(--lk-ink-2)] hover:bg-[var(--lk-fill-hover)]",
            )}
          >
            {t(`luchikey.usage.range.${range}`)}
          </button>
        ))}
      </div>
      {filters.range === "custom" && filters.custom && (
        <CustomRange filters={filters} now={now} onChange={onChange} />
      )}
      <div className="flex flex-wrap items-end gap-3">
        <FilterField label={t("luchikey.usage.filter.key")}>
          <Select
            value={filters.apiKeyId === null ? ALL : String(filters.apiKeyId)}
            onValueChange={(value) =>
              set({ apiKeyId: value === ALL ? null : Number(value) })
            }
          >
            <SelectTrigger
              aria-label={t("luchikey.usage.filter.key")}
              className={cn(FIELD_CLASS, "w-[200px]")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={SELECT_CONTENT_CLASS}>
              <SelectItem value={ALL} className={SELECT_ITEM_CLASS}>
                {t("luchikey.usage.filter.allKeys")}
              </SelectItem>
              {keys.map((key) => (
                <SelectItem
                  key={key.id}
                  value={String(key.id)}
                  className={SELECT_ITEM_CLASS}
                >
                  {key.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FilterField>
        <FilterField label={t("luchikey.usage.filter.model")}>
          <Select
            value={filters.model ?? ALL}
            onValueChange={(value) =>
              set({ model: value === ALL ? null : value })
            }
          >
            <SelectTrigger
              aria-label={t("luchikey.usage.filter.model")}
              className={cn(FIELD_CLASS, "w-[220px]")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={SELECT_CONTENT_CLASS}>
              <SelectItem value={ALL} className={SELECT_ITEM_CLASS}>
                {t("luchikey.usage.filter.allModels")}
              </SelectItem>
              {modelOptions.map((model) => (
                <SelectItem
                  key={model}
                  value={model}
                  className={SELECT_ITEM_CLASS}
                >
                  {model}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FilterField>
        <PillButton
          variant="muted"
          trailingIcon={moreOpen ? ChevronUp : ChevronDown}
          aria-expanded={moreOpen}
          aria-controls={panelId}
          onClick={() => setMoreOpen((open) => !open)}
        >
          {extra > 0
            ? t("luchikey.usage.filter.moreCount", { count: extra })
            : t("luchikey.usage.filter.more")}
        </PillButton>
        {anyFilter && (
          <PillButton
            variant="link"
            icon={X}
            onClick={() =>
              onChange({
                ...DEFAULT_USAGE_FILTERS,
                range: filters.range,
                custom: filters.custom,
              })
            }
          >
            {t("luchikey.usage.filter.reset")}
          </PillButton>
        )}
      </div>
      {moreOpen && (
        <div
          id={panelId}
          className="lk-panel flex flex-wrap items-end gap-3 px-4 py-3"
        >
          <FilterField label={t("luchikey.usage.filter.group")}>
            <Select
              value={filters.groupId === null ? ALL : String(filters.groupId)}
              onValueChange={(value) =>
                set({ groupId: value === ALL ? null : Number(value) })
              }
            >
              <SelectTrigger
                aria-label={t("luchikey.usage.filter.group")}
                className={cn(FIELD_CLASS, "w-[200px]")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                <SelectItem value={ALL} className={SELECT_ITEM_CLASS}>
                  {t("luchikey.usage.filter.allGroups")}
                </SelectItem>
                {groups.map((group) => (
                  <SelectItem
                    key={group.id}
                    value={String(group.id)}
                    className={SELECT_ITEM_CLASS}
                  >
                    {group.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FilterField>
          <FilterField label={t("luchikey.usage.filter.requestType")}>
            <Select
              value={filters.requestType ?? ALL}
              onValueChange={(value) =>
                set({
                  requestType:
                    value === ALL
                      ? null
                      : (value as UsageFilters["requestType"]),
                })
              }
            >
              <SelectTrigger
                aria-label={t("luchikey.usage.filter.requestType")}
                className={cn(FIELD_CLASS, "w-[160px]")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                <SelectItem value={ALL} className={SELECT_ITEM_CLASS}>
                  {t("luchikey.usage.filter.anyRequestType")}
                </SelectItem>
                {USAGE_REQUEST_TYPES.map((type) => (
                  <SelectItem
                    key={type}
                    value={type}
                    className={SELECT_ITEM_CLASS}
                  >
                    {t(`luchikey.usage.requestType.${type}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FilterField>
          <FilterField label={t("luchikey.usage.filter.billingMode")}>
            <Select
              value={filters.billingMode ?? ALL}
              onValueChange={(value) =>
                set({
                  billingMode:
                    value === ALL
                      ? null
                      : (value as UsageFilters["billingMode"]),
                })
              }
            >
              <SelectTrigger
                aria-label={t("luchikey.usage.filter.billingMode")}
                className={cn(FIELD_CLASS, "w-[160px]")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                <SelectItem value={ALL} className={SELECT_ITEM_CLASS}>
                  {t("luchikey.usage.filter.anyBillingMode")}
                </SelectItem>
                {USAGE_BILLING_MODES.map((mode) => (
                  <SelectItem
                    key={mode}
                    value={mode}
                    className={SELECT_ITEM_CLASS}
                  >
                    {t(`luchikey.usage.billingMode.${mode}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FilterField>
          {showBillingType && (
            <FilterField label={t("luchikey.subscriptions.billingTypeLabel")}>
              <Select
                value={
                  filters.billingType === 0 || filters.billingType === 1
                    ? String(filters.billingType)
                    : ALL
                }
                onValueChange={(value) =>
                  set({
                    billingType: value === "0" ? 0 : value === "1" ? 1 : null,
                  })
                }
              >
                <SelectTrigger
                  aria-label={t("luchikey.subscriptions.billingTypeLabel")}
                  className={cn(FIELD_CLASS, "w-[160px]")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className={SELECT_CONTENT_CLASS}>
                  <SelectItem value={ALL} className={SELECT_ITEM_CLASS}>
                    {t("luchikey.subscriptions.billingTypeAll")}
                  </SelectItem>
                  <SelectItem value="0" className={SELECT_ITEM_CLASS}>
                    {t("luchikey.subscriptions.billingTypeBalance")}
                  </SelectItem>
                  <SelectItem value="1" className={SELECT_ITEM_CLASS}>
                    {t("luchikey.subscriptions.billingTypeSubscription")}
                  </SelectItem>
                </SelectContent>
              </Select>
            </FilterField>
          )}
          <NativeCompactionToggle
            checked={filters.nativeCompaction}
            onChange={(nativeCompaction) => set({ nativeCompaction })}
          />
        </div>
      )}
    </section>
  );
}

function FilterField({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span aria-hidden="true" className={FIELD_LABEL_CLASS}>
        {label}
      </span>
      {children}
    </div>
  );
}

function NativeCompactionToggle({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="flex h-10 items-center gap-2">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(state) => onChange(state === true)}
      />
      <Label
        htmlFor={id}
        className="text-[12.5px] font-medium text-[var(--lk-ink-2)]"
      >
        {t("luchikey.usage.filter.nativeCompaction")}
      </Label>
    </div>
  );
}

/** 自定义时段：两个日期，不对时说一声（不发请求） */
function CustomRange({
  filters,
  now,
  onChange,
}: {
  filters: UsageFilters;
  now: Date;
  onChange: (filters: UsageFilters) => void;
}) {
  const { t } = useTranslation();
  const startId = useId();
  const endId = useId();
  const custom = filters.custom ?? { startDate: "", endDate: "" };
  const problem = spanProblem(custom, now);
  const today = localDay(now);
  const setDate = (field: "startDate" | "endDate", value: string) =>
    onChange({ ...filters, custom: { ...custom, [field]: value } });

  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={startId} className={FIELD_LABEL_CLASS}>
          {t("luchikey.usage.customStart")}
        </Label>
        <input
          id={startId}
          type="date"
          max={today}
          value={custom.startDate}
          onChange={(event) => setDate("startDate", event.target.value)}
          className={cn(FIELD_CLASS, "w-[170px] px-3")}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={endId} className={FIELD_LABEL_CLASS}>
          {t("luchikey.usage.customEnd")}
        </Label>
        <input
          id={endId}
          type="date"
          max={today}
          value={custom.endDate}
          onChange={(event) => setDate("endDate", event.target.value)}
          className={cn(FIELD_CLASS, "w-[170px] px-3")}
        />
      </div>
      {problem && (
        <p
          role="alert"
          className="m-0 pb-2.5 text-[12.5px] font-medium text-[var(--lk-status-warn-fg)]"
        >
          {t(`luchikey.usage.spanProblem.${problem}`, { days: MAX_SPAN_DAYS })}
        </p>
      )}
    </div>
  );
}
