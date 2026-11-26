import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { SendCodeButton } from "@/components/luchikey/kit";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

afterEach(() => {
  vi.useRealTimers();
});

/** 让挂起的 Promise 走完（假时钟下 await 不会自己推进） */
async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("SendCodeButton", () => {
  it("counts down after sending and can be sent again afterwards", async () => {
    vi.useFakeTimers();
    const onSend = vi.fn().mockResolvedValue(3);
    render(<SendCodeButton onSend={onSend} />);

    fireEvent.click(screen.getByRole("button", { name: "发送验证码" }));
    await flush();
    expect(onSend).toHaveBeenCalledTimes(1);
    const waiting = screen.getByRole("button", { name: /秒后重发/ });
    expect(waiting).toBeDisabled();
    expect(waiting).toHaveTextContent("3 秒后重发");

    // 倒计时中点不动
    fireEvent.click(waiting);
    expect(onSend).toHaveBeenCalledTimes(1);

    // 一秒一秒地走：每走一秒 React 提交一次、排下一秒的定时器（一次走完 3 秒只会走一格）
    for (let second = 0; second < 4; second += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
    }
    expect(screen.getByRole("button", { name: "重新发送" })).toBeEnabled();
  });

  it("waits as long as the gateway says when codes are sent too often", async () => {
    vi.useFakeTimers();
    const error = {
      kind: "rateLimited",
      message: "too frequent",
      retryAfter: 42,
    };
    const onSend = vi.fn().mockRejectedValue(error);
    const onError = vi.fn();
    render(<SendCodeButton onSend={onSend} onError={onError} />);

    fireEvent.click(screen.getByRole("button", { name: "发送验证码" }));
    await flush();
    expect(onError).toHaveBeenCalledWith(error);
    expect(screen.getByRole("button", { name: /秒后重发/ })).toHaveTextContent(
      "42 秒后重发",
    );
  });

  it("can be sent again at once after an ordinary failure", async () => {
    const onSend = vi.fn().mockRejectedValue({ kind: "network", message: "x" });
    render(<SendCodeButton onSend={onSend} onError={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "发送验证码" }));
    await flush();
    expect(screen.getByRole("button", { name: "发送验证码" })).toBeEnabled();
  });

  it("stays disabled when the caller says the input is not ready", () => {
    render(<SendCodeButton onSend={vi.fn()} disabled />);
    expect(screen.getByRole("button", { name: "发送验证码" })).toBeDisabled();
  });
});
