import { useEffect, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Download, ExternalLink, TriangleAlert } from "lucide-react";
import { PillButton, SegmentedSwitch } from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { EDITION, mapEditionUrlForHost } from "@/config/edition";
import { isModelAllowedByList } from "@/lib/api/relayKeyEdit";
import { settingsApi } from "@/lib/api/settings";
import { copyText } from "@/lib/clipboard";
import { reportFrontendError } from "@/lib/frontendLogger";
import { groupAllowsImageGeneration } from "@/lib/luchikey/keyTools";
import { getPreferredRelayOrigin } from "@/lib/luchikey/relay";
import { toast } from "@/lib/toast";
import type { RelayGroup } from "@/lib/api/relayAccount";
import { cn } from "@/lib/utils";
import { CopyValueButton } from "./CopyValueButton";
import {
  CODEX_ASTRA_MODEL,
  buildClientBlocks,
  buildCodexCatalogJson,
  type CodexCatalogMode,
  type CodexTransportMode,
} from "./keySnippetBlocks";
import {
  clientTabsForGroup,
  defaultClientForPlatform,
  type ElsewhereClientId,
} from "./keySnippetClients";
import {
  defaultShell,
  type KeyEndpoints,
  type SnippetShell,
} from "./keySnippets";

const SHELLS: readonly SnippetShell[] = ["powershell", "cmd", "bash"];

interface ElsewhereSnippetsProps {
  group: RelayGroup | null | undefined;
  platform: string;
  endpoints: KeyEndpoints;
  /** 完整的 Key（复制用） */
  fullKey: string;
  /** 显示的 Key（打码的或完整的） */
  shownKey: string;
  /** 是否允许 Codex / Image API 生图（不传时按 group.allowImageGeneration 推算） */
  allowImageGeneration?: boolean;
  /** Key 的模型白名单（用于过滤默认示例模型与 OpenCode 目录） */
  allowedModels?: readonly string[];
  /** 已实测返回的可用模型列表（如有） */
  verifiedModels?: readonly string[];
  /** WebSocket 探测结果（false 时提示切换 HTTP 模式） */
  wsProbeOk?: boolean | null;
  /** Cherry Studio 页签顶部的一键导入横幅 */
  cherryBanner?: ReactNode;
  /** 当前生效的中转站镜像域名 */
  effectiveOrigin?: string | null;
}

export function ElsewhereSnippets({
  group,
  platform,
  endpoints,
  fullKey,
  shownKey,
  allowImageGeneration,
  allowedModels = [],
  verifiedModels,
  wsProbeOk,
  cherryBanner,
  effectiveOrigin,
}: ElsewhereSnippetsProps) {
  const { t } = useTranslation();
  const idPrefix = useId();
  const panelId = `${idPrefix}-panel`;
  const resolvedAllowImage =
    allowImageGeneration ?? groupAllowsImageGeneration(group);
  const tabs = clientTabsForGroup(group, {
    allowImageGeneration: resolvedAllowImage,
  });
  const [client, setClient] = useState<ElsewhereClientId>(() =>
    defaultClientForPlatform(platform, tabs),
  );
  const [shell, setShell] = useState<SnippetShell>(() =>
    defaultShell(typeof navigator === "undefined" ? "" : navigator.userAgent),
  );
  const [codexTransport, setCodexTransport] =
    useState<CodexTransportMode>("ws");
  const [preferAstra, setPreferAstra] = useState(false);
  const [codexCatalogMode, setCodexCatalogMode] =
    useState<CodexCatalogMode>("remote");

  useEffect(() => {
    setClient((current) =>
      tabs.includes(current)
        ? current
        : defaultClientForPlatform(platform, tabs),
    );
  }, [platform, tabs]);

  if (!group) {
    return (
      <p className="m-0 rounded-[14px] bg-[var(--lk-fill)] px-3.5 py-2.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
        {t("luchikey.keyTools.elsewhere.noGroupNote")}
      </p>
    );
  }

  if (group.platform.trim().toLowerCase() === "typesafe") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[14px] bg-[var(--lk-fill)] px-3.5 py-2.5">
        <p className="m-0 min-w-[180px] flex-1 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
          {t("luchikey.keyTools.elsewhere.typesafeNote")}
        </p>
        <PillButton
          type="button"
          variant="outline"
          size="sm"
          icon={ExternalLink}
          onClick={() => {
            const docsUrl = mapEditionUrlForHost(
              EDITION.docsUrl,
              effectiveOrigin ?? getPreferredRelayOrigin(),
            );
            void settingsApi.openExternal(docsUrl).catch((error) => {
              reportFrontendError("ElsewhereSnippets.openDocs", error);
              toast.error(
                t("luchikey.keyTools.elsewhere.openDocsFailed", {
                  defaultValue: "无法打开文档链接，请稍后重试",
                }),
              );
            });
          }}
        >
          {t("luchikey.keyTools.elsewhere.typesafeDocs")}
        </PillButton>
      </div>
    );
  }

  const activeClient = tabs.includes(client)
    ? client
    : defaultClientForPlatform(platform, tabs);
  const astraAllowed =
    platform === "openai" &&
    isModelAllowedByList(CODEX_ASTRA_MODEL, allowedModels);

  const handleDownloadCatalog = async () => {
    const hasAllowlist = Boolean(allowedModels?.some((m) => m.trim()));
    const verifiedFiltered =
      verifiedModels && verifiedModels.length > 0
        ? verifiedModels.filter((m) => isModelAllowedByList(m, allowedModels))
        : [];
    const concreteAllowed = hasAllowlist
      ? (allowedModels ?? [])
          .map((m) => m.trim())
          .filter((m) => m !== "" && !m.includes("*"))
      : [];
    const catalogModels =
      verifiedFiltered.length > 0
        ? verifiedFiltered
        : concreteAllowed.length > 0
          ? concreteAllowed
          : undefined;
    const content = buildCodexCatalogJson(catalogModels);
    try {
      if (
        typeof Blob !== "undefined" &&
        typeof URL !== "undefined" &&
        typeof URL.createObjectURL === "function"
      ) {
        const blob = new Blob([content], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = "codex-models.json";
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast.success(t("luchikey.keyTools.elsewhere.catalogDownloaded"));
        return;
      }
      await copyText(content);
      toast.success(t("luchikey.keyTools.elsewhere.catalogDownloaded"));
    } catch {
      try {
        await copyText(content);
        toast.success(t("luchikey.keyTools.elsewhere.catalogDownloaded"));
        return;
      } catch {
        // fall through to error toast
      }
      toast.error(t("luchikey.keyTools.elsewhere.catalogDownloadFailed"));
    }
  };

  const blocks = buildClientBlocks(
    activeClient,
    platform,
    endpoints,
    shownKey,
    fullKey,
    shell,
    {
      allowImageGeneration: resolvedAllowImage,
      allowedModels,
      verifiedModels,
      codexTransport,
      codexModel: preferAstra && astraAllowed ? CODEX_ASTRA_MODEL : undefined,
      codexCatalogMode,
      labels: {
        envVars: t("luchikey.keyTools.elsewhere.blockLabels.envVars", {
          defaultValue: "环境变量",
        }),
        codexAuthLegacy: t(
          "luchikey.keyTools.elsewhere.blockLabels.codexAuthLegacy",
          { defaultValue: "auth.json（旧版兼容）" },
        ),
        tempUseOnly: t("luchikey.keyTools.elsewhere.blockLabels.tempUseOnly", {
          defaultValue: "只是临时用",
        }),
        geminiModelComment: t(
          "luchikey.keyTools.elsewhere.blockLabels.geminiModelComment",
          { defaultValue: "可换成其他 Gemini 模型" },
        ),
        curlListModels: t(
          "luchikey.keyTools.elsewhere.blockLabels.curlListModels",
          { defaultValue: "curl 测试（列出模型）" },
        ),
        curlChat: t("luchikey.keyTools.elsewhere.blockLabels.curlChat", {
          defaultValue: "curl 对话",
        }),
        pythonSdk: t("luchikey.keyTools.elsewhere.blockLabels.pythonSdk", {
          defaultValue: "Python（openai SDK）",
        }),
        nodeSdk: t("luchikey.keyTools.elsewhere.blockLabels.nodeSdk", {
          defaultValue: "Node.js（openai SDK）",
        }),
        codexQuickSetup: t(
          "luchikey.keyTools.elsewhere.blockLabels.codexQuickSetup",
        ),
        imageSummary: t("luchikey.keyTools.elsewhere.blockLabels.imageSummary"),
        imageCurl: t("luchikey.keyTools.elsewhere.blockLabels.imageCurl"),
        imagePython: t("luchikey.keyTools.elsewhere.blockLabels.imagePython"),
        imageNode: t("luchikey.keyTools.elsewhere.blockLabels.imageNode"),
      },
    },
  );
  const usesShell = blocks.some((block) => block.usesShell);

  return (
    <section
      aria-label={t("luchikey.keyTools.elsewhere.snippets")}
      className="flex flex-col gap-2.5"
    >
      <h3 className="m-0 text-[13px] font-semibold leading-[18px] text-[var(--lk-ink-2)]">
        {t("luchikey.keyTools.elsewhere.snippets")}
      </h3>
      <div
        role="tablist"
        aria-label={t("luchikey.keyTools.elsewhere.snippets")}
        className="flex flex-wrap gap-1.5"
      >
        {tabs.map((id, idx) => {
          const selected = id === activeClient;
          return (
            <button
              key={id}
              id={`${idPrefix}-tab-${id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={selected ? 0 : -1}
              onClick={() => setClient(id)}
              onKeyDown={(event) => {
                let nextIdx = -1;
                if (event.key === "ArrowRight") {
                  nextIdx = (idx + 1) % tabs.length;
                } else if (event.key === "ArrowLeft") {
                  nextIdx = (idx - 1 + tabs.length) % tabs.length;
                } else if (event.key === "Home") {
                  nextIdx = 0;
                } else if (event.key === "End") {
                  nextIdx = tabs.length - 1;
                }
                if (nextIdx < 0) return;
                event.preventDefault();
                setClient(tabs[nextIdx]);
                const buttons =
                  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                    '[role="tab"]',
                  );
                buttons?.[nextIdx]?.focus();
              }}
              className={cn(
                "inline-flex h-7 items-center rounded-full border px-2.5 text-[12px] font-semibold motion-safe:transition-colors",
                selected
                  ? "border-[var(--lk-link)] bg-[var(--lk-selected)] text-[var(--lk-ink-1)]"
                  : "border-[var(--lk-line)] bg-[var(--lk-fill)] text-[var(--lk-ink-2)] hover:text-[var(--lk-ink-1)]",
              )}
            >
              {t(`luchikey.keyTools.elsewhere.clients.${id}`)}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={panelId}
        aria-labelledby={`${idPrefix}-tab-${activeClient}`}
        className="flex flex-col gap-2.5"
      >
        {activeClient === "codex" && (
          <div
            data-testid="lk-codex-options"
            className="flex flex-col gap-2 rounded-[14px] border border-[var(--lk-line)] bg-[var(--lk-page)] p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedSwitch<CodexTransportMode>
                ariaLabel={t("luchikey.keyTools.elsewhere.codexTransportLabel")}
                value={codexTransport}
                onChange={setCodexTransport}
                options={[
                  {
                    value: "ws",
                    label: t("luchikey.keyTools.elsewhere.codexWs"),
                  },
                  {
                    value: "http",
                    label: t("luchikey.keyTools.elsewhere.codexHttp"),
                  },
                ]}
              />
              <div className="flex flex-wrap items-center gap-2">
                <SegmentedSwitch<CodexCatalogMode>
                  ariaLabel={t(
                    "luchikey.keyTools.elsewhere.codexCatalogLabel",
                    {
                      defaultValue: "Codex 模型目录来源",
                    },
                  )}
                  value={codexCatalogMode}
                  onChange={setCodexCatalogMode}
                  options={[
                    {
                      value: "remote",
                      label: t(
                        "luchikey.keyTools.elsewhere.codexCatalogRemote",
                      ),
                    },
                    {
                      value: "file",
                      label: t("luchikey.keyTools.elsewhere.codexCatalogLocal"),
                    },
                  ]}
                />
                <PillButton
                  type="button"
                  variant="outline"
                  size="sm"
                  icon={Download}
                  onClick={() => void handleDownloadCatalog()}
                >
                  {t("luchikey.keyTools.elsewhere.downloadCatalog")}
                </PillButton>
              </div>
            </div>
            {astraAllowed && (
              <label className="flex cursor-pointer items-center gap-2 text-[12px] font-medium text-[var(--lk-ink-2)]">
                <Checkbox
                  checked={preferAstra}
                  onCheckedChange={(checked) =>
                    setPreferAstra(checked === true)
                  }
                />
                <span>{t("luchikey.keyTools.elsewhere.codexAstraToggle")}</span>
              </label>
            )}
            {wsProbeOk === false && codexTransport === "ws" && (
              <p className="m-0 flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--lk-status-warn-fg)]">
                <TriangleAlert
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0"
                />
                <span>{t("luchikey.keyTools.elsewhere.wsUnavailable")}</span>
              </p>
            )}
          </div>
        )}

        {usesShell && (
          <SegmentedSwitch
            ariaLabel={t("luchikey.keyTools.elsewhere.shell")}
            value={shell}
            onChange={setShell}
            options={SHELLS.map((id) => ({
              value: id,
              label: t(`luchikey.keyTools.elsewhere.shells.${id}`),
            }))}
            className="self-start"
          />
        )}

        {activeClient === "cherryStudio" && cherryBanner}

        <div className="flex flex-col gap-2.5">
          {blocks.map((block) => (
            <div key={block.id} className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[12px] font-semibold text-[var(--lk-ink-2)]">
                  {block.title}
                </span>
                {block.filePath && (
                  <span className="font-mono text-[11px] text-[var(--lk-ink-3)]">
                    {block.filePath}
                  </span>
                )}
              </div>
              <div className="relative">
                <pre
                  data-testid="lk-key-snippet"
                  aria-label={block.title}
                  className="m-0 max-h-[200px] overflow-auto whitespace-pre rounded-[14px] border border-[var(--lk-line)] bg-[var(--lk-fill)] py-3 pe-12 ps-3.5 font-mono text-[12.5px] leading-5 text-[var(--lk-ink-1)]"
                >
                  {block.code}
                </pre>
                <div className="absolute end-2 top-2">
                  <CopyValueButton
                    value={block.copyCode}
                    secret
                    label={t("luchikey.keyTools.elsewhere.copySnippet")}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>

        <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
          {t(`luchikey.keyTools.elsewhere.clientHints.${activeClient}`)}
        </p>
      </div>
    </section>
  );
}
