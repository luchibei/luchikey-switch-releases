import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { HelpTip } from "@/components/ui/help-tip";
import {
  settingsApi,
  type RectifierConfig,
  type OptimizerConfig,
} from "@/lib/api/settings";
import { extractErrorMessage } from "@/utils/errorUtils";
import { reportFrontendError } from "@/lib/frontendLogger";

export function RectifierConfigPanel() {
  const { t } = useTranslation();
  const baseId = useId();
  const [config, setConfig] = useState<RectifierConfig>({
    enabled: true,
    requestThinkingSignature: true,
    requestThinkingBudget: true,
    requestMediaFallback: true,
    requestMediaHeuristic: true,
  });
  const [optimizerConfig, setOptimizerConfig] = useState<OptimizerConfig>({
    enabled: false,
    thinkingOptimizer: true,
    cacheInjection: true,
  });
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let active = true;
    Promise.allSettled([
      settingsApi.getRectifierConfig().then((data) => {
        if (active) setConfig(data);
      }),
      settingsApi.getOptimizerConfig().then((data) => {
        if (active) setOptimizerConfig(data);
      }),
    ])
      .then((results) => {
        if (results[0].status === "rejected") {
          reportFrontendError(
            "Failed to load rectifier config:",
            results[0].reason,
          );
        }
        if (results[1].status === "rejected") {
          reportFrontendError(
            "Failed to load optimizer config:",
            results[1].reason,
          );
        }
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleChange = async (updates: Partial<RectifierConfig>) => {
    const newConfig = { ...config, ...updates };
    setConfig(newConfig);
    try {
      await settingsApi.setRectifierConfig(newConfig);
    } catch (e) {
      reportFrontendError("Failed to save rectifier config:", e);
      toast.error(extractErrorMessage(e));
      setConfig(config);
    }
  };

  const handleOptimizerChange = async (updates: Partial<OptimizerConfig>) => {
    const newConfig = { ...optimizerConfig, ...updates };
    setOptimizerConfig(newConfig);
    try {
      await settingsApi.setOptimizerConfig(newConfig);
    } catch (e) {
      reportFrontendError("Failed to save optimizer config:", e);
      toast.error(extractErrorMessage(e));
      setOptimizerConfig(optimizerConfig);
    }
  };

  if (isLoading) return null;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="space-y-0.5">
          <Label htmlFor={`${baseId}-rectifier-enabled`}>
            {t("settings.advanced.rectifier.enabled")}
          </Label>
        </div>
        <Switch
          id={`${baseId}-rectifier-enabled`}
          checked={config.enabled}
          onCheckedChange={(checked) => handleChange({ enabled: checked })}
        />
      </div>

      <div className="space-y-4">
        <h4 className="text-sm font-medium text-fg-2">
          {t("settings.advanced.rectifier.requestGroup")}
        </h4>
        <div className="flex items-center justify-between pl-4">
          <div className="flex items-center gap-1">
            <Label htmlFor={`${baseId}-thinking-signature`}>
              {t("settings.advanced.rectifier.thinkingSignature")}
            </Label>
            <HelpTip title={t("settings.advanced.rectifier.thinkingSignature")}>
              {t("settings.advanced.rectifier.thinkingSignatureDescription")}
            </HelpTip>
          </div>
          <Switch
            id={`${baseId}-thinking-signature`}
            checked={config.requestThinkingSignature}
            disabled={!config.enabled}
            onCheckedChange={(checked) =>
              handleChange({ requestThinkingSignature: checked })
            }
          />
        </div>
        <div className="flex items-center justify-between pl-4">
          <div className="flex items-center gap-1">
            <Label htmlFor={`${baseId}-thinking-budget`}>
              {t("settings.advanced.rectifier.thinkingBudget")}
            </Label>
            <HelpTip title={t("settings.advanced.rectifier.thinkingBudget")}>
              {t("settings.advanced.rectifier.thinkingBudgetDescription")}
            </HelpTip>
          </div>
          <Switch
            id={`${baseId}-thinking-budget`}
            checked={config.requestThinkingBudget}
            disabled={!config.enabled}
            onCheckedChange={(checked) =>
              handleChange({ requestThinkingBudget: checked })
            }
          />
        </div>
        <div className="flex items-center justify-between pl-4">
          <div className="space-y-0.5">
            <Label htmlFor={`${baseId}-media-fallback`}>
              {t("settings.advanced.rectifier.mediaFallback")}
            </Label>
            <p className="text-xs text-fg-2">
              {t("settings.advanced.rectifier.mediaFallbackDescription")}
            </p>
          </div>
          <Switch
            id={`${baseId}-media-fallback`}
            checked={config.requestMediaFallback}
            disabled={!config.enabled}
            onCheckedChange={(checked) =>
              handleChange({ requestMediaFallback: checked })
            }
          />
        </div>
        <div className="flex items-center justify-between pl-8">
          <div className="flex items-center gap-1">
            <Label htmlFor={`${baseId}-media-heuristic`}>
              {t("settings.advanced.rectifier.mediaHeuristic")}
            </Label>
            <HelpTip title={t("settings.advanced.rectifier.mediaHeuristic")}>
              {t("settings.advanced.rectifier.mediaHeuristicDescription")}
            </HelpTip>
          </div>
          <Switch
            id={`${baseId}-media-heuristic`}
            checked={config.requestMediaHeuristic}
            disabled={!config.enabled || !config.requestMediaFallback}
            onCheckedChange={(checked) =>
              handleChange({ requestMediaHeuristic: checked })
            }
          />
        </div>
      </div>

      <div className="border-t pt-6 mt-6">
        <h3 className="mb-4 text-sm font-medium">
          {t("settings.advanced.optimizer.title")}
        </h3>

        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label htmlFor={`${baseId}-optimizer-enabled`}>
                {t("settings.advanced.optimizer.enabled")}
              </Label>
            </div>
            <Switch
              id={`${baseId}-optimizer-enabled`}
              checked={optimizerConfig.enabled}
              onCheckedChange={(checked) =>
                handleOptimizerChange({ enabled: checked })
              }
            />
          </div>

          <div className="space-y-4 pl-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1">
                <Label htmlFor={`${baseId}-thinking-optimizer`}>
                  {t("settings.advanced.optimizer.thinkingOptimizer")}
                </Label>
                <HelpTip
                  title={t("settings.advanced.optimizer.thinkingOptimizer")}
                >
                  {t(
                    "settings.advanced.optimizer.thinkingOptimizerDescription",
                  )}
                </HelpTip>
              </div>
              <Switch
                id={`${baseId}-thinking-optimizer`}
                checked={optimizerConfig.thinkingOptimizer}
                disabled={!optimizerConfig.enabled}
                onCheckedChange={(checked) =>
                  handleOptimizerChange({ thinkingOptimizer: checked })
                }
              />
            </div>

            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1">
                <Label htmlFor={`${baseId}-cache-injection`}>
                  {t("settings.advanced.optimizer.cacheInjection")}
                </Label>
                <HelpTip
                  title={t("settings.advanced.optimizer.cacheInjection")}
                >
                  {t("settings.advanced.optimizer.cacheInjectionDescription")}
                </HelpTip>
              </div>
              <Switch
                id={`${baseId}-cache-injection`}
                checked={optimizerConfig.cacheInjection}
                disabled={!optimizerConfig.enabled}
                onCheckedChange={(checked) =>
                  handleOptimizerChange({ cacheInjection: checked })
                }
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
