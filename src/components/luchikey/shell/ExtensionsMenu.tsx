import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  BookOpen,
  Check,
  ChevronRight,
  History,
  Puzzle,
  Server,
} from "lucide-react";
import { SkillsIcon } from "@/components/BrandIcons";
import {
  RoundBadge,
  type BadgeTone,
  type KitIcon,
} from "@/components/luchikey/kit";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverTip } from "@/components/ui/hover-tip";
import type { View } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { useShellRail } from "./rail";

type ExtensionPage = "skills" | "mcp" | "prompts" | "sessions" | "plugins";

interface ExtensionItem {
  page: ExtensionPage;
  icon: KitIcon;
  tone: BadgeTone;
}

/** 扩展里的上游页面（和原来侧栏「扩展」组的顺序一样） */
const EXTENSIONS: readonly ExtensionItem[] = [
  { page: "skills", icon: SkillsIcon, tone: "amber" },
  { page: "mcp", icon: Server, tone: "cyan" },
  { page: "prompts", icon: BookOpen, tone: "purple" },
  { page: "sessions", icon: History, tone: "blue" },
  { page: "plugins", icon: Puzzle, tone: "slate" },
];

function extensionLabel(t: TFunction, page: ExtensionPage): string {
  switch (page) {
    case "skills":
      return t("nav.skills");
    case "mcp":
      return t("luchikey.hub.f.mcp.label");
    case "prompts":
      return t("nav.prompts");
    case "sessions":
      return t("nav.sessions");
    case "plugins":
      return t("nav.plugins");
  }
}

function isExtensionCurrent(view: View, page: ExtensionPage): boolean {
  return view === page || (page === "skills" && view === "skillsDiscovery");
}

interface ExtensionsMenuProps {
  view: View;
  onSelectPage: (page: ExtensionPage) => void;
}

/**
 * 钱包栏最下面的「扩展」胶囊：点开是上游的技能、MCP、提示词、会话、插件。
 * 正在看其中一页时胶囊是藏青色，菜单里那一项打勾。图标轨里只剩圆形图标，名字在悬停提示里。
 */
export function ExtensionsMenu({ view, onSelectPage }: ExtensionsMenuProps) {
  const { t } = useTranslation();
  const summaryId = useId();
  const items = EXTENSIONS.map((item) => ({
    ...item,
    label: extensionLabel(t, item.page),
    current: isExtensionCurrent(view, item.page),
  }));
  const inExtension = items.some((item) => item.current);
  const rail = useShellRail();
  const summary = items.map((item) => item.label).join(" · ");
  const compactSummary = items
    .slice(0, 3)
    .map((item) => item.label)
    .join(" · ");

  if (rail) {
    return (
      <DropdownMenu>
        <HoverTip
          content={t("luchikey.nav.extensionsGroup")}
          side="right"
          disableHoverableContent
        >
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={t("luchikey.nav.extensionsGroup")}
              aria-describedby={summaryId}
              aria-current={inExtension ? "page" : undefined}
              className={cn(
                "mt-[var(--lk-pane-gap-ext)] flex h-[var(--lk-pane-nav-h,40px)] w-full shrink-0 items-center justify-center rounded-full",
                "motion-safe:transition-[background-color,box-shadow] motion-safe:duration-150",
                inExtension
                  ? "lk-shadow-navy bg-[var(--lk-navy)]"
                  : "hover:bg-[var(--lk-window-hover)]",
              )}
            >
              <RoundBadge tone="slate" size={28} icon={Puzzle} />
              <span id={summaryId} className="sr-only">
                {summary}
              </span>
            </button>
          </DropdownMenuTrigger>
        </HoverTip>
        <ExtensionsMenuContent items={items} onSelectPage={onSelectPage} />
      </DropdownMenu>
    );
  }

  return (
    <DropdownMenu>
      {/* 名字就是「扩展」，下面那行清单作为描述读出（两行字连在一起读会粘成一串） */}
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-lk-pane-ext=""
          aria-label={t("luchikey.nav.extensionsGroup")}
          aria-describedby={summaryId}
          aria-current={inExtension ? "page" : undefined}
          className={cn(
            "mt-[var(--lk-pane-gap-ext)] flex h-[var(--lk-pane-ext-h,52px)] w-full shrink-0 items-center gap-2.5 rounded-full pe-3 ps-2 text-start",
            "motion-safe:transition-[background-color,color,box-shadow] motion-safe:duration-150",
            inExtension
              ? "lk-shadow-navy bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
              : "lk-shadow-hairline bg-[var(--lk-window-hover)] text-[var(--lk-ink-icon)] hover:bg-[var(--lk-raised)]",
          )}
        >
          <RoundBadge tone="slate" size={32} icon={Puzzle} />
          <span className="flex min-w-0 flex-1 flex-col gap-px">
            <span className="text-[14px] font-semibold leading-[18px]">
              {t("luchikey.nav.extensionsGroup")}
            </span>
            <span id={summaryId} className="sr-only">
              {summary}
            </span>
            <span
              aria-hidden="true"
              className={cn(
                "truncate text-[11px] leading-[15px]",
                inExtension ? "opacity-80" : "text-[var(--lk-ink-3)]",
              )}
            >
              {compactSummary}
            </span>
          </span>
          <ChevronRight
            aria-hidden="true"
            className={cn(
              "lk-icon h-4 w-4 shrink-0",
              inExtension ? "opacity-80" : "text-[var(--lk-ink-3)]",
            )}
          />
        </button>
      </DropdownMenuTrigger>
      <ExtensionsMenuContent items={items} onSelectPage={onSelectPage} />
    </DropdownMenu>
  );
}

interface ExtensionsMenuContentProps {
  items: readonly (ExtensionItem & { label: string; current: boolean })[];
  onSelectPage: (page: ExtensionPage) => void;
}

/** 点开的菜单：五个上游页面，当前的那一项打勾 */
function ExtensionsMenuContent({
  items,
  onSelectPage,
}: ExtensionsMenuContentProps) {
  return (
    <DropdownMenuContent
      side="right"
      align="end"
      sideOffset={10}
      className="min-w-[220px] rounded-[18px] p-1.5"
    >
      {items.map((item) => (
        <DropdownMenuItem
          key={item.page}
          aria-current={item.current ? "page" : undefined}
          className="gap-3 rounded-xl py-1.5 pe-3 ps-1.5 text-[13.5px] font-semibold"
          onSelect={() => onSelectPage(item.page)}
        >
          <RoundBadge tone={item.tone} size={28} icon={item.icon} />
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          {item.current && (
            <Check
              aria-hidden="true"
              className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-link)]"
            />
          )}
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  );
}
