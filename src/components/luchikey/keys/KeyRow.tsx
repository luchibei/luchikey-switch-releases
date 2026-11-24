import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AppWindow,
  ChevronDown,
  Copy,
  Loader2,
  MoreHorizontal,
  Trash2,
} from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type {
  RelayApiKey,
  RelayGroup,
  RelayKeyUsage,
} from "@/lib/api/relayAccount";
import type { RelayAppId } from "@/config/edition";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/lib/toast";
import { formatAppList } from "@/lib/luchikey/relay";
import { formatDate, formatDateTime, formatUsd } from "@/lib/luchikey/format";
import {
  isKnownKeyStatus,
  keyGroups,
  keyLimitUsage,
  keyStatusTone,
  keyToolSupport,
  maskKey,
  type ToolSupport,
} from "@/lib/luchikey/keyTools";
import { extractErrorMessage } from "@/utils/errorUtils";
import { cn } from "@/lib/utils";

interface KeyRowProps {
  apiKey: RelayApiKey;
  groups: RelayGroup[];
  usage: RelayKeyUsage | undefined;
  /** 正在用这把 Key 的工具 */
  inUseBy: RelayAppId[];
  /** 正在给哪个工具配置（这一行的「用于…」显示转圈） */
  applying: RelayAppId | null;
  onUseFor: (app: RelayAppId) => void;
  onDelete: () => void;
  onEditInConsole: () => void;
}

export function KeyRow({
  apiKey,
  groups,
  usage,
  inUseBy,
  applying,
  onUseFor,
  onDelete,
  onEditInConsole,
}: KeyRowProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [menuOpen, setMenuOpen] = useState(false);
  const resolvedGroups = keyGroups(apiKey, groups);
  const support = keyToolSupport(apiKey, groups);
  const usable = support
    .filter((item) => item.supported)
    .map((item) => item.app);
  const statusText = isKnownKeyStatus(apiKey.status)
    ? t(`luchikey.keys.status.${apiKey.status}`)
    : t("luchikey.keys.status.unknown", { status: apiKey.status });
  const limit = keyLimitUsage(apiKey);

  const copy = async () => {
    try {
      await copyText(apiKey.key);
      toast.success(t("luchikey.keys.copied"));
    } catch (error) {
      toast.error(
        t("luchikey.keys.copyFailed", {
          error: extractErrorMessage(error) || String(error),
        }),
      );
    }
  };

  const reasonText = (item: ToolSupport) => {
    if (apiKey.status !== "active") {
      return t("luchikey.keys.unsupported.inactive", { status: statusText });
    }
    if (item.supported) return null;
    switch (item.reason) {
      case "noGroup":
        return t("luchikey.keys.unsupported.noGroup");
      case "claudeOnly":
        return t("luchikey.keys.unsupported.claudeOnly");
      case "dispatchOff":
        return t("luchikey.keys.unsupported.dispatchOff");
      case "platform":
        return t("luchikey.keys.unsupported.platform", {
          app: APP_DISPLAY_NAME[item.app],
        });
    }
  };

  return (
    <article
      className="lk-card flex flex-col gap-3 p-5"
      data-testid={`lk-key-${apiKey.id}`}
    >
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-strong font-semibold text-fg-1">
              {apiKey.name}
            </h3>
            <span className="lk-pill" data-tone={keyStatusTone(apiKey.status)}>
              {statusText}
            </span>
            {inUseBy.length > 0 && (
              <span className="lk-pill" data-tone="cyan">
                {t("luchikey.keys.inUse", {
                  apps: formatAppList(
                    inUseBy.map((app) => APP_DISPLAY_NAME[app]),
                    locale,
                  ),
                })}
              </span>
            )}
          </div>
          <div className="mt-1 font-mono text-caption text-fg-3">
            {maskKey(apiKey.key)}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <Button size="sm" disabled={applying !== null}>
                {applying ? (
                  <Loader2 className="me-1.5 h-3.5 w-3.5 animate-spin" />
                ) : null}
                {applying
                  ? t("luchikey.keys.applying", {
                      app: APP_DISPLAY_NAME[applying],
                    })
                  : t("luchikey.keys.useFor")}
                {!applying && <ChevronDown className="ms-1 h-3.5 w-3.5" />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[240px]">
              {support.map((item) => {
                const reason = reasonText(item);
                return (
                  <DropdownMenuItem
                    key={item.app}
                    disabled={reason !== null}
                    onSelect={() => onUseFor(item.app)}
                    className="flex flex-col items-start gap-0.5"
                  >
                    <span>
                      {t("luchikey.keys.useForApp", {
                        app: APP_DISPLAY_NAME[item.app],
                      })}
                    </span>
                    {reason && (
                      <span className="text-caption text-fg-3">{reason}</span>
                    )}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            size="icon"
            variant="ghost"
            className="h-8 w-8"
            aria-label={t("luchikey.keys.copy")}
            title={t("luchikey.keys.copy")}
            onClick={() => void copy()}
          >
            <Copy className="h-4 w-4" />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8"
                aria-label={t("luchikey.keys.moreActions")}
              >
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onEditInConsole}>
                <AppWindow className="me-2 h-4 w-4" aria-hidden />
                {t("luchikey.keys.manageInConsole")}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={onDelete}
                className="text-danger focus:text-danger"
              >
                <Trash2 className="me-2 h-4 w-4" aria-hidden />
                {t("luchikey.keys.delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="grid gap-3 text-caption text-fg-2 sm:grid-cols-3">
        <div className="lk-tile px-3 py-2">
          <div className="text-fg-3">{t("luchikey.keys.group")}</div>
          <div className="mt-0.5 truncate text-fg-1">
            {resolvedGroups.length > 0
              ? resolvedGroups
                  .map(
                    (group) =>
                      `${group.name} · ${t("luchikey.keys.rate", { rate: group.rateMultiplier })}`,
                  )
                  .join(" / ")
              : t("luchikey.keys.noGroup")}
          </div>
        </div>
        <div className="lk-tile px-3 py-2">
          <div className="text-fg-3">{t("luchikey.keys.tools")}</div>
          <div className="mt-0.5 truncate text-fg-1">
            {usable.length > 0
              ? formatAppList(
                  usable.map((app) => APP_DISPLAY_NAME[app]),
                  locale,
                )
              : t("luchikey.keys.noTools")}
          </div>
        </div>
        <div className="lk-tile px-3 py-2">
          <div className="flex items-center justify-between gap-2 text-fg-3">
            <span>
              {usage
                ? t("luchikey.keys.todayCost", {
                    amount: formatUsd(usage.todayActualCost, locale),
                  })
                : "—"}
            </span>
            <span>
              {apiKey.expiresAt
                ? t("luchikey.keys.expiresOn", {
                    date: formatDate(apiKey.expiresAt, locale),
                  })
                : t("luchikey.keys.neverExpires")}
            </span>
          </div>
          <LimitLine apiKey={apiKey} ratio={limit} />
        </div>
      </div>
    </article>
  );
}

function LimitLine({
  apiKey,
  ratio,
}: {
  apiKey: RelayApiKey;
  ratio: number | null;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const money = (value: number) => formatUsd(value, locale);
  const text =
    apiKey.rateLimit5h > 0
      ? [
          t("luchikey.keys.limit5h", {
            used: money(apiKey.usage5h),
            limit: money(apiKey.rateLimit5h),
          }),
          apiKey.reset5hAt
            ? t("luchikey.keys.resetAt", {
                time: formatDateTime(apiKey.reset5hAt, locale),
              })
            : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : apiKey.rateLimit1d > 0
        ? t("luchikey.keys.limit1d", {
            used: money(apiKey.usage1d),
            limit: money(apiKey.rateLimit1d),
          })
        : apiKey.rateLimit7d > 0
          ? t("luchikey.keys.limit7d", {
              used: money(apiKey.usage7d),
              limit: money(apiKey.rateLimit7d),
            })
          : apiKey.quota > 0
            ? t("luchikey.keys.quota", {
                used: money(apiKey.quotaUsed),
                limit: money(apiKey.quota),
              })
            : t("luchikey.keys.noLimit");
  return (
    <div className="mt-1">
      <div className="truncate text-fg-1">{text}</div>
      {ratio !== null && (
        <div
          className="lk-meter mt-1"
          data-tone={ratio >= 0.9 ? "warn" : undefined}
        >
          <span
            className={cn("transition-[width]")}
            style={{ width: `${Math.round(ratio * 100)}%` }}
          />
        </div>
      )}
    </div>
  );
}
