import { afterEach, describe, expect, it } from "vitest";
import { disableContextMenu, isEditableTarget } from "@/lib/disableContextMenu";

/** 发一个右键事件，返回 WebView 的原生菜单还会不会出来（没被 preventDefault） */
const nativeMenuShown = (target: Element) =>
  target.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
  );

function mount(html: string) {
  document.body.innerHTML = html;
}

describe("disableContextMenu", () => {
  let stop: (() => void) | undefined;

  afterEach(() => {
    stop?.();
    stop = undefined;
    window.getSelection()?.removeAllRanges();
    document.body.innerHTML = "";
  });

  it("blocks the WebView menu on ordinary content", () => {
    stop = disableContextMenu();
    mount(`<p id="text">只读文字</p>`);

    expect(nativeMenuShown(document.getElementById("text")!)).toBe(false);
  });

  it("keeps the native menu in editable places", () => {
    stop = disableContextMenu();
    mount(`
      <input id="input" />
      <textarea id="area"></textarea>
      <div contenteditable="true"><span id="rich">富文本</span></div>
      <div class="cm-editor"><div id="code">代码</div></div>
    `);

    for (const id of ["input", "area", "rich", "code"]) {
      expect(nativeMenuShown(document.getElementById(id)!)).toBe(true);
    }
  });

  it("keeps the native menu on selectable content areas", () => {
    stop = disableContextMenu();
    mount(`
      <div class="selectable"><p id="msg">message</p></div>
      <pre id="pre">log line</pre>
      <p><code id="inline">inline_code</code></p>
    `);

    for (const id of ["msg", "pre", "inline"]) {
      expect(nativeMenuShown(document.getElementById(id)!)).toBe(true);
    }
  });

  it("keeps the native menu while text is selected", () => {
    stop = disableContextMenu();
    mount(`<p id="text">只读文字</p>`);
    const text = document.getElementById("text")!;
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection()?.addRange(range);

    expect(nativeMenuShown(text)).toBe(true);
  });

  it("leaves events alone after it is stopped", () => {
    disableContextMenu()();
    mount(`<p id="text">只读文字</p>`);

    expect(nativeMenuShown(document.getElementById("text")!)).toBe(true);
  });
});

describe("isEditableTarget", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("tells editable places from the rest", () => {
    mount(`
      <select id="select"><option>a</option></select>
      <div class="cm-editor"><span id="code">x</span></div>
      <button id="button">按钮</button>
    `);

    expect(isEditableTarget(document.getElementById("select"))).toBe(true);
    expect(isEditableTarget(document.getElementById("code"))).toBe(true);
    expect(isEditableTarget(document.getElementById("button"))).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget(window)).toBe(false);
  });
});
