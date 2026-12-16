import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  AppPageHeader,
  WindowChromeProvider,
  WindowControlsContext,
} from "@/components/shell/AppPageHeader";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";

const STRIP_CONTROLS = <button type="button">Minimize</button>;

const getStrip = () =>
  document.querySelector<HTMLElement>("[data-tauri-drag-region]");

/** 内容区里放一个页头，下沿在 bottom（标题条模式下不该再按页头摆） */
function mountPageHeader(bottom: number) {
  const header = document.createElement("header");
  vi.spyOn(header, "getBoundingClientRect").mockReturnValue({
    bottom,
  } as DOMRect);
  const main = document.createElement("main");
  main.id = "content-area";
  main.append(header);
  document.body.append(main);
  return () => main.remove();
}

describe("window chrome in the LuchiKey title strip", () => {
  it("draws the dialog drag strip at the title strip's height, with the window controls in it", () => {
    const removeHeader = mountPageHeader(119);
    try {
      render(
        <WindowChromeProvider controls={STRIP_CONTROLS} placement="strip">
          <Dialog open>
            <DialogContent>
              <DialogTitle>Title</DialogTitle>
              <DialogDescription>Body</DialogDescription>
            </DialogContent>
          </Dialog>
        </WindowChromeProvider>,
      );
      const strip = getStrip();
      expect(strip).toHaveStyle({ height: "44px" });
      // 遮罩被 Radix 标了 aria-hidden，按名字查要带 hidden
      const minimize = screen.getByRole("button", {
        name: "Minimize",
        hidden: true,
      });
      expect(strip).toContainElement(minimize);
      // 和标题条里那组同一个标记：按钮尺寸、离右缘的距离都一样，遮罩下不会有重影
      expect(minimize.parentElement).toHaveAttribute(
        "data-window-controls",
        "strip",
      );
      expect(minimize).not.toHaveAttribute("data-tauri-drag-region");
    } finally {
      removeHeader();
    }
  });

  it("starts sheets below the title strip so the drawer leaves the window controls free", () => {
    render(
      <WindowChromeProvider controls={STRIP_CONTROLS} placement="strip">
        <Sheet open>
          <SheetContent closeLabel="close">
            <SheetTitle>Drawer</SheetTitle>
            <SheetDescription>Body</SheetDescription>
          </SheetContent>
        </Sheet>
      </WindowChromeProvider>,
    );
    expect(getStrip()).toHaveStyle({ height: "44px" });
    expect(screen.getByRole("dialog")).toHaveStyle({ top: "44px" });
  });

  it("leaves the window controls out of page headers but keeps them draggable", () => {
    render(
      <WindowChromeProvider controls={STRIP_CONTROLS} placement="strip">
        <AppPageHeader
          title="Skills"
          actions={<button type="button">Add</button>}
        />
      </WindowChromeProvider>,
    );
    const header = screen.getByRole("banner");
    expect(header).toHaveAttribute("data-page-header");
    expect(header).toHaveAttribute("data-tauri-drag-region");
    expect(
      screen.getByRole("heading", { level: 1, name: "Skills" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Minimize" })).toBeNull();
  });

  it("keeps the window controls at the end of page headers outside the LuchiKey shell", () => {
    render(
      <WindowControlsContext.Provider value={STRIP_CONTROLS}>
        <AppPageHeader title="Skills" />
      </WindowControlsContext.Provider>,
    );
    expect(screen.getByRole("banner")).toContainElement(
      screen.getByRole("button", { name: "Minimize" }),
    );
  });
});
