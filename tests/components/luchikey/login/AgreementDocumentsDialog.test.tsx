import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({ loginAgreement: vi.fn() }));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));

import { AgreementDocumentsDialog } from "@/components/luchikey/login/AgreementDocumentsDialog";

function renderDialog(open = true, onOpenChange = vi.fn()) {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <AgreementDocumentsDialog open={open} onOpenChange={onOpenChange} />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.loginAgreement.mockReset();
});

describe("AgreementDocumentsDialog", () => {
  it("handles loading, error retry, and empty state", async () => {
    const user = userEvent.setup();
    relayAccountApi.loginAgreement
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({
        enabled: false,
        mode: "checkbox",
        revision: "v1",
        updatedAt: null,
        documents: [],
      });

    renderDialog();
    const retry = await screen.findByRole("button", {
      name: "协议没加载出来，请检查网络后重试",
    });
    await user.click(retry);
    expect(
      await screen.findByText("站点目前没有要求同意的协议。"),
    ).toBeInTheDocument();
  });

  it("renders single document directly with updatedAt", async () => {
    relayAccountApi.loginAgreement.mockResolvedValue({
      enabled: true,
      mode: "checkbox",
      revision: "v1",
      updatedAt: "2026-03-31",
      documents: [{ id: "terms", title: "服务条款", contentMd: "## 正文" }],
    });
    renderDialog();
    expect(await screen.findByText("更新于 2026-03-31")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "正文" })).toBeInTheDocument();
  });

  it("navigates list -> document -> back and restores focus", async () => {
    const user = userEvent.setup();
    relayAccountApi.loginAgreement.mockResolvedValue({
      enabled: true,
      mode: "checkbox",
      revision: "v1",
      updatedAt: null,
      documents: [
        { id: "terms", title: "服务条款", contentMd: "## 条款正文" },
        { id: "privacy", title: "隐私政策", contentMd: "## 隐私正文" },
      ],
    });
    renderDialog();

    const termsBtn = await screen.findByRole("button", { name: "服务条款" });
    await user.click(termsBtn);
    expect(
      await screen.findByRole("heading", { name: "条款正文" }),
    ).toBeInTheDocument();
    const backBtn = screen.getByRole("button", { name: "返回协议列表" });
    expect(backBtn).toHaveFocus();

    await user.click(backBtn);
    const restoredBtn = await screen.findByRole("button", { name: "服务条款" });
    await waitFor(() => expect(restoredBtn).toHaveFocus());
  });
});
