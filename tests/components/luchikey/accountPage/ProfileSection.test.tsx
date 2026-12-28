import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { Profile } from "@/lib/api/relayProfile";
import { formatDate } from "@/lib/luchikey/format";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import {
  PROFILE,
  SIGNED_IN,
  gatewayError,
  profileWith,
} from "./accountBasicsFixtures";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  dashboard: vi.fn(),
}));
const profileApi = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
const prepareAvatar = vi.hoisted(() => vi.fn());
const account = vi.hoisted(() => ({ reportError: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi,
}));
// 画布在 jsdom 里画不了：裁图、压缩换成假的（真的逻辑在 tests/lib/luchikey/avatarImage.test.ts）
vi.mock(
  "@/components/luchikey/accountPage/profile/avatar",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/luchikey/accountPage/profile/avatar")
    >()),
    prepareAvatar,
  }),
);
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { ProfileSection } from "@/components/luchikey/accountPage/ProfileSection";
import { AvatarImageError } from "@/components/luchikey/accountPage/profile/avatar";

type User = ReturnType<typeof userEvent.setup>;

const INLINE_AVATAR = "data:image/png;base64,iVBORw0KGgo=";
const NEW_AVATAR = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";

/** 和账号页一样：资料从缓存里来，改了以后跟着变 */
function CachedProfile() {
  const { data } = useQuery({
    queryKey: relayQueryKeys.profile,
    queryFn: () => profileApi.get(),
    staleTime: Infinity,
  });
  return data ? <ProfileSection profile={data} /> : null;
}

function renderProfile(profile: Profile = PROFILE) {
  const client = createTestQueryClient();
  client.setQueryData(relayQueryKeys.status, SIGNED_IN);
  client.setQueryData(relayQueryKeys.profile, profile);
  render(
    <QueryClientProvider client={client}>
      <CachedProfile />
    </QueryClientProvider>,
  );
  return client;
}

function usernameInput(): HTMLElement {
  return screen.getByLabelText("用户名");
}

async function rename(user: User, text: string) {
  const input = usernameInput();
  await user.clear(input);
  await user.type(input, text);
}

async function chooseAvatar(user: User) {
  const file = new File(["fake"], "me.png", { type: "image/png" });
  await user.upload(screen.getByTestId("lk-avatar-file"), file);
  return file;
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  relayAccountApi.dashboard.mockReset().mockResolvedValue({
    availableBalance: 12.5,
    balance: 12.5,
    activeTemporaryBalance: 0,
  });
  profileApi.get.mockReset().mockResolvedValue(PROFILE);
  profileApi.update.mockReset();
  prepareAvatar.mockReset().mockResolvedValue(NEW_AVATAR);
  account.reportError.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("ProfileSection: who you are", () => {
  it("shows the email, the registration date, the admin badge and linked sign-ins", () => {
    renderProfile(
      profileWith({
        role: "admin",
        thirdParty: {
          linuxdo: true,
          oidc: false,
          wechat: true,
          dingtalk: false,
        },
      }),
    );

    expect(
      screen.getByRole("heading", { name: "个人资料" }),
    ).toBeInTheDocument();
    expect(screen.getByText("user@example.com")).toBeInTheDocument();
    expect(
      screen.getByText(formatDate("2026-03-14T08:00:00Z", "zh")),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^注册于/)).not.toBeInTheDocument();
    expect(screen.getByText("管理员")).toBeInTheDocument();
    const linked = screen.getByRole("list", { name: "已绑定的第三方登录" });
    expect(
      within(linked)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["LinuxDo", "微信"]);
  });

  it("shows no badges for an ordinary account", () => {
    renderProfile();

    expect(screen.queryByText("管理员")).toBeNull();
    expect(
      screen.queryByRole("list", { name: "已绑定的第三方登录" }),
    ).toBeNull();
  });

  it("does not show the placeholder address of a third-party account", () => {
    renderProfile(
      profileWith({
        email: "linuxdo-1234@linuxdo-connect.invalid",
        emailBound: false,
      }),
    );

    expect(screen.getByText("还没有登录邮箱")).toBeInTheDocument();
    expect(
      screen.queryByText("linuxdo-1234@linuxdo-connect.invalid"),
    ).toBeNull();
  });
});

describe("ProfileSection: avatar", () => {
  it("draws an inline avatar", () => {
    renderProfile(profileWith({ avatarUrl: INLINE_AVATAR }));

    expect(screen.getByRole("img", { name: "头像" })).toHaveAttribute(
      "src",
      INLINE_AVATAR,
    );
  });

  it("never loads a remote avatar and asks for confirmation before removing it", async () => {
    const user = userEvent.setup();
    profileApi.update.mockResolvedValue(profileWith({ avatarUrl: null }));
    renderProfile(
      profileWith({ avatarUrl: "https://tracker.example.com/me.png" }),
    );

    expect(screen.queryByRole("img")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText("U")).toBeInTheDocument();
    expect(
      screen.getByText("已设置网页头像；为保护隐私，本应用不显示网络图片"),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "移除头像" }));
    const confirmDialog = await screen.findByRole("dialog", {
      name: "移除网页头像？",
    });
    expect(profileApi.update).not.toHaveBeenCalled();
    await user.click(
      within(confirmDialog).getByRole("button", { name: "移除" }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("头像已移除"),
    );
    expect(profileApi.update).toHaveBeenCalledWith({ avatarUrl: "" });
  });

  it("uploads the cropped image and shows it", async () => {
    const user = userEvent.setup();
    profileApi.update.mockResolvedValue(profileWith({ avatarUrl: NEW_AVATAR }));
    renderProfile();
    expect(screen.queryByRole("button", { name: "移除头像" })).toBeNull();

    const file = await chooseAvatar(user);

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("头像已更新"),
    );
    expect(prepareAvatar).toHaveBeenCalledWith(file);
    expect(profileApi.update).toHaveBeenCalledWith({ avatarUrl: NEW_AVATAR });
    expect(screen.getByRole("img", { name: "头像" })).toHaveAttribute(
      "src",
      NEW_AVATAR,
    );
  });

  it("removes the avatar", async () => {
    const user = userEvent.setup();
    profileApi.update.mockResolvedValue(profileWith({ avatarUrl: null }));
    renderProfile(profileWith({ avatarUrl: INLINE_AVATAR }));

    await user.click(screen.getByRole("button", { name: "移除头像" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("头像已移除"),
    );
    expect(profileApi.update).toHaveBeenCalledWith({ avatarUrl: "" });
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("button", { name: "移除头像" })).toBeNull();
  });

  it("says when the chosen file is not a usable image, without asking the gateway", async () => {
    const user = userEvent.setup();
    prepareAvatar.mockRejectedValue(new AvatarImageError("notImage"));
    renderProfile();

    await chooseAvatar(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "选的文件不是图片",
    );
    expect(profileApi.update).not.toHaveBeenCalled();
    expect(account.reportError).not.toHaveBeenCalled();
  });

  it("explains a rejected avatar", async () => {
    const user = userEvent.setup();
    const tooLarge = gatewayError("invalidRequest", "AVATAR_TOO_LARGE", 400);
    profileApi.update.mockRejectedValue(tooLarge);
    renderProfile();

    await chooseAvatar(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "头像没换成：头像图片太大了，请换一张小一点的",
    );
    expect(account.reportError).toHaveBeenCalledWith(tooLarge);
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe("ProfileSection: username", () => {
  it("saves a changed name on Enter", async () => {
    const user = userEvent.setup();
    profileApi.update.mockResolvedValue(profileWith({ username: "新名字" }));
    const client = renderProfile();
    expect(usernameInput()).toHaveValue("小明");

    await rename(user, "  新名字 {Enter}");

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("用户名已保存"),
    );
    // 两头的空白不存
    expect(profileApi.update).toHaveBeenCalledWith({ username: "新名字" });
    expect(profileApi.update).toHaveBeenCalledTimes(1);
    expect(usernameInput()).toHaveValue("新名字");
    expect(client.getQueryData<Profile>(relayQueryKeys.profile)?.username).toBe(
      "新名字",
    );
  });

  it("saves on blur, skips an unchanged name and cancels with Esc", async () => {
    const user = userEvent.setup();
    profileApi.update.mockResolvedValue(profileWith({ username: "阿明" }));
    renderProfile();
    const input = usernameInput();

    // 没改：点别处不发请求
    await user.click(input);
    await user.tab();
    expect(profileApi.update).not.toHaveBeenCalled();

    // Esc：放弃改动
    await user.type(input, "abc");
    expect(input).toHaveValue("小明abc");
    await user.keyboard("{Escape}");
    expect(input).toHaveValue("小明");
    await user.tab();
    expect(profileApi.update).not.toHaveBeenCalled();

    // 改了：点别处就保存
    await rename(user, "阿明");
    await user.tab();
    await waitFor(() =>
      expect(profileApi.update).toHaveBeenCalledWith({ username: "阿明" }),
    );
    await waitFor(() => expect(input).toHaveValue("阿明"));
    expect(profileApi.update).toHaveBeenCalledTimes(1);
  });

  it("refuses an empty name and one the gateway cannot store", async () => {
    const user = userEvent.setup();
    renderProfile();
    const input = usernameInput();

    await rename(user, "   {Enter}");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription(/用户名不能为空/);

    // 34 个汉字是 102 个字节：网关最多存 100 个字节
    await rename(user, `${"名".repeat(34)}{Enter}`);
    expect(input).toHaveAccessibleDescription(/用户名太长了/);
    expect(profileApi.update).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    expect(input).toHaveValue("小明");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(profileApi.update).not.toHaveBeenCalled();
  });

  it("keeps the new name on screen when the gateway does not send the profile back", async () => {
    const user = userEvent.setup();
    profileApi.update.mockResolvedValue(null);
    profileApi.get.mockResolvedValue(profileWith({ username: "新名字" }));
    renderProfile();

    await rename(user, "新名字{Enter}");

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("用户名已保存"),
    );
    expect(usernameInput()).toHaveValue("新名字");
    // 认不出回应：重新查一次资料
    await waitFor(() => expect(profileApi.get).toHaveBeenCalled());
    expect(usernameInput()).toHaveValue("新名字");
  });

  it("says why the name was not saved and keeps what was typed", async () => {
    const user = userEvent.setup();
    const failure = gatewayError("server", undefined, 500);
    profileApi.update.mockRejectedValue(failure);
    renderProfile();
    const input = usernameInput();

    await rename(user, "新名字{Enter}");

    await waitFor(() =>
      expect(input).toHaveAccessibleDescription(
        /用户名没保存上：LuchiKey 服务暂时出错/,
      ),
    );
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveValue("新名字");
    expect(account.reportError).toHaveBeenCalledWith(failure);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("shows concurrency, unlimited concurrency, and disabled status badge in ProfileStats", () => {
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.dashboard, {
      availableBalance: 128.5,
      balance: 125,
      activeTemporaryBalance: 3.5,
    });
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <ProfileSection
          profile={profileWith({
            concurrency: 5,
            status: "disabled",
            createdAt: "2026-03-14T08:00:00Z",
          })}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText("$128.50")).toBeInTheDocument();
    expect(screen.getByText("含签到赠送 $3.50")).toBeInTheDocument();
    expect(screen.getByText("5")).toBeInTheDocument();
    expect(screen.getByText("账号已停用")).toBeInTheDocument();

    rerender(
      <QueryClientProvider client={client}>
        <ProfileSection
          profile={profileWith({ concurrency: 0, status: "active" })}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText("不限")).toBeInTheDocument();
    expect(screen.queryByText("账号已停用")).not.toBeInTheDocument();
  });
});
