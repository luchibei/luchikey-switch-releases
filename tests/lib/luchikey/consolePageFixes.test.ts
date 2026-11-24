import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";

// 注入控制台窗口的脚本（Rust 里 include_str! 的同一个文件）
const script = readFileSync(
  resolve(__dirname, "../../../src-tauri/src/relay_console/page_fixes.js"),
  "utf8",
);

type Frame = Window & typeof globalThis;

interface Page {
  win: Frame;
  doc: Document;
  /** 应用的新窗口规则接到的请求 */
  open: ReturnType<typeof vi.fn>;
  /** 插件发出的命令（控制台窗口里会被拒绝） */
  pluginInvoke: ReturnType<typeof vi.fn>;
  /** 原生的 prompt：插件没有动它，是页面里唯一还会等用户回答的对话框 */
  prompt: Mock<(message?: string, value?: string) => string | null>;
  /** 页面最初的 confirm / alert（原生的）：给「插件没动它们」的情况做对照 */
  nativeConfirm: typeof window.confirm;
  nativeAlert: typeof window.alert;
}

/**
 * 测试环境里没有真正的原生函数。脚本靠函数源码里的 `[native code]` 认原生函数，bind 出来的
 * 函数正好也是这样，拿它当替身。
 */
function nativeLike<T extends (...args: never[]) => unknown>(fn: T): T {
  return fn.bind(null) as T;
}

const frames: HTMLIFrameElement[] = [];
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  for (const frame of frames.splice(0)) frame.remove();
});

/**
 * opener 插件 2.5.3 注入每个窗口的脚本（tauri-plugin-opener 的 guest-js/init.ts），逻辑照抄：
 * 挂在 window 上，拦下新窗口链接后调用插件命令。
 */
function installOpenerPlugin(page: Page) {
  page.win.addEventListener("click", (evt) => {
    if (evt.defaultPrevented || evt.button !== 0 || evt.metaKey || evt.altKey) {
      return;
    }
    const a = evt
      .composedPath()
      .find(
        (el) =>
          (el as Node).nodeType === 1 &&
          (el as Node).nodeName.toUpperCase() === "A",
      ) as HTMLAnchorElement | undefined;
    if (
      !a ||
      !a.href ||
      !(a.target === "_blank" || evt.ctrlKey || evt.shiftKey)
    ) {
      return;
    }
    const url = new URL(a.href);
    if (
      ["http:", "https:", "mailto:", "tel:"].every((p) => url.protocol !== p)
    ) {
      return;
    }
    evt.preventDefault();
    page.pluginInvoke("plugin:opener|open_url", { url: url.href });
  });
}

/**
 * dialog 插件 2.6.0 注入每个窗口的脚本（tauri-plugin-dialog 的 guest-js/init.ts），逻辑照抄：
 * alert 改成调用插件，confirm 改成 async 函数。
 */
function installDialogPlugin(page: Page) {
  const invoke = async (command: string, args: unknown) => {
    page.pluginInvoke(command, args);
    // 控制台窗口没有 capability：命令被拒绝
    throw new Error(`${command} not allowed`);
  };
  page.win.alert = function (message: string) {
    void invoke("plugin:dialog|message", { message: message.toString() }).catch(
      () => undefined,
    );
  };
  // 和插件一样：async 函数，同步调用拿到的是 Promise
  (page.win as { confirm: unknown }).confirm = async function (
    message: string,
  ) {
    return await invoke("plugin:dialog|confirm", {
      message: message.toString(),
    });
  };
}

function installConsoleScript(page: Page) {
  new Function("window", "document", "URL", script)(
    page.win,
    page.doc,
    page.win.URL,
  );
}

type Order = "plugins-first" | "script-first" | "plugins-only" | "script-only";

/** 一个全新的页面：自己的 window 和 document，测试之间互不影响 */
function newPage(order: Order): Page {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  frames.push(frame);
  const win = frame.contentWindow as Frame;
  const prompt: Page["prompt"] = vi.fn(() => "");
  const page: Page = {
    win,
    doc: win.document,
    open: vi.fn(),
    pluginInvoke: vi.fn(),
    prompt,
    nativeConfirm: nativeLike(() => true),
    nativeAlert: nativeLike(() => undefined),
  };
  win.open = page.open as unknown as typeof win.open;
  // 页面一开始的三个对话框函数都是原生的
  win.prompt = nativeLike((message?: string, value?: string) =>
    prompt(message, value),
  );
  win.confirm = page.nativeConfirm;
  win.alert = page.nativeAlert;
  const plugins = () => {
    installOpenerPlugin(page);
    installDialogPlugin(page);
  };
  if (order === "plugins-only") {
    plugins();
  } else if (order === "plugins-first") {
    // 真实的顺序：插件脚本先，窗口自己的脚本后
    plugins();
    installConsoleScript(page);
  } else if (order === "script-only") {
    installConsoleScript(page);
  } else {
    installConsoleScript(page);
    installOpenerPlugin(page);
  }
  return page;
}

function link(page: Page, attrs: Record<string, string>, inner = "去商店") {
  const a = page.doc.createElement("a");
  for (const [name, value] of Object.entries(attrs)) {
    a.setAttribute(name, value);
  }
  a.innerHTML = inner;
  page.doc.body.append(a);
  return a;
}

/**
 * 点一下。返回两段脚本有没有拦下这次点击（`preventDefault`）：最后挂上去的监听器排在它们
 * 之后，先记下结果，再阻止测试环境真的去跳转（jsdom 不支持，会打印「未实现」）。
 */
function click(page: Page, target: Element, init: MouseEventInit = {}) {
  let cancelled = false;
  page.win.addEventListener(
    "click",
    (e) => {
      cancelled = e.defaultPrevented;
      e.preventDefault();
    },
    { once: true },
  );
  target.dispatchEvent(
    new page.win.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      composed: true,
      button: 0,
      ...init,
    }),
  );
  return cancelled;
}

/**
 * 监听器里抛出的异常不会从 dispatchEvent 冒出来，而是变成 window 上的 error 事件。
 * 返回一个数组，之后抛出的都记在里面（并拦下来，不让测试环境再报一遍）。
 */
function uncaughtErrors(page: Page): unknown[] {
  const errors: unknown[] = [];
  for (const target of [page.win, window]) {
    const record = (event: Event) => {
      errors.push((event as ErrorEvent).error ?? event);
      event.preventDefault();
    };
    target.addEventListener("error", record);
    cleanups.push(() => target.removeEventListener("error", record));
  }
  return errors;
}

const OPEN_ARGS = ["_blank", "noopener,noreferrer"] as const;

describe("links that open a new window in the console window", () => {
  it("are dead with the opener plugin alone: it cancels the click and its command is refused", () => {
    const page = newPage("plugins-only");
    const cancelled = click(
      page,
      link(page, { href: "https://shop.luchikey.com/", target: "_blank" }),
    );
    expect(cancelled).toBe(true);
    expect(page.pluginInvoke).toHaveBeenCalledTimes(1);
    // 插件的命令在控制台窗口里没有权限，窗口规则又收不到请求：点了没反应
    expect(page.open).not.toHaveBeenCalled();
  });

  for (const order of ["plugins-first", "script-first"] as const) {
    describe(`with the console script (${order})`, () => {
      it("hands another site's link to the app's new-window rules", () => {
        const page = newPage(order);
        const cancelled = click(
          page,
          link(page, {
            href: "https://shop.luchikey.com/buy?x=1",
            target: "_blank",
          }),
        );
        expect(cancelled).toBe(true);
        expect(page.open).toHaveBeenCalledTimes(1);
        expect(page.open).toHaveBeenCalledWith(
          "https://shop.luchikey.com/buy?x=1",
          ...OPEN_ARGS,
        );
        expect(page.pluginInvoke).not.toHaveBeenCalled();
      });

      it("handles the console's own pages too (this plugin version takes those as well)", () => {
        const page = newPage(order);
        click(
          page,
          link(page, {
            href: "https://sub2api.luchikey.com/api-docs",
            target: "_blank",
          }),
        );
        expect(page.open).toHaveBeenCalledWith(
          "https://sub2api.luchikey.com/api-docs",
          ...OPEN_ARGS,
        );
        expect(page.pluginInvoke).not.toHaveBeenCalled();
      });

      it("finds the link when an element inside it was clicked", () => {
        const page = newPage(order);
        const a = link(
          page,
          { href: "https://shop.luchikey.com/", target: "_blank" },
          "<span><b>去商店</b></span>",
        );
        click(page, a.querySelector("b") as Element);
        expect(page.open).toHaveBeenCalledWith(
          "https://shop.luchikey.com/",
          ...OPEN_ARGS,
        );
        expect(page.pluginInvoke).not.toHaveBeenCalled();
      });

      it("treats Ctrl-click and Shift-click on an ordinary link the same way", () => {
        for (const init of [{ ctrlKey: true }, { shiftKey: true }]) {
          const page = newPage(order);
          click(page, link(page, { href: "https://example.com/a" }), init);
          expect(page.open).toHaveBeenCalledWith(
            "https://example.com/a",
            ...OPEN_ARGS,
          );
          expect(page.pluginInvoke).not.toHaveBeenCalled();
        }
      });

      it("passes mail links on as well", () => {
        const page = newPage(order);
        click(
          page,
          link(page, { href: "mailto:help@example.com", target: "_blank" }),
        );
        expect(page.open).toHaveBeenCalledWith(
          "mailto:help@example.com",
          ...OPEN_ARGS,
        );
      });

      it("leaves ordinary links, other buttons and modified clicks alone", () => {
        const cases: Array<[Record<string, string>, MouseEventInit]> = [
          [{ href: "https://sub2api.luchikey.com/keys" }, {}],
          [
            { href: "https://shop.luchikey.com/", target: "_blank" },
            { button: 1 },
          ],
          [
            { href: "https://shop.luchikey.com/", target: "_blank" },
            { metaKey: true },
          ],
          [
            { href: "https://shop.luchikey.com/", target: "_blank" },
            { altKey: true },
          ],
          [{ target: "_blank" }, {}],
          [{ href: "javascript:void(0)", target: "_blank" }, {}],
          [
            {
              href: "blob:https://sub2api.luchikey.com/1234",
              target: "_blank",
            },
            {},
          ],
        ];
        for (const [attrs, init] of cases) {
          const page = newPage(order);
          const cancelled = click(page, link(page, attrs), init);
          const label = JSON.stringify([attrs, init]);
          expect(page.open, label).not.toHaveBeenCalled();
          expect(page.pluginInvoke, label).not.toHaveBeenCalled();
          expect(cancelled, label).toBe(false);
        }
      });

      it("does nothing when the page already handled the click itself", () => {
        const page = newPage(order);
        const a = link(page, {
          href: "https://shop.luchikey.com/",
          target: "_blank",
        });
        a.addEventListener("click", (e) => e.preventDefault());
        click(page, a);
        expect(page.open).not.toHaveBeenCalled();
        expect(page.pluginInvoke).not.toHaveBeenCalled();
      });

      it("listens once per document even if it is injected again", () => {
        const page = newPage(order);
        const add = vi.spyOn(page.doc, "addEventListener");
        installConsoleScript(page);
        installConsoleScript(page);
        expect(add).not.toHaveBeenCalled();
        click(
          page,
          link(page, { href: "https://shop.luchikey.com/", target: "_blank" }),
        );
        expect(page.open).toHaveBeenCalledTimes(1);
      });
    });
  }
});

describe("links the console script cannot read", () => {
  // 只装本脚本：照抄来的插件脚本没有 try，同样的链接它自己会先抛异常

  it("leaves a link alone when its address cannot be parsed", () => {
    const page = newPage("script-only");
    const errors = uncaughtErrors(page);
    const a = link(page, { href: "http://[x", target: "_blank" });
    // 解析不了的地址：href 原样返回，脚本走到 new URL 抛异常，由它自己的 catch 接住
    expect(a.href).toBe("http://[x");
    const cancelled = click(page, a);
    expect(errors).toEqual([]);
    expect(page.open).not.toHaveBeenCalled();
    expect(cancelled).toBe(false);
  });

  it("leaves a link alone when its href is not a string (an SVG link in a real browser)", () => {
    const page = newPage("script-only");
    const errors = uncaughtErrors(page);
    // 真实浏览器里 SVG 的 <a>：href 和 target 都是 SVGAnimatedString 对象。这里的测试环境
    // 没有实现它，用普通链接换上同样形状的属性
    const a = link(page, {});
    Object.defineProperty(a, "href", {
      value: { baseVal: "https://shop.luchikey.com/" },
    });
    Object.defineProperty(a, "target", { value: { baseVal: "_blank" } });
    // 普通点击：target 不是字符串 "_blank"，脚本不管
    expect(click(page, a)).toBe(false);
    // 按着 Ctrl 点：走到 new URL(对象) 抛异常，由 catch 接住
    expect(click(page, a, { ctrlKey: true })).toBe(false);
    expect(errors).toEqual([]);
    expect(page.open).not.toHaveBeenCalled();
  });

  it("reports nothing either for a link the script does handle", () => {
    // 对照：上面两条里 errors 为空不是因为记录不到异常
    const page = newPage("script-only");
    const errors = uncaughtErrors(page);
    page.doc.addEventListener("click", () => {
      throw new Error("from a page listener");
    });
    click(
      page,
      link(page, { href: "https://shop.luchikey.com/", target: "_blank" }),
    );
    expect(page.open).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain("from a page listener");
  });
});

describe("confirm and alert in the console window", () => {
  it("are broken with the dialog plugin alone: confirm is always truthy and shows nothing", () => {
    const page = newPage("plugins-only");
    const answer = page.win.confirm("删除这张图？") as unknown;
    // 拿到的是 Promise：`if (!confirm(...)) return` 永远不会 return
    expect(answer).toBeInstanceOf(Promise);
    expect(Boolean(answer)).toBe(true);
    (answer as Promise<unknown>).catch(() => undefined);
    expect(page.prompt).not.toHaveBeenCalled();
  });

  it("confirm asks with a dialog that waits and returns what the user chose", () => {
    const page = newPage("plugins-first");
    page.prompt.mockReturnValueOnce(null);
    expect(page.win.confirm("删除这张图？")).toBe(false);
    page.prompt.mockReturnValueOnce("");
    expect(page.win.confirm("删除这张图？")).toBe(true);
    // 用户在用不着的输入框里打了字也算「确定」
    page.prompt.mockReturnValueOnce("好");
    expect(page.win.confirm("删除这张图？")).toBe(true);

    expect(page.prompt).toHaveBeenCalledTimes(3);
    expect(page.prompt).toHaveBeenCalledWith("删除这张图？", "");
    // 不再去调用被拒绝的插件命令
    expect(page.pluginInvoke).not.toHaveBeenCalled();
  });

  it("an action guarded by confirm stops when the user cancels", () => {
    const page = newPage("plugins-first");
    const remove = vi.fn();
    const guarded = () => {
      if (!page.win.confirm("实付金额和报价不一致，继续？")) return;
      remove();
    };
    page.prompt.mockReturnValueOnce(null);
    guarded();
    expect(remove).not.toHaveBeenCalled();
    page.prompt.mockReturnValueOnce("");
    guarded();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("alert shows the message and returns nothing", () => {
    const page = newPage("plugins-first");
    expect(page.win.alert("已复制")).toBeUndefined();
    expect(page.prompt).toHaveBeenCalledWith("已复制", "");
    expect(page.pluginInvoke).not.toHaveBeenCalled();
  });

  it("turns whatever the page passes into text", () => {
    const page = newPage("plugins-first");
    (page.win.confirm as (message?: unknown) => boolean)();
    (page.win.confirm as (message?: unknown) => boolean)(42);
    (page.win.alert as (message?: unknown) => void)(null);
    expect(page.prompt.mock.calls.map((call) => call[0])).toEqual([
      "",
      "42",
      "null",
    ]);
  });

  it("keeps native dialogs when no plugin replaced them", () => {
    const page = newPage("script-first");
    // 这个页面里没有 dialog 插件：confirm / alert 还是原来的，脚本不去顶替
    expect(page.win.confirm).toBe(page.nativeConfirm);
    expect(page.win.alert).toBe(page.nativeAlert);
  });

  it("leaves everything alone when prompt is not native either", () => {
    const page = newPage("plugins-only");
    const pluginConfirm = page.win.confirm;
    const pluginAlert = page.win.alert;
    // 假设以后的插件版本连 prompt 也换成了 async 函数
    page.win.prompt = (async () => "x") as unknown as typeof page.win.prompt;
    installConsoleScript(page);
    // 没有能等用户回答的对话框可用：换了也不会更好，保持原样
    expect(page.win.confirm).toBe(pluginConfirm);
    expect(page.win.alert).toBe(pluginAlert);
  });
});
