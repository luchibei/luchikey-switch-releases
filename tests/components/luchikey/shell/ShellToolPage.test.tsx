import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import type { Provider } from "@/types";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  AppPageHeader,
  ChromePlacementContext,
  type ChromePlacement,
} from "@/components/shell/AppPageHeader";
import {
  ProviderList,
  type SwitchModeProps,
} from "@/components/providers/ProviderList";
import { ProviderCardActions } from "@/components/providers/ProviderCardActions";
import type { CardPresentation } from "@/components/providers/presentation";
import { createTestQueryClient } from "../../../utils/testQueryClient";

/**
 * 接入工具页在 LuchiKey 外壳里多出来的几样（效果图 D-Tool）：页头标题下的「接入工具」、
 * 列表上方的「供应商 N」、带字的「启用」、列表最后的「添加自定义供应商」。
 * 外壳关着（上游的样子、其他测试）时这些都不出现。
 */

const useDragSortMock = vi.hoisted(() => vi.fn());

vi.mock("@/components/providers/DshAccount", () => ({
  useDshAccountStatus: () => ({ data: undefined }),
  accountName: (_status: unknown, fallback: string) => fallback,
  DshAccountCard: () => null,
}));
vi.mock("@/hooks/useDragSort", () => ({
  useDragSort: (...args: unknown[]) => useDragSortMock(...args),
}));
vi.mock("@/hooks/useStreamCheck", () => ({
  useStreamCheck: () => ({ checkProvider: vi.fn(), isChecking: () => false }),
}));
// 卡片本身另有测试；这里只要看得出画了几张
vi.mock("@/components/providers/ProviderCard", () => ({
  ProviderCard: ({ provider }: { provider: Provider }) => (
    <div data-testid={`provider-card-${provider.id}`}>{provider.name}</div>
  ),
}));

const provider = (id: string, name: string): Provider => ({
  id,
  name,
  settingsConfig: {},
});
const providers = [provider("a", "Alpha"), provider("b", "Beta")];

function switchMode(overrides: Partial<SwitchModeProps> = {}): SwitchModeProps {
  return {
    active: "direct",
    view: "direct",
    directId: "a",
    routeId: null,
    failoverOn: false,
    queue: [],
    stackMembers: new Map(),
    routingReason: () => "",
    serviceRunning: false,
    actions: {
      switchDirect: vi.fn(),
      needsRouteDialog: vi.fn(),
      exitAndUse: vi.fn(),
      routeTo: vi.fn(),
      queueAdd: vi.fn(),
      queueRemove: vi.fn(),
      queueMove: vi.fn(),
      stackAdd: vi.fn(),
      stackRemove: vi.fn(),
      stackSetDefault: vi.fn(),
    },
    ...overrides,
  };
}

function renderIn(placement: ChromePlacement, ui: ReactElement) {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ChromePlacementContext.Provider value={placement}>
        {ui}
      </ChromePlacementContext.Provider>
    </QueryClientProvider>,
  );
}

function renderList(
  placement: ChromePlacement,
  {
    onCreate = vi.fn(),
    mode = switchMode(),
    withCreate = true,
  }: {
    onCreate?: () => void;
    mode?: SwitchModeProps;
    withCreate?: boolean;
  } = {},
) {
  renderIn(
    placement,
    <ProviderList
      providers={Object.fromEntries(providers.map((p) => [p.id, p]))}
      currentProviderId="a"
      appId="claude"
      onSwitch={vi.fn()}
      onEdit={vi.fn()}
      onDelete={vi.fn()}
      onDuplicate={vi.fn()}
      onOpenWebsite={vi.fn()}
      onCreate={withCreate ? onCreate : undefined}
      switchMode={mode}
      searchSlot={null}
    />,
  );
  return { onCreate };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  useDragSortMock.mockReset().mockReturnValue({
    sortedProviders: providers,
    sensors: [],
    handleDragEnd: vi.fn(),
  });
});

describe("tool page provider list in the LuchiKey shell", () => {
  it("counts the providers above the list and ends it with a dashed add row", async () => {
    const user = userEvent.setup();
    const { onCreate } = renderList("strip");

    const heading = screen.getByRole("heading", { level: 2, name: /^供应商/ });
    expect(heading).toHaveTextContent("供应商2");
    expect(screen.getAllByTestId(/^provider-card-/)).toHaveLength(2);

    const add = screen.getByRole("button", { name: /添加自定义供应商/ });
    expect(add).toHaveTextContent("LuchiKey 中转站在上面的横幅里");
    await user.click(add);
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it("keeps the counted group titles of the failover queue and adds no heading", () => {
    renderList("strip", {
      mode: switchMode({
        active: "route",
        view: "route",
        routeId: "a",
        failoverOn: true,
        queue: ["a"],
      }),
    });
    expect(
      screen.queryByRole("heading", { level: 2, name: /^供应商/ }),
    ).not.toBeInTheDocument();
    // 添加行只在最后一组后面出现一次
    expect(
      screen.getAllByRole("button", { name: /添加自定义供应商/ }),
    ).toHaveLength(1);
  });

  it("adds no row when the page cannot create providers", () => {
    renderList("strip", { withCreate: false });
    expect(
      screen.queryByRole("button", { name: /添加自定义供应商/ }),
    ).not.toBeInTheDocument();
  });

  it("looks like upstream outside the shell", () => {
    renderList("header");
    expect(
      screen.queryByRole("heading", { level: 2, name: /^供应商/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /添加自定义供应商/ }),
    ).not.toBeInTheDocument();
  });
});

describe("provider card actions in the LuchiKey shell", () => {
  const switchable = (onClick: () => void): CardPresentation => ({
    buttons: [{ key: "switch", label: "切换", onClick }],
    chips: [],
  });

  function renderActions(
    placement: ChromePlacement,
    presentation: CardPresentation,
  ) {
    renderIn(
      placement,
      <ProviderCardActions
        providerName="Alpha"
        presentation={presentation}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
  }

  it("shows enable as a labelled pill", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    renderActions("strip", switchable(onClick));

    const enable = screen.getByRole("button", { name: "启用 Alpha" });
    expect(enable).toHaveTextContent("启用");
    await user.click(enable);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("keeps the in-use status as text", () => {
    renderActions("strip", {
      status: { label: "使用中", dot: "direct" },
      buttons: [],
      chips: [],
    });
    expect(screen.getByText("使用中")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^启用/ }),
    ).not.toBeInTheDocument();
  });

  it("keeps the icon-only button outside the shell", () => {
    renderActions("header", switchable(vi.fn()));
    const button = screen.getByRole("button", { name: "切换" });
    expect(button).not.toHaveTextContent("启用");
  });
});

describe("page header subtitle in the LuchiKey shell", () => {
  it("writes the subtitle under the title only in the shell", () => {
    const { unmount } = renderIn(
      "strip",
      <AppPageHeader
        variant="app"
        title="Claude Code"
        shellSubtitle="接入工具"
      />,
    );
    const header = screen.getByRole("banner");
    expect(
      within(header).getByRole("heading", { level: 1, name: "Claude Code" }),
    ).toBeInTheDocument();
    expect(within(header).getByText("接入工具")).toBeInTheDocument();
    unmount();

    renderIn(
      "header",
      <AppPageHeader
        variant="app"
        title="Claude Code"
        shellSubtitle="接入工具"
      />,
    );
    expect(screen.queryByText("接入工具")).not.toBeInTheDocument();
  });
});
