import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "@/components/ConfirmDialog";

describe("ConfirmDialog", () => {
  it("prevents cancel and confirm actions and renders spinner while pending", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    render(
      <ConfirmDialog
        isOpen
        title="Confirm write"
        message="Please wait"
        pending
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    const cancelButton = screen.getByRole("button", { name: "common.cancel" });
    const confirmButton = screen.getByRole("button", {
      name: "common.confirm",
    });
    expect(cancelButton).toBeDisabled();
    expect(confirmButton).toBeDisabled();
    expect(confirmButton).toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("confirm-dialog-spinner")).toBeInTheDocument();

    fireEvent.click(cancelButton);
    fireEvent.click(confirmButton);
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    expect(onCancel).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("supports isPending alias prop alongside pending (UX-07)", () => {
    render(
      <ConfirmDialog
        isOpen
        title="Delete item"
        message="Deleting..."
        isPending
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("button", { name: "common.cancel" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "common.confirm" }),
    ).toBeDisabled();
    expect(screen.getByTestId("confirm-dialog-spinner")).toBeInTheDocument();
  });

  it("auto-tracks async onConfirm Promise, blocks cancel/Esc/re-clicks, and settles cleanly (UX-07)", async () => {
    let resolveConfirm!: () => void;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveConfirm = resolve;
        }),
    );
    const onCancel = vi.fn();

    render(
      <ConfirmDialog
        isOpen
        title="Async delete"
        message="Are you sure?"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    const cancelButton = screen.getByRole("button", { name: "common.cancel" });
    const confirmButton = screen.getByRole("button", {
      name: "common.confirm",
    });

    fireEvent.click(confirmButton);
    expect(onConfirm).toHaveBeenCalledTimes(1);

    // Immediately locked with spinner while Promise is in-flight
    expect(confirmButton).toBeDisabled();
    expect(cancelButton).toBeDisabled();
    expect(screen.getByTestId("confirm-dialog-spinner")).toBeInTheDocument();

    // Duplicate click, cancel click, and Escape must all be blocked
    fireEvent.click(confirmButton);
    fireEvent.click(cancelButton);
    fireEvent.keyDown(confirmButton, { key: "Escape" });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();

    await act(async () => {
      resolveConfirm();
    });

    await waitFor(() => {
      expect(confirmButton).not.toBeDisabled();
      expect(cancelButton).not.toBeDisabled();
    });
    expect(screen.queryByTestId("confirm-dialog-spinner")).toBeNull();
  });

  it("keeps dialog open and clears pending spinner when async onConfirm rejects (UX-07)", async () => {
    let rejectConfirm!: (reason?: unknown) => void;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectConfirm = reject;
        }),
    );
    const onCancel = vi.fn();

    render(
      <ConfirmDialog
        isOpen
        title="Async cancel"
        message="Cancel order?"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    const confirmButton = screen.getByRole("button", {
      name: "common.confirm",
    });
    fireEvent.click(confirmButton);
    expect(screen.getByTestId("confirm-dialog-spinner")).toBeInTheDocument();

    await act(async () => {
      rejectConfirm(new Error("network failed"));
    });

    await waitFor(() => {
      expect(confirmButton).not.toBeDisabled();
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(onCancel).not.toHaveBeenCalled();
  });
});
