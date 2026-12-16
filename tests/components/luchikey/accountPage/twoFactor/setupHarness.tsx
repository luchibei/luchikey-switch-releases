import { vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { TwoFactorSetupDialog } from "@/components/luchikey/accountPage/twoFactor/TwoFactorSetupDialog";
import { createTestQueryClient } from "../../../../utils/testQueryClient";
import { PASSWORD } from "./totpFixtures";

/**
 * 开启对话框的两个测试文件共用的几步。用到的接口由各测试文件自己 vi.mock（写在文件顶上，
 * 先于这里的 import 生效）。
 */

export type User = ReturnType<typeof userEvent.setup>;

export const CODE_LABEL = "验证器上的 6 位动态码";
export const EXPIRED = /这次设置已经失效/;

export function renderSetup() {
  const client = createTestQueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <TwoFactorSetupDialog onClose={onClose} onCloseAutoFocus={vi.fn()} />
    </QueryClientProvider>,
  );
  return { client, invalidate, onClose };
}

export async function verifyPassword(user: User, dialog: HTMLElement) {
  await user.type(await within(dialog).findByLabelText("当前密码"), PASSWORD);
  await user.click(within(dialog).getByRole("button", { name: "下一步" }));
}

/** 打开对话框、验过密码，停在扫码那一步 */
export async function openScan(user: User) {
  const view = renderSetup();
  const dialog = await screen.findByTestId("lk-totp-setup-dialog");
  await verifyPassword(user, dialog);
  const code = await within(dialog).findByLabelText(CODE_LABEL);
  return { ...view, dialog, code };
}
