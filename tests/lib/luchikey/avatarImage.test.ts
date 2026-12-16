import { describe, expect, it } from "vitest";
import {
  AVATAR_MAX_BYTES,
  AVATAR_MAX_SOURCE_BYTES,
  AVATAR_MAX_SOURCE_EDGE,
  AVATAR_MAX_SOURCE_PIXELS,
  AvatarImageError,
  centerSquare,
  dataUrlBytes,
  edgeSteps,
  firstWithinBudget,
  initialOf,
  isAvatarImageError,
  isInlineImage,
  prepareAvatar,
} from "@/components/luchikey/accountPage/profile/avatar";

/** 解码后正好 `bytes` 个字节的 JPEG data URL（内容是假的） */
const fakeJpeg = (bytes: number) =>
  `data:image/jpeg;base64,${btoa("x".repeat(bytes))}`;

describe("isInlineImage", () => {
  it("only shows images embedded in the profile", () => {
    expect(isInlineImage("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
    expect(isInlineImage("data:image/jpeg;base64,/9j/4AAQ")).toBe(true);
    expect(isInlineImage("DATA:IMAGE/WEBP;base64,UklGR")).toBe(true);
    // 网址的头像不去取：一取就把 IP 告诉了那个网站
    expect(isInlineImage("https://example.com/me.png")).toBe(false);
    expect(isInlineImage("http://example.com/me.png")).toBe(false);
    expect(isInlineImage("data:text/html;base64,PGgxPg==")).toBe(false);
    expect(isInlineImage("")).toBe(false);
    expect(isInlineImage(null)).toBe(false);
    expect(isInlineImage(undefined)).toBe(false);
  });
});

describe("initialOf", () => {
  it("takes the first character of the email", () => {
    expect(initialOf("user@example.com")).toBe("U");
    expect(initialOf("  小明@example.com")).toBe("小");
    // 不切半个 emoji
    expect(initialOf("😀x@example.com")).toBe("😀");
    expect(initialOf("")).toBe("?");
  });
});

describe("centerSquare", () => {
  it("keeps the middle of the long side", () => {
    expect(centerSquare(400, 300)).toEqual({ sx: 50, sy: 0, size: 300 });
    expect(centerSquare(300, 401)).toEqual({ sx: 0, sy: 50, size: 300 });
    expect(centerSquare(128, 128)).toEqual({ sx: 0, sy: 0, size: 128 });
  });
});

describe("edgeSteps", () => {
  it("starts at 256 or the short side, then tries smaller sizes", () => {
    expect(edgeSteps(1000)).toEqual([256, 192, 128]);
    expect(edgeSteps(200)).toEqual([200, 192, 128]);
    expect(edgeSteps(150)).toEqual([150, 128]);
    // 小图不放大
    expect(edgeSteps(64)).toEqual([64]);
    expect(edgeSteps(0.5)).toEqual([1]);
  });
});

describe("dataUrlBytes", () => {
  it("counts the decoded bytes from the base64 length", () => {
    expect(dataUrlBytes("data:image/png;base64,QUJD")).toBe(3);
    expect(dataUrlBytes("data:image/png;base64,QUI=")).toBe(2);
    expect(dataUrlBytes("data:image/png;base64,QQ==")).toBe(1);
    expect(dataUrlBytes(fakeJpeg(1000))).toBe(1000);
  });
});

describe("firstWithinBudget", () => {
  it("lowers the quality first, then the size", () => {
    const tried: string[] = [];
    // 假装 256 怎么压都太大，192 降到 0.7 时放得下
    const drawAt = (edge: number) => (quality: number) => {
      tried.push(`${edge}@${quality}`);
      if (edge === 256) return fakeJpeg(AVATAR_MAX_BYTES + 5000);
      return fakeJpeg(quality > 0.8 ? AVATAR_MAX_BYTES + 1 : 15_000);
    };

    expect(firstWithinBudget([256, 192, 128], drawAt)).toBe(fakeJpeg(15_000));
    expect(tried).toEqual([
      "256@0.86",
      "256@0.7",
      "256@0.55",
      "192@0.86",
      "192@0.7",
    ]);
  });

  it("takes an image exactly at the budget and gives up when nothing fits", () => {
    expect(
      firstWithinBudget([256], () => () => fakeJpeg(AVATAR_MAX_BYTES)),
    ).toBe(fakeJpeg(AVATAR_MAX_BYTES));
    expect(
      firstWithinBudget([256, 128], () => () => fakeJpeg(AVATAR_MAX_BYTES + 1)),
    ).toBeNull();
  });

  it("keeps the upload under the 32 KB request body that relay_call accepts", () => {
    const body = JSON.stringify({ avatar_url: fakeJpeg(AVATAR_MAX_BYTES) });
    expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(
      32 * 1024,
    );
  });
});

describe("prepareAvatar", () => {
  it("refuses files that are not PNG, JPEG, WebP or GIF", async () => {
    const svg = new File(["<svg/>"], "me.svg", { type: "image/svg+xml" });
    await expect(prepareAvatar(svg)).rejects.toMatchObject({
      problem: "notImage",
    });
    const text = new File(["hi"], "me.txt", { type: "text/plain" });
    await expect(prepareAvatar(text)).rejects.toBeInstanceOf(AvatarImageError);
  });

  it("refuses a huge file before decoding it", async () => {
    const huge = new File(["x"], "me.png", { type: "image/png" });
    Object.defineProperty(huge, "size", {
      value: AVATAR_MAX_SOURCE_BYTES + 1,
    });
    await expect(prepareAvatar(huge)).rejects.toMatchObject({
      problem: "tooLarge",
    });
  });

  it("refuses decoded dimensions beyond the edge or pixel bomb limit", async () => {
    expect(AVATAR_MAX_SOURCE_EDGE).toBe(12_000);
    expect(AVATAR_MAX_SOURCE_PIXELS).toBe(64_000_000);

    const OriginalImage = globalThis.Image;
    let fakeSize = { width: AVATAR_MAX_SOURCE_EDGE + 1, height: 100 };
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      get naturalWidth() {
        return fakeSize.width;
      }
      get naturalHeight() {
        return fakeSize.height;
      }
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    globalThis.Image = FakeImage as unknown as typeof Image;
    try {
      const sample = new File(["x"], "me.png", { type: "image/png" });
      await expect(prepareAvatar(sample)).rejects.toMatchObject({
        problem: "tooLarge",
      });

      fakeSize = { width: 9000, height: 9000 };
      await expect(prepareAvatar(sample)).rejects.toMatchObject({
        problem: "tooLarge",
      });
    } finally {
      globalThis.Image = OriginalImage;
    }
  });

  it("marks its own problems so they are not taken for gateway errors", () => {
    const problem = new AvatarImageError("unreadable");
    expect(problem.problem).toBe("unreadable");
    expect(isAvatarImageError(problem)).toBe(true);
    expect(isAvatarImageError(new Error("unreadable"))).toBe(false);
    expect(isAvatarImageError({ kind: "invalidRequest", message: "bad" })).toBe(
      false,
    );
  });
});
