import { useTranslation } from "react-i18next";
import { PillButton } from "@/components/luchikey/kit";
import type { RelayGroup } from "@/lib/api/relayAccount";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import { formatGroupRateLabel } from "./groupLabel";
import {
  KEY_SCENARIOS,
  pickGroupForScenario,
  type KeyScenario,
} from "./groupScenarios";

interface ScenarioPickerProps {
  groups: readonly RelayGroup[];
  groupRates?: RelayGroupRates;
  activeScenario: KeyScenario | null;
  disabled?: boolean;
  onSelect: (scenario: KeyScenario, group: RelayGroup | null) => void;
}

/** 新建 Key 时按用途一键挑最划算的分组；可选分组不足 2 个时不显示 */
export function ScenarioPicker({
  groups,
  groupRates,
  activeScenario,
  disabled = false,
  onSelect,
}: ScenarioPickerProps) {
  const { t } = useTranslation();

  if (groups.length < 2) return null;

  const activeResult = activeScenario
    ? pickGroupForScenario(groups, activeScenario, groupRates)
    : null;

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[12px] font-semibold leading-4 text-[var(--lk-ink-3)]">
        {t("luchikey.keyTools.scenario.title")}
      </span>
      <div className="flex flex-wrap gap-1.5">
        {KEY_SCENARIOS.map((scenario) => {
          const active = activeScenario === scenario;
          return (
            <PillButton
              key={scenario}
              type="button"
              size="sm"
              variant={active ? "primary" : "soft"}
              disabled={disabled}
              aria-pressed={active}
              onClick={() => {
                const picked = pickGroupForScenario(
                  groups,
                  scenario,
                  groupRates,
                );
                onSelect(scenario, picked.group);
              }}
            >
              {t(`luchikey.keyTools.scenario.items.${scenario}`)}
            </PillButton>
          );
        })}
      </div>
      {activeScenario && activeResult && (
        <div
          role="status"
          className="flex flex-col gap-0.5 text-[12px] leading-4"
        >
          {activeResult.group ? (
            <>
              <span className="text-[var(--lk-ink-2)]">
                {t("luchikey.keyTools.scenario.picked", {
                  group: activeResult.group.name,
                  rate: formatGroupRateLabel(t, activeResult.group, groupRates),
                })}
              </span>
              {activeScenario === "image" && activeResult.count >= 2 && (
                <span className="text-[var(--lk-ink-3)]">
                  {t("luchikey.keyTools.scenario.imageMulti")}
                </span>
              )}
            </>
          ) : (
            <span className="font-medium text-[var(--lk-status-warn-fg)]">
              {activeScenario === "image"
                ? t("luchikey.keyTools.scenario.noneImage")
                : t("luchikey.keyTools.scenario.none", {
                    scenario: t(
                      `luchikey.keyTools.scenario.items.${activeScenario}`,
                    ),
                  })}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
