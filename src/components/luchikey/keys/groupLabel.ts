import type { TFunction } from "i18next";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import type { RelayGroup } from "@/lib/api/relayAccount";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import { groupTools } from "@/lib/luchikey/keyTools";
import { formatLocalizedGroupName } from "@/lib/luchikey/localizedGroupCopy";
import { formatMultiplier } from "@/lib/luchikey/modelPrice";
import { formatAppList } from "@/lib/luchikey/relay";

/** 分组下拉里分组名、倍率、工具之间的分隔 */
const SEPARATOR = " · ";

export function formatGroupRateLabel(
  t: TFunction,
  group: Pick<RelayGroup, "id" | "rateMultiplier">,
  groupRates?: RelayGroupRates,
): string {
  const personal = groupRates?.[group.id];
  if (
    personal !== undefined &&
    Number.isFinite(personal) &&
    personal >= 0 &&
    personal !== group.rateMultiplier
  ) {
    return t("luchikey.pricing.personalRateInline", {
      personal: formatMultiplier(personal),
      original: formatMultiplier(group.rateMultiplier),
    });
  }
  return t("luchikey.keys.rate", {
    rate: formatMultiplier(group.rateMultiplier),
  });
}

/** 分组下拉的一项：「Claude 标准 · 1 倍 · Claude Code」（新建、编辑 Key 共用） */
export function groupLabel(
  t: TFunction,
  group: RelayGroup,
  locale: string,
  groupRates?: RelayGroupRates,
): string {
  const tools = groupTools(group);
  return [
    formatLocalizedGroupName(group, locale),
    formatGroupRateLabel(t, group, groupRates),
    tools.length > 0
      ? formatAppList(
          tools.map((app) => APP_DISPLAY_NAME[app]),
          locale,
        )
      : t("luchikey.keys.noTools"),
  ].join(SEPARATOR);
}
