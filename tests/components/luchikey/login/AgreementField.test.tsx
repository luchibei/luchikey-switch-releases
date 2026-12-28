import { useState } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayLoginAgreement } from "@/lib/api/relayAccount";
import {
  AgreementField,
  AgreementLoadFailed,
  AgreementLoading,
} from "@/components/luchikey/login/AgreementField";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle("en", "translation", EDITION_MESSAGES.en, true, true);
  Element.prototype.scrollIntoView = vi.fn();
});

function Harness({
  agreement,
  initialChecked = false,
}: {
  agreement: RelayLoginAgreement;
  initialChecked?: boolean;
}) {
  const [checked, setChecked] = useState(initialChecked);
  const [attention, setAttention] = useState(0);
  return (
    <div>
      <AgreementField
        agreement={agreement}
        checked={checked}
        onCheckedChange={setChecked}
        attention={attention}
      />
      <button type="button" onClick={() => setAttention((n) => n + 1)}>
        trigger-attention
      </button>
    </div>
  );
}

describe("AgreementField", () => {
  it("renders Markdown with NoticeMarkdown and falls back to plain text over 60k chars", async () => {
    const user = userEvent.setup();
    const agreement: RelayLoginAgreement = {
      enabled: true,
      mode: "checkbox",
      revision: "v1",
      updatedAt: "2026-03-31",
      documents: [
        { id: "terms", title: "服务条款", contentMd: "## 第一条\n- 甲\n- 乙" },
        {
          id: "long",
          title: "长协议",
          contentMd: "## 标题\n" + "x".repeat(60_005),
        },
      ],
    };
    render(<Harness agreement={agreement} />);

    await user.click(screen.getByRole("button", { name: "《服务条款》" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "第一条" }),
    ).toBeInTheDocument();
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(2);
    expect(dialog).not.toHaveTextContent("##");

    await user.click(within(dialog).getByRole("button", { name: "同意" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("checkbox")).toBeChecked();

    await user.click(screen.getByRole("button", { name: "《长协议》" }));
    const longDialog = await screen.findByRole("dialog");
    expect(longDialog).toHaveTextContent("## 标题");
  });

  it("highlights and focuses checkbox when attention increases while unchecked", async () => {
    const user = userEvent.setup();
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;
    const agreement: RelayLoginAgreement = {
      enabled: true,
      mode: "checkbox",
      revision: "v1",
      updatedAt: "",
      documents: [{ id: "terms", title: "服务条款", contentMd: "内容" }],
    };
    render(<Harness agreement={agreement} />);

    await user.click(screen.getByRole("button", { name: "trigger-attention" }));
    const checkbox = screen.getByRole("checkbox");
    expect(checkbox).toHaveFocus();
    expect(checkbox).toHaveAttribute("aria-invalid", "true");
    expect(scrollSpy).toHaveBeenCalled();
    expect(checkbox.closest("[data-attention='true']")).not.toBeNull();

    await user.click(checkbox);
    expect(checkbox.closest("[data-attention='true']")).toBeNull();
  });

  it("generates unique checkbox ids when multiple instances render", () => {
    const agreement = {
      enabled: true,
      mode: "checkbox" as const,
      revision: "v1",
      updatedAt: "",
      documents: [{ id: "terms", title: "服务条款", contentMd: "Text" }],
    };
    render(
      <>
        <Harness agreement={agreement} />
        <Harness agreement={agreement} />
      </>,
    );
    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0].id).toBeTruthy();
    expect(checkboxes[0].id).not.toBe(checkboxes[1].id);
  });

  it("localizes agreement title in English", async () => {
    await i18n.changeLanguage("en");
    try {
      render(
        <Harness
          agreement={{
            enabled: true,
            mode: "checkbox",
            revision: "v1",
            updatedAt: "",
            documents: [{ id: "terms", title: "服务条款", contentMd: "Text" }],
          }}
        />,
      );
      expect(
        screen.getByRole("button", { name: "“Terms of Service”" }),
      ).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage("zh");
    }
  });

  it("shows explicit loading copy instead of truncated agreePrefix and exposes slow-load recovery actions", async () => {
    vi.useFakeTimers();
    try {
      const onSwitchMirrorAuto = vi.fn();
      const onOpenProxy = vi.fn();

      render(
        <AgreementLoading
          recovery={{
            showAutoMirror: true,
            onSwitchMirrorAuto,
            onOpenProxy,
          }}
        />,
      );

      expect(screen.getByText("正在加载服务协议…")).toBeInTheDocument();
      expect(screen.queryByText("我已阅读并同意…")).toBeNull();
      expect(screen.queryByTestId("lk-agreement-slow-hint")).toBeNull();

      await vi.advanceTimersByTimeAsync(3_999);
      expect(screen.queryByTestId("lk-agreement-slow-hint")).toBeNull();

      await vi.advanceTimersByTimeAsync(1);
      expect(screen.getByTestId("lk-agreement-slow-hint")).toBeInTheDocument();
      expect(screen.getByTestId("lk-agreement-auto-mirror")).toHaveTextContent(
        "切回自动选线",
      );
      expect(screen.getByTestId("lk-agreement-open-proxy")).toHaveTextContent(
        "检查代理设置",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("exposes auto-mirror and proxy recovery actions on AgreementLoadFailed", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const onSwitchMirrorAuto = vi.fn();
    const onOpenProxy = vi.fn();

    render(
      <AgreementLoadFailed
        onRetry={onRetry}
        recovery={{
          showAutoMirror: true,
          onSwitchMirrorAuto,
          onOpenProxy,
        }}
      />,
    );

    await user.click(screen.getByTestId("lk-agreement-auto-mirror"));
    expect(onSwitchMirrorAuto).toHaveBeenCalledTimes(1);
    await user.click(screen.getByTestId("lk-agreement-open-proxy"));
    expect(onOpenProxy).toHaveBeenCalledTimes(1);
  });

  it("uses DialogHeading in the agreement modal matching AgreementDocumentsDialog (A7)", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        agreement={{
          enabled: true,
          mode: "checkbox",
          revision: "v1",
          updatedAt: "2026-04-01",
          documents: [{ id: "terms", title: "服务条款", contentMd: "正文" }],
        }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "《服务条款》" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.querySelector("[data-lk-badge]")).not.toBeNull();
    expect(
      within(dialog).getByRole("heading", { name: "服务条款" }),
    ).toBeInTheDocument();
  });
});
