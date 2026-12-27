import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { FIELD_CLASS } from "@/components/luchikey/kit";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface SearchableOption {
  value: string;
  label: string;
  /** 可选右侧副标签（如平台名） */
  badge?: string;
  /** 额外搜索关键词（如原始组名/英文译名） */
  keywords?: string[];
}

interface SearchableSelectProps {
  value: string | null;
  onChange: (value: string | null) => void;
  options: readonly SearchableOption[];
  allLabel: string;
  searchPlaceholder: string;
  emptyLabel: string;
  ariaLabel: string;
  className?: string;
  /** 远程搜索模式（禁用本地过滤，输入停 300ms 回调） */
  remote?: boolean;
  onSearch?: (query: string) => void;
  loading?: boolean;
  errorText?: string | null;
  onRetry?: () => void;
  retryLabel?: string;
  /** 当当前选中项不在最新 options 中（例如远程搜索后清空搜索词）时用于展示的回退文案 */
  selectedLabel?: string | null;
  /** 允许直接输入列表中未出现的自定义值（如手动输入模型名） */
  creatable?: boolean;
  createLabel?: (value: string) => string;
}

const REMOTE_DEBOUNCE_MS = 300;
const MAX_SEARCH_CHARS = 200;

/**
 * 可搜索下拉：触发器为 combobox，弹出 Popover + cmdk Command。
 * 本地模式按 label 包含匹配（不分大小写），远程模式交由 onSearch(q) 控制。
 */
export function SearchableSelect({
  value,
  onChange,
  options,
  allLabel,
  searchPlaceholder,
  emptyLabel,
  ariaLabel,
  className,
  remote = false,
  onSearch,
  loading = false,
  errorText = null,
  onRetry,
  retryLabel,
  selectedLabel = null,
  creatable = false,
  createLabel,
}: SearchableSelectProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [listboxId, setListboxId] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const handleListRef = useCallback((node: HTMLDivElement | null) => {
    setListboxId(node?.id ?? null);
  }, []);

  useEffect(() => {
    if (!open || !remote || !onSearch) return;
    const timer = window.setTimeout(() => {
      onSearch(search);
    }, REMOTE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [open, remote, onSearch, search]);

  const selectedOption =
    value !== null ? options.find((opt) => opt.value === value) : undefined;
  const displayLabel =
    value === null
      ? allLabel
      : (selectedOption?.label ?? selectedLabel ?? value);

  const resetSearch = () => {
    if (remote && search !== "") {
      onSearch?.("");
    }
    setSearch("");
  };

  const handleSelect = (nextValue: string | null) => {
    onChange(nextValue);
    setOpen(false);
    resetSearch();
    triggerRef.current?.focus();
  };

  const trimmedSearch = search.trim();
  const canCreate =
    creatable &&
    !remote &&
    trimmedSearch.length > 0 &&
    !options.some(
      (opt) =>
        opt.value.toLowerCase() === trimmedSearch.toLowerCase() ||
        opt.label.toLowerCase() === trimmedSearch.toLowerCase(),
    );

  const localFilter = (
    _itemValue: string,
    query: string,
    keywords?: string[],
  ): number => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return 1;
    if (!keywords || keywords.length === 0) return 0;
    return keywords.some((kw) => kw.toLowerCase().includes(trimmed)) ? 1 : 0;
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          resetSearch();
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open && listboxId ? listboxId : undefined}
          aria-label={ariaLabel}
          title={displayLabel}
          className={cn(
            FIELD_CLASS,
            "flex items-center justify-between gap-2 px-3 text-start font-normal",
            className,
          )}
        >
          <span className="min-w-0 truncate">{displayLabel}</span>
          <ChevronDown
            aria-hidden="true"
            className="h-4 w-4 shrink-0 opacity-60"
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={4}
        collisionPadding={8}
        className="w-[var(--radix-popover-trigger-width)] min-w-[240px] rounded-2xl p-0 shadow-v7-lg"
      >
        <Command
          shouldFilter={!remote}
          filter={remote ? undefined : localFilter}
        >
          <CommandInput
            autoFocus
            maxLength={MAX_SEARCH_CHARS}
            value={search}
            onValueChange={setSearch}
            placeholder={searchPlaceholder}
          />
          <CommandList ref={handleListRef} className="max-h-[280px] p-1">
            {loading && (
              <div className="px-2.5 py-2 text-[12px] text-[var(--lk-ink-3)]">
                …
              </div>
            )}
            {errorText && (
              <div className="flex items-center justify-between gap-2 px-2.5 py-2 text-[12px] text-[var(--lk-status-exhausted-fg)]">
                <span>{errorText}</span>
                {onRetry && (
                  <button
                    type="button"
                    onClick={onRetry}
                    className="font-semibold underline"
                  >
                    {retryLabel}
                  </button>
                )}
              </div>
            )}
            <CommandItem
              value="__all__"
              keywords={[allLabel]}
              onSelect={() => handleSelect(null)}
              className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-[13px]"
            >
              <span className="truncate">{allLabel}</span>
              {value === null && (
                <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              )}
            </CommandItem>
            {options.map((opt) => (
              <CommandItem
                key={opt.value}
                value={`opt:${opt.value}`}
                keywords={[
                  opt.label || opt.value,
                  ...(opt.badge ? [opt.badge] : []),
                  ...(opt.keywords ?? []),
                ]}
                onSelect={() => handleSelect(opt.value)}
                className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-[13px]"
              >
                <span className="min-w-0 truncate">{opt.label}</span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {opt.badge && (
                    <span className="text-[11px] text-[var(--lk-ink-3)]">
                      {opt.badge}
                    </span>
                  )}
                  {value === opt.value && (
                    <Check
                      aria-hidden="true"
                      className="h-3.5 w-3.5 shrink-0"
                    />
                  )}
                </span>
              </CommandItem>
            ))}
            {canCreate && (
              <CommandItem
                value={`__create__:${trimmedSearch}`}
                keywords={[trimmedSearch]}
                onSelect={() => handleSelect(trimmedSearch)}
                className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-[13px] font-semibold text-[var(--lk-link)]"
              >
                <span className="min-w-0 truncate">
                  {createLabel ? createLabel(trimmedSearch) : trimmedSearch}
                </span>
              </CommandItem>
            )}
            {remote ? (
              !loading &&
              !errorText &&
              options.length === 0 && (
                <div className="py-5 text-center text-[12.5px] text-[var(--lk-ink-3)]">
                  {emptyLabel}
                </div>
              )
            ) : (
              <CommandEmpty className="py-5 text-center text-[12.5px] text-[var(--lk-ink-3)]">
                {emptyLabel}
              </CommandEmpty>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
