import { useTranslation } from "react-i18next";
import { PillButton } from "@/components/luchikey/kit";
import type { RelayGroup } from "@/lib/api/relayAccount";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import { formatLocalizedGroupName } from "@/lib/luchikey/localizedGroupCopy";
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
  const { t, i18n } = useTranslation();
  const locale = i18n.language;

  if (groups.length < 2) return null;

  const activeResult = activeScenario
    ? pickGroupForScenario(groups, activeScenario, groupRates)
    : null;
  const imageCapableGroups =
    activeScenario === "image"
      ? groups.filter((g) => Boolean(g.allowImageGeneration))
      : [];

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
                  group: formatLocalizedGroupName(activeResult.group, locale),
                  rate: formatGroupRateLabel(t, activeResult.group, groupRates),
                })}
              </span>
              {activeScenario === "image" && imageCapableGroups.length >= 2 && (
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <span className="text-[11.5px] text-[var(--lk-ink-3)]">
                    {t("luchikey.keyTools.scenario.imageGroupsLabel")}
                  </span>
                  {imageCapableGroups.map((group) => (
                    <button
                      key={group.id}
                      type="button"
                      disabled={disabled}
                      onClick={() => onSelect("image", group)}
                      className="rounded-full border border-[var(--lk-line)] bg-[var(--lk-fill)] px-2 py-0.5 text-[11px] font-semibold text-[var(--lk-ink-1)] hover:border-[var(--lk-link)] hover:bg-[var(--lk-selected)] disabled:opacity-50"
                    >
                      {formatLocalizedGroupName(group, locale)} ·{" "}
                      {formatGroupRateLabel(t, group, groupRates)}
                    </button>
                  ))}
                  <span className="w-full text-[var(--lk-ink-3)]">
                    {t("luchikey.keyTools.scenario.imageMulti")}
                  </span>
                </div>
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
