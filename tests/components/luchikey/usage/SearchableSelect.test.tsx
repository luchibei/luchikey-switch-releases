import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SearchableSelect } from "@/components/luchikey/usage/SearchableSelect";

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SearchableSelect", () => {
  it("filters locally case-insensitively, selects with Enter, and returns focus on Esc", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <SearchableSelect
        value="gpt-5"
        onChange={onChange}
        options={[
          { value: "claude-sonnet-4-6", label: "claude-sonnet-4-6" },
          { value: "gpt-5", label: "gpt-5" },
        ]}
        allLabel="全部模型"
        searchPlaceholder="搜索模型"
        emptyLabel="没有匹配的结果"
        ariaLabel="模型"
      />,
    );

    const trigger = screen.getByRole("combobox", { name: "模型" });
    expect(trigger).not.toHaveAttribute("aria-controls");
    await user.click(trigger);
    const controlledId = trigger.getAttribute("aria-controls");
    expect(controlledId).toBeTruthy();
    expect(screen.getByRole("listbox")).toHaveAttribute("id", controlledId);
    const input = screen.getByPlaceholderText("搜索模型");
    await user.type(input, "son");
    expect(
      screen.getByRole("option", { name: "claude-sonnet-4-6" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "gpt-5" }),
    ).not.toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("claude-sonnet-4-6");

    await user.click(trigger);
    await user.type(screen.getByPlaceholderText("搜索模型"), "zzzz");
    expect(screen.getByText("没有匹配的结果")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
  });

  it("debounces remote search by 300ms", () => {
    vi.useFakeTimers();
    const onSearch = vi.fn();
    render(
      <SearchableSelect
        value={null}
        onChange={vi.fn()}
        options={[]}
        allLabel="全部 Key"
        searchPlaceholder="搜索 Key"
        emptyLabel="没有匹配的结果"
        ariaLabel="API Key"
        remote
        onSearch={onSearch}
      />,
    );

    fireEvent.click(screen.getByRole("combobox", { name: "API Key" }));
    onSearch.mockClear();
    fireEvent.change(screen.getByPlaceholderText("搜索 Key"), {
      target: { value: "prod" },
    });
    expect(onSearch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(350);
    expect(onSearch).toHaveBeenCalledWith("prod");
  });

  it("renders explicit emptyLabel in remote mode and preserves selectedLabel when option leaves list", () => {
    render(
      <SearchableSelect
        value="7"
        selectedLabel="prod-key"
        onChange={vi.fn()}
        options={[]}
        allLabel="全部 Key"
        searchPlaceholder="搜索 Key"
        emptyLabel="没有匹配的结果"
        ariaLabel="API Key"
        remote
        onSearch={vi.fn()}
      />,
    );

    const trigger = screen.getByRole("combobox", { name: "API Key" });
    expect(trigger).toHaveTextContent("prod-key");

    fireEvent.click(trigger);
    expect(screen.getByText("没有匹配的结果")).toBeInTheDocument();
  });

  it("does not steal focus on outside click or Tab and disambiguates duplicate option labels", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <div>
        <SearchableSelect
          value={null}
          onChange={onChange}
          options={[
            { value: "1", label: "Shared Key" },
            { value: "2", label: "Shared Key" },
          ]}
          allLabel="全部 Key"
          searchPlaceholder="搜索 Key"
          emptyLabel="没有匹配的结果"
          ariaLabel="API Key"
        />
        <input aria-label="Outside input" />
      </div>,
    );

    const trigger = screen.getByRole("combobox", { name: "API Key" });
    const outside = screen.getByRole("textbox", { name: "Outside input" });

    // Disambiguate duplicate labels in cmdk via distinct data-value while staying searchable
    await user.click(trigger);
    await user.type(screen.getByPlaceholderText("搜索 Key"), "shared");
    const matches = screen.getAllByRole("option", { name: "Shared Key" });
    expect(matches).toHaveLength(2);
    expect(matches[0]!.getAttribute("data-value")).not.toBe(
      matches[1]!.getAttribute("data-value"),
    );
    await user.click(matches[1]!);
    expect(onChange).toHaveBeenCalledWith("2");

    // Outside click keeps focus on the clicked outside element instead of stealing it back to trigger
    await user.click(trigger);
    expect(screen.getByPlaceholderText("搜索 Key")).toBeInTheDocument();
    await user.click(outside);
    expect(outside).toHaveFocus();
    expect(trigger).not.toHaveFocus();
  });

  it("does not steal focus back to trigger when Tab leaves the open popover", async () => {
    const user = userEvent.setup();
    render(
      <div>
        <SearchableSelect
          value={null}
          onChange={vi.fn()}
          options={[{ value: "1", label: "Alpha" }]}
          allLabel="全部 Key"
          searchPlaceholder="搜索 Key"
          emptyLabel="没有匹配的结果"
          ariaLabel="API Key"
        />
        <input aria-label="Next field" />
      </div>,
    );

    const trigger = screen.getByRole("combobox", { name: "API Key" });
    await user.click(trigger);
    expect(screen.getByPlaceholderText("搜索 Key")).toBeInTheDocument();
    await user.tab();
    expect(trigger).not.toHaveFocus();
  });

  it("does not trigger remote onSearch while the popover is closed", () => {
    vi.useFakeTimers();
    const onSearch = vi.fn();
    render(
      <SearchableSelect
        value={null}
        onChange={vi.fn()}
        options={[]}
        allLabel="全部 Key"
        searchPlaceholder="搜索 Key"
        emptyLabel="没有匹配的结果"
        ariaLabel="API Key"
        remote
        onSearch={onSearch}
      />,
    );

    vi.advanceTimersByTime(500);
    expect(onSearch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("combobox", { name: "API Key" }));
    vi.advanceTimersByTime(350);
    expect(onSearch).toHaveBeenCalledWith("");
  });

  it("resets parent remote search when closing popover after non-empty query", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();
    const { unmount } = render(
      <SearchableSelect
        value={null}
        onChange={vi.fn()}
        options={[{ value: "1", label: "prod-key" }]}
        allLabel="全部 Key"
        searchPlaceholder="搜索 Key"
        emptyLabel="没有匹配的结果"
        ariaLabel="API Key"
        remote
        onSearch={onSearch}
      />,
    );

    // 1. Escape after non-empty search calls onSearch("")
    await user.click(screen.getByRole("combobox", { name: "API Key" }));
    await user.type(screen.getByPlaceholderText("搜索 Key"), "prod");
    onSearch.mockClear();
    await user.keyboard("{Escape}");
    expect(onSearch).toHaveBeenCalledWith("");
    unmount();

    // 2. Escape with empty search does not call onSearch
    onSearch.mockClear();
    const second = render(
      <SearchableSelect
        value={null}
        onChange={vi.fn()}
        options={[{ value: "1", label: "prod-key" }]}
        allLabel="全部 Key"
        searchPlaceholder="搜索 Key"
        emptyLabel="没有匹配的结果"
        ariaLabel="API Key"
        remote
        onSearch={onSearch}
      />,
    );
    await user.click(screen.getByRole("combobox", { name: "API Key" }));
    await user.keyboard("{Escape}");
    expect(onSearch).not.toHaveBeenCalled();
    second.unmount();

    // 3. Selecting an option after non-empty search calls onSearch("")
    onSearch.mockClear();
    render(
      <SearchableSelect
        value={null}
        onChange={vi.fn()}
        options={[{ value: "1", label: "prod-key" }]}
        allLabel="全部 Key"
        searchPlaceholder="搜索 Key"
        emptyLabel="没有匹配的结果"
        ariaLabel="API Key"
        remote
        onSearch={onSearch}
      />,
    );
    await user.click(screen.getByRole("combobox", { name: "API Key" }));
    await user.type(screen.getByPlaceholderText("搜索 Key"), "prod");
    onSearch.mockClear();
    await user.click(screen.getByRole("option", { name: "prod-key" }));
    expect(onSearch).toHaveBeenCalledWith("");
  });
});
