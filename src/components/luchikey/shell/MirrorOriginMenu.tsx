import { useContext, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { QueryClientContext } from "@tanstack/react-query";
import { Check, ChevronDown, Globe } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverTip } from "@/components/ui/hover-tip";
import { RELAY_ORIGINS } from "@/config/editionCore";
import {
  relayAccountApi,
  type RelayAccountStatus,
} from "@/lib/api/relayAccount";
import { setPreferredRelayOrigin } from "@/lib/luchikey/preferredRelayOrigin";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
  recoverQueriesOnMirrorSwitch,
  relayQueryKeys,
} from "../account/queries";
import { useOptionalRelayAccount } from "../account/RelayAccountProvider";

/** 格式化当前命中的镜像域：短展示去掉 `sub2api.` 前缀，悬停保留完整 host。 */
function formatMirrorDomain(
  originOrHost: string | null | undefined,
): { display: string; full: string } | null {
  const raw = originOrHost?.trim();
  if (!raw) return null;
  let full = raw;
  if (raw.includes("://")) {
    try {
      full = new URL(raw).hostname;
    } catch {
      full = raw.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
    }
  } else {
    full = raw.replace(/\/.*$/, "").replace(/:\d+$/, "");
  }
  full = full.replace(/\.+$/, "").toLowerCase();
  if (!full) return null;
  const display = full.replace(/^sub2api\./i, "");
  return { display, full };
}

export interface MirrorOriginState {
  status: RelayAccountStatus | undefined;
  availableOrigins: readonly string[];
  preferredOrigin: string | null;
  effectiveOrigin: string | null;
  mirrorDomain: { display: string; full: string } | null;
  switching: boolean;
  selectMirror: (target: string | null) => Promise<void>;
}

/**
 * 标题条、窄窗账号子菜单和登录页标题条共用的镜像域状态与切换动作。
 * 切换成功后同步 preferredRelayOrigin 模块域、清除陈旧网关错误横幅并重试出错查询。
 */
export function useMirrorOriginSwitch(
  fallbackWhenEmpty = false,
): MirrorOriginState {
  const { t } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  const relayAccount = useOptionalRelayAccount();
  const status =
    relayAccount?.status ??
    queryClient?.getQueryData<RelayAccountStatus>(relayQueryKeys.status);

  const availableOrigins =
    status?.availableOrigins && status.availableOrigins.length > 0
      ? status.availableOrigins
      : RELAY_ORIGINS;
  const preferredOrigin = status?.preferredOrigin ?? null;
  const effectiveOrigin = status?.effectiveOrigin ?? null;
  const nonEmpty = (value: string | null | undefined) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  };
  const mirrorDomain = formatMirrorDomain(
    nonEmpty(effectiveOrigin) ??
      nonEmpty(preferredOrigin) ??
      (fallbackWhenEmpty ? nonEmpty(availableOrigins[0]) : undefined) ??
      nonEmpty(status?.host),
  );

  const [switching, setSwitching] = useState(false);
  const switchingRef = useRef(false);

  const selectMirror = async (target: string | null) => {
    if (switchingRef.current || switching) return;
    if ((target ?? null) === preferredOrigin) return;
    switchingRef.current = true;
    setSwitching(true);
    try {
      const nextStatus = await relayAccountApi.setPreferredOrigin(target);
      const signatureChanged =
        (nextStatus.preferredOrigin ?? null) !== preferredOrigin ||
        (nextStatus.effectiveOrigin ?? null) !== effectiveOrigin;
      setPreferredRelayOrigin(nextStatus.effectiveOrigin ?? target ?? null);
      if (!nextStatus.transientSnapshot) {
        queryClient?.setQueryData(relayQueryKeys.status, nextStatus);
      } else {
        queryClient?.setQueryData<RelayAccountStatus | undefined>(
          relayQueryKeys.status,
          (current) =>
            current
              ? {
                  ...current,
                  effectiveOrigin: nextStatus.effectiveOrigin,
                  preferredOrigin: nextStatus.preferredOrigin,
                  availableOrigins: nextStatus.availableOrigins,
                }
              : current,
        );
      }
      relayAccount?.dismissGatewayError?.();
      void queryClient?.invalidateQueries({ queryKey: relayQueryKeys.status });
      void queryClient?.invalidateQueries({
        queryKey: ["luchikey-relay", "quick-models"],
      });
      // RelayAccountProvider 的镜像域监听会在签名变更时统一补刷查询（含取消并重拉卡住的登录前置查询）；
      // 无 Provider、初始 status 尚未就绪（Provider 无法判定变更）或签名未变时兜底触发一次
      if (queryClient && (!relayAccount || !status || !signatureChanged)) {
        recoverQueriesOnMirrorSwitch(queryClient);
      }
      const nextLabel =
        formatMirrorDomain(nextStatus.effectiveOrigin ?? target ?? "")
          ?.display ??
        target ??
        "";
      toast.success(
        target
          ? t("luchikey.shell.mirrorSwitchedTo", { host: nextLabel })
          : t("luchikey.shell.mirrorSwitchedAuto"),
      );
    } catch (err) {
      toast.error(
        t("luchikey.shell.mirrorSwitchFailed", {
          error: relayErrorMessage(t, err),
        }),
      );
    } finally {
      switchingRef.current = false;
      setSwitching(false);
    }
  };

  return {
    status,
    availableOrigins,
    preferredOrigin,
    effectiveOrigin,
    mirrorDomain,
    switching,
    selectMirror,
  };
}

export function MirrorOriginMenuItems({
  availableOrigins,
  preferredOrigin,
  effectiveOrigin,
  switching,
  onSelect,
}: {
  availableOrigins: readonly string[];
  preferredOrigin: string | null;
  effectiveOrigin: string | null;
  switching: boolean;
  onSelect: (target: string | null) => void;
}) {
  const { t } = useTranslation();

  return (
    <>
      <DropdownMenuItem
        data-testid="lk-mirror-option-auto"
        disabled={switching}
        onSelect={() => onSelect(null)}
        className="justify-between gap-2 text-[12px]"
      >
        <span>{t("luchikey.shell.mirrorAutoOption")}</span>
        {!preferredOrigin && (
          <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        )}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      {availableOrigins.map((origin) => {
        const parsed = formatMirrorDomain(origin);
        const selected = preferredOrigin === origin;
        const isCurrentHit = !selected && effectiveOrigin === origin;
        return (
          <DropdownMenuItem
            key={origin}
            data-testid={`lk-mirror-option-${parsed?.display ?? origin}`}
            disabled={switching}
            onSelect={() => onSelect(origin)}
            className="justify-between gap-2 text-[12px]"
          >
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium">
                {parsed?.display ?? origin}
              </span>
              <span className="truncate font-mono text-badge text-[var(--lk-ink-3)]">
                {parsed?.full ?? origin}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {selected && (
                <>
                  <span className="rounded bg-[var(--lk-fill)] px-1 py-0.5 text-badge leading-none text-[var(--lk-ink-3)]">
                    {t("luchikey.shell.mirrorPinnedHint")}
                  </span>
                  <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                </>
              )}
              {isCurrentHit && (
                <span
                  data-testid="lk-mirror-active-badge"
                  className="rounded bg-[var(--lk-selected)] px-1 py-0.5 text-badge font-semibold leading-none text-[var(--lk-link)]"
                >
                  {t("luchikey.shell.mirrorCurrentHint")}
                </span>
              )}
            </span>
          </DropdownMenuItem>
        );
      })}
    </>
  );
}

/** 标题条 / 登录页标题条共用的镜像域切换按钮（统一使用 HoverTip，不用原生 title=） */
export function MirrorOriginButton({
  className,
  testId = "lk-title-mirror-badge",
  alwaysVisible = false,
}: {
  className?: string;
  testId?: string;
  alwaysVisible?: boolean;
}) {
  const { t } = useTranslation();
  const {
    availableOrigins,
    preferredOrigin,
    effectiveOrigin,
    mirrorDomain,
    switching,
    selectMirror,
  } = useMirrorOriginSwitch(alwaysVisible);

  if (!mirrorDomain) return null;

  const tip = t("luchikey.shell.mirrorOriginTip", {
    host: mirrorDomain.full,
  });

  return (
    <DropdownMenu>
      <HoverTip content={tip} disableHoverableContent>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid={testId}
            data-origin={mirrorDomain.full}
            disabled={switching}
            title=""
            aria-label={t("luchikey.shell.mirrorSwitchAria", {
              host: mirrorDomain.full,
            })}
            className={cn(
              "inline-flex h-7 max-w-[152px] shrink-0 items-center gap-1 rounded-full bg-[var(--lk-fill)] px-2.5 text-[11.5px] font-semibold text-[var(--lk-ink-2)] motion-safe:transition-colors hover:bg-[var(--lk-fill-hover)] hover:text-[var(--lk-ink-1)] disabled:opacity-50",
              className,
            )}
          >
            <Globe
              aria-hidden="true"
              className="h-3 w-3 shrink-0 text-[var(--lk-ink-3)]"
            />
            <span className="truncate">{mirrorDomain.display}</span>
            <ChevronDown
              aria-hidden="true"
              className="h-3 w-3 shrink-0 opacity-70"
            />
          </button>
        </DropdownMenuTrigger>
      </HoverTip>
      <DropdownMenuContent align="end" className="min-w-[220px]">
        <MirrorOriginMenuItems
          availableOrigins={availableOrigins}
          preferredOrigin={preferredOrigin}
          effectiveOrigin={effectiveOrigin}
          switching={switching}
          onSelect={(target) => void selectMirror(target)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
