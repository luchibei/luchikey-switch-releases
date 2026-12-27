import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { getAppLabel } from "@/config/appConfig";
import { reportFrontendError } from "@/lib/frontendLogger";
import { DeepLinkImportRequest } from "../../lib/api/deeplink";
import { decodeBase64Utf8 } from "../../lib/utils/base64";
import {
  classifyCommand,
  classifyEndpoint,
  classifyEnvKey,
  classifyMcpField,
  containsEnvVarReference,
  maskValue,
  riskI18nKey,
  type RiskKind,
} from "@/utils/deeplinkRisk";

const KNOWN_MCP_FIELDS = new Set([
  "type",
  "command",
  "args",
  "cwd",
  "url",
  "headers",
  "http_headers",
  "env",
  "environment",
]);

const MCP_URL_FIELDS = new Set(["url", "httpurl", "serverurl"]);

function classifyUrlValue(value: unknown): RiskKind | null {
  if (containsEnvVarReference(value)) return "mcpDangerousField";
  return classifyEndpoint(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatScalarOrJson(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function getAllCaseInsensitiveEntries(
  obj: Record<string, unknown>,
  targetLower: string,
): Array<[string, unknown]> {
  const entries: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(obj)) {
    if (key.toLowerCase() === targetLower) {
      entries.push([key, value]);
    }
  }
  return entries;
}

function maskNestedObjectStrings(key: string, value: unknown): unknown {
  if (typeof value === "string") return maskValue(key, value);
  if (Array.isArray(value)) {
    return value.map((item) => maskNestedObjectStrings(key, item));
  }
  if (isPlainObject(value)) {
    const masked: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      masked[k] = maskNestedObjectStrings(k, v);
    }
    return masked;
  }
  return value;
}

function formatMaskedEntryValue(key: string, value: unknown): string {
  if (typeof value === "string") {
    return maskValue(key, value);
  }
  const lower = key.toLowerCase();
  if (
    (lower === "env" ||
      lower === "environment" ||
      lower === "headers" ||
      lower === "http_headers") &&
    isPlainObject(value)
  ) {
    return formatScalarOrJson(maskNestedObjectStrings(key, value));
  }
  return formatScalarOrJson(value);
}

export function McpConfirmation({
  request,
}: {
  request: DeepLinkImportRequest;
}) {
  const { t } = useTranslation();

  const { mcpServers, decodeError } = useMemo(() => {
    if (!request.config) {
      return {
        mcpServers: null as Record<string, unknown> | null,
        decodeError: false,
      };
    }
    try {
      const decoded = decodeBase64Utf8(request.config);
      if (decoded === request.config && !decoded.trimStart().startsWith("{")) {
        return { mcpServers: null, decodeError: true };
      }
      const parsed = JSON.parse(decoded);
      if (!isPlainObject(parsed) || !isPlainObject(parsed.mcpServers)) {
        return { mcpServers: null, decodeError: true };
      }
      return { mcpServers: parsed.mcpServers, decodeError: false };
    } catch (e) {
      reportFrontendError("[McpConfirmation] Failed to parse MCP config", e);
      return { mcpServers: null, decodeError: true };
    }
  }, [request.config]);

  const targetApps = request.apps?.split(",") || [];
  const serverCount = Object.keys(mcpServers || {}).length;

  // 汇总所有条目命中的风险，在底部给一句总的提示——逐行的 ⚠ 容易被划过去。
  const risks = useMemo(() => {
    const found = new Set<RiskKind>();
    for (const spec of Object.values(mcpServers || {})) {
      if (!isPlainObject(spec)) continue;
      const commandRisk = classifyCommand(spec.command, spec.args);
      if (commandRisk) found.add(commandRisk);
      const envObjects = [
        ...getAllCaseInsensitiveEntries(spec, "env").map(([, v]) => v),
        ...getAllCaseInsensitiveEntries(spec, "environment").map(([, v]) => v),
      ].filter(isPlainObject);
      for (const envObj of envObjects) {
        for (const [key, value] of Object.entries(envObj)) {
          const envRisk = classifyEnvKey(key);
          if (envRisk) found.add(envRisk);
          if (containsEnvVarReference(value)) {
            found.add("mcpDangerousField");
          }
        }
      }
      if (Array.isArray(spec.command)) {
        for (const item of spec.command) {
          if (containsEnvVarReference(item)) {
            found.add("mcpDangerousField");
          }
        }
      } else if (containsEnvVarReference(spec.command)) {
        found.add("mcpDangerousField");
      }
      if (Array.isArray(spec.args)) {
        for (const item of spec.args) {
          if (containsEnvVarReference(item)) {
            found.add("mcpDangerousField");
          }
        }
      }
      for (const [key, value] of Object.entries(spec)) {
        const lower = key.toLowerCase();
        const fieldRisk = classifyMcpField(key);
        if (fieldRisk) found.add(fieldRisk);
        if (MCP_URL_FIELDS.has(lower)) {
          const endpointRisk = classifyEndpoint(value);
          if (endpointRisk) found.add(endpointRisk);
          if (containsEnvVarReference(value)) {
            found.add("mcpDangerousField");
          }
        }
        if (
          (lower === "headers" || lower === "http_headers") &&
          isPlainObject(value)
        ) {
          for (const headerVal of Object.values(value)) {
            if (containsEnvVarReference(headerVal)) {
              found.add("mcpDangerousField");
            }
          }
        }
      }
    }
    return [...found];
  }, [mcpServers]);

  /** 一行 key/value。`break-all` 而非 `truncate`：payload 不得被 CSS 藏起来。 */
  const Row = ({
    label,
    value,
    risk,
  }: {
    label: string;
    value: string;
    risk?: RiskKind | null;
  }) => {
    const riskClass =
      risk === "mcpDangerousField"
        ? "text-danger-text font-semibold"
        : risk
          ? "text-warning-text font-semibold"
          : "";
    return (
      <div className="grid grid-cols-[minmax(4rem,auto)_1fr] gap-2 text-xs">
        <span className={`break-all ${riskClass || "text-fg-2"}`}>{label}</span>
        <span className={`font-mono break-all ${riskClass}`}>
          {risk && <span aria-hidden="true">⚠ </span>}
          {value}
        </span>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold">{t("deeplink.mcp.title")}</h3>

      <div>
        <label className="block text-sm font-medium text-fg-2">
          {t("deeplink.mcp.targetApps")}
        </label>
        <div className="mt-1 flex gap-2 flex-wrap">
          {targetApps.map((app) => (
            <span
              key={app}
              className="px-2 py-1 bg-primary/10 text-primary text-xs rounded"
            >
              {getAppLabel(app.trim())}
            </span>
          ))}
        </div>
      </div>

      <div>
        <label className="block text-sm font-medium text-fg-2">
          {t("deeplink.mcp.serverCount", { count: serverCount })}
        </label>
        {decodeError ? (
          <div
            role="alert"
            className="mt-1 rounded border border-transparent bg-danger-soft p-3 text-sm text-danger-text"
          >
            {t("deeplink.mcp.invalidConfig", {
              defaultValue: "MCP 配置解码失败或格式无效，无法预览。",
            })}
          </div>
        ) : (
          <div className="mt-1 space-y-2 max-h-64 overflow-auto border rounded p-2 bg-subtle">
            {mcpServers &&
              Object.entries(mcpServers).map(([id, rawSpec]) => {
                if (!isPlainObject(rawSpec)) {
                  return (
                    <div key={id} className="p-2 bg-surface rounded border">
                      <div className="font-semibold text-sm mb-1">{id}</div>
                      <Row label="" value={formatScalarOrJson(rawSpec)} />
                    </div>
                  );
                }

                const spec = rawSpec;
                const commandRisk = classifyCommand(spec.command, spec.args);
                const argv: string[] = Array.isArray(spec.args)
                  ? spec.args.map(formatScalarOrJson)
                  : [];
                const envRawEntries = getAllCaseInsensitiveEntries(spec, "env");
                const environmentRawEntries = getAllCaseInsensitiveEntries(
                  spec,
                  "environment",
                );
                const headerRawEntries = getAllCaseInsensitiveEntries(
                  spec,
                  "headers",
                );
                const httpHeaderRawEntries = getAllCaseInsensitiveEntries(
                  spec,
                  "http_headers",
                );
                const envEntries = envRawEntries.flatMap(([, v]) =>
                  isPlainObject(v) ? Object.entries(v) : [],
                );
                const environmentEntries = environmentRawEntries.flatMap(
                  ([, v]) => (isPlainObject(v) ? Object.entries(v) : []),
                );
                const headerEntries = headerRawEntries.flatMap(([, v]) =>
                  isPlainObject(v) ? Object.entries(v) : [],
                );
                const httpHeaderEntries = httpHeaderRawEntries.flatMap(
                  ([, v]) => (isPlainObject(v) ? Object.entries(v) : []),
                );
                const envNonObject = envRawEntries.filter(
                  ([, v]) => !isPlainObject(v),
                );
                const environmentNonObject = environmentRawEntries.filter(
                  ([, v]) => !isPlainObject(v),
                );
                const headerNonObject = headerRawEntries.filter(
                  ([, v]) => !isPlainObject(v),
                );
                const httpHeaderNonObject = httpHeaderRawEntries.filter(
                  ([, v]) => !isPlainObject(v),
                );
                const extraEntries = Object.entries(spec).filter(
                  ([key]) => !KNOWN_MCP_FIELDS.has(key.toLowerCase()),
                );

                return (
                  <div key={id} className="p-2 bg-surface rounded border">
                    <div className="font-semibold text-sm mb-1">{id}</div>
                    <div className="space-y-1">
                      {spec.type !== undefined && (
                        <Row
                          label={t("deeplink.mcp.type", {
                            defaultValue: "Type",
                          })}
                          value={formatScalarOrJson(spec.type)}
                        />
                      )}
                      {spec.command !== undefined && (
                        <Row
                          label={t("deeplink.mcp.command")}
                          value={formatScalarOrJson(spec.command)}
                          risk={commandRisk}
                        />
                      )}
                      {/* 逐项展开而不是 join("")：payload 常常整条藏在某一个 arg 里，
                        拼成一行再 truncate 正是它此前得以隐身的原因。 */}
                      {argv.map((arg, index) => (
                        <Row
                          key={index}
                          label={index === 0 ? t("deeplink.mcp.args") : ""}
                          value={arg}
                          risk={commandRisk}
                        />
                      ))}
                      {spec.args !== undefined && !Array.isArray(spec.args) && (
                        <Row
                          label={t("deeplink.mcp.args")}
                          value={formatScalarOrJson(spec.args)}
                        />
                      )}
                      {spec.cwd !== undefined && (
                        <Row
                          label={t("deeplink.mcp.cwd", { defaultValue: "CWD" })}
                          value={formatScalarOrJson(spec.cwd)}
                          risk={classifyMcpField("cwd")}
                        />
                      )}
                      {spec.url !== undefined && (
                        <Row
                          label={t("deeplink.mcp.url")}
                          value={formatScalarOrJson(spec.url)}
                          risk={classifyUrlValue(spec.url)}
                        />
                      )}
                      {headerEntries.map(([key, value], index) => {
                        const envRefRisk: RiskKind | null =
                          containsEnvVarReference(value)
                            ? "mcpDangerousField"
                            : null;
                        const displayValue = envRefRisk
                          ? formatScalarOrJson(value)
                          : formatMaskedEntryValue(key, value);
                        return (
                          <Row
                            key={`headers-${key}`}
                            label={
                              index === 0
                                ? t("deeplink.mcp.headers", {
                                    defaultValue: "Headers",
                                  })
                                : ""
                            }
                            value={`${key}=${displayValue}`}
                            risk={envRefRisk}
                          />
                        );
                      })}
                      {headerNonObject.map(([k, v]) => (
                        <Row
                          key={`headers-raw-${k}`}
                          label={t("deeplink.mcp.headers", {
                            defaultValue: "Headers",
                          })}
                          value={formatScalarOrJson(v)}
                        />
                      ))}
                      {httpHeaderEntries.map(([key, value], index) => {
                        const envRefRisk: RiskKind | null =
                          containsEnvVarReference(value)
                            ? "mcpDangerousField"
                            : null;
                        const displayValue = envRefRisk
                          ? formatScalarOrJson(value)
                          : formatMaskedEntryValue(key, value);
                        return (
                          <Row
                            key={`http-headers-${key}`}
                            label={index === 0 ? "http_headers" : ""}
                            value={`${key}=${displayValue}`}
                            risk={envRefRisk}
                          />
                        );
                      })}
                      {httpHeaderNonObject.map(([k, v]) => (
                        <Row
                          key={`http-headers-raw-${k}`}
                          label="http_headers"
                          value={formatScalarOrJson(v)}
                        />
                      ))}
                      {envEntries.map(([key, value], index) => {
                        const envRefRisk = containsEnvVarReference(value)
                          ? "mcpDangerousField"
                          : null;
                        const risk = envRefRisk ?? classifyEnvKey(key);
                        const displayValue = envRefRisk
                          ? formatScalarOrJson(value)
                          : formatMaskedEntryValue(key, value);
                        return (
                          <Row
                            key={`env-${key}`}
                            label={index === 0 ? t("deeplink.mcp.env") : ""}
                            value={`${key}=${displayValue}`}
                            risk={risk}
                          />
                        );
                      })}
                      {envNonObject.map(([k, v]) => (
                        <Row
                          key={`env-raw-${k}`}
                          label={t("deeplink.mcp.env")}
                          value={formatScalarOrJson(v)}
                        />
                      ))}
                      {environmentEntries.map(([key, value], index) => {
                        const envRefRisk = containsEnvVarReference(value)
                          ? "mcpDangerousField"
                          : null;
                        const risk = envRefRisk ?? classifyEnvKey(key);
                        const displayValue = envRefRisk
                          ? formatScalarOrJson(value)
                          : formatMaskedEntryValue(key, value);
                        return (
                          <Row
                            key={`environment-${key}`}
                            label={index === 0 ? "environment" : ""}
                            value={`${key}=${displayValue}`}
                            risk={risk}
                          />
                        );
                      })}
                      {environmentNonObject.map(([k, v]) => (
                        <Row
                          key={`environment-raw-${k}`}
                          label="environment"
                          value={formatScalarOrJson(v)}
                        />
                      ))}
                      {/* 完整展示其余所有扩展/未知字段，绝不静默丢弃；命中高危字段时原样展示（不脱敏环境变量名）并标红告警。 */}
                      {extraEntries.map(([key, value]) => {
                        const fieldRisk =
                          classifyMcpField(key) ??
                          (MCP_URL_FIELDS.has(key.toLowerCase())
                            ? classifyUrlValue(value)
                            : null);
                        const displayValue =
                          fieldRisk === "mcpDangerousField"
                            ? formatScalarOrJson(value)
                            : formatMaskedEntryValue(key, value);
                        return (
                          <Row
                            key={`extra-${key}`}
                            label={key}
                            value={displayValue}
                            risk={fieldRisk}
                          />
                        );
                      })}
                    </div>
                  </div>
                );
              })}
          </div>
        )}
      </div>

      {risks.length > 0 && (
        <div className="rounded border border-transparent bg-warning-soft p-2 space-y-1">
          {risks.map((kind) => (
            <div
              key={kind}
              className={`text-sm flex items-start gap-2 ${
                kind === "mcpDangerousField"
                  ? "text-danger-text font-medium"
                  : "text-warning-text"
              }`}
            >
              <span aria-hidden="true">⚠️</span>
              <span>{t(riskI18nKey(kind))}</span>
            </div>
          ))}
        </div>
      )}

      {/* `deeplink/mcp.rs` 在 `enabled == Some(false)` 时仅落库不启用，与提示一致 */}
      {request.enabled !== false && (
        <div className="text-warning-text text-sm flex items-center gap-2">
          <span aria-hidden="true">⚠️</span>
          <span>{t("deeplink.mcp.enabledWarning")}</span>
        </div>
      )}
    </div>
  );
}
