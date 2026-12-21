import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink } from "lucide-react";
import { PillButton, SegmentedSwitch } from "@/components/luchikey/kit";
import { EDITION, mapEditionUrlForHost } from "@/config/edition";
import { getPreferredRelayOrigin } from "@/lib/luchikey/relay";
import { settingsApi } from "@/lib/api/settings";
import { groupAllowsImageGeneration } from "@/lib/luchikey/keyTools";
import type { RelayGroup } from "@/lib/api/relayAccount";
import { cn } from "@/lib/utils";
import { CopyValueButton } from "./CopyValueButton";
import { buildClientBlocks } from "./keySnippetBlocks";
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
  /** 是否允许 Codex 原生生图（不传时按 group.allowImageGeneration 推算） */
  allowImageGeneration?: boolean;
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
  cherryBanner,
  effectiveOrigin,
}: ElsewhereSnippetsProps) {
  const { t } = useTranslation();
  const tabs = clientTabsForGroup(group);
  const [client, setClient] = useState<ElsewhereClientId>(() =>
    defaultClientForPlatform(platform, tabs),
  );
  const [shell, setShell] = useState<SnippetShell>(() =>
    defaultShell(typeof navigator === "undefined" ? "" : navigator.userAgent),
  );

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
              console.warn("[luchikey] Failed to open docs URL", error);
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
  const resolvedAllowImage =
    allowImageGeneration ?? groupAllowsImageGeneration(group);
  const blocks = buildClientBlocks(
    activeClient,
    platform,
    endpoints,
    shownKey,
    fullKey,
    shell,
    {
      allowImageGeneration: resolvedAllowImage,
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
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => setClient(id)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") {
                  return;
                }
                event.preventDefault();
                const delta = event.key === "ArrowRight" ? 1 : -1;
                const next = tabs[(idx + delta + tabs.length) % tabs.length];
                setClient(next);
                const buttons =
                  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                    '[role="tab"]',
                  );
                buttons?.[(idx + delta + tabs.length) % tabs.length]?.focus();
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
    </section>
  );
}
