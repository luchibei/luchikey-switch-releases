import { render } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { createTestQueryClient } from "../../../utils/testQueryClient";

/** 充值提示、到账提示的测试共用：新的查询缓存里渲染 */
export function renderWithClient(ui: ReactNode) {
  const client = createTestQueryClient();
  const view = render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
  return { client, ...view };
}
