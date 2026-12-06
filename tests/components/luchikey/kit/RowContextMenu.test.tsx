import { createPortal } from "react-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RowContextMenu } from "@/components/luchikey/kit/RowContextMenu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { disableContextMenu } from "@/lib/disableContextMenu";

const ROW_TITLE = "我的 Key";

function Row({
  onEdit = vi.fn(),
  onDelete = vi.fn(),
}: {
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  return (
    <RowContextMenu
      labelledBy="row-title"
      items={
        <>
          <DropdownMenuItem onSelect={onEdit}>编辑</DropdownMenuItem>
          <DropdownMenuItem onSelect={onDelete}>删除</DropdownMenuItem>
        </>
      }
    >
      <article data-testid="row" aria-labelledby="row-title">
        <h2 id="row-title">{ROW_TITLE}</h2>
        <button type="button">复制</button>
        <input aria-label="备注" />
        <p data-testid="row-text">sk-****1234</p>
        {/* 行里打开的浮层（「⋯」菜单之类）：DOM 在 body 下，React 事件却会冒到行上 */}
        {createPortal(<p data-testid="row-popover">浮层</p>, document.body)}
      </article>
    </RowContextMenu>
  );
}

const anchor = () =>
  document.querySelector<HTMLElement>("[data-lk-row-menu-anchor]");

function selectText(node: Node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

afterEach(() => {
  window.getSelection()?.removeAllRanges();
});

describe("RowContextMenu", () => {
  it("opens the row's menu at the pointer on right-click, named by the row title", () => {
    render(<Row />);

    const notCancelled = fireEvent.contextMenu(screen.getByTestId("row-text"), {
      clientX: 120,
      clientY: 80,
    });

    expect(notCancelled).toBe(false);
    expect(screen.getByRole("menu", { name: ROW_TITLE })).toBeInTheDocument();
    expect(anchor()).toHaveStyle({ left: "120px", top: "80px" });
  });

  it("runs the chosen item and gives focus back to the row", async () => {
    const onEdit = vi.fn();
    render(<Row onEdit={onEdit} />);
    const row = screen.getByTestId("row");

    fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "编辑" }));

    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await waitFor(() => expect(row).toHaveFocus());
  });

  it("opens from Shift+F10 under the focused control and returns focus to it on Escape", async () => {
    render(<Row />);
    const copy = screen.getByRole("button", { name: "复制" });
    const rect = vi
      .spyOn(copy, "getBoundingClientRect")
      .mockReturnValue(
        DOMRect.fromRect({ x: 40, y: 20, width: 60, height: 28 }),
      );
    try {
      copy.focus();
      const notCancelled = fireEvent.keyDown(copy, {
        key: "F10",
        shiftKey: true,
      });

      expect(notCancelled).toBe(false);
      expect(anchor()).toHaveStyle({ left: "40px", top: "48px" });
      const first = screen.getByRole("menuitem", { name: "编辑" });
      await waitFor(() => expect(first).toHaveFocus());

      fireEvent.keyDown(first, { key: "Escape" });
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      await waitFor(() => expect(copy).toHaveFocus());
    } finally {
      rect.mockRestore();
    }
  });

  it("opens from the menu key on the focused row, just inside its corner", async () => {
    render(<Row />);
    const row = screen.getByTestId("row");
    const rect = vi
      .spyOn(row, "getBoundingClientRect")
      .mockReturnValue(
        DOMRect.fromRect({ x: 100, y: 50, width: 600, height: 120 }),
      );
    try {
      row.focus();
      fireEvent.keyDown(row, { key: "ContextMenu" });

      expect(screen.getByRole("menu", { name: ROW_TITLE })).toBeInTheDocument();
      expect(anchor()).toHaveStyle({ left: "112px", top: "62px" });
      await waitFor(() =>
        expect(screen.getByRole("menuitem", { name: "编辑" })).toHaveFocus(),
      );
    } finally {
      rect.mockRestore();
    }
  });

  it("ignores other F10 chords", () => {
    render(<Row />);
    const copy = screen.getByRole("button", { name: "复制" });

    fireEvent.keyDown(copy, { key: "F10" });
    fireEvent.keyDown(copy, { key: "F10", shiftKey: true, ctrlKey: true });

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("leaves the native menu to text fields and selected text", () => {
    render(<Row />);
    const input = screen.getByRole("textbox", { name: "备注" });

    expect(fireEvent.contextMenu(input)).toBe(true);
    expect(fireEvent.keyDown(input, { key: "F10", shiftKey: true })).toBe(true);

    const text = screen.getByTestId("row-text");
    selectText(text);
    expect(fireEvent.contextMenu(text)).toBe(true);

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("does not open for events from the row's own popovers", () => {
    render(<Row />);

    expect(fireEvent.contextMenu(screen.getByTestId("row-popover"))).toBe(true);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("keeps working with the window-wide disableContextMenu", () => {
    const stopBlocking = disableContextMenu();
    try {
      render(
        <>
          <Row />
          <p data-testid="outside">别处</p>
        </>,
      );

      // 别处：只是挡掉 WebView 的菜单，不弹我们的
      expect(fireEvent.contextMenu(screen.getByTestId("outside"))).toBe(false);
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();

      // 行上：弹我们的菜单
      expect(fireEvent.contextMenu(screen.getByTestId("row-text"))).toBe(false);
      expect(screen.getByRole("menu", { name: ROW_TITLE })).toBeInTheDocument();
    } finally {
      stopBlocking();
    }
  });
});
