import { useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Search, X } from "lucide-react";
import { FIELD_CLASS, isImeComposing } from "@/components/luchikey/kit";
import { cn } from "@/lib/utils";

/** V3 组件搜索（照 KeysToolbar 的搜索框）：Esc 先清空，已经为空时才交给外层 */
export function V3SearchBox({
  query,
  onQueryChange,
}: {
  query: string;
  onQueryChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div role="search" className="relative w-full max-w-[320px]">
      <label htmlFor={id} className="sr-only">
        {t("luchikey.status.v3.searchLabel")}
      </label>
      <Search
        aria-hidden="true"
        className="lk-icon pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--lk-ink-3)]"
      />
      <input
        ref={inputRef}
        id={id}
        type="search"
        value={query}
        placeholder={t("luchikey.status.v3.searchPlaceholder")}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return;
          if (event.key === "Escape" && query) {
            event.stopPropagation();
            onQueryChange("");
          }
        }}
        className={cn(
          FIELD_CLASS,
          "w-full border ps-9 pe-9 outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)] [&::-webkit-search-cancel-button]:hidden",
        )}
      />
      {query && (
        <button
          type="button"
          aria-label={t("luchikey.status.v3.clearSearch")}
          onClick={() => {
            onQueryChange("");
            inputRef.current?.focus();
          }}
          className="absolute end-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill-hover)] hover:text-[var(--lk-ink-1)]"
        >
          <X aria-hidden="true" className="lk-icon h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
