import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PELICAN_DEFAULT_VIEWPORT,
  PELICAN_MAX_DIMENSION,
  PELICAN_MAX_ELEMENTS,
  PELICAN_MAX_SOURCE_CHARS,
  extractPelicanHtml,
  fitPelicanScale,
  preparePelicanArtwork,
  preparePelicanArtworkAsync,
  readPelicanViewport,
  sanitizeCss,
  withPausedAnimations,
  type PelicanArtwork,
} from "@/lib/luchikey/pelicanHtml";

// 这里写不了反斜杠和制表符字面量的地方都用字符码拼
const BACKSLASH = String.fromCharCode(92);
const TAB = String.fromCharCode(9);
const EVIL = "https://evil.example";

function prepared(raw: string): PelicanArtwork {
  const artwork = preparePelicanArtwork(raw);
  expect(artwork.problem).toBeNull();
  return artwork;
}

/** 处理结果再解析一遍（只在测试里；应用从不解析到自己的文档里） */
function parsed(artwork: PelicanArtwork): Document {
  return new DOMParser().parseFromString(artwork.doc, "text/html");
}

function page(body: string, head = ""): string {
  return `<!DOCTYPE html><html><head>${head}</head><body>${body}</body></html>`;
}

describe("extractPelicanHtml", () => {
  it("drops the code fence and the chatter around it", () => {
    const raw = `Here is the pelican:
\`\`\`html
${page("<p>pelican</p>")}
\`\`\`
Hope you like it.`;
    const html = extractPelicanHtml(raw);
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain("<p>pelican</p>");
    expect(html).not.toContain("Here is");
    expect(html).not.toContain("Hope you");
    expect(html).not.toContain("```");
  });

  it("cuts at the first document marker and the last </html>", () => {
    const html = extractPelicanHtml(`intro ${page("x")} trailing words`);
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html.endsWith("</html>")).toBe(true);
  });

  it("wraps a bare SVG in a centred page", () => {
    const html = extractPelicanHtml(
      "Sure! <svg viewBox='0 0 10 10'><circle r='4'/></svg>",
    );
    expect(html.startsWith("<html>")).toBe(true);
    expect(html).toContain("justify-content:center");
    expect(html).toContain("<svg viewBox='0 0 10 10'>");
    expect(html).not.toContain("Sure!");
  });

  it("returns nothing when there is no HTML or SVG", () => {
    expect(extractPelicanHtml("I cannot draw that.")).toBe("");
    expect(extractPelicanHtml("```js\nconsole.log(1)\n```")).toBe("");
  });

  it("stays linear on many unclosed fences", () => {
    const started = Date.now();
    expect(extractPelicanHtml("```".repeat(200_000))).toBe("");
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("preparePelicanArtwork limits", () => {
  it("reports output without a work as invalid", () => {
    const artwork = preparePelicanArtwork("The model refused.");
    expect(artwork).toMatchObject({ problem: "invalid", doc: "" });
  });

  it("refuses more than 2 MiB of source", () => {
    const tooLong = "a".repeat(PELICAN_MAX_SOURCE_CHARS + 1);
    expect(PELICAN_MAX_SOURCE_CHARS).toBe(2_097_152);
    expect(preparePelicanArtwork(tooLong)).toMatchObject({
      problem: "tooLarge",
      doc: "",
      size: 2_097_153,
    });
    // 正好 2 MiB 不算太大（这里只是没有作品）
    expect(
      preparePelicanArtwork("a".repeat(PELICAN_MAX_SOURCE_CHARS)).problem,
    ).toBe("invalid");
  });

  it("refuses more than 100000 elements", () => {
    const body = "<i></i>".repeat(PELICAN_MAX_ELEMENTS + 1);
    expect(preparePelicanArtwork(page(body))).toMatchObject({
      problem: "tooComplex",
      doc: "",
    });
  });

  it("refuses absurd tag counts before parsing anything", () => {
    const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
    const body = "<i>".repeat(PELICAN_MAX_ELEMENTS * 2 + 1);
    expect(preparePelicanArtwork(page(body))).toMatchObject({
      problem: "tooComplex",
      doc: "",
    });
    expect(parse).not.toHaveBeenCalled();
    parse.mockRestore();
  });

  it("handles deep nesting without recursion", () => {
    // 浏览器的解析器本来就把嵌套限制在 512 层左右；这里只看清理本身不递归
    const depth = 1000;
    const html = page("<div>".repeat(depth) + "x" + "</div>".repeat(depth));
    expect(preparePelicanArtwork(html).problem).toBeNull();
  });
});

describe("preparePelicanArtwork removes active content", () => {
  it("removes scripts, frames, plugins, links, base, meta, forms and media", () => {
    const head = `<base href="${EVIL}/"><link rel="stylesheet" href="${EVIL}/a.css"><meta http-equiv="refresh" content="0;url=${EVIL}"><script src="${EVIL}/a.js"></script>`;
    const body = [
      "<script>parent.alert(1)</script>",
      `<iframe src="${EVIL}"></iframe><iframe srcdoc="<script>1</script>"></iframe>`,
      `<frameset><frame src="${EVIL}"></frameset>`,
      `<object data="${EVIL}/x.swf"></object><embed src="${EVIL}/x.swf">`,
      `<applet code="x"></applet><portal src="${EVIL}"></portal>`,
      `<form action="${EVIL}"><input name="q"></form>`,
      `<audio src="${EVIL}/a.mp3"></audio><video poster="${EVIL}/p.png"><source src="${EVIL}/v.mp4"><track src="${EVIL}/t.vtt"></video>`,
      "<noscript><p>no</p></noscript><template><img src=x onerror=alert(1)></template>",
      "<svg><script>alert(1)</script><circle r='3'/></svg>",
    ].join("");
    const artwork = prepared(page(body, head));
    const doc = parsed(artwork);
    for (const tag of [
      "script",
      "iframe",
      "frame",
      "frameset",
      "object",
      "embed",
      "applet",
      "portal",
      "form",
      "audio",
      "video",
      "source",
      "track",
      "noscript",
      "template",
      "link",
      "base",
    ]) {
      expect(doc.getElementsByTagName(tag)).toHaveLength(0);
    }
    expect(artwork.doc).not.toMatch(/<script/i);
    expect(artwork.doc).not.toContain(EVIL);
    // 只剩我们自己放的两个 meta：CSP 和字符集
    const metas = Array.from(doc.getElementsByTagName("meta"));
    expect(metas.map((m) => m.getAttribute("http-equiv") ?? "charset")).toEqual(
      ["Content-Security-Policy", "charset"],
    );
    expect(doc.querySelector("circle")).not.toBeNull();
  });

  it("removes event handler attributes everywhere", () => {
    const body = `<div onclick="x()" ONMOUSEOVER="x()">a</div><svg onload="x()"><rect onclick="x()" width="5" height="5"/></svg><img src="data:image/png;base64,AAAA" onerror="x()">`;
    const artwork = prepared(
      `<html><head></head><body onload="x()">${body}</body></html>`,
    );
    expect(artwork.doc).not.toMatch(/\son[a-z]+\s*=/i);
    const doc = parsed(artwork);
    expect(doc.querySelector("rect")?.getAttribute("width")).toBe("5");
    expect(doc.querySelector("img")?.getAttribute("src")).toBe(
      "data:image/png;base64,AAAA",
    );
  });

  it("keeps #fragments and embedded images but drops every other URL", () => {
    const sneaky = ` java${TAB}script:alert(1)`;
    const body = [
      '<a id="js" href="javascript:alert(1)">1</a>',
      `<a id="tab" href="${sneaky}">2</a>`,
      '<a id="vb" href="vbscript:msgbox(1)">3</a>',
      '<a id="html" href="data:text/html,<script>alert(1)</script>">4</a>',
      `<a id="web" href="${EVIL}" target="_blank" ping="${EVIL}/ping">5</a>`,
      '<a id="frag" href="#top">6</a>',
      `<img id="remote" src="${EVIL}/p.png" srcset="${EVIL}/p2.png 2x">`,
      '<img id="inline" src="data:image/png;base64,AAAA" srcset="data:image/png;base64,AA 2x">',
      '<button id="fa" formaction="javascript:alert(1)">b</button>',
      `<table id="bg" background="${EVIL}/bg.png"><tr><td>t</td></tr></table>`,
      "<svg>",
      '<a id="xl" xlink:href="javascript:alert(1)"><text>x</text></a>',
      `<use id="useOut" href="${EVIL}/s.svg#a"/>`,
      '<use id="useData" href="data:image/svg+xml,<svg/>"/>',
      '<use id="useIn" href="#shape"/>',
      '<image id="svgImg" href="data:image/png;base64,AAAA"/>',
      `<image id="svgRemote" href="${EVIL}/i.png"/>`,
      "</svg>",
    ].join("");
    const doc = parsed(prepared(page(body)));
    const attr = (id: string, name: string) =>
      doc.getElementById(id)?.getAttribute(name) ?? null;
    for (const id of ["js", "tab", "vb", "html", "web"]) {
      expect(attr(id, "href")).toBeNull();
    }
    expect(attr("web", "target")).toBeNull();
    expect(attr("web", "ping")).toBeNull();
    expect(attr("frag", "href")).toBe("#top");
    expect(attr("remote", "src")).toBeNull();
    expect(attr("remote", "srcset")).toBeNull();
    expect(attr("inline", "src")).toBe("data:image/png;base64,AAAA");
    // srcset 里可以藏第二个网址：一律不要
    expect(attr("inline", "srcset")).toBeNull();
    expect(attr("fa", "formaction")).toBeNull();
    expect(attr("bg", "background")).toBeNull();
    const xl = doc.getElementById("xl");
    expect(xl?.getAttributeNames()).not.toContain("xlink:href");
    expect(attr("useOut", "href")).toBeNull();
    expect(attr("useData", "href")).toBeNull();
    expect(attr("useIn", "href")).toBe("#shape");
    expect(attr("svgImg", "href")).toBe("data:image/png;base64,AAAA");
    expect(attr("svgRemote", "href")).toBeNull();
  });

  it("removes SMIL animations that rewrite links, keeps the others", () => {
    const body = `<svg><a id="link"><set attributeName="href" to="javascript:alert(1)"/><animate attributeName="xlink:href" values="javascript:alert(1)"/><text>t</text></a><circle r="2"><animate id="fade" attributeName="opacity" values="0;1" dur="1s" repeatCount="indefinite"/></circle></svg>`;
    const doc = parsed(prepared(page(body)));
    expect(doc.getElementsByTagName("set")).toHaveLength(0);
    expect(doc.getElementsByTagName("animate")).toHaveLength(1);
    expect(doc.getElementById("fade")?.getAttribute("attributeName")).toBe(
      "opacity",
    );
  });

  it("cleans inside foreignObject but keeps the drawing", () => {
    const body = `<svg><foreignObject width="50" height="50"><iframe src="${EVIL}"></iframe><div id="inner" onclick="x()">label</div><script>alert(1)</script></foreignObject></svg>`;
    const doc = parsed(prepared(page(body)));
    expect(doc.getElementsByTagName("foreignObject")).toHaveLength(1);
    expect(doc.getElementsByTagName("iframe")).toHaveLength(0);
    expect(doc.getElementsByTagName("script")).toHaveLength(0);
    expect(doc.getElementById("inner")?.getAttribute("onclick")).toBeNull();
    expect(doc.getElementById("inner")?.textContent).toBe("label");
  });

  it("drops comments", () => {
    const artwork = prepared(
      page("<!-- <img src=x onerror=alert(1)> --><p>x</p>"),
    );
    expect(artwork.doc).not.toContain("<!--");
  });
});

describe("preparePelicanArtwork styles", () => {
  const REMOTE_CSS_URL = /url\s*\(\s*["']?\s*https?:/i;

  it("blocks @import, remote url() and image-set() in <style>", () => {
    const css = [
      `@import url(${EVIL}/a.css);`,
      `@import "${EVIL}/b.css";`,
      `.a{background:url(${EVIL}/c.png)}`,
      `.b{background:URL( '${EVIL}/d.png' )}`,
      `.c{background-image:image-set("${EVIL}/e.png" 1x)}`,
      `@font-face{font-family:x;src:url(${EVIL}/f.woff)}`,
      ".keep1{fill:url(#grad)}",
      '.keep2{background:url("data:image/png;base64,AAAA")}',
      "@keyframes fly{from{transform:translateX(0)}to{transform:translateX(9px)}}",
    ].join("");
    const artwork = prepared(page("<p>x</p>", `<style>${css}</style>`));
    expect(artwork.doc).not.toMatch(REMOTE_CSS_URL);
    expect(artwork.doc).not.toMatch(/@import/i);
    expect(artwork.doc).not.toMatch(/image-set\(/i);
    expect(artwork.doc).toContain("url(#grad)");
    expect(artwork.doc).toContain('url("data:image/png;base64,AAAA")');
    expect(artwork.doc).toContain("@keyframes fly");
  });

  it("does not let CSS escapes spell url( or @import", () => {
    const css = `.a{background:u${BACKSLASH}72l(${EVIL}/g.png)} .b{background:u${BACKSLASH}rl(${EVIL}/h.png)} @${BACKSLASH}import "${EVIL}/i.css";`;
    const artwork = prepared(page("<p>x</p>", `<style>${css}</style>`));
    expect(artwork.doc).not.toContain(BACKSLASH);
    expect(artwork.doc).not.toMatch(REMOTE_CSS_URL);
    expect(artwork.doc).not.toMatch(/@import/i);
  });

  it("cleans style attributes and url() in presentation attributes", () => {
    const body = `<div id="d" style="color:red;background:url(${EVIL}/j.png)">x</div><svg><rect id="out" fill="url(${EVIL}/k.svg#p)" width="1" height="1"/><rect id="in" fill="url(#p)" width="1" height="1"/></svg>`;
    const doc = parsed(prepared(page(body)));
    const style = doc.getElementById("d")?.getAttribute("style") ?? "";
    expect(style).toContain("color:red");
    expect(style).not.toMatch(REMOTE_CSS_URL);
    expect(doc.getElementById("out")?.getAttribute("fill")).toBeNull();
    expect(doc.getElementById("in")?.getAttribute("fill")).toBe("url(#p)");
  });

  it("cannot close <style> early through cleaning", () => {
    const css = `.a{color:red}<${BACKSLASH}/style><img src=x onerror=alert(1)>`;
    const artwork = prepared(page("<p>x</p>", `<style>${css}</style>`));
    expect(artwork.doc).not.toMatch(/<img[^>]*onerror/i);
    expect(parsed(artwork).getElementsByTagName("img")).toHaveLength(0);
  });

  it("is idempotent", () => {
    const css = `@import "${EVIL}/a.css"; .a{background:url(${EVIL}/b.png) , image-set("x" 1x)} .b{fill:url(#g)} u${BACKSLASH}72l(x) <`;
    const once = sanitizeCss(css);
    expect(sanitizeCss(once)).toBe(once);
  });

  it("keeps quotes balanced when it blocks a quoted url()", () => {
    expect(sanitizeCss(`.a{background:url('${EVIL}/x.png')}.b{fill:red}`)).toBe(
      `.a{background:x-blocked('${EVIL}/x.png')}.b{fill:red}`,
    );
  });
});

describe("preparePelicanArtwork against parser differentials (mXSS)", () => {
  it.each([
    [
      "svg style namespace confusion",
      '<svg></p><style><a id="</style><img src=1 onerror=alert(1)>">',
    ],
    [
      "math mglyph style",
      "<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>",
    ],
    [
      "noscript attribute",
      '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
    ],
    ["comment end", "<!--><img src=x onerror=alert(1)>-->"],
  ])("%s", (_name, body) => {
    const artwork = preparePelicanArtwork(page(body));
    // 要么稳定下来、再解析时没有任何事件属性（文字里的 onerror= 不算），要么判为无法显示
    if (artwork.problem !== null) {
      expect(artwork.problem).toBe("invalid");
      return;
    }
    const doc = parsed(artwork);
    for (const element of Array.from(doc.getElementsByTagName("*"))) {
      for (const name of element.getAttributeNames()) {
        expect(name.toLowerCase().startsWith("on")).toBe(false);
      }
      expect(element.getAttribute("src")).toBeNull();
    }
    expect(doc.getElementsByTagName("script")).toHaveLength(0);
  });
});

describe("preparePelicanArtwork result", () => {
  it("puts a strict CSP first in <head>, then the charset and the stage style", () => {
    const artwork = prepared(
      page("<svg width='10' height='10'></svg>", "<title>t</title>"),
    );
    const doc = parsed(artwork);
    const [csp, charset, stage] = Array.from(doc.head.children);
    expect(csp.tagName).toBe("META");
    expect(csp.getAttribute("http-equiv")).toBe("Content-Security-Policy");
    const policy = csp.getAttribute("content") ?? "";
    for (const directive of [
      "default-src 'none'",
      "script-src 'none'",
      "connect-src 'none'",
      "img-src data:",
      "font-src data:",
      "frame-src 'none'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ]) {
      expect(policy).toContain(directive);
    }
    expect(policy).not.toMatch(/https?:|'unsafe-eval'|\*/);
    expect(charset.getAttribute("charset")).toBe("utf-8");
    expect(stage.tagName).toBe("STYLE");
    expect(stage.textContent).toContain("background:#fff");
    expect(artwork.doc.startsWith("<!doctype html><html><head><meta")).toBe(
      true,
    );
    expect(artwork.doc).not.toMatch(/<script/i);
  });

  it.each([
    ["a script", "<script>go()</script><svg></svg>", true],
    ["an onload handler", "<svg onload='go()'></svg>", true],
    ["a canvas", "<canvas width='9' height='9'></canvas>", true],
    ["a javascript: link", "<a href='javascript:go()'>x</a>", true],
    ["a plain SVG", "<svg><circle r='3'/></svg>", false],
  ])("flags %s as script-driven: %s", (_what, body, expected) => {
    expect(preparePelicanArtwork(page(body)).hadScripts).toBe(expected);
  });

  it("records the source size", () => {
    const raw = page("<svg></svg>");
    expect(prepared(raw).size).toBe(raw.length);
  });
});

describe("viewport", () => {
  const viewportOf = (body: string) => prepared(page(body)).viewport;

  it("reads width and height of the only SVG", () => {
    expect(viewportOf("<svg width='640' height='480px'></svg>")).toEqual({
      width: 640,
      height: 480,
    });
  });

  it("falls back to the viewBox, also for a missing side", () => {
    expect(viewportOf("<svg viewBox='0 0 300 200'></svg>")).toEqual({
      width: 300,
      height: 200,
    });
    expect(viewportOf("<svg width='600' viewBox='0 0 300 200'></svg>")).toEqual(
      { width: 600, height: 400 },
    );
  });

  it("uses 1024x768 without a lone SVG or any size", () => {
    expect(viewportOf("<svg width='100%' height='100%'></svg>")).toEqual(
      PELICAN_DEFAULT_VIEWPORT,
    );
    expect(
      viewportOf("<h1>Title</h1><svg width='10' height='10'></svg>"),
    ).toEqual(PELICAN_DEFAULT_VIEWPORT);
    expect(viewportOf("<p>no drawing</p>")).toEqual(PELICAN_DEFAULT_VIEWPORT);
  });

  it("clamps each side to 8192", () => {
    expect(viewportOf("<svg width='20000' height='300'></svg>")).toEqual({
      width: PELICAN_MAX_DIMENSION,
      height: 300,
    });
  });

  it("works on a parsed bare SVG page", () => {
    const doc = new DOMParser().parseFromString(
      extractPelicanHtml("<svg viewBox='0 0 50 40'></svg>"),
      "text/html",
    );
    expect(readPelicanViewport(doc)).toEqual({ width: 50, height: 40 });
  });

  it("scales to fit (never above 100%) or keeps 100%", () => {
    const art = { width: 1000, height: 500 };
    expect(fitPelicanScale(art, { width: 500, height: 500 }, "fit")).toBe(0.5);
    expect(fitPelicanScale(art, { width: 2000, height: 300 }, "fit")).toBe(0.6);
    expect(fitPelicanScale(art, { width: 4000, height: 4000 }, "fit")).toBe(1);
    expect(fitPelicanScale(art, { width: 100, height: 100 }, "actual")).toBe(1);
    expect(fitPelicanScale(art, { width: 0, height: 0 }, "fit")).toBe(0);
  });
});

describe("withPausedAnimations", () => {
  it("pauses CSS animations through our own stage style only", () => {
    const { doc } = prepared(page("<svg></svg>"));
    expect(doc).not.toContain("animation-play-state");
    const paused = withPausedAnimations(doc);
    expect(paused).toContain("animation-play-state:paused!important");
    expect(paused.indexOf("animation-play-state")).toBeLessThan(
      paused.indexOf("<body"),
    );
    expect(withPausedAnimations("<html></html>")).toBe("<html></html>");
  });
});

describe("preparePelicanArtworkAsync", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("gives the same result as the sync version", async () => {
    for (const raw of [
      page("<svg onload='go()'><circle r='3'/></svg>"),
      page("<svg width='64' height='48'></svg>"),
      "The model refused.",
      page("<i></i>".repeat(PELICAN_MAX_ELEMENTS + 1)),
    ]) {
      expect(await preparePelicanArtworkAsync(raw)).toEqual(
        preparePelicanArtwork(raw),
      );
    }
  });

  it("yields to the event loop between passes", async () => {
    const timeout = vi.spyOn(globalThis, "setTimeout");
    // 有事件属性：第一遍要删，第二遍才稳定，中间让出一次
    await preparePelicanArtworkAsync(page("<svg onload='go()'></svg>"));
    expect(timeout).toHaveBeenCalled();
  });
});
