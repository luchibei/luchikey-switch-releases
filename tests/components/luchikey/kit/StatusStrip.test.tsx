import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  StatusStrip,
  type StatusStripCell,
} from "@/components/luchikey/kit/StatusStrip";

const CELLS: StatusStripCell[] = [
  { key: "a", state: "ok", label: "10:00", detail: "正常" },
  { key: "b", state: "down", label: "10:05", detail: "服务异常" },
  { key: "c", state: "unknown", label: "10:10", pulse: true },
];

describe("StatusStrip", () => {
  it("pulses only the marked cells", () => {
    render(<StatusStrip cells={CELLS} ariaLabel="strip" />);
    const [first, second, third] = screen.getAllByRole("button");
    expect(third.className).toMatch(/animate-pulse/);
    expect(first.className).not.toMatch(/animate-pulse/);
    expect(second.className).not.toMatch(/animate-pulse/);
  });

  it("moves focus with arrows, Home and End", () => {
    render(<StatusStrip cells={CELLS} ariaLabel="strip" />);
    const buttons = screen.getAllByRole("button");
    buttons[0].focus();
    fireEvent.keyDown(buttons[0], { key: "ArrowRight" });
    expect(document.activeElement).toBe(buttons[1]);
    fireEvent.keyDown(buttons[1], { key: "End" });
    expect(document.activeElement).toBe(buttons[2]);
    fireEvent.keyDown(buttons[2], { key: "ArrowRight" });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(buttons[0], { key: "ArrowLeft" });
    expect(document.activeElement).toBe(buttons[2]);
    fireEvent.keyDown(buttons[2], { key: "Home" });
    expect(document.activeElement).toBe(buttons[0]);
  });

  it("shows label · detail for the active cell and names cells with it", () => {
    render(<StatusStrip cells={CELLS} ariaLabel="strip" />);
    expect(
      screen.getByRole("button", { name: "10:05 · 服务异常" }),
    ).toBeInTheDocument();
    fireEvent.mouseEnter(
      screen.getByRole("button", { name: "10:05 · 服务异常" }),
    );
    expect(screen.getByText("10:05 · 服务异常")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "10:10" })).toBeInTheDocument();
  });

  it("shows emptyText without cells", () => {
    render(
      <StatusStrip cells={[]} ariaLabel="strip" emptyText="暂无状态记录" />,
    );
    expect(screen.getByText("暂无状态记录")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
