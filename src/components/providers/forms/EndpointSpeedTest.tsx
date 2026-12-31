import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Zap, Loader2, Plus, X, AlertCircle, Save } from "lucide-react";
import type { AppId } from "@/lib/api";
import { vscodeApi } from "@/lib/api/vscode";
import { Button, IconButton } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FullScreenPanel } from "@/components/common/FullScreenPanel";
import type { CustomEndpoint, EndpointCandidate } from "@/types";
import { reportFrontendError } from "@/lib/frontendLogger";
import { isImeComposing } from "@/utils/domUtils";
import { extractErrorMessage } from "@/utils/errorUtils";

// 端点测速超时配置（秒）
const ENDPOINT_TIMEOUT_SECS: Record<AppId, number> = {
  codex: 12,
  claude: 8,
  "claude-desktop": 8,
  gemini: 8,
  grokbuild: 12,
  opencode: 8,
  openclaw: 8,
  hermes: 8,
  pi: 8,
  mcode: 8,
  kimi: 8,
  dsh: 8,
  qoder: 8,
  agy: 8,
  omp: 8,
  copilot: 8,
  workbuddy: 8,
  codebuddy: 8,
  zcode: 8,
  stepcode: 8,
};

interface TestResult {
  url: string;
  latency: number | null;
  status?: number;
  error?: string | null;
}

interface EndpointSpeedTestProps {
  appId: AppId;
  providerId?: string;
  value: string;
  onChange: (url: string) => void;
  initialEndpoints: EndpointCandidate[];
  visible?: boolean;
  onClose: () => void;
  autoSelect: boolean;
  onAutoSelectChange: (checked: boolean) => void;
  // 新建模式：当自定义端点列表变化时回传（仅包含 isCustom 的条目）
  // 编辑模式：不使用此回调，端点直接保存到后端
  onCustomEndpointsChange?: (urls: string[]) => void;
  // 表单里当前填写的供应商代理；全局代理开启时后端会忽略它
  proxyUrl?: string;
}

interface EndpointEntry extends EndpointCandidate {
  id: string;
  latency: number | null;
  status?: number;
  error?: string | null;
  bypassedDeadProxy?: boolean;
}

const randomId = () => `ep_${Math.random().toString(36).slice(2, 9)}`;

const normalizeEndpointUrl = (url: string): string =>
  url.trim().replace(/\/+$/, "");

const buildInitialEntries = (
  candidates: EndpointCandidate[],
  selected: string,
): EndpointEntry[] => {
  const map = new Map<string, EndpointEntry>();
  const addCandidate = (candidate: EndpointCandidate) => {
    const sanitized = candidate.url ? normalizeEndpointUrl(candidate.url) : "";
    if (!sanitized) return;
    if (map.has(sanitized)) return;

    map.set(sanitized, {
      id: candidate.id ?? randomId(),
      url: sanitized,
      isCustom: candidate.isCustom ?? false,
      latency: null,
      status: undefined,
      error: null,
    });
  };

  candidates.forEach(addCandidate);

  const selectedUrl = normalizeEndpointUrl(selected);
  if (selectedUrl && !map.has(selectedUrl)) {
    addCandidate({ url: selectedUrl, isCustom: true });
  }

  return Array.from(map.values());
};

const EndpointSpeedTest: React.FC<EndpointSpeedTestProps> = ({
  appId,
  providerId,
  value,
  onChange,
  initialEndpoints,
  visible = true,
  onClose,
  autoSelect,
  onAutoSelectChange,
  onCustomEndpointsChange,
  proxyUrl,
}) => {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<EndpointEntry[]>(() =>
    buildInitialEntries(initialEndpoints, value),
  );
  const [selectedUrl, setSelectedUrl] = useState<string>(() =>
    normalizeEndpointUrl(value),
  );
  const [customUrl, setCustomUrl] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // 记录初始的自定义端点，用于对比变化
  const [initialCustomUrls, setInitialCustomUrls] = useState<Set<string>>(
    new Set(),
  );
  const mountedRef = useRef(true);
  const speedTestSeqRef = useRef(0);
  const initialEndpointsRef = useRef(initialEndpoints);
  initialEndpointsRef.current = initialEndpoints;
  const valueRef = useRef(value);
  valueRef.current = value;
  const tRef = useRef(t);
  tRef.current = t;
  const sessionKeyRef = useRef<string | null>(
    visible ? `${appId}:${providerId ?? ""}` : null,
  );
  const removedUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      speedTestSeqRef.current += 1;
    };
  }, []);

  const normalizedSelected = selectedUrl;

  const hasEndpoints = entries.length > 0;
  const isEditMode = Boolean(providerId); // 编辑模式有 providerId

  // 编辑模式：仅在弹窗打开或 (appId, providerId) 会话切换时加载已保存的自定义端点，
  // 不随 baseUrl 派生的 initialEndpoints 重新拉取，避免复活本次会话已删除的端点。
  useEffect(() => {
    if (!visible) {
      sessionKeyRef.current = null;
      speedTestSeqRef.current += 1;
      setIsTesting(false);
      return;
    }

    const nextSessionKey = `${appId}:${providerId ?? ""}`;
    if (sessionKeyRef.current !== nextSessionKey) {
      sessionKeyRef.current = nextSessionKey;
      removedUrlsRef.current.clear();
      setEntries(
        buildInitialEntries(initialEndpointsRef.current, valueRef.current),
      );
      setSelectedUrl(normalizeEndpointUrl(valueRef.current));
      setInitialCustomUrls(new Set());
      setCustomUrl("");
      setAddError(null);
      setLastError(null);
    }

    if (!providerId) return; // 新建模式不加载

    let cancelled = false;

    const loadCustomEndpoints = async () => {
      try {
        const customEndpoints = await vscodeApi.getCustomEndpoints(
          appId,
          providerId,
        );

        if (cancelled) return;

        const candidates: EndpointCandidate[] = customEndpoints.map(
          (ep: CustomEndpoint) => ({
            url: ep.url,
            isCustom: true,
          }),
        );

        // 记录初始的自定义端点
        const customUrls = new Set(
          customEndpoints.map((ep) => normalizeEndpointUrl(ep.url)),
        );
        setInitialCustomUrls(customUrls);

        // 合并自定义端点与初始端点（跳过本次会话中已被用户删除的条目）
        setEntries((prev) => {
          const map = new Map<string, EndpointEntry>();

          // 先添加现有端点（来自预设，isCustom 可能为 false）
          prev.forEach((entry) => {
            map.set(entry.url, entry);
          });

          // 合并从后端加载的自定义端点
          // 关键：如果 URL 已存在（与预设重合），需要将 isCustom 更新为 true
          // 因为它存在于数据库中，需要在 handleSave 时被正确识别
          candidates.forEach((candidate) => {
            const sanitized = normalizeEndpointUrl(candidate.url);
            if (!sanitized || removedUrlsRef.current.has(sanitized)) return;

            const existing = map.get(sanitized);
            if (existing) {
              // URL 已存在，返回新对象并将 isCustom 更新为 true（因为它在数据库中）
              map.set(sanitized, { ...existing, isCustom: true });
            } else {
              // URL 不存在，添加新条目
              map.set(sanitized, {
                id: randomId(),
                url: sanitized,
                isCustom: true,
                latency: null,
                status: undefined,
                error: null,
              });
            }
          });

          return Array.from(map.values());
        });
      } catch (error) {
        if (!cancelled) {
          reportFrontendError(
            tRef.current("endpointTest.loadEndpointsFailed"),
            error,
          );
        }
      }
    };

    void loadCustomEndpoints();

    return () => {
      cancelled = true;
    };
  }, [appId, providerId, visible]);

  const sortedEntries = useMemo(() => {
    return entries.slice().sort((a: TestResult, b: TestResult) => {
      const aLatency = a.latency ?? Number.POSITIVE_INFINITY;
      const bLatency = b.latency ?? Number.POSITIVE_INFINITY;
      if (aLatency === bLatency) {
        return a.url.localeCompare(b.url);
      }
      return aLatency - bLatency;
    });
  }, [entries]);

  const handleAddEndpoint = useCallback(async () => {
    const candidate = customUrl.trim();
    let errorMsg: string | null = null;

    if (!candidate) {
      errorMsg = t("endpointTest.enterValidUrl");
    }

    let parsed: URL | null = null;
    if (!errorMsg) {
      try {
        parsed = new URL(candidate);
      } catch {
        errorMsg = t("endpointTest.invalidUrlFormat");
      }
    }

    // 明确只允许 http: 和 https:
    const allowedProtocols = ["http:", "https:"];
    if (!errorMsg && parsed && !allowedProtocols.includes(parsed.protocol)) {
      errorMsg = t("endpointTest.onlyHttps");
    }

    let sanitized = "";
    if (!errorMsg && parsed) {
      sanitized = normalizeEndpointUrl(parsed.toString());
      // 使用当前 entries 做去重校验
      const isDuplicate = entries.some((entry) => entry.url === sanitized);
      if (isDuplicate) {
        errorMsg = t("endpointTest.urlExists");
      }
    }

    if (errorMsg) {
      setAddError(errorMsg);
      return;
    }

    setAddError(null);
    setLastError(null);

    // 更新本地状态（延迟保存，点击保存按钮时统一处理）
    removedUrlsRef.current.delete(sanitized);
    setEntries((prev) => {
      if (prev.some((e) => e.url === sanitized)) return prev;
      return [
        ...prev,
        {
          id: randomId(),
          url: sanitized,
          isCustom: true,
          latency: null,
          status: undefined,
          error: null,
        },
      ];
    });

    if (!normalizedSelected) {
      setSelectedUrl(sanitized);
    }

    setCustomUrl("");
  }, [customUrl, entries, normalizedSelected, t]);

  const handleRemoveEndpoint = useCallback(
    (entry: EndpointEntry) => {
      // 清空之前的错误提示
      setLastError(null);

      // 更新本地状态（延迟保存，点击保存按钮时统一处理）
      removedUrlsRef.current.add(entry.url);
      const next = entries.filter((item) => item.id !== entry.id);
      setEntries(next);
      if (entry.url === normalizedSelected) {
        const fallback = next[0];
        setSelectedUrl(fallback ? fallback.url : "");
      }
    },
    [entries, normalizedSelected],
  );

  const runSpeedTest = useCallback(async () => {
    const urls = entries.map((entry) => entry.url);
    if (urls.length === 0) {
      setLastError(t("endpointTest.pleaseAddEndpoint"));
      return;
    }

    const seq = ++speedTestSeqRef.current;
    setIsTesting(true);
    setLastError(null);

    // 清空所有延迟数据，显示 loading 状态
    setEntries((prev) =>
      prev.map((entry) => ({
        ...entry,
        latency: null,
        status: undefined,
        error: null,
        bypassedDeadProxy: false,
      })),
    );

    try {
      const results = await vscodeApi.testApiEndpoints(urls, {
        timeoutSecs: ENDPOINT_TIMEOUT_SECS[appId],
        proxyUrl: proxyUrl?.trim() || undefined,
      });
      if (!mountedRef.current || seq !== speedTestSeqRef.current) return;

      const resultMap = new Map(
        results.map((item) => [normalizeEndpointUrl(item.url), item]),
      );

      setEntries((prev) =>
        prev.map((entry) => {
          const match = resultMap.get(entry.url);
          if (!match) {
            return {
              ...entry,
              latency: null,
              status: undefined,
              error: t("endpointTest.noResult"),
            };
          }
          return {
            ...entry,
            latency:
              typeof match.latency === "number"
                ? Math.round(match.latency)
                : null,
            status: match.status,
            error: match.error ?? null,
            bypassedDeadProxy: match.bypassedDeadProxy === true,
          };
        }),
      );

      if (autoSelect) {
        const successful = results
          .filter((item) => {
            const url = item.url ? normalizeEndpointUrl(item.url) : "";
            return (
              Boolean(url) &&
              !removedUrlsRef.current.has(url) &&
              typeof item.latency === "number" &&
              Number.isFinite(item.latency)
            );
          })
          .sort((a, b) => (a.latency as number) - (b.latency as number));
        const best = successful[0];
        const bestUrl = best?.url ? normalizeEndpointUrl(best.url) : "";
        if (bestUrl) {
          setSelectedUrl(bestUrl);
        }
      }
    } catch (error) {
      if (!mountedRef.current || seq !== speedTestSeqRef.current) return;
      const detail = extractErrorMessage(error);
      setLastError(
        detail || t("endpointTest.testFailed", { error: String(error) }),
      );
    } finally {
      if (mountedRef.current && seq === speedTestSeqRef.current) {
        setIsTesting(false);
      }
    }
  }, [entries, autoSelect, appId, normalizedSelected, onChange, proxyUrl, t]);

  const handleSelect = useCallback(
    (url: string) => {
      const normalized = normalizeEndpointUrl(url);
      if (!normalized || normalized === normalizedSelected) return;
      setSelectedUrl(normalized);
    },
    [normalizedSelected],
  );

  // 保存端点变更
  const handleSave = useCallback(async () => {
    // 编辑模式：对比初始端点和当前端点，批量保存变更
    if (isEditMode && providerId) {
      setIsSaving(true);
      setLastError(null);

      const nextCustomUrls = new Set(initialCustomUrls);
      try {
        // 获取当前的自定义端点
        const currentCustomUrls = new Set(
          entries
            .filter((e) => e.isCustom)
            .map((e) => normalizeEndpointUrl(e.url)),
        );

        // 找出新增的端点
        const toAdd = Array.from(currentCustomUrls).filter(
          (url) => !nextCustomUrls.has(url),
        );

        // 找出删除的端点
        const toRemove = Array.from(nextCustomUrls).filter(
          (url) => !currentCustomUrls.has(url),
        );

        // 批量添加（逐条推进基线，部分失败时不重复提交已成功项）
        for (const url of toAdd) {
          await vscodeApi.addCustomEndpoint(appId, providerId, url);
          nextCustomUrls.add(url);
        }

        // 批量删除
        for (const url of toRemove) {
          await vscodeApi.removeCustomEndpoint(appId, providerId, url);
          nextCustomUrls.delete(url);
        }

        if (mountedRef.current) {
          setInitialCustomUrls(new Set(nextCustomUrls));
        }
      } catch (error) {
        if (mountedRef.current) {
          setInitialCustomUrls(new Set(nextCustomUrls));
          setLastError(
            extractErrorMessage(error) || t("endpointTest.saveFailed"),
          );
        }
        return;
      } finally {
        if (mountedRef.current) {
          setIsSaving(false);
        }
      }
    } else if (onCustomEndpointsChange) {
      // 新建模式：仅在点击保存时回传自定义端点列表，保证取消不会污染父表单
      const customUrls = Array.from(
        new Set(
          entries
            .filter((e) => e.isCustom)
            .map((e) => (e.url ? normalizeEndpointUrl(e.url) : ""))
            .filter(Boolean),
        ),
      );
      onCustomEndpointsChange(customUrls);
    }

    if (selectedUrl !== normalizeEndpointUrl(value)) {
      onChange(selectedUrl);
    }

    // 关闭弹窗
    onClose();
  }, [
    isEditMode,
    providerId,
    entries,
    initialCustomUrls,
    appId,
    onCustomEndpointsChange,
    selectedUrl,
    value,
    onChange,
    onClose,
    t,
  ]);

  if (!visible) return null;

  const footer = (
    <div className="flex items-center gap-2">
      <Button
        type="button"
        variant="outline"
        onClick={(event) => {
          event.preventDefault();
          onClose();
        }}
        disabled={isSaving}
      >
        {t("common.cancel")}
      </Button>
      <Button
        type="button"
        onClick={handleSave}
        disabled={isSaving}
        className="gap-2"
      >
        {isSaving ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            {t("common.saving")}
          </>
        ) : (
          <>
            <Save className="w-4 h-4" />
            {t("common.save")}
          </>
        )}
      </Button>
    </div>
  );

  return (
    <FullScreenPanel
      isOpen={visible}
      title={t("endpointTest.title")}
      onClose={onClose}
      footer={footer}
    >
      <div className="glass rounded-xl p-6 border border-border flex flex-col gap-6">
        {/* 测速控制栏 */}
        <div className="flex items-center justify-between">
          <div className="text-sm text-fg-2">
            {entries.length} {t("endpointTest.endpoints")}
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs text-fg-2">
              <input
                type="checkbox"
                checked={autoSelect}
                onChange={(event) => {
                  onAutoSelectChange(event.target.checked);
                }}
                className="ui-checkbox"
              />
              {t("endpointTest.autoSelect")}
            </label>
            <Button
              type="button"
              onClick={runSpeedTest}
              disabled={isTesting || !hasEndpoints}
              variant="neutral"
              size="compact"
              className="min-w-24 px-3 gap-1.5"
            >
              {isTesting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" />
                  {t("endpointTest.testing")}
                </>
              ) : (
                <>
                  <Zap className="h-3.5 w-3.5" />
                  {t("endpointTest.testSpeed")}
                </>
              )}
            </Button>
          </div>
        </div>

        {/* 添加输入 */}
        <div className="space-y-1.5">
          <div className="flex gap-2">
            <Input
              type="text"
              value={customUrl}
              placeholder={t("endpointTest.addEndpointPlaceholder")}
              aria-label={t("endpointTest.addEndpointPlaceholder")}
              onChange={(event) => setCustomUrl(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  if (isImeComposing(event.nativeEvent)) return;
                  event.preventDefault();
                  handleAddEndpoint();
                }
              }}
              className="flex-1"
            />
            <IconButton
              label={t("common.add")}
              onClick={handleAddEndpoint}
              variant="outline"
              size="icon"
              aria-label={t("common.add")}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
            </IconButton>
          </div>
          {addError && (
            <div className="flex items-center gap-1.5 text-xs text-danger-text">
              <AlertCircle className="h-3 w-3" />
              {addError}
            </div>
          )}
        </div>

        {/* 死代理回退提示 */}
        {entries.some((entry) => entry.bypassedDeadProxy) && (
          <div
            role="status"
            data-testid="endpoint-speedtest-dead-proxy-hint"
            className="flex items-start gap-2 rounded-lg border border-[color-mix(in_srgb,var(--warning)_30%,transparent)] bg-warning-soft px-3 py-2 text-xs text-fg-2"
          >
            <AlertCircle
              aria-hidden="true"
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-text"
            />
            <span>
              {t("luchikey.tools.speedtestBypassedDeadProxy", {
                defaultValue:
                  "检测到本机代理无法连接，已自动回退直连完成测速（请检查代理工具是否运行）。",
              })}
            </span>
          </div>
        )}

        {/* 端点列表 */}
        {hasEndpoints ? (
          <div className="space-y-2">
            {sortedEntries.map((entry) => {
              const isSelected = normalizedSelected === entry.url;
              const latency = entry.latency;

              return (
                <div
                  key={entry.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => handleSelect(entry.url)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      handleSelect(entry.url);
                    }
                  }}
                  className={`group flex cursor-pointer items-center justify-between px-3 py-2.5 rounded-lg border transition text-fg-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    isSelected
                      ? "border-primary/70 bg-primary/5 shadow-sm"
                      : "border-border bg-surface hover:bg-subtle"
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    {/* 选择指示器 */}
                    <div
                      className={`h-1.5 w-1.5 flex-shrink-0 rounded-full transition ${
                        isSelected ? "bg-action" : "bg-subtle"
                      }`}
                    />

                    {/* 内容 */}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm text-fg-1">
                        {entry.url}
                      </div>
                    </div>
                  </div>

                  {/* 右侧信息 */}
                  <div className="flex items-center gap-2">
                    {latency !== null ? (
                      <div className="text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {entry.bypassedDeadProxy && (
                            <span
                              data-testid="endpoint-speedtest-direct-badge"
                              className="rounded bg-warning-soft px-1.5 py-0.5 text-[10px] font-medium text-warning-text"
                            >
                              {t("luchikey.tools.speedtestDirectBadge", {
                                defaultValue: "直连回退",
                              })}
                            </span>
                          )}
                          <div
                            className={`font-mono text-sm font-medium ${
                              latency < 300
                                ? "text-success-text"
                                : latency < 500
                                  ? "text-warning-text"
                                  : latency < 800
                                    ? "text-warning-text"
                                    : "text-danger-text"
                            }`}
                          >
                            {latency}ms
                          </div>
                        </div>
                      </div>
                    ) : isTesting ? (
                      <Loader2 className="h-4 w-4 animate-spin text-fg-3" />
                    ) : entry.error ? (
                      <div
                        className="max-w-[240px] text-right"
                        title={entry.error}
                        data-testid="endpoint-speedtest-error"
                      >
                        <div className="text-xs font-medium text-danger-text">
                          {t("endpointTest.failed")}
                        </div>
                        <div className="truncate text-[11px] text-fg-2">
                          {entry.error}
                        </div>
                      </div>
                    ) : (
                      <div className="text-xs text-fg-3">—</div>
                    )}

                    <button
                      type="button"
                      aria-label={t("endpointTest.removeEndpoint", {
                        url: entry.url,
                      })}
                      onClick={(event) => {
                        event.stopPropagation();
                        handleRemoveEndpoint(entry);
                      }}
                      className="opacity-0 transition hover:text-danger-text focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="rounded-md border border-dashed border-border bg-subtle px-4 py-8 text-center text-sm text-fg-2">
            {t("endpointTest.empty")}
          </div>
        )}

        {/* 错误提示 */}
        {lastError && (
          <div className="flex items-center gap-1.5 text-xs text-danger-text">
            <AlertCircle className="h-3 w-3" />
            {lastError}
          </div>
        )}
      </div>
    </FullScreenPanel>
  );
};

export default EndpointSpeedTest;
