import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";

import JsonEditor from "@/components/JsonEditor";

describe("JsonEditor", () => {
  it("renders an editable equal-height textarea fallback before CodeMirror mounts and upgrades seamlessly", async () => {
    const onChange = vi.fn();
    const { container, rerender } = render(
      <JsonEditor
        id="lazy-fallback-json"
        ariaLabel="Lazy JSON"
        value='{"a":1}'
        onChange={onChange}
        height={96}
      />,
    );

    const fallback = container.querySelector<HTMLTextAreaElement>(
      'textarea[data-json-editor-fallback="true"]',
    );
    expect(fallback).not.toBeNull();
    expect(fallback).toHaveAttribute("id", "lazy-fallback-json");
    expect(fallback).toHaveAttribute("aria-label", "Lazy JSON");
    expect(fallback).toHaveStyle({ height: "96px" });

    fireEvent.change(fallback!, { target: { value: '{"a":2}' } });
    expect(onChange).toHaveBeenCalledWith('{"a":2}');
    rerender(
      <JsonEditor
        id="lazy-fallback-json"
        ariaLabel="Lazy JSON"
        value='{"a":2}'
        onChange={onChange}
        height={96}
      />,
    );

    await waitFor(() => {
      expect(container.querySelector(".cm-content")).not.toBeNull();
    });
    const content = container.querySelector(".cm-content") as HTMLElement;
    const view = EditorView.findFromDOM(content);
    expect(view?.state.doc.toString()).toBe('{"a":2}');
  });

  it("B-03: keeps CodeMirror out of static runtime imports via React.lazy", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/JsonEditor.tsx"),
      "utf8",
    );
    // 允许 import type，但严禁静态运行时导入 codemirror / @codemirror/*
    const staticRuntimeCodemirrorImports = source
      .split(/\r?\n/)
      .filter(
        (line) =>
          /^\s*import\s+(?!type\b)/.test(line) &&
          /["'](?:codemirror|@codemirror\/[^"']+)["']/.test(line),
      );
    expect(staticRuntimeCodemirrorImports).toEqual([]);
    expect(source).toContain("lazy(");
  });

  it("updates height and callbacks without recreating the editor view", async () => {
    const firstOnChange = vi.fn();
    const secondOnChange = vi.fn();
    const { container, rerender } = render(
      <JsonEditor
        id="configuration-json"
        ariaLabel="Configuration JSON"
        value="{}"
        onChange={firstOnChange}
        height={60}
      />,
    );

    await waitFor(() => {
      expect(container.querySelector(".cm-content")).not.toBeNull();
    });
    const content = container.querySelector(".cm-content");
    expect(content).not.toBeNull();
    const originalView = EditorView.findFromDOM(content as HTMLElement);
    expect(originalView).toBeDefined();
    expect(content).toHaveAttribute("aria-label", "Configuration JSON");

    rerender(
      <JsonEditor
        id="configuration-json"
        ariaLabel="Configuration JSON"
        value="{}"
        onChange={secondOnChange}
        height={120}
      />,
    );

    const currentContent = container.querySelector(".cm-content");
    const currentView = EditorView.findFromDOM(currentContent as HTMLElement);
    expect(currentView).toBe(originalView);
    expect(container.querySelector("#configuration-json")).toHaveStyle({
      height: "120px",
    });

    act(() => {
      currentView?.dispatch({
        changes: {
          from: 0,
          to: currentView.state.doc.length,
          insert: '{"changed":true}',
        },
      });
    });

    expect(firstOnChange).not.toHaveBeenCalled();
    expect(secondOnChange).toHaveBeenLastCalledWith('{"changed":true}');
  });

  it("keeps the cursor near the edited region when external normalization adds text", async () => {
    const original = '{\n  "a": 1,\n  "b": 2\n}';
    const normalized = '{\n  "a": 1,\n  "added": true,\n  "b": 2\n}';
    const { container, rerender } = render(
      <JsonEditor value={original} onChange={vi.fn()} />,
    );
    await waitFor(() => {
      expect(container.querySelector(".cm-content")).not.toBeNull();
    });
    const content = container.querySelector(".cm-content");
    const view = EditorView.findFromDOM(content as HTMLElement);
    const originalCursor = original.indexOf('"b"') + 1;

    act(() => {
      view?.dispatch({ selection: { anchor: originalCursor } });
    });
    rerender(<JsonEditor value={normalized} onChange={vi.fn()} />);

    expect(view?.state.selection.main.head).toBe(normalized.indexOf('"b"') + 1);
  });

  it("keeps the cursor on unchanged context between separate external edits", async () => {
    const original = '{"a":1,"b":2,"c":3}';
    const normalized = '{"a":100,"b":2,"c":300}';
    const { container, rerender } = render(
      <JsonEditor value={original} onChange={vi.fn()} />,
    );
    await waitFor(() => {
      expect(container.querySelector(".cm-content")).not.toBeNull();
    });
    const content = container.querySelector(".cm-content");
    const view = EditorView.findFromDOM(content as HTMLElement);
    const originalCursor = original.indexOf('"b"') + 1;

    act(() => {
      view?.dispatch({ selection: { anchor: originalCursor } });
    });
    rerender(<JsonEditor value={normalized} onChange={vi.fn()} />);

    expect(view?.state.selection.main.head).toBe(normalized.indexOf('"b"') + 1);
  });
});
