/*
 * 头像：显示哪种、上传前怎么处理。选的图在本机居中裁成正方形、缩到 256×256 以内、存成 JPEG，
 * 再交给网关（网关只收 `data:image/...`）。
 */

/** 选头像时认的图片格式（文件选择框只列这几种） */
export const AVATAR_ACCEPT = "image/png,image/jpeg,image/webp,image/gif";
const AVATAR_TYPES: ReadonlySet<string> = new Set(AVATAR_ACCEPT.split(","));
/** 原图超过这么大就不读：解码一张几十兆的图会让界面卡住 */
export const AVATAR_MAX_SOURCE_BYTES = 15 * 1024 * 1024;
/** 解码前按宽高与总像素挡掉图片炸弹（64 MP 兼容 48/50 MP 手机直出，同时把内存压在 ~256 MB 内） */
export const AVATAR_MAX_SOURCE_EDGE = 12_000;
export const AVATAR_MAX_SOURCE_PIXELS = 64_000_000;
/** 头像画成的正方形边长上限（像素）；原图的短边比这小时按短边 */
export const AVATAR_MAX_EDGE = 256;
/** 最大边长压不进预算时，再试这几个更小的边长 */
const SMALLER_EDGES: readonly number[] = [192, 128];
/** JPEG 质量从高到低试 */
export const AVATAR_QUALITY_STEPS: readonly number[] = [0.86, 0.7, 0.55];
/**
 * 头像解码后最多多少字节。网关收 100 KB 以内，但超过 20 KB 的它会自己再缩一遍（缩小、降质量）；
 * 应用改资料走的通用接口（`relay_call`）请求体最多 32 KB，20 KB 的图 base64 以后约 27 KB。
 * 压到 20 KB 以内：网关原样存下，请求也不会被本机挡掉。
 */
export const AVATAR_MAX_BYTES = 20 * 1024;
/** JPEG 没有透明：透明的地方先铺白（不铺会变黑；网关自己压缩时也铺白）。这是图片的底色，不是界面颜色 */
const JPEG_BACKGROUND = "#ffffff";

export type AvatarProblem = "notImage" | "unreadable" | "tooLarge";

/** 本机处理头像时的问题（不是网关的错）：界面按 `problem` 提示，不交给 reportError */
export class AvatarImageError extends Error {
  readonly problem: AvatarProblem;

  constructor(problem: AvatarProblem) {
    super(`avatar image: ${problem}`);
    this.name = "AvatarImageError";
    this.problem = problem;
  }
}

export function isAvatarImageError(error: unknown): error is AvatarImageError {
  return error instanceof AvatarImageError;
}

/**
 * 只显示内嵌的图片（只收 png/jpeg/webp/gif 的 base64 data URL，排除 SVG 等脚本载体）。
 * 网址的头像不去取：一取就把用户的 IP 告诉了那个网站。
 */
export function isInlineImage(url: string | null | undefined): url is string {
  return (
    typeof url === "string" &&
    /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/i.test(
      url,
    )
  );
}

/** 没有头像时圆圈里的字：邮箱的第一个字（按码位取，不切半个 emoji；和标题条的账号胶囊一样） */
export function initialOf(text: string): string {
  const first = Array.from(text.trim())[0];
  return first ? first.toUpperCase() : "?";
}

export interface SquareCrop {
  sx: number;
  sy: number;
  size: number;
}

/** 居中裁成正方形：取短边，长边两头各裁掉一半 */
export function centerSquare(width: number, height: number): SquareCrop {
  const size = Math.min(width, height);
  return {
    sx: Math.floor((width - size) / 2),
    sy: Math.floor((height - size) / 2),
    size,
  };
}

/** 依次要试的边长：先是 min(短边, 256)，再是比它小的几档 */
export function edgeSteps(shortSide: number): number[] {
  const first = Math.max(1, Math.min(AVATAR_MAX_EDGE, Math.floor(shortSide)));
  return [first, ...SMALLER_EDGES.filter((edge) => edge < first)];
}

/** data URL 里的内容解码后有多少字节（按 base64 的长度算，不真的解码） */
export function dataUrlBytes(dataUrl: string): number {
  const payload = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
}

/** 按某个质量导出 JPEG（data URL） */
export type JpegEncoder = (quality: number) => string;

/**
 * 从大到小试边长，每个边长从高到低试质量，回第一张不超过预算的；都超了回 null。
 * `drawAt` 每个边长只画一次，换质量时只重新导出。
 */
export function firstWithinBudget(
  edges: readonly number[],
  drawAt: (edge: number) => JpegEncoder,
  budget: number = AVATAR_MAX_BYTES,
): string | null {
  for (const edge of edges) {
    const encode = drawAt(edge);
    for (const quality of AVATAR_QUALITY_STEPS) {
      const dataUrl = encode(quality);
      if (dataUrlBytes(dataUrl) <= budget) return dataUrl;
    }
  }
  return null;
}

/**
 * 先读成 data URL 再交给 <img>：应用的 CSP 只许 `data:` 图片（不许 `blob:`）。
 * <img> 会照照片里记的方向摆正（手机拍的竖图不会横过来）。
 */
function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new AvatarImageError("unreadable"));
    };
    reader.onerror = () => reject(new AvatarImageError("unreadable"));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new AvatarImageError("unreadable"));
    image.src = src;
  });
}

/** 把裁好的正方形画到 edge×edge 的画布上，回一个按质量导出的函数 */
function drawSquare(
  image: HTMLImageElement,
  crop: SquareCrop,
  edge: number,
): JpegEncoder {
  const canvas = document.createElement("canvas");
  canvas.width = edge;
  canvas.height = edge;
  const context = canvas.getContext("2d");
  if (!context) throw new AvatarImageError("unreadable");
  context.fillStyle = JPEG_BACKGROUND;
  context.fillRect(0, 0, edge, edge);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(
    image,
    crop.sx,
    crop.sy,
    crop.size,
    crop.size,
    0,
    0,
    edge,
    edge,
  );
  return (quality) => canvas.toDataURL("image/jpeg", quality);
}

/**
 * 选好的图片 → 上传用的头像（`data:image/jpeg;base64,...`）。GIF 只取第一帧。
 * 不是认得的图片、读不出来、压不进预算时抛 {@link AvatarImageError}。
 */
export async function prepareAvatar(file: File): Promise<string> {
  if (!AVATAR_TYPES.has(file.type)) throw new AvatarImageError("notImage");
  if (file.size > AVATAR_MAX_SOURCE_BYTES) {
    throw new AvatarImageError("tooLarge");
  }
  const image = await loadImage(await readAsDataUrl(file));
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  if (width <= 0 || height <= 0) throw new AvatarImageError("unreadable");
  if (
    width > AVATAR_MAX_SOURCE_EDGE ||
    height > AVATAR_MAX_SOURCE_EDGE ||
    width * height > AVATAR_MAX_SOURCE_PIXELS
  ) {
    throw new AvatarImageError("tooLarge");
  }
  const crop = centerSquare(width, height);
  const avatar = firstWithinBudget(edgeSteps(crop.size), (edge) =>
    drawSquare(image, crop, edge),
  );
  if (!avatar) throw new AvatarImageError("tooLarge");
  return avatar;
}
