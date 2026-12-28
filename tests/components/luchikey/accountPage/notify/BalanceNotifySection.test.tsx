import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { Profile } from "@/lib/api/relayProfile";
import { useProfile } from "@/components/luchikey/account/accountQueries";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../../../utils/testQueryClient";

const profileApi = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
const notifyEmailApi = vi.hoisted(() => ({
  sendCode: vi.fn(),
  verify: vi.fn(),
  toggle: vi.fn(),
  remove: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const account = vi.hoisted(() => ({ reportError: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi,
  notifyEmailApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { BalanceNotifySection } from "@/components/luchikey/accountPage/BalanceNotifySection";

const SWITCH_NAME = "余额不足时发邮件提醒";
const AMOUNT_LABEL = "提醒金额（美元）";

function profile(
  notify: Partial<Profile["balanceNotify"]> = {},
  rest: Partial<Profile> = {},
): Profile {
  return {
    id: 1,
    email: "user@example.com",
    username: "",
    role: "user",
    status: "active",
    balance: 12,
    concurrency: 5,
    createdAt: null,
    avatarUrl: null,
    balanceNotify: {
      enabled: true,
      thresholdType: "fixed",
      threshold: null,
      extraEmails: [],
      ...notify,
    },
    totalRecharged: 200,
    emailBound: true,
    thirdParty: { linuxdo: false, oidc: false, wechat: false, dingtalk: false },
    ...rest,
  };
}

function settings(enabled = true, threshold = 5) {
  return {
    balanceLowNotifyEnabled: enabled,
    balanceLowNotifyThreshold: threshold,
    passkeyEnabled: false,
  };
}

/** 和账号页一样：资料从缓存取，改了缓存这一节跟着变 */
function Harness() {
  const data = useProfile().data;
  return data ? <BalanceNotifySection profile={data} /> : null;
}

function renderSection(initial: Profile) {
  const client = createTestQueryClient();
  client.setQueryData(relayQueryKeys.profile, initial);
  profileApi.get.mockResolvedValue(initial);
  render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  );
  return client;
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  });
  usageApi.publicSettings.mockReset().mockResolvedValue(settings());
  profileApi.get.mockReset();
  profileApi.update.mockReset();
  account.reportError.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

describe("BalanceNotifySection: site switch", () => {
  it("only says so when the site has the alerts off", async () => {
    usageApi.publicSettings.mockResolvedValue(settings(false));
    renderSection(profile());

    // 站点不发邮件，但应用里仍按站点默认金额（这里 $5.00）提示
    expect(
      await screen.findByText(
        "站点没有开启余额不足提醒邮件；应用里可用余额低于 $5.00 时仍会提示",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "余额不足提醒" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByLabelText(AMOUNT_LABEL)).toBeNull();
    expect(screen.queryByRole("button", { name: "添加邮箱" })).toBeNull();
  });

  it("names 1 USD as the in-app amount when the site is off and has no amount", async () => {
    usageApi.publicSettings.mockResolvedValue(settings(false, 0));
    renderSection(profile({ threshold: 20 }));

    // 用户以前设的 $20 不再算数（账号页看不到也改不了）
    expect(
      await screen.findByText(
        "站点没有开启余额不足提醒邮件；应用里可用余额低于 $1.00 时仍会提示",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/\$20\.00/)).toBeNull();
  });

  it("says why the site settings did not load and retries", async () => {
    const user = userEvent.setup();
    // 认不出的回应不是暂时的错误：查询不自动重试，测试不用等
    usageApi.publicSettings
      .mockRejectedValueOnce({
        kind: "unexpectedResponse",
        status: 200,
        message: "unexpected body",
      })
      .mockResolvedValue(settings());
    renderSection(profile());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "没读到站点的提醒设置",
    );
    // 没取到不等于站点没开
    expect(screen.queryByText(/站点没有开启余额不足提醒/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(
      await screen.findByRole("switch", { name: SWITCH_NAME }),
    ).toBeInTheDocument();
  });
});

describe("BalanceNotifySection: main switch", () => {
  it("turns the alerts off at once and back on when the gateway refuses", async () => {
    const user = userEvent.setup();
    let refuse: (error: unknown) => void = () => undefined;
    profileApi.update.mockImplementation(
      () =>
        new Promise((_, reject) => {
          refuse = reject;
        }),
    );
    renderSection(profile());

    const toggle = await screen.findByRole("switch", { name: SWITCH_NAME });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByText("余额低于 $5.00 时发邮件提醒（每天最多一封）"),
    ).toBeInTheDocument();

    await user.click(toggle);
    // 不等网关：先拨过去；请求进行中标成不可再点，仍保留焦点能力
    await waitFor(() =>
      expect(toggle).toHaveAttribute("aria-checked", "false"),
    );
    expect(toggle).toHaveAttribute("aria-disabled", "true");
    expect(toggle).toHaveAttribute("aria-busy", "true");
    expect(profileApi.update).toHaveBeenCalledWith({
      balanceNotifyEnabled: false,
    });
    // 关掉邮件后说清应用里仍按多少提示：站点默认金额 $5.00
    expect(
      screen.getByText(
        "已关闭，余额再低也不发提醒邮件；应用里可用余额低于 $5.00 时仍会提示",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(AMOUNT_LABEL)).toBeNull();

    const refusal = { kind: "server", status: 500, message: "boom" };
    refuse(refusal);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    expect(toggle).not.toHaveAttribute("aria-disabled");
    expect(toast.error).toHaveBeenCalledWith(
      "没改成：LuchiKey 服务暂时出错，请稍后再试",
    );
    expect(account.reportError).toHaveBeenCalledWith(refusal);
    expect(screen.getByLabelText(AMOUNT_LABEL)).toBeInTheDocument();
  });

  it("keeps the new position when the reply is not a profile, then reloads", async () => {
    const user = userEvent.setup();
    // 改成功了，但回应认不出来：先按改的内容补上，再重新查
    profileApi.update.mockResolvedValue(null);
    renderSection(profile());
    profileApi.get.mockResolvedValue(profile({ enabled: false }));

    const toggle = await screen.findByRole("switch", { name: SWITCH_NAME });
    await user.click(toggle);

    await waitFor(() => expect(profileApi.get).toHaveBeenCalled());
    await waitFor(() => expect(toggle).not.toHaveAttribute("aria-disabled"));
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("BalanceNotifySection: emails off", () => {
  it("names the site amount, not the user's own, as what still warns in the app", async () => {
    usageApi.publicSettings.mockResolvedValue(settings(true, 3));
    renderSection(profile({ enabled: false, threshold: 20 }));

    expect(
      await screen.findByText(
        "已关闭，余额再低也不发提醒邮件；应用里可用余额低于 $3.00 时仍会提示",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(AMOUNT_LABEL)).toBeNull();
  });

  it("names 1 USD when the site has no default amount", async () => {
    usageApi.publicSettings.mockResolvedValue(settings(true, 0));
    renderSection(profile({ enabled: false, threshold: 20 }));

    expect(
      await screen.findByText(
        "已关闭，余额再低也不发提醒邮件；应用里可用余额低于 $1.00 时仍会提示",
      ),
    ).toBeInTheDocument();
  });
});

describe("BalanceNotifySection: alert amount", () => {
  it("saves a new amount on Enter and can go back to the default", async () => {
    const user = userEvent.setup();
    profileApi.update
      .mockResolvedValueOnce(profile({ threshold: 12.5 }))
      .mockResolvedValueOnce(profile({ threshold: null }));
    renderSection(profile());

    const input = await screen.findByLabelText(AMOUNT_LABEL);
    expect(input).toHaveValue("");
    expect(input).toHaveAttribute("inputmode", "decimal");
    expect(input).toHaveAttribute("placeholder", "默认 5.00");
    expect(
      screen.getByText(
        "留空或填 0 就用站点默认的 $5.00；按回车或点别处保存，按 Esc 取消",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "恢复默认" })).toBeNull();

    await user.type(input, "12.5");
    // 下面预览「保存后」的数值；上面主句子等保存了才换
    expect(
      screen.getByText("保存后：余额低于 $12.50 时发邮件提醒"),
    ).toBeInTheDocument();
    expect(profileApi.update).not.toHaveBeenCalled();

    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("提醒金额改成了 $12.50"),
    );
    expect(profileApi.update).toHaveBeenCalledWith({
      balanceNotifyThreshold: 12.5,
    });
    const restore = await screen.findByRole("button", { name: "恢复默认" });
    expect(input).toHaveValue("12.5");

    await user.click(restore);
    await waitFor(() =>
      expect(toast.success).toHaveBeenLastCalledWith(
        "已恢复站点默认的提醒金额",
      ),
    );
    expect(profileApi.update).toHaveBeenLastCalledWith({
      balanceNotifyThreshold: 0,
    });
    await waitFor(() => expect(input).toHaveValue(""));
    expect(screen.queryByRole("button", { name: "恢复默认" })).toBeNull();
    expect(
      screen.getByText("余额低于 $5.00 时发邮件提醒（每天最多一封）"),
    ).toBeInTheDocument();
    expect(profileApi.update).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["1.234", "最多两位小数"],
    ["-3", "金额不能是负数"],
    ["100001", "最多 $100,000.00"],
    ["abc", "请填金额，例如 5 或 2.50"],
  ])("does not save %s and says why", async (text, message) => {
    const user = userEvent.setup();
    renderSection(profile());

    const input = await screen.findByLabelText(AMOUNT_LABEL);
    await user.type(input, text);
    // 还没离开输入框时不催
    expect(screen.queryByText(message)).toBeNull();
    await user.tab();

    const error = await screen.findByText(message);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input.getAttribute("aria-describedby")).toContain(error.id);
    expect(profileApi.update).not.toHaveBeenCalled();
    // 打错的数不改上面那句话
    expect(
      screen.getByText("余额低于 $5.00 时发邮件提醒（每天最多一封）"),
    ).toBeInTheDocument();
  });

  it("does not call the gateway when the amount did not change, and Esc puts it back", async () => {
    const user = userEvent.setup();
    renderSection(profile({ threshold: 8 }));

    const input = await screen.findByLabelText(AMOUNT_LABEL);
    expect(input).toHaveValue("8");
    await user.clear(input);
    await user.type(input, "8.00");
    await user.tab();
    expect(input).toHaveValue("8");

    await user.clear(input);
    await user.type(input, "30");
    await user.keyboard("{Escape}");
    expect(input).toHaveValue("8");
    await user.tab();
    expect(profileApi.update).not.toHaveBeenCalled();
  });

  it("keeps the typed amount and says why when saving fails", async () => {
    const user = userEvent.setup();
    const offline = { kind: "network", message: "connection reset" };
    profileApi.update.mockRejectedValue(offline);
    renderSection(profile());

    const input = await screen.findByLabelText(AMOUNT_LABEL);
    await user.type(input, "9{Enter}");

    expect(
      await screen.findByText(
        "没保存上：连不上 LuchiKey，请检查网络或代理设置",
      ),
    ).toBeInTheDocument();
    expect(input).toHaveValue("9");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(account.reportError).toHaveBeenCalledWith(offline);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("says alerts need an amount when the site has no default", async () => {
    usageApi.publicSettings.mockResolvedValue(settings(true, 0));
    renderSection(profile());

    expect(
      await screen.findByText("站点没有设默认金额：填一个金额才会提醒"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "站点没有设默认金额，留空就不提醒；按回车或点别处保存，按 Esc 取消",
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(AMOUNT_LABEL)).not.toHaveAttribute(
      "placeholder",
    );
  });

  it("shows a percentage set by an administrator read-only", async () => {
    renderSection(
      profile(
        { thresholdType: "percentage", threshold: 10 },
        { totalRecharged: 200 },
      ),
    );

    expect(await screen.findByText("按累计充值的 10%")).toBeInTheDocument();
    expect(screen.queryByLabelText(AMOUNT_LABEL)).toBeNull();
    expect(screen.queryByRole("button", { name: "恢复默认" })).toBeNull();
    // 累计充值 $200 × 10%
    expect(
      screen.getByText("余额低于 $20.00 时发邮件提醒（每天最多一封）"),
    ).toBeInTheDocument();
  });
});
