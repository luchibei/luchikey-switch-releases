import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Sparkles,
} from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { RoundBadge } from "@/components/luchikey/kit";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  useQuickModelOptions,
  useQuickModelSwitch,
  type QuickModelAppId,
} from "../home/toolQuickActions";
import { useToolRelayState } from "../home/useToolTile";
import {
  matchesSearch,
  readRecentFeatures,
  rememberRecentFeature,
} from "./hubSearch";
import { HUB_GROUPS, type HubFeature } from "./hubTypes";
import { useHubItems, type HubItem } from "./useHubItems";
import { useHubRunner, type HubNavigate } from "./useHubRunner";
import { paletteShortcutLabel, shortcutLabel } from "./useCommandPalette";

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNavigate: HubNavigate;
}

/**
 * 快捷搜索（Ctrl K / ⌘K、标题条的搜索钮）：和全部功能页同一份入口，加上快捷操作（充值、
 * 兑换码、签到、新建 Key、订单、联系客服、切换主题）。最近用过的排在最前；回车打开，Esc 关。
 * 第一次打开前什么都不挂（不取数据）；打开过以后一直挂着，好让它打开的对话框留下来。
 */
export function CommandPalette({
  open,
  onOpenChange,
  onNavigate,
}: CommandPaletteProps) {
  const [activated, setActivated] = useState(open);
  useEffect(() => {
    if (open) setActivated(true);
  }, [open]);
  if (!activated && !open) return null;
  return (
    <PaletteRoot
      open={open}
      onOpenChange={onOpenChange}
      onNavigate={onNavigate}
    />
  );
}

function PaletteRoot({ open, onOpenChange, onNavigate }: CommandPaletteProps) {
  const { t } = useTranslation();
  const runner = useHubRunner(onNavigate);
  const quickModelSwitch = useQuickModelSwitch();
  const [modelPickerApp, setModelPickerApp] = useState<QuickModelAppId | null>(
    null,
  );
  // 选了一个会开对话框的动作：关掉搜索时焦点别跳回原处（新的对话框自己管焦点）
  const skipFocusRestore = useRef(false);

  useEffect(() => {
    if (!open) setModelPickerApp(null);
  }, [open]);

  const choose = (feature: HubFeature) => {
    if (
      feature.target.type === "action" &&
      (feature.target.action === "switchCodexModel" ||
        feature.target.action === "switchGeminiModel")
    ) {
      rememberRecentFeature(feature.id);
      setModelPickerApp(
        feature.target.action === "switchCodexModel" ? "codex" : "gemini",
      );
      return;
    }
    rememberRecentFeature(feature.id);
    skipFocusRestore.current = feature.target.type === "action";
    onOpenChange(false);
    // 等搜索框关掉再打开：两个对话框不在同一帧里抢焦点
    window.setTimeout(() => runner.run(feature), 0);
  };

  const chooseModel = (appId: QuickModelAppId, model: string) => {
    onOpenChange(false);
    window.setTimeout(() => {
      void quickModelSwitch(appId, model);
    }, 0);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          data-testid="lk-command-palette"
          className="max-w-[580px] overflow-hidden p-0"
          // 点外面就关（上游对话框默认拦下了）
          onInteractOutside={() => onOpenChange(false)}
          onCloseAutoFocus={(event) => {
            if (skipFocusRestore.current) event.preventDefault();
            skipFocusRestore.current = false;
          }}
        >
          <DialogTitle className="sr-only">
            {t("luchikey.hub.palette.title")}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t("luchikey.hub.palette.description")}
          </DialogDescription>
          {open &&
            (modelPickerApp ? (
              <ModelPickerBody
                appId={modelPickerApp}
                onBack={() => setModelPickerApp(null)}
                onSelect={(model) => chooseModel(modelPickerApp, model)}
              />
            ) : (
              <PaletteBody onChoose={choose} />
            ))}
        </DialogContent>
      </Dialog>
      {runner.dialogs}
    </>
  );
}

function ModelPickerBody({
  appId,
  onBack,
  onSelect,
}: {
  appId: QuickModelAppId;
  onBack: () => void;
  onSelect: (model: string) => void;
}) {
  const { t } = useTranslation();
  const state = useToolRelayState(appId, undefined);
  const { options: models, loading } = useQuickModelOptions(
    appId,
    state.model,
    state.configuredKey,
    true,
  );
  const [search, setSearch] = useState("");
  const appName = APP_DISPLAY_NAME[appId];

  return (
    <Command
      loop
      vimBindings={false}
      label={t("luchikey.hub.palette.modelPickerTitle", { app: appName })}
      className="rounded-none bg-transparent"
    >
      <CommandInput
        value={search}
        onValueChange={setSearch}
        aria-label={t("luchikey.hub.palette.modelPickerTitle", {
          app: appName,
        })}
        placeholder={t("luchikey.hub.palette.modelPickerTitle", {
          app: appName,
        })}
        className="h-12 text-[14px]"
      />
      <CommandList className="max-h-[min(440px,62vh)] p-1.5">
        <CommandEmpty className="py-8 text-center text-[13px] text-[var(--lk-ink-3)]">
          {t("luchikey.hub.empty")}
        </CommandEmpty>
        <CommandGroup
          heading={t("luchikey.hub.palette.modelPickerTitle", { app: appName })}
        >
          <CommandItem
            value="back"
            onSelect={onBack}
            className="gap-3 rounded-[12px] px-2 py-1.5 data-[selected=true]:bg-[var(--lk-fill-hover)] data-[selected=true]:text-[var(--lk-ink-1)]"
          >
            <RoundBadge tone="slate" size={28} icon={ArrowLeft} />
            <span className="truncate text-[13.5px] font-semibold leading-[18px] text-[var(--lk-ink-2)]">
              {t("luchikey.hub.palette.modelPickerBack")}
            </span>
          </CommandItem>
          {loading && (
            <CommandItem
              disabled
              value="loading"
              className="rounded-[12px] px-2 py-1.5 text-[13px] text-[var(--lk-ink-3)]"
            >
              {t("luchikey.dashboard.loadingModels")}
            </CommandItem>
          )}
          {(loading
            ? models.filter((model) => model === state.model)
            : models
          ).map((model) => {
            const isCurrent = state.model === model;
            return (
              <CommandItem
                key={model}
                value={model}
                onSelect={() => onSelect(model)}
                className="gap-3 rounded-[12px] px-2 py-1.5 data-[selected=true]:bg-[var(--lk-fill-hover)] data-[selected=true]:text-[var(--lk-ink-1)]"
              >
                <RoundBadge
                  tone={appId === "codex" ? "green" : "cyan"}
                  size={28}
                  icon={Sparkles}
                />
                <span className="min-w-0 flex-1 truncate font-mono text-[13px] font-semibold text-[var(--lk-ink-1)]">
                  {model}
                </span>
                {isCurrent && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--lk-fill)] px-2 py-0.5 text-[11px] font-semibold text-[var(--lk-ink-2)]">
                    <Check className="h-3 w-3" aria-hidden="true" />
                    {t("luchikey.hub.palette.modelCurrent")}
                  </span>
                )}
              </CommandItem>
            );
          })}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

/** 名字里有搜索词的排前面，只在说明或搜索词里有的排后面 */
const LABEL_MATCH_SCORE = 1;
const TEXT_MATCH_SCORE = 0.5;

function searchFilter(
  _value: string,
  search: string,
  keywords?: string[],
): number {
  const [label = "", ...rest] = keywords ?? [];
  if (matchesSearch(label, search)) return LABEL_MATCH_SCORE;
  return matchesSearch(rest.join(" "), search) ? TEXT_MATCH_SCORE : 0;
}

function PaletteBody({
  onChoose,
}: {
  onChoose: (feature: HubFeature) => void;
}) {
  const { t } = useTranslation();
  const items = useHubItems({ includePaletteOnly: true });
  const [search, setSearch] = useState("");
  const recentIds = useMemo(() => readRecentFeatures(), []);
  const searching = search.trim() !== "";

  const recent = recentIds
    .map((id) => items.find((item) => item.feature.id === id))
    .filter((item): item is HubItem => item !== undefined);
  const quick = items.filter((item) => item.feature.quick);
  const grouped = HUB_GROUPS.map((group) => ({
    group,
    items: items.filter(
      (item) => item.feature.group === group && !item.feature.quick,
    ),
  })).filter((entry) => entry.items.length > 0);

  return (
    <Command
      filter={searchFilter}
      loop
      vimBindings={false}
      label={t("luchikey.hub.palette.title")}
      className="rounded-none bg-transparent"
    >
      <CommandInput
        value={search}
        onValueChange={setSearch}
        aria-label={t("luchikey.hub.palette.placeholder")}
        placeholder={t("luchikey.hub.palette.placeholder")}
        className="h-12 text-[14px]"
      />
      <CommandList className="max-h-[min(440px,62vh)] p-1.5">
        <CommandEmpty className="py-8 text-center text-[13px] text-[var(--lk-ink-3)]">
          {t("luchikey.hub.empty")}
        </CommandEmpty>
        {!searching && recent.length > 0 && (
          <PaletteGroup
            section="recent"
            heading={t("luchikey.hub.palette.recent")}
            items={recent}
            onChoose={onChoose}
          />
        )}
        <PaletteGroup
          section="quick"
          heading={t("luchikey.hub.palette.quick")}
          items={quick}
          onChoose={onChoose}
        />
        {grouped.map((entry) => (
          <PaletteGroup
            key={entry.group}
            section={entry.group}
            heading={t(`luchikey.hub.groups.${entry.group}`)}
            items={entry.items}
            onChoose={onChoose}
          />
        ))}
      </CommandList>
      <p className="m-0 border-t border-[var(--lk-line)] px-4 py-2 text-[11.5px] text-[var(--lk-ink-3)]">
        {t("luchikey.hub.palette.footer", { shortcut: paletteShortcutLabel() })}
      </p>
    </Command>
  );
}

function PaletteGroup({
  section,
  heading,
  items,
  onChoose,
}: {
  section: string;
  heading: string;
  items: readonly HubItem[];
  onChoose: (feature: HubFeature) => void;
}) {
  if (items.length === 0) return null;
  return (
    <CommandGroup heading={heading}>
      {items.map((item) => (
        <PaletteItem
          key={item.feature.id}
          section={section}
          item={item}
          onChoose={onChoose}
        />
      ))}
    </CommandGroup>
  );
}

function PaletteItem({
  section,
  item,
  onChoose,
}: {
  section: string;
  item: HubItem;
  onChoose: (feature: HubFeature) => void;
}) {
  const { t } = useTranslation();
  const native = item.feature.kind === "native";
  const Trailing = native ? ChevronRight : ArrowUpRight;
  return (
    <CommandItem
      // 同一个入口可能同时在「最近」和自己的组里：value 带上所在的组
      value={`${section}:${item.feature.id}`}
      keywords={[item.label, item.searchText]}
      onSelect={() => onChoose(item.feature)}
      className="gap-3 rounded-[12px] px-2 py-1.5 data-[selected=true]:bg-[var(--lk-fill-hover)] data-[selected=true]:text-[var(--lk-ink-1)]"
    >
      <RoundBadge tone={item.feature.tone} size={28} icon={item.feature.icon} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13.5px] font-semibold leading-[18px] text-[var(--lk-ink-1)]">
          {item.label}
        </span>
        <span className="truncate text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {item.hint}
        </span>
      </span>
      {item.badge && (
        <span className="lk-num shrink-0 rounded-full bg-[var(--lk-danger-bg)] px-1.5 text-[11px] font-bold leading-[18px] text-[var(--lk-danger-fg)]">
          <span aria-hidden="true">{item.badge.text}</span>
          <span className="sr-only">{item.badge.label}</span>
        </span>
      )}
      {item.feature.shortcut && (
        <kbd className="lk-num shrink-0 rounded-[6px] border border-[var(--lk-line)] px-1.5 text-[11px] font-semibold leading-[18px] text-[var(--lk-ink-3)]">
          {shortcutLabel(item.feature.shortcut)}
        </kbd>
      )}
      <Trailing
        aria-hidden="true"
        className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-ink-3)]"
      />
      {!native && (
        <span className="sr-only">{t("luchikey.hub.opensOutside")}</span>
      )}
    </CommandItem>
  );
}
