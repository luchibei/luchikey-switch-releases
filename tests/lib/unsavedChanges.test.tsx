import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { FullScreenPanel } from "@/components/common/FullScreenPanel";
import {
  Sheet,
  SheetCancelButton,
  SheetPageContent,
} from "@/components/ui/sheet";
import {
  discardUnsavedChanges,
  hasUnsavedChanges,
  useUnsavedChangesFlag,
  useUnsavedChangesTracker,
} from "@/lib/unsavedChanges";

function Editor({ enabled = true }: { enabled?: boolean }) {
  return (
    <div {...useUnsavedChangesTracker(enabled)}>
      <input aria-label="name" />
      <button type="button" role="checkbox" aria-checked="false">
        claude
      </button>
      <button type="button" aria-pressed="false" data-unsaved-ignore>
        reveal
      </button>
      <button type="button">expand</button>
    </div>
  );
}

describe("unsaved changes tracker", () => {
  afterEach(() => discardUnsavedChanges());

  it("registers typing and edit controls, not view toggles or plain buttons", () => {
    render(<Editor />);
    fireEvent.click(screen.getByRole("button", { name: "reveal" }));
    fireEvent.click(screen.getByRole("button", { name: "expand" }));
    expect(hasUnsavedChanges()).toBe(false);

    fireEvent.click(screen.getByRole("checkbox", { name: "claude" }));
    expect(hasUnsavedChanges()).toBe(true);
  });

  it("registers text input and drops the entry on unmount", () => {
    const view = render(<Editor />);
    fireEvent.input(screen.getByRole("textbox", { name: "name" }), {
      target: { value: "x" },
    });
    expect(hasUnsavedChanges()).toBe(true);
    view.unmount();
    expect(hasUnsavedChanges()).toBe(false);
  });

  it("does nothing while disabled and forgets edits once disabled", () => {
    const view = render(<Editor enabled={false} />);
    fireEvent.input(screen.getByRole("textbox", { name: "name" }));
    expect(hasUnsavedChanges()).toBe(false);

    view.rerender(<Editor />);
    fireEvent.input(screen.getByRole("textbox", { name: "name" }));
    expect(hasUnsavedChanges()).toBe(true);
    view.rerender(<Editor enabled={false} />);
    expect(hasUnsavedChanges()).toBe(false);
  });

  it("tracks FullScreenPanel only when asked and only while open", () => {
    const panel = (props: { open: boolean; track: boolean }) => (
      <FullScreenPanel
        isOpen={props.open}
        title="Edit"
        onClose={() => undefined}
        trackUnsavedChanges={props.track}
      >
        <input aria-label="field" />
      </FullScreenPanel>
    );
    const view = render(panel({ open: true, track: false }));
    fireEvent.input(screen.getByRole("textbox", { name: "field" }));
    expect(hasUnsavedChanges()).toBe(false);

    view.rerender(panel({ open: true, track: true }));
    fireEvent.input(screen.getByRole("textbox", { name: "field" }));
    expect(hasUnsavedChanges()).toBe(true);
    view.rerender(panel({ open: false, track: true }));
    expect(hasUnsavedChanges()).toBe(false);
  });

  it("tracks sheet editor pages", () => {
    render(
      <Sheet open modal={false}>
        <SheetPageContent title="Edit MCP" closeLabel="back">
          <textarea aria-label="body" />
        </SheetPageContent>
      </Sheet>,
    );
    fireEvent.input(screen.getByRole("textbox", { name: "body" }));
    expect(hasUnsavedChanges()).toBe(true);
  });

  it("ignores filter inputs marked data-unsaved-ignore while tracking explicit edit buttons", () => {
    function FilterAndClearScope() {
      return (
        <div {...useUnsavedChangesTracker()}>
          <input aria-label="filter" data-unsaved-ignore />
          <button type="button" data-unsaved-edit>
            clear-icon
          </button>
        </div>
      );
    }

    render(<FilterAndClearScope />);
    fireEvent.input(screen.getByRole("textbox", { name: "filter" }), {
      target: { value: "claude" },
    });
    expect(hasUnsavedChanges()).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "clear-icon" }));
    expect(hasUnsavedChanges()).toBe(true);
  });

  it("registers manual dirty flags and prompts on footer cancel / SheetCancelButton", () => {
    function ManualDirtyDemo({ dirty }: { dirty: boolean }) {
      useUnsavedChangesFlag(dirty);
      return null;
    }
    const manual = render(<ManualDirtyDemo dirty={false} />);
    expect(hasUnsavedChanges()).toBe(false);
    manual.rerender(<ManualDirtyDemo dirty={true} />);
    expect(hasUnsavedChanges()).toBe(true);
    manual.unmount();
    expect(hasUnsavedChanges()).toBe(false);

    let closed = false;
    const panel = render(
      <FullScreenPanel
        isOpen
        dirty
        title="Workspace"
        onClose={() => {
          closed = true;
        }}
        footer={({ requestClose }) => (
          <button type="button" onClick={requestClose}>
            footer-cancel
          </button>
        )}
      >
        <div>markdown</div>
      </FullScreenPanel>,
    );
    expect(hasUnsavedChanges()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "footer-cancel" }));
    expect(closed).toBe(false);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "common.unsavedLeaveConfirm" }),
    );
    expect(closed).toBe(true);
    panel.unmount();

    let fallbackClosed = false;
    render(
      <Sheet open modal={false}>
        <SheetPageContent title="Edit Prompt" closeLabel="back">
          <textarea aria-label="prompt-body" />
          <SheetCancelButton
            fallbackClose={() => {
              fallbackClosed = true;
            }}
          >
            sheet-cancel
          </SheetCancelButton>
        </SheetPageContent>
      </Sheet>,
    );
    fireEvent.input(screen.getByRole("textbox", { name: "prompt-body" }), {
      target: { value: "changed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "sheet-cancel" }));
    expect(fallbackClosed).toBe(false);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("locks back button and Escape on FullScreenPanel and SheetPageContent when disableClose is true", () => {
    let panelClosed = false;
    const panel = render(
      <FullScreenPanel
        isOpen
        disableClose
        title="Saving Panel"
        onClose={() => {
          panelClosed = true;
        }}
      >
        <div>body</div>
      </FullScreenPanel>,
    );
    const panelBack = screen.getByRole("button", { name: "common.back" });
    expect(panelBack).toBeDisabled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(panelClosed).toBe(false);

    panel.rerender(
      <FullScreenPanel
        isOpen
        disableClose={false}
        title="Saving Panel"
        onClose={() => {
          panelClosed = true;
        }}
      >
        <div>body</div>
      </FullScreenPanel>,
    );
    expect(screen.getByRole("button", { name: "common.back" })).toBeEnabled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(panelClosed).toBe(true);
    panel.unmount();

    let sheetOpen = true;
    render(
      <Sheet
        open={sheetOpen}
        modal={false}
        onOpenChange={(next) => {
          sheetOpen = next;
        }}
      >
        <SheetPageContent title="Saving Sheet" closeLabel="back" disableClose>
          <div>sheet-body</div>
        </SheetPageContent>
      </Sheet>,
    );
    const sheetBack = screen.getByRole("button", { name: "back" });
    expect(sheetBack).toBeDisabled();
    fireEvent.keyDown(sheetBack, { key: "Escape" });
    expect(sheetOpen).toBe(true);
  });
});
