import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Code2, Copy } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  PillButton,
  SegmentedSwitch,
} from "@/components/luchikey/kit";
import { relayApiBase } from "@/components/luchikey/keys/keySnippets";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { copyText } from "@/lib/clipboard";
import { resolveEffectiveRelayBaseUrl } from "@/lib/luchikey/relay";
import { toast } from "@/lib/toast";
import { usePublicSettings, useRelayStatus } from "../account/queries";
import pythonTemplate from "./usage_records.py?raw";

type ExampleTab = "curl" | "json" | "csv" | "python";

const PARAMS = ["start_time", "end_time", "limit", "cursor", "format"] as const;

const RECONCILE_ITEMS = [
  "availability",
  "regional",
  "delays",
  "overlap",
  "settlement",
  "retention",
] as const;

function withV1(base: string): string {
  const clean = base.replace(/\/+$/, "");
  return clean.endsWith("/v1") ? clean : `${clean}/v1`;
}

function shellEscapeSingle(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function hourWindowIso(now = new Date()): { start: string; end: string } {
  const endMs = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    now.getUTCHours(),
    0,
    0,
    0,
  );
  const startMs = endMs - 3_600_000;
  return {
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
  };
}

/**
 * 「用量 API」说明对话框：展示 /v1/usage/records 地址、参数表、curl/JSON/CSV/Python 示例与对账说明。
 */
export function UsageApiGuideDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const settings = usePublicSettings();
  const status = useRelayStatus();
  const [tab, setTab] = useState<ExampleTab>("curl");

  const rawBase = relayApiBase(settings.data?.apiBaseUrl);
  const effectiveBase =
    resolveEffectiveRelayBaseUrl(rawBase, status.data?.effectiveOrigin) ??
    rawBase;
  const recordsUrl = `${withV1(effectiveBase)}/usage/records`;
  const { start, end } = useMemo(() => hourWindowIso(), [open]);

  const curlCode = [
    `curl --fail-with-body -sS -G ${shellEscapeSingle(recordsUrl)} \\`,
    `  -H "Authorization: Bearer $LUCHIKEY_API_KEY" \\`,
    `  --data-urlencode 'start_time=${start}' \\`,
    `  --data-urlencode 'end_time=${end}'`,
  ].join("\n");

  const csvCode = [
    `curl --fail-with-body -sS -G ${shellEscapeSingle(recordsUrl)} \\`,
    `  -H "Authorization: Bearer $LUCHIKEY_API_KEY" \\`,
    `  --data-urlencode 'start_time=${start}' \\`,
    `  --data-urlencode 'end_time=${end}' \\`,
    `  --data-urlencode 'format=csv' \\`,
    `  -D usage.headers -o usage.csv`,
  ].join("\n");

  const jsonCode = JSON.stringify(
    {
      object: "list",
      data: [
        {
          id: 1001,
          request_id: "req_01J...",
          model: "claude-sonnet-5-5",
          input_tokens: 1200,
          output_tokens: 340,
          actual_cost: 0.0087,
          net_actual_cost: 0.0087,
          created_at: start,
        },
      ],
      has_more: false,
      next_cursor: null,
      start_time: start,
      end_time: end,
    },
    null,
    2,
  );

  const pythonCode = pythonTemplate.replace(
    'os.environ["LUCHIKEY_USAGE_URL"]',
    `os.environ.get("LUCHIKEY_USAGE_URL", ${JSON.stringify(recordsUrl)})`,
  );

  const activeCode =
    tab === "curl"
      ? curlCode
      : tab === "json"
        ? jsonCode
        : tab === "csv"
          ? csvCode
          : pythonCode;

  const copy = async (text: string) => {
    try {
      await copyText(text);
      toast.success(t("luchikey.usage.detail.copied"));
    } catch {
      toast.error(t("luchikey.usage.detail.copyFailed"));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[720px]">
        <DialogHeading
          icon={Code2}
          tone="blue"
          title={t("luchikey.usageApi.title")}
          description={t("luchikey.usageApi.intro")}
        />
        <div className="flex max-h-[min(70vh,640px)] flex-col gap-4 overflow-y-auto px-7 py-3 text-[12.5px] leading-5 text-[var(--lk-ink-2)]">
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-bold text-[var(--lk-ink-3)]">
              {t("luchikey.usageApi.endpointLabel")}
            </span>
            <div className="flex items-center justify-between gap-2 rounded-[12px] bg-[var(--lk-fill)] px-3 py-2">
              <code className="lk-num min-w-0 truncate font-mono text-[12px] text-[var(--lk-ink-1)]">
                {`GET ${recordsUrl}`}
              </code>
              <PillButton
                size="sm"
                variant="ghost"
                icon={Copy}
                onClick={() => void copy(recordsUrl)}
              >
                {t("luchikey.usage.detail.copy")}
              </PillButton>
            </div>
            <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.usageApi.auth")}
            </p>
          </div>

          <section className="flex flex-col gap-1.5">
            <h3 className="m-0 text-[12.5px] font-extrabold text-[var(--lk-ink-1)]">
              {t("luchikey.usageApi.parameters")}
            </h3>
            <div className="overflow-x-auto rounded-[12px] border border-[var(--lk-line)]">
              <table className="w-full border-collapse text-start text-[12px]">
                <thead>
                  <tr className="border-b border-[var(--lk-line)] bg-[var(--lk-fill)]">
                    <th className="px-3 py-1.5 font-semibold text-[var(--lk-ink-3)]">
                      {t("luchikey.usageApi.name")}
                    </th>
                    <th className="px-3 py-1.5 font-semibold text-[var(--lk-ink-3)]">
                      {t("luchikey.usageApi.description")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {PARAMS.map((param) => (
                    <tr
                      key={param}
                      className="border-b border-[var(--lk-line)] last:border-b-0"
                    >
                      <td className="px-3 py-1.5 font-mono text-[11.5px] text-[var(--lk-ink-1)]">
                        {param}
                      </td>
                      <td className="px-3 py-1.5 text-[var(--lk-ink-2)]">
                        {t(`luchikey.usageApi.params.${param}`)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="flex flex-col gap-2">
            <SegmentedSwitch<ExampleTab>
              ariaLabel={t("luchikey.usageApi.title")}
              value={tab}
              onChange={setTab}
              options={[
                { value: "curl", label: "curl" },
                { value: "json", label: t("luchikey.usageApi.examples.json") },
                { value: "csv", label: "CSV" },
                { value: "python", label: "Python" },
              ]}
            />
            {(tab === "curl" || tab === "csv") && (
              <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
                {t("luchikey.usageApi.curlWindowsNote", {
                  defaultValue:
                    "命令示例适用于 macOS / Linux（bash/zsh）；Windows 请在 Git Bash / WSL 中运行，或在 PowerShell 中改用 curl.exe 与 $env:LUCHIKEY_API_KEY。",
                })}
              </p>
            )}
            {tab === "csv" && (
              <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
                {t("luchikey.usageApi.csvHelp")}
              </p>
            )}
            {tab === "python" && (
              <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
                {t("luchikey.usageApi.pythonHelp")}
              </p>
            )}
            <div className="relative">
              <pre className="m-0 max-h-[300px] overflow-auto rounded-[12px] bg-[var(--lk-fill)] p-3 pe-16 font-mono text-[11.5px] leading-4 text-[var(--lk-ink-1)]">
                {activeCode}
              </pre>
              <div className="absolute right-2 top-2">
                <PillButton
                  size="sm"
                  variant="outline"
                  icon={Copy}
                  onClick={() => void copy(activeCode)}
                >
                  {t("luchikey.usage.detail.copy")}
                </PillButton>
              </div>
            </div>
          </section>

          <section className="flex flex-col gap-1">
            <h3 className="m-0 text-[12.5px] font-extrabold text-[var(--lk-ink-1)]">
              {t("luchikey.usageApi.matchTitle")}
            </h3>
            <p className="m-0">{t("luchikey.usageApi.match")}</p>
            <p className="m-0 text-[var(--lk-ink-3)]">
              {t("luchikey.usageApi.exceptions")}
            </p>
          </section>

          <section className="flex flex-col gap-1">
            <h3 className="m-0 text-[12.5px] font-extrabold text-[var(--lk-ink-1)]">
              {t("luchikey.usageApi.reconcileTitle")}
            </h3>
            <ul className="m-0 flex list-disc flex-col gap-1 ps-5">
              {RECONCILE_ITEMS.map((item) => (
                <li key={item}>{t(`luchikey.usageApi.${item}`)}</li>
              ))}
            </ul>
          </section>
        </div>
        <DialogActions>
          <PillButton variant="muted" onClick={() => onOpenChange(false)}>
            {t("luchikey.usageApi.close")}
          </PillButton>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}
