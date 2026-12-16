/**
 * 鹈鹕测智作品（模型写的 HTML / SVG）→ 只给 sandbox="" 的 iframe 用的静态 srcdoc 文档。
 *
 * 纯函数：用 DOMParser 解析出惰性文档（不跑脚本、不加载资源），在那份文档里清理，再序列化
 * 成字符串；解析出的节点从不放进应用自己的文档，也不用 innerHTML 写进应用。
 *
 * 清理只是纵深防御。真正的安全边界是 iframe 的 sandbox=""（不给 allow-scripts、
 * allow-same-origin）加两层 CSP：srcdoc 继承的应用 CSP，和插在 head 最前面的 meta CSP
 * （禁止脚本和一切联网，图片、字体只认 data:）。主窗口里任何框架里的脚本都能用到 Tauri IPC，
 * 所以模型写的脚本一行都不能在主窗口跑：靠脚本的动画在应用里只显示静态画面。
 */

/** 原文最长多少字符：网关存的模型输出上限是 2 MiB（pelican_scheduled.go：len(output) > 2<<20 丢弃） */
export const PELICAN_MAX_SOURCE_CHARS = 2 * 1024 * 1024;
/** 元素超过这么多就不显示（防止卡住界面） */
export const PELICAN_MAX_ELEMENTS = 100_000;
/** 原文超过这么多字符就不画缩略图，只在对话框里显示 */
export const PELICAN_THUMB_MAX_CHARS = 512 * 1024;
/** 默认视口和单边上限（和网页 pelicanPreview.ts 一样） */
export const PELICAN_DEFAULT_VIEWPORT = { width: 1024, height: 768 } as const;
export const PELICAN_MAX_DIMENSION = 8192;

/**
 * 作品文档自己的 CSP：作为 head 的第一个元素。srcdoc 还继承应用的 CSP，两层同时生效，
 * 取最严的交集。
 */
export const PELICAN_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; " +
  "script-src 'none'; connect-src 'none'; media-src 'none'; frame-src 'none'; " +
  "child-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

/** 舞台：白底、无边距、不滚动；深色主题下黑色线条也看得见（框里的文档必须保持白底） */
const STAGE_CSS =
  "html,body{margin:0;overflow:hidden;background:#fff;color-scheme:light}";
/** 系统开了减少动态效果时缩略图里的 CSS 动画停住（SMIL 动画要脚本才能暂停，停不住） */
const PAUSED_CSS =
  "*,*::before,*::after{animation-play-state:paused!important}";
const STAGE_STYLE_TAG = `<style>${STAGE_CSS}</style>`;

/** 裸 SVG 外面包一层居中的页面（和网页 extractPelicanHtml 一样） */
const BARE_SVG_CSS =
  "html,body{margin:0;height:100%}body{display:flex;align-items:center;justify-content:center}svg{max-width:100%;max-height:100%}";

/** 清理到不再有改动最多跑几遍（序列化后再解析可能变形：mXSS） */
const MAX_PASSES = 4;

export type PelicanProblem = "tooLarge" | "invalid" | "tooComplex";

export interface PelicanViewport {
  width: number;
  height: number;
}

/** 处理结果：缓存里只放这个，不放原文 */
export interface PelicanArtwork {
  /** 给 srcdoc 的文档；有 problem 时是空串 */
  doc: string;
  /** 作品的逻辑尺寸（iframe 按这个尺寸渲染，外层再缩放） */
  viewport: PelicanViewport;
  /** 原文里有脚本、事件属性、javascript: 或 canvas：动画靠脚本，应用里只有静态画面 */
  hadScripts: boolean;
  /** 原文长度（字符） */
  size: number;
  problem: PelicanProblem | null;
}

/* ── 提取：去掉代码围栏和前后的说明文字 ─────────────────────────────── */

/** 第一段 ``` 围栏里的内容；没有成对的围栏时返回 null（用 indexOf，不用回溯的正则） */
function fencedBody(text: string): string | null {
  const open = text.indexOf("```");
  if (open < 0) return null;
  const close = text.indexOf("```", open + 3);
  if (close < 0) return null;
  // 跳过语言标记（```html、```xml、```svg）
  const body = text.slice(open + 3, close).replace(/^[A-Za-z]{0,10}/, "");
  return body.trim() || null;
}

/**
 * 照网页 extractPelicanHtml：去掉 ``` 围栏，从第一个 <!doctype html、<html 或 <svg 截到
 * 最后一个 </html>；裸 SVG 外面包一层居中的 HTML。找不到时返回空串。
 */
export function extractPelicanHtml(raw: string): string {
  let html = raw.trim();
  const fenced = fencedBody(html);
  if (fenced) html = fenced;
  const lower = html.toLowerCase();
  const starts = ["<!doctype html", "<html", "<svg"]
    .map((marker) => lower.indexOf(marker))
    .filter((index) => index >= 0);
  if (starts.length > 0) html = html.slice(Math.min(...starts)).trim();
  if (!/<(?:!doctype\s+html|html|svg)[\s>]/i.test(html)) return "";
  const end = html.toLowerCase().lastIndexOf("</html>");
  if (end >= 0) html = html.slice(0, end + "</html>".length);
  if (!/<html[\s>]/i.test(html) && /<svg[\s>]/i.test(html)) {
    html = `<html><head><style>${BARE_SVG_CSS}</style></head><body>${html}</body></html>`;
  }
  return html;
}

/* ── 网址和样式 ────────────────────────────────────────────────────── */

/** 浏览器解析网址时会去掉空白和控制字符（如 java\tscript:）：比较前先去掉 */
function compactUrl(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\x00-\x20\x7f-\x9f]/g, "");
}

const SCRIPT_URL =
  /^(?:javascript|vbscript|livescript):|^data:(?:text\/html|text\/xml|application\/(?:xhtml|xml))/i;
const EMBEDDED_DATA_URL = /^data:(?:image|font)\//i;

/** 会执行脚本或打开文档的网址 */
export function isScriptUrl(value: string): boolean {
  return SCRIPT_URL.test(compactUrl(value));
}

/** 只认本文档里的 #片段；图片类位置另外认 data:image/、data:font/ */
function isLocalUrl(value: string, allowData: boolean): boolean {
  const url = compactUrl(value);
  if (url.startsWith("#")) return true;
  return allowData && EMBEDDED_DATA_URL.test(url);
}

/** CSS 里会去外面取东西的函数（url 另外看目标） */
const FETCHING_CSS_FUNCTION =
  /(^|[^\w-])(?:-webkit-)?(?:image-set|image|src)\s*\(/gi;
const CSS_URL_FUNCTION = /(^|[^\w-])url\s*\(\s*["']?/gi;

/** url( 后面的目标是不是本文档里的片段或内嵌的图片、字体 */
function localCssTarget(text: string, from: number): boolean {
  return isLocalUrl(text.slice(from, from + 32), true);
}

/**
 * 样式里的外部资源一律废掉：去掉反斜杠（转义能拼出 url( 和 @import）和 `<`（不能跳出
 * <style>），@import 改成不认识的 at 规则，指向外面的 url()、image-set() 改成不认识的函数
 * （整条声明作废）。#片段和 data:image/、data:font/ 留着。可以重复调用，结果不变。
 */
export function sanitizeCss(css: string): string {
  return css
    .replace(/[<\\]/g, "")
    .replace(/@import/gi, "@x-blocked")
    .replace(FETCHING_CSS_FUNCTION, "$1x-blocked(")
    .replace(
      CSS_URL_FUNCTION,
      // 只换掉 url 这个名字：括号和引号留着，后面的规则不会被半个字符串吞掉
      (match: string, lead: string, offset: number, text: string) =>
        localCssTarget(text, offset + match.length)
          ? match
          : `${lead}x-blocked${match.slice(lead.length + "url".length)}`,
    );
}

/* ── 文档清理 ──────────────────────────────────────────────────────── */

/** 整个删掉的元素（连同里面的内容） */
const BLOCKED_ELEMENTS = new Set([
  "script",
  "noscript",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "portal",
  "fencedframe",
  "link",
  "base",
  "meta",
  "form",
  "template",
  "audio",
  "video",
  "source",
  "track",
  "noembed",
  "noframes",
]);

/** SVG 动画元素：改 href、src 或事件属性的整个删掉 */
const ANIMATION_ELEMENTS = new Set([
  "animate",
  "set",
  "animatemotion",
  "animatetransform",
  "animatecolor",
]);

/** 一律去掉的属性 */
const DROPPED_ATTRIBUTES = new Set([
  "target",
  "formtarget",
  "srcdoc",
  "srcset",
  "imagesrcset",
  "ping",
  "http-equiv",
  "autofocus",
  "download",
]);

/** 值是网址的属性 */
const URL_ATTRIBUTES = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "poster",
  "background",
  "data",
  "codebase",
  "cite",
  "longdesc",
  "lowsrc",
  "dynsrc",
  "manifest",
  "archive",
  "classid",
  "icon",
  "profile",
  "usemap",
]);

/** 网址只能是本文档片段的元素（链接、<use>）；其余位置还认内嵌的图片、字体 */
const FRAGMENT_ONLY_ELEMENTS = new Set(["a", "area", "use"]);

const CSS_LIKE_VALUE = /url\s*\(|image-set|@import/i;

interface PassStats {
  /** 这一遍改了几处（0 且序列化结果不变才算清理完） */
  changes: number;
  /** 见到了脚本、事件属性、javascript: 或 canvas */
  scripts: boolean;
}

/** 属性名去掉前缀、小写（xlink:href → href） */
function plainName(name: string): string {
  const lower = name.toLowerCase();
  return lower.slice(lower.lastIndexOf(":") + 1);
}

/** 一个属性怎么处理：null 去掉；字符串换成这个值；undefined 不动 */
function cleanAttribute(
  element: string,
  name: string,
  value: string,
  stats: PassStats,
): string | null | undefined {
  if (name.startsWith("on")) {
    stats.scripts = true;
    return null;
  }
  if (DROPPED_ATTRIBUTES.has(name)) return null;
  if (isScriptUrl(value)) {
    stats.scripts = true;
    return null;
  }
  if (URL_ATTRIBUTES.has(name)) {
    return isLocalUrl(value, !FRAGMENT_ONLY_ELEMENTS.has(element))
      ? undefined
      : null;
  }
  if (name === "style") {
    const clean = sanitizeCss(value);
    return clean === value ? undefined : clean;
  }
  if (CSS_LIKE_VALUE.test(value) && sanitizeCss(value) !== value) return null;
  return undefined;
}

function cleanAttributes(element: Element, name: string, stats: PassStats) {
  for (const attr of Array.from(element.attributes)) {
    const verdict = cleanAttribute(
      name,
      plainName(attr.localName),
      attr.value,
      stats,
    );
    if (verdict === undefined) continue;
    stats.changes += 1;
    if (verdict === null) element.removeAttributeNode(attr);
    else attr.value = verdict;
  }
}

/** <animate attributeName="href"> 这类：能把链接改成 javascript: 的动画 */
function animatesUnsafeAttribute(element: Element): boolean {
  const target = plainName(
    (element.getAttribute("attributeName") ?? "").trim(),
  );
  return target === "href" || target === "src" || target.startsWith("on");
}

/** <style> 里的外部资源废掉；里面混进的元素（SVG 的 style）一起换成纯文本 */
function cleanStyleElement(element: Element, stats: PassStats) {
  const css = element.textContent ?? "";
  const clean = sanitizeCss(css);
  if (clean === css && element.children.length === 0) return;
  element.textContent = clean;
  stats.changes += 1;
}

function cleanElement(element: Element, stats: PassStats) {
  // 祖先已经删掉了
  if (!element.isConnected) return;
  const name = element.localName.toLowerCase();
  if (name === "canvas") stats.scripts = true;
  if (name === "script") stats.scripts = true;
  if (
    BLOCKED_ELEMENTS.has(name) ||
    (ANIMATION_ELEMENTS.has(name) && animatesUnsafeAttribute(element))
  ) {
    element.remove();
    stats.changes += 1;
    return;
  }
  if (name === "style") cleanStyleElement(element, stats);
  cleanAttributes(element, name, stats);
}

/** 注释里可能藏着解析差异（mXSS），显示也用不上：都删掉 */
function removeComments(doc: Document, stats: PassStats) {
  const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_COMMENT);
  const comments: Node[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    comments.push(node);
  }
  comments.forEach((node) => node.parentNode?.removeChild(node));
  stats.changes += comments.length;
}

function serialize(doc: Document): string {
  return `<!doctype html>${doc.documentElement.outerHTML}`;
}

/** 解析一遍、清理一遍；元素太多时返回 null */
function sanitizePass(
  html: string,
): { doc: Document; stats: PassStats } | null {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const elements = doc.getElementsByTagName("*");
  if (elements.length > PELICAN_MAX_ELEMENTS) return null;
  const stats: PassStats = { changes: 0, scripts: false };
  removeComments(doc, stats);
  // 先拍下全部元素再处理：边遍历边删会漏掉节点（不用递归，深层嵌套也不会爆栈）
  Array.from(elements).forEach((element) => cleanElement(element, stats));
  return { doc, stats };
}

/* ── 视口（移植网页 pelicanPreview.ts:6-37） ─────────────────────────── */

function clampDimension(value: number): number {
  return Math.min(PELICAN_MAX_DIMENSION, Math.max(1, value));
}

function usable(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/** 像素写法（"640"、"640px"）的尺寸；百分比等别的写法不认 */
function pixelDimension(value: string | null): number {
  return value && /^\s*\d+(?:\.\d+)?(?:px)?\s*$/i.test(value)
    ? parseFloat(value)
    : NaN;
}

/** 页面里只有一张 svg（没有别的元素和文字）时，它就是整幅作品 */
function soleSvg(doc: Document): Element | null {
  const body = doc.body;
  if (!body) return null;
  const content = Array.from(body.children).filter(
    (node) => !["style", "link", "meta", "script"].includes(node.localName),
  );
  const strayText = Array.from(body.childNodes).some(
    (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
  );
  const svg = content.length === 1 ? content[0] : null;
  return svg && svg.localName.toLowerCase() === "svg" && !strayText
    ? svg
    : null;
}

/**
 * 作品的逻辑尺寸：页面只有一张 svg 时取它的 width/height，缺一边按 viewBox 的比例补，
 * 都缺用 viewBox；其余情况用 1024×768（和网页一样）。每边限制在 1 到 8192 之间。
 */
export function readPelicanViewport(doc: Document): PelicanViewport {
  const svg = soleSvg(doc);
  if (!svg) return { ...PELICAN_DEFAULT_VIEWPORT };
  const box = (svg.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const boxWidth = box.length === 4 ? box[2] : NaN;
  const boxHeight = box.length === 4 ? box[3] : NaN;
  let width = pixelDimension(svg.getAttribute("width"));
  let height = pixelDimension(svg.getAttribute("height"));
  if (usable(boxWidth) && usable(boxHeight)) {
    if (usable(width) && !usable(height))
      height = (width * boxHeight) / boxWidth;
    else if (usable(height) && !usable(width))
      width = (height * boxWidth) / boxHeight;
    else if (!usable(width) && !usable(height)) {
      width = boxWidth;
      height = boxHeight;
    }
  }
  if (!usable(width) || !usable(height)) return { ...PELICAN_DEFAULT_VIEWPORT };
  return { width: clampDimension(width), height: clampDimension(height) };
}

export type PelicanFitMode = "fit" | "actual";

/** 缩放比例：100% 时为 1；适应窗口时取 min(1, 可用宽/宽, 可用高/高) */
export function fitPelicanScale(
  artwork: PelicanViewport,
  available: PelicanViewport,
  mode: PelicanFitMode,
): number {
  if (mode === "actual") return 1;
  return Math.max(
    0,
    Math.min(
      1,
      available.width / artwork.width,
      available.height / artwork.height,
    ),
  );
}

/* ── 组装 ──────────────────────────────────────────────────────────── */

/** head 最前面：CSP、字符集、舞台样式（CSP 必须在一切会加载东西的标记之前） */
function addStageHead(doc: Document) {
  const csp = doc.createElement("meta");
  csp.setAttribute("http-equiv", "Content-Security-Policy");
  csp.setAttribute("content", PELICAN_CSP);
  const charset = doc.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  const stage = doc.createElement("style");
  stage.textContent = STAGE_CSS;
  doc.head.prepend(csp, charset, stage);
}

function failed(
  problem: PelicanProblem,
  size: number,
  hadScripts: boolean,
): PelicanArtwork {
  return {
    doc: "",
    viewport: { ...PELICAN_DEFAULT_VIEWPORT },
    hadScripts,
    size,
    problem,
  };
}

/**
 * 开始标签（`<` 后面紧跟字母）的个数，超过 limit 就不再数。解析前的粗查：开始标签多到这个
 * 份上，元素肯定也超限，不必先花几百毫秒把整份文档解析出来再拒绝。
 */
function countStartTags(html: string, limit: number): number {
  let count = 0;
  for (
    let index = html.indexOf("<");
    index >= 0 && count <= limit;
    index = html.indexOf("<", index + 1)
  ) {
    // | 0x20 把大写字母变成小写；越界时 charCodeAt 是 NaN，结果 0x20，不算
    const code = html.charCodeAt(index + 1) | 0x20;
    if (code >= 0x61 && code <= 0x7a) count += 1;
  }
  return count;
}

/** 粗查的上限：留一倍余量（style 文字里的 `<x` 也会被数进去），真正的上限还是解析后的元素数 */
const MAX_START_TAGS = PELICAN_MAX_ELEMENTS * 2;

/**
 * 网关的 response_text → 静态作品。清理到「再解析一遍没有要删的、序列化结果也不变」为止，
 * 这样 iframe 解析出来的就是检查过的那份文档；几遍都稳定不下来就当无法显示。
 * 每解析、清理完一遍 yield 一次：异步版在两遍之间把主线程让出来（大作品一遍要几百毫秒）。
 */
function* artworkSteps(raw: string): Generator<void, PelicanArtwork, void> {
  const size = raw.length;
  if (size > PELICAN_MAX_SOURCE_CHARS) return failed("tooLarge", size, false);
  let source = extractPelicanHtml(raw);
  if (!source) return failed("invalid", size, false);
  if (countStartTags(source, MAX_START_TAGS) > MAX_START_TAGS) {
    return failed("tooComplex", size, false);
  }
  let hadScripts = false;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    if (pass > 0) yield;
    const result = sanitizePass(source);
    if (!result) return failed("tooComplex", size, hadScripts);
    if (pass === 0) hadScripts = result.stats.scripts;
    const next = serialize(result.doc);
    if (result.stats.changes === 0 && next === source) {
      const viewport = readPelicanViewport(result.doc);
      addStageHead(result.doc);
      const doc = serialize(result.doc);
      return { doc, viewport, hadScripts, size, problem: null };
    }
    source = next;
  }
  return failed("invalid", size, hadScripts);
}

/** 同步版（测试和小文档用）：一口气跑完所有遍 */
export function preparePelicanArtwork(raw: string): PelicanArtwork {
  const steps = artworkSteps(raw);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** 让出主线程一次：排到下一个宏任务（中间能画帧、响应输入） */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * 异步版（查询里用）：每两遍之间让出主线程，几个大作品一起处理时界面不会一直卡着。
 * 结果和同步版完全一样。
 */
export async function preparePelicanArtworkAsync(
  raw: string,
): Promise<PelicanArtwork> {
  const steps = artworkSteps(raw);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    await yieldToEventLoop();
  }
}

/** 缩略图用：系统开了减少动态效果时停住 CSS 动画（只改我们自己放在 head 最前面的样式） */
export function withPausedAnimations(doc: string): string {
  const index = doc.indexOf(STAGE_STYLE_TAG);
  if (index < 0) return doc;
  return (
    doc.slice(0, index) +
    `<style>${STAGE_CSS}${PAUSED_CSS}</style>` +
    doc.slice(index + STAGE_STYLE_TAG.length)
  );
}
