import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CodeInput } from "@/components/luchikey/kit/CodeInput";

describe("CodeInput", () => {
  it("extracts a 6-digit code when pasting a full notification message", () => {
    const onValueChange = vi.fn();
    const onComplete = vi.fn();
    render(
      <CodeInput
        aria-label="verification code"
        value=""
        onValueChange={onValueChange}
        onComplete={onComplete}
      />,
    );

    const input = screen.getByLabelText("verification code");
    expect(input).not.toHaveAttribute("maxLength");

    fireEvent.paste(input, {
      clipboardData: {
        getData: () =>
          "LuchiKey: your verification code is 654321, valid for 5 minutes.",
      },
    });

    expect(onValueChange).toHaveBeenCalledWith("654321");
    expect(onComplete).toHaveBeenCalledWith("654321");
  });

  it("extracts 3-3 hyphenated or spaced 6-digit codes cleanly", () => {
    const onValueChange = vi.fn();
    const onComplete = vi.fn();
    render(
      <CodeInput
        aria-label="verification code"
        value=""
        onValueChange={onValueChange}
        onComplete={onComplete}
      />,
    );

    const input = screen.getByLabelText("verification code");
    fireEvent.paste(input, {
      clipboardData: {
        getData: () => "Step 1: enter code 987-654 to finish setup",
      },
    });

    expect(onValueChange).toHaveBeenCalledWith("987654");
    expect(onComplete).toHaveBeenCalledWith("987654");
  });
});
