import { render, fireEvent } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { usePageScrollEdge } from "@/components/luchikey/shell/usePageScrollEdge";

/** 和真页面一样是 Fragment：页头、滚动区直接挂在白纸 main 下 */
function PageBody({ name }: { name: string }) {
  return (
    <>
      <header className="lk-sheet-header">{name} 页头</header>
      <div data-testid={`${name}-scroll`} className="lk-page-scroll">
        内容
      </div>
      <div data-testid={`${name}-other`} className="overflow-y-auto">
        别的滚动区
      </div>
    </>
  );
}

/** 外壳：白纸 main 跨页常驻，换页只换里面的页面 */
function Sheet({
  page = "wallet",
  withHook = true,
}: {
  page?: string;
  withHook?: boolean;
}) {
  return (
    <>
      {withHook ? <Hooked /> : null}
      <main data-testid="sheet">
        <PageBody key={page} name={page} />
      </main>
    </>
  );
}

function Hooked() {
  usePageScrollEdge();
  return null;
}

function scrollTo(element: HTMLElement, top: number) {
  Object.defineProperty(element, "scrollTop", {
    value: top,
    configurable: true,
  });
  fireEvent.scroll(element);
}

/** 整个文档里带标记的元素（包括常驻的 main） */
const marked = () => [...document.querySelectorAll("[data-lk-scrolled]")];

describe("usePageScrollEdge", () => {
  it("marks the page scroll area itself while it is scrolled", () => {
    const { getByTestId } = render(<Sheet />);
    const scroll = getByTestId("wallet-scroll");

    expect(marked()).toEqual([]);
    scrollTo(scroll, 40);
    expect(marked()).toEqual([scroll]);
    scrollTo(scroll, 0);
    expect(marked()).toEqual([]);
  });

  it("ignores a tiny scroll and scroll areas that are not page scroll areas", () => {
    const { getByTestId } = render(<Sheet />);

    scrollTo(getByTestId("wallet-scroll"), 1);
    expect(marked()).toEqual([]);
    scrollTo(getByTestId("wallet-other"), 120);
    expect(marked()).toEqual([]);
  });

  it("leaves no mark on the shared sheet when the page changes", () => {
    const { getByTestId, rerender } = render(<Sheet page="wallet" />);
    scrollTo(getByTestId("wallet-scroll"), 40);
    expect(marked()).toHaveLength(1);

    // 换到首页：新页面的页头不能一出来就带着线
    rerender(<Sheet page="home" />);
    expect(getByTestId("home-scroll")).toBeInTheDocument();
    expect(marked()).toEqual([]);
  });

  it("stops listening after unmount", () => {
    const { getByTestId, rerender } = render(<Sheet />);
    rerender(<Sheet withHook={false} />);

    scrollTo(getByTestId("wallet-scroll"), 40);
    expect(marked()).toEqual([]);
  });
});
