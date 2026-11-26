import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QR_MATRIX } from "./totpFixtures";

const qrApi = vi.hoisted(() => ({ matrix: vi.fn() }));
vi.mock("@/lib/api/relayQr", () => ({ qrApi }));

import { SecretQr } from "@/components/luchikey/accountPage/twoFactor/SecretQr";

const TEXT = "otpauth://totp/LuchiKey:a@b.c?secret=JBSWY3DPEHPK3PXP";

beforeEach(() => {
  qrApi.matrix.mockReset().mockResolvedValue(QR_MATRIX);
});

describe("SecretQr", () => {
  it("draws the matrix black on white with a name for screen readers", async () => {
    render(<SecretQr text={TEXT} label="两步验证二维码" failedText="failed" />);

    const svg = await screen.findByRole("img", { name: "两步验证二维码" });
    expect(qrApi.matrix).toHaveBeenCalledWith(TEXT);
    // 四周留 4 格白边；格子固定黑色、底固定白色（深色主题里也不反色）
    expect(svg).toHaveAttribute("viewBox", "-4 -4 37 37");
    expect(svg.querySelector("rect")).toHaveAttribute("fill", "#ffffff");
    expect(svg.querySelector("path")).toHaveAttribute("d", QR_MATRIX.path);
    expect(svg.querySelector("path")).toHaveAttribute("fill", "#000000");
  });

  it("says so when the code cannot be drawn", async () => {
    qrApi.matrix.mockRejectedValue("too long");
    render(<SecretQr text={TEXT} label="QR" failedText="画不出来" />);

    expect(await screen.findByRole("alert")).toHaveTextContent("画不出来");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("drops the old matrix when the text changes and ignores late answers", async () => {
    let answerFirst: (value: typeof QR_MATRIX) => void = () => {};
    qrApi.matrix
      .mockReturnValueOnce(
        new Promise((resolve) => {
          answerFirst = resolve;
        }),
      )
      .mockResolvedValueOnce({ size: 21, path: "M1 1h1v1h-1z" });
    const { rerender } = render(
      <SecretQr text={TEXT} label="QR" failedText="failed" />,
    );
    rerender(<SecretQr text={`${TEXT}2`} label="QR" failedText="failed" />);

    const svg = await screen.findByRole("img", { name: "QR" });
    expect(svg.querySelector("path")).toHaveAttribute("d", "M1 1h1v1h-1z");
    // 上一个内容的点阵这时才到：不能把新的换掉
    answerFirst(QR_MATRIX);
    await waitFor(() =>
      expect(
        screen.getByRole("img", { name: "QR" }).querySelector("path"),
      ).toHaveAttribute("d", "M1 1h1v1h-1z"),
    );
  });

  it("does not keep the matrix in any query cache", () => {
    // 不需要 QueryClientProvider 就能画：点阵只在组件状态里
    expect(() =>
      render(<SecretQr text={TEXT} label="QR" failedText="failed" />),
    ).not.toThrow();
  });
});
