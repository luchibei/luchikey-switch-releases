import type { TFunction } from "i18next";

/** react-query 查询结果里用得到的几项 */
interface QueryState {
  isError: boolean;
  data?: unknown;
  dataUpdatedAt: number;
}

/**
 * 连不上网关、界面上显示的还是上次取到的数据时，说一句是什么时候的数据；
 * 数据是新的（或者根本没取到过）时 undefined。
 */
export function staleText(
  t: TFunction,
  query: QueryState,
  locale: string,
): string | undefined {
  if (!query.isError || query.data === undefined) return undefined;
  return t("luchikey.home.staleData", {
    time: new Date(query.dataUpdatedAt).toLocaleTimeString(locale),
  });
}
