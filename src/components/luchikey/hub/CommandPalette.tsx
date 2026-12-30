import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Globe,
  House,
  KeyRound,
  Languages,
  Monitor,
  Moon,
  SlidersHorizontal,
  Sparkles,
  Sun,
} from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { RoundBadge, isImeComposing } from "@/components/luchikey/kit";
import { useOptionalTheme } from "@/components/theme-provider";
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
import { orderAppIds } from "@/config/appConfig";
import { isRelayApp } from "@/config/edition";
import { LANGUAGES } from "@/i18n/languages";
import type { AppId } from "@/lib/api";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import type { SettingsSection } from "@/lib/navigation";
import type { VisibleApps } from "@/types";
import { isKeyExpiredByTime } from "@/lib/luchikey/keyTools";
import { relayQueryKeys } from "../account/queries";
import { useOptionalRelayAccount } from "../account/RelayAccountProvider";
import {
  formatMirrorDomain,
  useQuickModelOptions,
  useQuickModelSwitch,
  type QuickModelAppId,
} from "../home/toolQuickActions";
import { useToolRelayState } from "../home/useToolTile";
import { useMirrorOriginSwitch } from "../shell/MirrorOriginMenu";
import { useQuickLanguage } from "../shell/useQuickLanguage";
import {
  matchesSearch,
  readRecentFeatures,
  rememberRecentFeature,
} from "./hubSearch";
import { HUB_GROUPS, type HubAction, type HubFeature } from "./hubTypes";
import { useHubItems, type HubItem } from "./useHubItems";
import { useHubRunner, type HubNavigate } from "./useHubRunner";
import { paletteShortcutLabel, shortcutLabel } from "./useCommandPalette";

/** 会再弹出另一个对话框的动作：关闭搜索框时不把焦点退回原触发按钮，让新弹窗接管焦点 */
const DIALOG_OPENING_ACTIONS: ReadonlySet<HubAction> = new Set([
  "signIn",
  "signOut",
  "topUp",
  "orders",
  "billingLedger",
  "checkin",
  "affiliate",
  "tickets",
  "contact",
  "desktopGuide",
  "notices",
  "networkSelfCheck",
]);

type SubPickerState =
  | { kind: "model"; appId: QuickModelAppId }
  | { kind: "mirror" }
  | { kind: "theme" }
  | { kind: "language" }
  | null;

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNavigate: HubNavigate;
  onSelectApp?: (app: AppId) => void;
  onSelectSettingsSection?: (section: SettingsSection) => void;
  onOpenSettingsSection?: (section: SettingsSection) => void;
  visibleApps?: VisibleApps;
}

/**
 * 快捷搜索（Ctrl K / ⌘K、标题条的搜索钮）：和全部功能页同一份入口，加上快捷操作（充值、
 * 兑换码、签到、新建 Key、订单、联系客服、原地切换主题/语言/镜像线路、网络自检、退出登录）
 * 以及动态实体搜索（我的 API Key、已启用工具、设置子页）。
 * 最近用过的排在最前；回车打开，Esc 关。
 * 第一次打开前什么都不挂（不取数据）；打开过以后一直挂着，好让它打开的对话框留下来。
 */
export function CommandPalette({
  open,
  onOpenChange,
  onNavigate,
  onSelectApp,
  onSelectSettingsSection,
  onOpenSettingsSection,
  visibleApps,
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
      onSelectApp={onSelectApp}
      onSelectSettingsSection={onSelectSettingsSection}
      onOpenSettingsSection={onOpenSettingsSection}
      visibleApps={visibleApps}
    />
  );
}

function PaletteRoot({
  open,
  onOpenChange,
  onNavigate,
  onSelectApp,
  onSelectSettingsSection,
  onOpenSettingsSection,
  visibleApps,
}: CommandPaletteProps) {
  const { t } = useTranslation();
  const runner = useHubRunner(
    onNavigate,
    onSelectApp,
    onSelectSettingsSection,
    onOpenSettingsSection,
  );
  const quickModelSwitch = useQuickModelSwitch();
  const [subPicker, setSubPicker] = useState<SubPickerState>(null);
  const subPickerEscapeRef = useRef<(() => boolean) | null>(null);
  // 选了一个会开对话框的动作：关掉搜索时焦点别跳回原处（新的对话框自己管焦点）
  const skipFocusRestore = useRef(false);

  useEffect(() => {
    if (!open) setSubPicker(null);
  }, [open]);

  const choose = (feature: HubFeature) => {
    if (
      feature.target.type === "action" &&
      (feature.target.action === "switchCodexModel" ||
        feature.target.action === "switchGeminiModel")
    ) {
      rememberRecentFeature(feature.id);
      setSubPicker({
        kind: "model",
        appId:
          feature.target.action === "switchCodexModel" ? "codex" : "gemini",
      });
      return;
    }
    if (
      feature.target.type === "action" &&
      feature.target.action === "switchMirror"
    ) {
      rememberRecentFeature(feature.id);
      setSubPicker({ kind: "mirror" });
      return;
    }
    if (
      feature.target.type === "action" &&
      feature.target.action === "toggleTheme"
    ) {
      rememberRecentFeature(feature.id);
      setSubPicker({ kind: "theme" });
      return;
    }
    if (
      feature.target.type === "action" &&
      feature.target.action === "switchLanguage"
    ) {
      rememberRecentFeature(feature.id);
      setSubPicker({ kind: "language" });
      return;
    }
    rememberRecentFeature(feature.id);
    skipFocusRestore.current =
      feature.target.type === "action" &&
      DIALOG_OPENING_ACTIONS.has(feature.target.action);
    onOpenChange(false);
    // 等搜索框关掉再打开：两个对话框不在同一帧里抢焦点
    window.setTimeout(() => runner.run(feature), 0);
  };

  const chooseDynamicApp = (appId: AppId) => {
    onOpenChange(false);
    window.setTimeout(() => {
      if (onSelectApp) onSelectApp(appId);
      else onNavigate("lkHome");
    }, 0);
  };

  const chooseDynamicKey = () => {
    onOpenChange(false);
    window.setTimeout(() => onNavigate("lkKeys"), 0);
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
          onEscapeKeyDown={(event) => {
            if (event.isComposing || event.keyCode === 229) {
              event.preventDefault();
              return;
            }
            if (subPicker !== null) {
              event.preventDefault();
              if (subPickerEscapeRef.current?.()) return;
              setSubPicker(null);
            }
          }}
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
            (subPicker?.kind === "model" ? (
              <ModelPickerBody
                appId={subPicker.appId}
                escapeClearRef={subPickerEscapeRef}
                onBack={() => setSubPicker(null)}
                onSelect={(model) => chooseModel(subPicker.appId, model)}
                onGoHome={() => {
                  onOpenChange(false);
                  window.setTimeout(() => onNavigate("lkHome"), 0);
                }}
              />
            ) : subPicker?.kind === "mirror" ? (
              <MirrorPickerBody
                escapeClearRef={subPickerEscapeRef}
                onBack={() => setSubPicker(null)}
                onDone={() => onOpenChange(false)}
              />
            ) : subPicker?.kind === "theme" ? (
              <ThemePickerBody
                escapeClearRef={subPickerEscapeRef}
                onBack={() => setSubPicker(null)}
                onDone={() => onOpenChange(false)}
              />
            ) : subPicker?.kind === "language" ? (
              <LanguagePickerBody
                escapeClearRef={subPickerEscapeRef}
                onBack={() => setSubPicker(null)}
                onDone={() => onOpenChange(false)}
              />
            ) : (
              <PaletteBody
                visibleApps={visibleApps}
                onChoose={choose}
                onChooseApp={chooseDynamicApp}
                onChooseKey={chooseDynamicKey}
              />
            ))}
        </DialogContent>
      </Dialog>
      {runner.dialogs}
    </>
  );
}

function useSubPickerEscape(
  search: string,
  setSearch: (value: string) => void,
  escapeClearRef: MutableRefObject<(() => boolean) | null>,
) {
  const searchRef = useRef(search);
  searchRef.current = search;
  useEffect(() => {
    escapeClearRef.current = () => {
      if (searchRef.current !== "") {
        setSearch("");
        return true;
      }
      return false;
    };
    return () => {
      escapeClearRef.current = null;
    };
  }, [escapeClearRef, setSearch]);
}

function ModelPickerBody({
  appId,
  escapeClearRef,
  onBack,
  onSelect,
  onGoHome,
}: {
  appId: QuickModelAppId;
  escapeClearRef: MutableRefObject<(() => boolean) | null>;
  onBack: () => void;
  onSelect: (model: string) => void;
  onGoHome: () => void;
}) {
  const { t } = useTranslation();
  const state = useToolRelayState(appId, undefined);
  const notConfigured = !state.isLoading && !state.configured;
  const { options: models, loading } = useQuickModelOptions(
    appId,
    state.model,
    state.configuredKey,
    state.configured,
  );
  const [search, setSearch] = useState("");
  useSubPickerEscape(search, setSearch, escapeClearRef);
  const appName = APP_DISPLAY_NAME[appId];

  return (
    <Command
      loop
      vimBindings={false}
      label={t("luchikey.hub.palette.modelPickerTitle", { app: appName })}
      className="rounded-none bg-transparent"
      onKeyDown={(event) => {
        if (isImeComposing(event)) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (search !== "") setSearch("");
          else onBack();
        } else if (event.key === "Backspace" && search === "") {
          event.preventDefault();
          onBack();
        }
      }}
    >
      <CommandInput
        autoFocus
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
          {notConfigured ? (
            <>
              <p
                role="status"
                className="m-0 px-3 py-2.5 text-[12.5px] leading-5 text-[var(--lk-ink-3)]"
              >
                {t("luchikey.hub.palette.modelNotConfigured", {
                  app: appName,
                  defaultValue: `尚未配置 ${appName} 中转站，请先前往首页配置`,
                })}
              </p>
              <CommandItem
                value="go-home-setup"
                onSelect={onGoHome}
                className="gap-3 rounded-[12px] px-2 py-1.5 data-[selected=true]:bg-[var(--lk-fill-hover)] data-[selected=true]:text-[var(--lk-ink-1)]"
              >
                <RoundBadge tone="navy" size={28} icon={House} />
                <span className="truncate text-[13.5px] font-semibold leading-[18px] text-[var(--lk-ink-1)]">
                  {t("luchikey.hub.palette.goToHomeSetup", {
                    defaultValue: "前往首页配置",
                  })}
                </span>
              </CommandItem>
            </>
          ) : (
            <>
              {(state.isLoading || loading) && (
                <CommandItem
                  disabled
                  value="loading"
                  className="rounded-[12px] px-2 py-1.5 text-[13px] text-[var(--lk-ink-3)]"
                >
                  {t("luchikey.dashboard.loadingModels")}
                </CommandItem>
              )}
              {(state.isLoading || loading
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
            </>
          )}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

function MirrorPickerBody({
  escapeClearRef,
  onBack,
  onDone,
}: {
  escapeClearRef: MutableRefObject<(() => boolean) | null>;
  onBack: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const {
    availableOrigins,
    preferredOrigin,
    effectiveOrigin,
    switching,
    selectMirror,
  } = useMirrorOriginSwitch(true);
  const [search, setSearch] = useState("");
  useSubPickerEscape(search, setSearch, escapeClearRef);
  const title = t("luchikey.hub.palette.mirrorPickerTitle", {
    defaultValue: "切换镜像线路",
  });

  const handleSelect = (target: string | null) => {
    onDone();
    window.setTimeout(() => {
      void selectMirror(target);
    }, 0);
  };

  return (
    <Command
      loop
      vimBindings={false}
      label={title}
      className="rounded-none bg-transparent"
      onKeyDown={(event) => {
        if (isImeComposing(event)) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (search !== "") setSearch("");
          else onBack();
        } else if (event.key === "Backspace" && search === "") {
          event.preventDefault();
          onBack();
        }
      }}
    >
      <CommandInput
        autoFocus
        value={search}
        onValueChange={setSearch}
        aria-label={title}
        placeholder={title}
        className="h-12 text-[14px]"
      />
      <CommandList className="max-h-[min(440px,62vh)] p-1.5">
        <CommandEmpty className="py-8 text-center text-[13px] text-[var(--lk-ink-3)]">
          {t("luchikey.hub.empty")}
        </CommandEmpty>
        <CommandGroup heading={title}>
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
          <CommandItem
            value="mirror:auto"
            keywords={[t("luchikey.shell.mirrorAutoOption"), "auto", "自动"]}
            disabled={switching}
            onSelect={() => handleSelect(null)}
            className="gap-3 rounded-[12px] px-2 py-1.5 data-[selected=true]:bg-[var(--lk-fill-hover)] data-[selected=true]:text-[var(--lk-ink-1)]"
          >
            <RoundBadge tone="cyan" size={28} icon={Globe} />
            <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[var(--lk-ink-1)]">
              {t("luchikey.shell.mirrorAutoOption")}
            </span>
            {!preferredOrigin && (
              <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
          </CommandItem>
          {availableOrigins.map((origin) => {
            const parsed = formatMirrorDomain(origin);
            const selected = preferredOrigin === origin;
            const isCurrentHit = !selected && effectiveOrigin === origin;
            return (
              <CommandItem
                key={origin}
                value={`mirror:${origin}`}
                keywords={[parsed?.display ?? origin, parsed?.full ?? origin]}
                disabled={switching}
                onSelect={() => handleSelect(origin)}
                className="gap-3 rounded-[12px] px-2 py-1.5 data-[selected=true]:bg-[var(--lk-fill-hover)] data-[selected=true]:text-[var(--lk-ink-1)]"
              >
                <RoundBadge tone="blue" size={28} icon={Globe} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[13px] font-semibold text-[var(--lk-ink-1)]">
                    {parsed?.display ?? origin}
                  </span>
                  <span className="truncate font-mono text-badge text-[var(--lk-ink-3)]">
                    {parsed?.full ?? origin}
                  </span>
                </span>
                {selected && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--lk-fill)] px-2 py-0.5 text-badge font-semibold text-[var(--lk-ink-2)]">
                    <Check className="h-3 w-3" aria-hidden="true" />
                    {t("luchikey.shell.mirrorPinnedHint")}
                  </span>
                )}
                {isCurrentHit && (
                  <span className="inline-flex shrink-0 items-center rounded-full bg-[var(--lk-selected)] px-2 py-0.5 text-badge font-semibold text-[var(--lk-link)]">
                    {t("luchikey.shell.mirrorCurrentHint")}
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

const THEME_OPTIONS = [
  {
    id: "system",
    icon: Monitor,
    tone: "slate",
    labelKey: "settings.themeSystem",
    fallback: "跟随系统",
    keywords: ["system", "auto", "跟随系统", "跟隨系統", "自动"],
  },
  {
    id: "light",
    icon: Sun,
    tone: "amber",
    labelKey: "settings.themeLight",
    fallback: "浅色",
    keywords: ["light", "day", "浅色", "淺色", "亮色", "日间"],
  },
  {
    id: "dark",
    icon: Moon,
    tone: "navy",
    labelKey: "settings.themeDark",
    fallback: "深色",
    keywords: ["dark", "night", "深色", "暗色", "夜间"],
  },
] as const;

function ThemePickerBody({
  escapeClearRef,
  onBack,
  onDone,
}: {
  escapeClearRef: MutableRefObject<(() => boolean) | null>;
  onBack: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const themeCtx = useOptionalTheme();
  const [search, setSearch] = useState("");
  useSubPickerEscape(search, setSearch, escapeClearRef);
  const title = t("luchikey.hub.palette.themePickerTitle", {
    defaultValue: "选择外观主题",
  });

  const handleSelect = (next: "system" | "light" | "dark") => {
    themeCtx?.setTheme(next);
    onDone();
  };

  return (
    <Command
      loop
      vimBindings={false}
      label={title}
      className="rounded-none bg-transparent"
      onKeyDown={(event) => {
        if (isImeComposing(event)) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (search !== "") setSearch("");
          else onBack();
        } else if (event.key === "Backspace" && search === "") {
          event.preventDefault();
          onBack();
        }
      }}
    >
      <CommandInput
        autoFocus
        value={search}
        onValueChange={setSearch}
        aria-label={title}
        placeholder={title}
        className="h-12 text-[14px]"
      />
      <CommandList className="max-h-[min(440px,62vh)] p-1.5">
        <CommandEmpty className="py-8 text-center text-[13px] text-[var(--lk-ink-3)]">
          {t("luchikey.hub.empty")}
        </CommandEmpty>
        <CommandGroup heading={title}>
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
          {THEME_OPTIONS.map((option) => {
            const label = t(option.labelKey, { defaultValue: option.fallback });
            const isCurrent = themeCtx?.theme === option.id;
            return (
              <CommandItem
                key={option.id}
                value={`theme:${option.id}`}
                keywords={[label, ...option.keywords]}
                onSelect={() => handleSelect(option.id)}
                className="gap-3 rounded-[12px] px-2 py-1.5 data-[selected=true]:bg-[var(--lk-fill-hover)] data-[selected=true]:text-[var(--lk-ink-1)]"
              >
                <RoundBadge tone={option.tone} size={28} icon={option.icon} />
                <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-[var(--lk-ink-1)]">
                  {label}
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

function LanguagePickerBody({
  escapeClearRef,
  onBack,
  onDone,
}: {
  escapeClearRef: MutableRefObject<(() => boolean) | null>;
  onBack: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const { language, changing, change } = useQuickLanguage();
  const [search, setSearch] = useState("");
  useSubPickerEscape(search, setSearch, escapeClearRef);
  const title = t("luchikey.hub.palette.languagePickerTitle", {
    defaultValue: "选择界面语言",
  });

  const handleSelect = (next: (typeof LANGUAGES)[number]["id"]) => {
    onDone();
    window.setTimeout(() => {
      void change(next);
    }, 0);
  };

  return (
    <Command
      loop
      vimBindings={false}
      label={title}
      className="rounded-none bg-transparent"
      onKeyDown={(event) => {
        if (isImeComposing(event)) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (search !== "") setSearch("");
          else onBack();
        } else if (event.key === "Backspace" && search === "") {
          event.preventDefault();
          onBack();
        }
      }}
    >
      <CommandInput
        autoFocus
        value={search}
        onValueChange={setSearch}
        aria-label={title}
        placeholder={title}
        className="h-12 text-[14px]"
      />
      <CommandList className="max-h-[min(440px,62vh)] p-1.5">
        <CommandEmpty className="py-8 text-center text-[13px] text-[var(--lk-ink-3)]">
          {t("luchikey.hub.empty")}
        </CommandEmpty>
        <CommandGroup heading={title}>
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
          {LANGUAGES.map((entry) => {
            const label = t(entry.labelKey, { defaultValue: entry.id });
            const isCurrent = language === entry.id;
            return (
              <CommandItem
                key={entry.id}
                value={`lang:${entry.id}`}
                keywords={[label, entry.id, entry.locale]}
                disabled={changing}
                onSelect={() => handleSelect(entry.id)}
                className="gap-3 rounded-[12px] px-2 py-1.5 data-[selected=true]:bg-[var(--lk-fill-hover)] data-[selected=true]:text-[var(--lk-ink-1)]"
              >
                <RoundBadge tone="blue" size={28} icon={Languages} />
                <span
                  lang={entry.locale}
                  className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-[var(--lk-ink-1)]"
                >
                  {label}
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

function maskKeyTail(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 10) return trimmed;
  return `${trimmed.slice(0, 6)}…${trimmed.slice(-4)}`;
}

function PaletteBody({
  visibleApps,
  onChoose,
  onChooseApp,
  onChooseKey,
}: {
  visibleApps?: VisibleApps;
  onChoose: (feature: HubFeature) => void;
  onChooseApp: (appId: AppId) => void;
  onChooseKey: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  const relayAccount = useOptionalRelayAccount();
  const items = useHubItems({ includePaletteOnly: true, visibleApps });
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

  // 动态工具入口：索引所有已启用的非中转主 CLI/IDE 工具（opencode/openclaw/agy/qoder/copilot 等）
  const cachedAppOrder = queryClient?.getQueryData<{ appOrder?: string[] }>([
    "settings",
  ])?.appOrder;
  const dynamicTools = useMemo(() => {
    if (!visibleApps) return [];
    return orderAppIds(cachedAppOrder).filter(
      (app) => Boolean(visibleApps[app]) && !isRelayApp(app),
    );
  }, [cachedAppOrder, visibleApps]);

  // 动态 API Key 实体搜索：被动读取已缓存的 Key 列表，零额外网络请求
  const cachedKeys = useMemo(() => {
    if (!relayAccount?.signedIn || !queryClient) return [];
    return queryClient.getQueryData<RelayApiKey[]>(relayQueryKeys.keys) ?? [];
  }, [queryClient, relayAccount?.signedIn]);

  return (
    <Command
      filter={searchFilter}
      loop
      vimBindings={false}
      label={t("luchikey.hub.palette.title")}
      className="rounded-none bg-transparent"
    >
      <CommandInput
        autoFocus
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
        {dynamicTools.length > 0 && (
          <CommandGroup
            heading={t("luchikey.hub.palette.enabledToolsGroup", {
              defaultValue: "已启用工具",
            })}
          >
            {dynamicTools.map((appId) => {
              const displayName = APP_DISPLAY_NAME[appId] ?? appId;
              const hint = t("luchikey.hub.palette.toolHint", {
                app: displayName,
                defaultValue: `管理 ${displayName} 供应商与配置`,
              });
              return (
                <CommandItem
                  key={appId}
                  value={`tool:${appId}`}
                  keywords={[
                    displayName,
                    `${appId} ${hint} 工具 配置 provider tool`,
                  ]}
                  onSelect={() => onChooseApp(appId)}
                  className="gap-3 rounded-[12px] px-2 py-1.5 data-[selected=true]:bg-[var(--lk-fill-hover)] data-[selected=true]:text-[var(--lk-ink-1)]"
                >
                  <RoundBadge tone="slate" size={28} icon={SlidersHorizontal} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[13.5px] font-semibold leading-[18px] text-[var(--lk-ink-1)]">
                      {displayName}
                    </span>
                    <span className="truncate text-[12px] leading-4 text-[var(--lk-ink-3)]">
                      {hint}
                    </span>
                  </span>
                  <ChevronRight
                    aria-hidden="true"
                    className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-ink-3)]"
                  />
                </CommandItem>
              );
            })}
          </CommandGroup>
        )}
        {searching && cachedKeys.length > 0 && (
          <CommandGroup
            heading={t("luchikey.hub.palette.apiKeysGroup", {
              defaultValue: "我的 API Key",
            })}
          >
            {cachedKeys.map((apiKey) => {
              const groupName = apiKey.group?.name ?? "";
              const masked = maskKeyTail(apiKey.key);
              const detail = [groupName, masked].filter(Boolean).join(" · ");
              const isInactive =
                apiKey.status === "inactive" || apiKey.status === "disabled";
              const isExpired =
                apiKey.status === "expired" || isKeyExpiredByTime(apiKey);
              const isQuotaExhausted = apiKey.status === "quota_exhausted";
              const statusNote = isInactive
                ? t("luchikey.hub.palette.keyStatusDisabled", {
                    defaultValue: "已停用",
                  })
                : isExpired
                  ? t("luchikey.hub.palette.keyStatusExpired", {
                      defaultValue: "已过期",
                    })
                  : isQuotaExhausted
                    ? t("luchikey.keys.status.quota_exhausted", {
                        defaultValue: "额度已用完",
                      })
                    : null;
              return (
                <CommandItem
                  key={apiKey.id}
                  value={`apikey:${apiKey.id}`}
                  keywords={[
                    apiKey.name,
                    `${groupName} ${masked} api key 密钥`,
                  ]}
                  onSelect={onChooseKey}
                  className="gap-3 rounded-[12px] px-2 py-1.5 data-[selected=true]:bg-[var(--lk-fill-hover)] data-[selected=true]:text-[var(--lk-ink-1)]"
                >
                  <RoundBadge tone="blue" size={28} icon={KeyRound} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[13.5px] font-semibold leading-[18px] text-[var(--lk-ink-1)]">
                      {apiKey.name}
                    </span>
                    {detail && (
                      <span className="truncate font-mono text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                        {detail}
                      </span>
                    )}
                  </span>
                  {statusNote && (
                    <span className="shrink-0 rounded-full bg-[var(--lk-status-warn-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--lk-status-warn-fg)]">
                      {statusNote}
                    </span>
                  )}
                  <ChevronRight
                    aria-hidden="true"
                    className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-ink-3)]"
                  />
                </CommandItem>
              );
            })}
          </CommandGroup>
        )}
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
