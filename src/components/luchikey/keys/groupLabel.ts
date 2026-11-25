import type { TFunction } from "i18next";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import type { RelayGroup } from "@/lib/api/relayAccount";
import { groupTools } from "@/lib/luchikey/keyTools";
import { formatAppList } from "@/lib/luchikey/relay";

/** 分组下拉里分组名、倍率、工具之间的分隔 */
const SEPARATOR = " · ";

/** 分组下拉的一项：「Claude 标准 · 1 倍 · Claude Code」（新建、编辑 Key 共用） */
export function groupLabel(
  t: TFunction,
  group: RelayGroup,
  locale: string,
): string {
  const tools = groupTools(group);
  return [
    group.name,
    t("luchikey.keys.rate", { rate: group.rateMultiplier }),
    tools.length > 0
      ? formatAppList(
          tools.map((app) => APP_DISPLAY_NAME[app]),
          locale,
        )
      : t("luchikey.keys.noTools"),
  ].join(SEPARATOR);
}
