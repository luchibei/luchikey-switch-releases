import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const dashboardModels = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/relayUsage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/relayUsage")>();
  return {
    ...actual,
    usageApi: {
      ...actual.usageApi,
      dashboardModels,
    },
  };
});

import { ModelDistribution } from "@/components/luchikey/home/ModelDistribution";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  dashboardModels.mockReset();
});

function renderSignedIn() {
  const client = createTestQueryClient();
  client.setQueryData(relayQueryKeys.status, {
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "a@b.com", username: "a", role: "user" },
  });
  return render(
    <QueryClientProvider client={client}>
      <ModelDistribution />
    </QueryClientProvider>,
  );
}

describe("ModelDistribution", () => {
  it("renders model shares and switches between 7d and 30d ranges", async () => {
    const user = userEvent.setup();
    dashboardModels.mockResolvedValue([
      {
        name: "claude-sonnet-4-5",
        requests: 120,
        totalTokens: 50000,
        standardCost: 3,
        actualCost: 3,
      },
      {
        name: "gpt-6.2-sol",
        requests: 80,
        totalTokens: 30000,
        standardCost: 1,
        actualCost: 1,
      },
    ]);

    renderSignedIn();

    expect(
      await screen.findByTestId("lk-home-model-distribution"),
    ).toBeInTheDocument();
    expect(screen.getByText("claude-sonnet-4-5")).toBeInTheDocument();
    expect(screen.getByText("gpt-6.2-sol")).toBeInTheDocument();
    expect(screen.getByText(/75%/)).toBeInTheDocument();
    expect(screen.getByText(/25%/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "近 30 天" }));
    await waitFor(() => expect(dashboardModels).toHaveBeenCalledTimes(2));
  });

  it("hides cleanly when empty or when legacy gateway returns 404", async () => {
    dashboardModels.mockRejectedValueOnce({
      kind: "notFound",
      status: 404,
      message: "not found",
    });
    renderSignedIn();
    await waitFor(() => expect(dashboardModels).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("lk-home-model-distribution")).toBeNull();
  });
});
