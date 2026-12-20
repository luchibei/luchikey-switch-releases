import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import { SIGNED_IN, detail, showcase } from "./pelicanFixtures";

const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const pelicanApi = vi.hoisted(() => ({ list: vi.fn(), item: vi.fn() }));
const account = vi.hoisted(() => ({
  signedIn: true,
  loading: false,
  status: { signedIn: true, user: { id: 42 } } as {
    signedIn: boolean;
    user: { id: number };
    effectiveOrigin?: string;
  },
  openLogin: vi.fn(),
  reportError: vi.fn(),
}));
const copyText = vi.hoisted(() => vi.fn(async (_text: string) => undefined));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayPelican", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPelican")>()),
  pelicanApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
}));
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => vi.fn(),
}));
vi.mock("@/lib/clipboard", () => ({ copyText }));

import { PelicanPage } from "@/components/luchikey/pelican/PelicanPage";
import {
  pelicanApiExamples,
  pelicanApiUrls,
} from "@/components/luchikey/pelican/pelicanApiExamples";

const MANIFEST = "https://sub2api.luchi.cc/api/v1/public/pelican-showcase";

function renderPage() {
  const onNavigate = vi.fn();
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <PelicanPage onNavigate={onNavigate} />
    </QueryClientProvider>,
  );
  return onNavigate;
}

async function openApiDialog() {
  await userEvent.click(
    await screen.findByRole("button", { name: "作品 API" }),
  );
  return screen.findByTestId("lk-pelican-api");
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  account.status = { signedIn: true, user: { id: 42 } };
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  pelicanApi.list.mockReset().mockResolvedValue(showcase({ apiEnabled: true }));
  pelicanApi.item
    .mockReset()
    .mockImplementation(async (id: number) => detail(id));
  copyText.mockClear();
});

afterEach(() => vi.clearAllMocks());

describe("pelicanApiExamples", () => {
  it("uses the direct gateway origin and only placeholders", () => {
    expect(pelicanApiUrls()).toEqual({
      manifest: MANIFEST,
      item: `${MANIFEST}/items/{id}`,
    });
    const examples = pelicanApiExamples();
    expect(examples.map((example) => example.key)).toEqual([
      "manifest",
      "item",
      "cache",
    ]);
    for (const { command } of examples) {
      expect(command).toMatch(/^curl --compressed /);
      expect(command).toContain('-H "Authorization: Bearer YOUR_API_KEY"');
      expect(command).toContain(MANIFEST);
      expect(command).not.toContain("static.luchi.cc");
      expect(command).not.toContain("static.luchikey.com");
    }
    expect(examples[1].command).toContain(`${MANIFEST}/items/RESULT_ID"`);
    expect(examples[2].command).toContain("-H 'If-None-Match: YOUR_ETAG'");
  });
});

describe("PelicanApiDialog", () => {
  it("has no 作品 API button when the gateway did not open the API", async () => {
    pelicanApi.list.mockResolvedValue(showcase({ apiEnabled: false }));
    renderPage();
    expect(
      await screen.findByRole("button", { name: /claude-x/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /刷新/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "作品 API" })).toBeNull();
  });

  it("has no 作品 API button while the showcase is switched off", async () => {
    pelicanApi.list.mockResolvedValue(
      showcase({ enabled: false, apiEnabled: true }),
    );
    renderPage();
    expect(
      await screen.findByText("鹈鹕测智暂未开放", { exact: false }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "作品 API" })).toBeNull();
  });

  it("shows the addresses and copies commands with the placeholder key", async () => {
    const user = userEvent.setup();
    renderPage();
    const dialog = await openApiDialog();
    expect(
      within(dialog).getByRole("heading", { name: "作品 API" }),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(`GET ${MANIFEST}`)).toBeInTheDocument();
    expect(
      within(dialog).getByText(`GET ${MANIFEST}/items/{id}`),
    ).toBeInTheDocument();

    await user.click(
      within(dialog).getByRole("button", { name: "复制作品清单的地址" }),
    );
    await waitFor(() => expect(copyText).toHaveBeenLastCalledWith(MANIFEST));

    await user.click(
      within(dialog).getByRole("button", { name: "复制「读取清单」命令" }),
    );
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(2));
    const manifestCommand = copyText.mock.calls[1][0];
    expect(manifestCommand).toBe(pelicanApiExamples()[0].command);
    expect(manifestCommand).toContain("Bearer YOUR_API_KEY");

    await user.click(
      within(dialog).getByRole("button", { name: "复制「有变化才下载」命令" }),
    );
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(3));
    expect(copyText.mock.calls[2][0]).toContain("If-None-Match: YOUR_ETAG");
    // 应用自己不调用公共接口
    expect(pelicanApi.list).toHaveBeenCalledTimes(1);
  });

  it("goes to the API key page from 管理 API Key", async () => {
    const user = userEvent.setup();
    const onNavigate = renderPage();
    const dialog = await openApiDialog();
    await user.click(
      within(dialog).getByRole("button", { name: "管理 API Key" }),
    );
    expect(onNavigate).toHaveBeenCalledWith("lkKeys");
    await waitFor(() =>
      expect(screen.queryByTestId("lk-pelican-api")).toBeNull(),
    );
  });

  it("closes with 关闭", async () => {
    const user = userEvent.setup();
    renderPage();
    const dialog = await openApiDialog();
    await user.click(within(dialog).getByRole("button", { name: "关闭" }));
    await waitFor(() =>
      expect(screen.queryByTestId("lk-pelican-api")).toBeNull(),
    );
  });

  it("uses status.effectiveOrigin for endpoints and curl examples on mirror domains", async () => {
    account.status = {
      signedIn: true,
      user: { id: 42 },
      effectiveOrigin: "https://sub2api.luchikey.cn",
    };
    renderPage();
    const dialog = await openApiDialog();
    const cnManifest =
      "https://sub2api.luchikey.cn/api/v1/public/pelican-showcase";
    expect(within(dialog).getByText(`GET ${cnManifest}`)).toBeInTheDocument();
    expect(
      within(dialog).getByTestId("lk-pelican-api-manifest"),
    ).toHaveTextContent(cnManifest);
  });
});
