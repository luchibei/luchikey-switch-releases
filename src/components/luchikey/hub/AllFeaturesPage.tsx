import { useId, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { LayoutGrid, LogIn, Search, X } from "lucide-react";
import {
  isImeComposing,
  PillButton,
  SheetHeader,
} from "@/components/luchikey/kit";
import { Input } from "@/components/ui/input";
import type { AppId } from "@/lib/api";
import type { SettingsSection } from "@/lib/navigation";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { matchesSearch } from "./hubSearch";
import { HUB_GROUPS, type HubGroup } from "./hubTypes";
import { HubTile } from "./HubTile";
import { paletteShortcutLabel } from "./useCommandPalette";
import { useHubItems, type HubItem } from "./useHubItems";
import { useHubRunner, type HubNavigate } from "./useHubRunner";

/**
 * 一格最窄多宽：和钱包页「订单与其他」保持一致（240px），标准 1280px 白纸排 3 列，
 * 9 项「钱包与订单」恰好呈 3×3 均衡网格无孤卡，且英文卡片标题不裁切。
 */
const TILE_MIN_WIDTH = 240;
const GRID_STYLE: CSSProperties = {
  gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${TILE_MIN_WIDTH}px), 1fr))`,
};

interface GroupSection {
  group: HubGroup;
  items: HubItem[];
}

function groupItems(items: readonly HubItem[]): GroupSection[] {
  return HUB_GROUPS.map((group) => ({
    group,
    items: items.filter((item) => item.feature.group === group),
  })).filter((section) => section.items.length > 0);
}

/**
 * 全部功能：网页控制台能做的每一件事在应用里的入口，按六组排成格子，上面一个搜索框
 * 边打边筛（名字、说明、英文、拼音首字母都能搜）。没登录时只列不用账号的，最前面是登录。
 */
export function AllFeaturesPage({
  onNavigate,
  onSelectApp,
  onSelectSettingsSection,
}: {
  onNavigate: HubNavigate;
  onSelectApp?: (app: AppId) => void;
  onSelectSettingsSection?: (section: SettingsSection) => void;
}) {
  const { t } = useTranslation();
  const { signedIn, openLogin } = useRelayAccount();
  const items = useHubItems();
  const runner = useHubRunner(onNavigate, onSelectApp, onSelectSettingsSection);
  const [search, setSearch] = useState("");
  const shown = items.filter((item) => matchesSearch(item.searchText, search));
  const sections = groupItems(shown);

  return (
    <>
      <SheetHeader
        icon={LayoutGrid}
        title={t("luchikey.hub.title")}
        subtitle={t("luchikey.hub.subtitle")}
        className="px-[30px] pt-6"
      />
      <div className="lk-page-scroll min-h-0 flex-1 overflow-y-auto scroll-stable">
        <div className="mx-auto flex w-full max-w-[1160px] flex-col gap-[22px] pb-6 pe-[22px] ps-[30px] pt-[22px]">
          <HubSearchBox value={search} onChange={setSearch} />
          {!signedIn && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] bg-[var(--lk-fill)] px-4 py-3">
              <p className="m-0 min-w-0 flex-1 text-[13px] leading-5 text-[var(--lk-ink-2)]">
                {t("luchikey.hub.signedOutNote")}
              </p>
              <PillButton size="sm" icon={LogIn} onClick={openLogin}>
                {t("luchikey.nav.signIn")}
              </PillButton>
            </div>
          )}
          {sections.length === 0 ? (
            <p
              role="status"
              className="m-0 py-10 text-center text-[13px] text-[var(--lk-ink-3)]"
            >
              {t("luchikey.hub.emptyFor", { query: search.trim() })}
            </p>
          ) : (
            sections.map((section) => (
              <HubSection
                key={section.group}
                section={section}
                onOpen={runner.run}
              />
            ))
          )}
        </div>
      </div>
      {runner.dialogs}
    </>
  );
}

function HubSection({
  section,
  onOpen,
}: {
  section: GroupSection;
  onOpen: (feature: HubItem["feature"]) => void;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <section aria-labelledby={headingId}>
      <h2
        id={headingId}
        className="m-0 text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]"
      >
        {t(`luchikey.hub.groups.${section.group}`)}
      </h2>
      <ul className="m-0 mt-3 grid list-none gap-2.5 p-0" style={GRID_STYLE}>
        {section.items.map((item) => (
          <li key={item.feature.id} className="min-w-0">
            <HubTile item={item} onOpen={() => onOpen(item.feature)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function HubSearchBox({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const inputId = useId();
  const hintId = useId();
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <div className="relative min-w-[220px] max-w-[420px] flex-1">
        <label htmlFor={inputId} className="sr-only">
          {t("luchikey.hub.searchLabel")}
        </label>
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute start-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--lk-ink-3)]"
        />
        <Input
          id={inputId}
          type="search"
          value={value}
          aria-describedby={hintId}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            // Esc 先清空搜索（清空后再按交给外面）
            if (isImeComposing(event)) return;
            if (event.key === "Escape" && value !== "") {
              event.stopPropagation();
              onChange("");
            }
          }}
          placeholder={t("luchikey.hub.searchPlaceholder")}
          className="h-10 rounded-full border-[color:var(--lk-control-border)] bg-[var(--lk-fill)] pe-8 ps-8 text-[13px] text-[var(--lk-ink-1)] hover:border-[color:var(--lk-ink-3)] focus:bg-[var(--lk-page)] [&::-webkit-search-cancel-button]:hidden"
        />
        {value && (
          <button
            type="button"
            aria-label={t("luchikey.hub.clearSearch")}
            onClick={() => onChange("")}
            className="absolute end-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-[var(--lk-ink-3)] hover:text-[var(--lk-ink-1)]"
          >
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      <span id={hintId} className="text-[12px] text-[var(--lk-ink-3)]">
        {t("luchikey.hub.searchHint", { shortcut: paletteShortcutLabel() })}
      </span>
    </div>
  );
}
