import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DialogActions, FieldError } from "@/components/luchikey/kit";

describe("DialogActions", () => {
  it("shows a form error right above the buttons, in the same footer", () => {
    const { container } = render(
      <DialogActions error="创建失败：网络断了">
        <button type="button">取消</button>
        <button type="submit">创建</button>
      </DialogActions>,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("创建失败：网络断了");
    const footer = container.firstElementChild as HTMLElement;
    expect(footer).toContainElement(alert);
    expect(footer).toContainElement(
      screen.getByRole("button", { name: "创建" }),
    );
    // 出错在按钮前面：读屏和 Tab 顺序都是先原因、后按钮
    const order = Array.from(footer.querySelectorAll("[role='alert'], button"));
    expect(order[0]).toBe(alert);
  });

  it("renders only the buttons when there is no error and includes a top hairline divider", () => {
    const { container } = render(
      <DialogActions error={null}>
        <button type="button">取消</button>
      </DialogActions>,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "取消" })).toBeInTheDocument();
    const footer = container.firstElementChild as HTMLElement;
    expect(footer.className).toContain("border-t");
    expect(footer.className).toContain("border-[var(--lk-line)]");
  });
});

describe("FieldError", () => {
  it("is the description an invalid input points to, with a decorative icon", () => {
    render(
      <>
        <input
          aria-label="额度上限"
          aria-invalid
          aria-describedby="quota-error"
        />
        <FieldError id="quota-error">额度要填 0 或正数</FieldError>
      </>,
    );
    const input = screen.getByRole("textbox", { name: "额度上限" });
    expect(input).toHaveAccessibleDescription("额度要填 0 或正数");
    const message = document.getElementById("quota-error");
    expect(message?.querySelector("svg")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    // 不是 alert：焦点回到框上时由 aria-describedby 念出，不会和整张表单的出错抢着播报
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
