#!/usr/bin/env node
/**
 * Generate all LuchiKey Desktop icon, tray, installer, and UI logo assets from
 * the canonical vector SVGs in `luchikey/brand/`.
 *
 * Usage:
 *   node luchikey/scripts/generate-brand-assets.mjs [--preview path/to/sheet.png]
 *
 * Uses headless Chrome/Edge `<canvas>` to rasterize SVG masters at high resolution
 * and resamples in premultiplied RGBA space via Lanczos-3 (zero npm dependencies).
 */

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");

const args = process.argv.slice(2);
const previewIdx = args.indexOf("--preview");
const previewOut = previewIdx >= 0 ? args[previewIdx + 1] : null;

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error(
    "No Chromium/Chrome/Edge executable found. Set CHROME_PATH.",
  );
}

// ─── Pure JS PNG / ICO / ICNS / BMP encoders ────────────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba, options = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const dstOff = y * (stride + 1);
    raw[dstOff] = 1; // Sub filter improves compression slightly and is fast
    const srcOff = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= 4 ? rgba[srcOff + x - 4] : 0;
      raw[dstOff + 1 + x] = (rgba[srcOff + x] - left) & 0xff;
    }
  }
  const idat = deflateSync(raw, { level: 9 });
  const chunks = [
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
  ];
  if (typeof options.dpi === "number" && options.dpi > 0) {
    const ppm = Math.round(options.dpi / 0.0254);
    const phys = Buffer.alloc(9);
    phys.writeUInt32BE(ppm, 0);
    phys.writeUInt32BE(ppm, 4);
    phys[8] = 1; // unit: meters
    chunks.push(pngChunk("pHYs", phys));
  }
  chunks.push(pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

function encodeIcoFromPngs(entries) {
  // entries: [{ size, png: Buffer }]
  const count = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  const dir = Buffer.alloc(count * 16);
  let offset = 6 + count * 16;
  for (let i = 0; i < count; i += 1) {
    const { size, png } = entries[i];
    const dimByte = size >= 256 ? 0 : size;
    const base = i * 16;
    dir[base] = dimByte;
    dir[base + 1] = dimByte;
    dir[base + 2] = 0; // palette colors
    dir[base + 3] = 0; // reserved
    dir.writeUInt16LE(1, base + 4); // planes
    dir.writeUInt16LE(32, base + 6); // bpp
    dir.writeUInt32LE(png.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += png.length;
  }
  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

function encodeIcns(chunks) {
  // chunks: [{ type: 4-char OSType, data: Buffer }]
  const encoded = chunks.map(({ type, data }) => {
    const hdr = Buffer.alloc(8);
    hdr.write(type, 0, 4, "ascii");
    hdr.writeUInt32BE(8 + data.length, 4);
    return Buffer.concat([hdr, data]);
  });
  const totalLen = 8 + encoded.reduce((s, b) => s + b.length, 0);
  const top = Buffer.alloc(8);
  top.write("icns", 0, 4, "ascii");
  top.writeUInt32BE(totalLen, 4);
  return Buffer.concat([top, ...encoded]);
}

function encodeBmp24(width, height, rgba, bgRgb) {
  const rowBytes = Math.ceil((width * 3) / 4) * 4;
  const imgSize = rowBytes * height;
  const fileSize = 14 + 40 + imgSize;
  const buf = Buffer.alloc(fileSize);

  // BITMAPFILEHEADER
  buf.write("BM", 0, 2, "ascii");
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(54, 10);

  // BITMAPINFOHEADER
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22); // positive = bottom-up
  buf.writeUInt16LE(1, 26); // planes
  buf.writeUInt16LE(24, 28); // bpp
  buf.writeUInt32LE(0, 30); // BI_RGB (uncompressed)
  buf.writeUInt32LE(imgSize, 34);
  buf.writeInt32LE(2835, 38); // 72 DPI
  buf.writeInt32LE(2835, 42);

  for (let y = 0; y < height; y += 1) {
    const srcY = height - 1 - y;
    const dstRow = 54 + y * rowBytes;
    for (let x = 0; x < width; x += 1) {
      const si = (srcY * width + x) * 4;
      const a = rgba[si + 3] / 255;
      const r = Math.round(rgba[si] * a + bgRgb[0] * (1 - a));
      const g = Math.round(rgba[si + 1] * a + bgRgb[1] * (1 - a));
      const b = Math.round(rgba[si + 2] * a + bgRgb[2] * (1 - a));
      const di = dstRow + x * 3;
      buf[di] = b;
      buf[di + 1] = g;
      buf[di + 2] = r;
    }
  }
  return buf;
}

// ─── Premultiplied-alpha Lanczos-3 resampling + optional mild sharpening ─────

function lanczosKernel(x, a = 3) {
  if (x === 0) return 1;
  if (Math.abs(x) >= a) return 0;
  const px = Math.PI * x;
  return (a * Math.sin(px) * Math.sin(px / a)) / (px * px);
}

function resampleLanczos3(src, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) {
    return new Uint8ClampedArray(src);
  }
  const a = 3;
  // Convert to float premultiplied RGBA
  const premul = new Float32Array(srcW * srcH * 4);
  for (let i = 0; i < srcW * srcH; i += 1) {
    const o = i * 4;
    const alpha = src[o + 3] / 255;
    premul[o] = src[o] * alpha;
    premul[o + 1] = src[o + 1] * alpha;
    premul[o + 2] = src[o + 2] * alpha;
    premul[o + 3] = alpha * 255;
  }

  // Horizontal pass -> temp [dstW x srcH]
  const tmp = new Float32Array(dstW * srcH * 4);
  const scaleX = srcW / dstW;
  const supportX = scaleX > 1 ? a * scaleX : a;
  const invScaleX = scaleX > 1 ? 1 / scaleX : 1;

  for (let x = 0; x < dstW; x += 1) {
    const center = (x + 0.5) * scaleX - 0.5;
    const left = Math.max(0, Math.floor(center - supportX));
    const right = Math.min(srcW - 1, Math.ceil(center + supportX));
    const weights = [];
    let wSum = 0;
    for (let sx = left; sx <= right; sx += 1) {
      const w = lanczosKernel((sx - center) * invScaleX, a);
      weights.push(w);
      wSum += w;
    }
    for (let y = 0; y < srcH; y += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let al = 0;
      for (let i = 0; i < weights.length; i += 1) {
        const w = weights[i] / wSum;
        const si = (y * srcW + (left + i)) * 4;
        r += premul[si] * w;
        g += premul[si + 1] * w;
        b += premul[si + 2] * w;
        al += premul[si + 3] * w;
      }
      const di = (y * dstW + x) * 4;
      tmp[di] = r;
      tmp[di + 1] = g;
      tmp[di + 2] = b;
      tmp[di + 3] = al;
    }
  }

  // Vertical pass -> dst [dstW x dstH]
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleY = srcH / dstH;
  const supportY = scaleY > 1 ? a * scaleY : a;
  const invScaleY = scaleY > 1 ? 1 / scaleY : 1;

  for (let y = 0; y < dstH; y += 1) {
    const center = (y + 0.5) * scaleY - 0.5;
    const top = Math.max(0, Math.floor(center - supportY));
    const bottom = Math.min(srcH - 1, Math.ceil(center + supportY));
    const weights = [];
    let wSum = 0;
    for (let sy = top; sy <= bottom; sy += 1) {
      const w = lanczosKernel((sy - center) * invScaleY, a);
      weights.push(w);
      wSum += w;
    }
    for (let x = 0; x < dstW; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let al = 0;
      for (let i = 0; i < weights.length; i += 1) {
        const w = weights[i] / wSum;
        const si = ((top + i) * dstW + x) * 4;
        r += tmp[si] * w;
        g += tmp[si + 1] * w;
        b += tmp[si + 2] * w;
        al += tmp[si + 3] * w;
      }
      const di = (y * dstW + x) * 4;
      const clampedAlpha = Math.max(0, Math.min(255, al));
      if (clampedAlpha > 0.5) {
        const invA = 255 / clampedAlpha;
        out[di] = Math.round(Math.max(0, Math.min(255, r * invA)));
        out[di + 1] = Math.round(Math.max(0, Math.min(255, g * invA)));
        out[di + 2] = Math.round(Math.max(0, Math.min(255, b * invA)));
        out[di + 3] = Math.round(clampedAlpha);
      }
    }
  }
  return out;
}

function applyCircularMask(rgba, size) {
  const out = new Uint8ClampedArray(rgba);
  const c = (size - 1) / 2;
  const r = size * 0.455;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dist = Math.hypot(x - c, y - c);
      const cov = Math.max(0, Math.min(1, r + 0.75 - dist));
      const i = (y * size + x) * 4;
      out[i + 3] = Math.round(out[i + 3] * cov);
    }
  }
  return out;
}

function makeAndroidForeground(iconRgba, iconSize, outSize) {
  // Adaptive icon foreground: safe zone is central 66% (with 108dp canvas, 72dp inner)
  const innerSize = Math.round(outSize * 0.66);
  const scaled = resampleLanczos3(iconRgba, iconSize, iconSize, innerSize, innerSize);
  const canvas = new Uint8ClampedArray(outSize * outSize * 4);
  const off = Math.floor((outSize - innerSize) / 2);
  for (let y = 0; y < innerSize; y += 1) {
    for (let x = 0; x < innerSize; x += 1) {
      const si = (y * innerSize + x) * 4;
      const di = ((y + off) * outSize + (x + off)) * 4;
      canvas[di] = scaled[si];
      canvas[di + 1] = scaled[si + 1];
      canvas[di + 2] = scaled[si + 2];
      canvas[di + 3] = scaled[si + 3];
    }
  }
  return canvas;
}

function padIconRgba(rgba, srcSize, dstSize, scaleRatio) {
  const inner = Math.max(1, Math.round(dstSize * scaleRatio));
  const scaled = resampleLanczos3(rgba, srcSize, srcSize, inner, inner);
  const out = new Uint8ClampedArray(dstSize * dstSize * 4);
  const off = Math.floor((dstSize - inner) / 2);
  for (let y = 0; y < inner; y += 1) {
    for (let x = 0; x < inner; x += 1) {
      const si = (y * inner + x) * 4;
      const di = ((y + off) * dstSize + (x + off)) * 4;
      out[di] = scaled[si];
      out[di + 1] = scaled[si + 1];
      out[di + 2] = scaled[si + 2];
      out[di + 3] = scaled[si + 3];
    }
  }
  return out;
}

function subtleUnsharp(rgba, w, h, amount = 0.22) {
  // Mild 3x3 luminance sharpen for crisp tiny icons (16..32px)
  const out = new Uint8ClampedArray(rgba);
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const i = (y * w + x) * 4;
      if (rgba[i + 3] < 24) continue;
      for (let c = 0; c < 3; c += 1) {
        const blur =
          (rgba[((y - 1) * w + x) * 4 + c] +
            rgba[((y + 1) * w + x) * 4 + c] +
            rgba[(y * w + (x - 1)) * 4 + c] +
            rgba[(y * w + (x + 1)) * 4 + c] +
            rgba[i + c] * 2) /
          6;
        const val = rgba[i + c] + amount * (rgba[i + c] - blur);
        out[i + c] = Math.max(0, Math.min(255, Math.round(val)));
      }
    }
  }
  return out;
}

// ─── Headless Chrome SVG rasterization ─────────────────────────────────────

async function rasterizeSvgsWithChrome(jobs) {
  // jobs: [{ id, svgText, width, height }]
  const browserPath = findBrowser();
  const profileDir = mkdtempSync(join(tmpdir(), "lk-brand-chrome-"));
  const results = new Map();

  let resolveAll;
  let rejectAll;
  const donePromise = new Promise((res, rej) => {
    resolveAll = res;
    rejectAll = rej;
  });

  const jobPayloads = jobs.map((j) => ({
    id: j.id,
    width: j.width,
    height: j.height,
    svgB64: Buffer.from(j.svgText, "utf8").toString("base64"),
  }));

  const html = `<!doctype html>
<html><body style="margin:0;background:transparent">
<script>
(async () => {
  const jobs = ${JSON.stringify(jobPayloads)};
  for (const job of jobs) {
    const img = new Image();
    img.src = "data:image/svg+xml;base64," + job.svgB64;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = job.width;
    canvas.height = job.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.clearRect(0, 0, job.width, job.height);
    ctx.drawImage(img, 0, 0, job.width, job.height);
    const data = ctx.getImageData(0, 0, job.width, job.height).data;
    const resp = await fetch("/upload?id=" + encodeURIComponent(job.id), {
      method: "POST",
      body: data,
    });
    if (!resp.ok) throw new Error("Upload failed: " + job.id);
  }
  await fetch("/complete", { method: "POST" });
})().catch(async (err) => {
  await fetch("/error", { method: "POST", body: String(err) });
});
</script>
</body></html>`;

  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url, "http://127.0.0.1");
    if (reqUrl.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      if (reqUrl.pathname === "/upload") {
        const id = reqUrl.searchParams.get("id");
        results.set(id, new Uint8ClampedArray(body));
        res.writeHead(200).end("ok");
      } else if (reqUrl.pathname === "/complete") {
        res.writeHead(200).end("ok");
        resolveAll();
      } else if (reqUrl.pathname === "/error") {
        res.writeHead(200).end("ok");
        rejectAll(new Error(`Browser rasterizer error: ${body.toString("utf8")}`));
      } else {
        res.writeHead(404).end();
      }
    });
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const port = server.address().port;

  const chrome = spawn(
    browserPath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      `--user-data-dir=${profileDir}`,
      "--virtual-time-budget=15000",
      `http://127.0.0.1:${port}/`,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  let stderr = "";
  chrome.stderr.on("data", (d) => {
    stderr += d.toString();
  });

  const timeout = setTimeout(() => {
    rejectAll(new Error(`Chrome rasterization timed out.\n${stderr}`));
  }, 25000);

  try {
    await donePromise;
  } finally {
    clearTimeout(timeout);
    const exited = new Promise((r) => chrome.once("exit", r));
    chrome.kill();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 1500))]);
    server.close();
    try {
      rmSync(profileDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 150,
      });
    } catch {
      // Ignore transient Windows file lock on headless browser temp profile
    }
  }

  return results;
}

function writePng(relPath, width, height, rgba, options = {}) {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  const png = encodePngRgba(width, height, rgba, options);
  writeFileSync(full, png);
  return png;
}

function compositePreviewSheet(outPath, panels) {
  // Simple preview grid composer using raw RGBA buffers -> PNG
  const W = 1120;
  const H = 640;
  const buf = new Uint8ClampedArray(W * H * 4);
  // Light neutral checker/grid background
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4;
      const odd = (((x >> 4) + (y >> 4)) & 1) === 1;
      const v = odd ? 236 : 246;
      buf[i] = v;
      buf[i + 1] = v + 2;
      buf[i + 2] = v + 6;
      buf[i + 3] = 255;
    }
  }
  const fillRect = (rx, ry, rw, rh, rgb) => {
    for (let y = ry; y < ry + rh && y < H; y += 1) {
      for (let x = rx; x < rx + rw && x < W; x += 1) {
        const i = (y * W + x) * 4;
        buf[i] = rgb[0];
        buf[i + 1] = rgb[1];
        buf[i + 2] = rgb[2];
        buf[i + 3] = 255;
      }
    }
  };
  const blit = (dx, dy, src, sw, sh, scale = 1) => {
    for (let y = 0; y < sh * scale; y += 1) {
      for (let x = 0; x < sw * scale; x += 1) {
        const sx = Math.floor(x / scale);
        const sy = Math.floor(y / scale);
        const si = (sy * sw + sx) * 4;
        const tx = dx + x;
        const ty = dy + y;
        if (tx < 0 || ty < 0 || tx >= W || ty >= H) continue;
        const di = (ty * W + tx) * 4;
        const a = src[si + 3] / 255;
        buf[di] = Math.round(src[si] * a + buf[di] * (1 - a));
        buf[di + 1] = Math.round(src[si + 1] * a + buf[di + 1] * (1 - a));
        buf[di + 2] = Math.round(src[si + 2] * a + buf[di + 2] * (1 - a));
        buf[di + 3] = 255;
      }
    }
  };

  panels({ fillRect, blit });
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, encodePngRgba(W, H, buf));
}

async function main() {
  const brandDir = join(root, "luchikey/brand");
  const svgMaster = readFileSync(join(brandDir, "logo-master.svg"), "utf8");
  const svgTrayDark = readFileSync(join(brandDir, "tray-windows-dark.svg"), "utf8");
  const svgTrayLight = readFileSync(join(brandDir, "tray-windows-light.svg"), "utf8");
  const svgTrayMac = readFileSync(join(brandDir, "tray-macos-template.svg"), "utf8");
  const svgDmgBg = readFileSync(join(brandDir, "dmg-background.svg"), "utf8");
  const svgNsisHeader = readFileSync(join(brandDir, "nsis-header.svg"), "utf8");
  const svgNsisSidebar = readFileSync(join(brandDir, "nsis-sidebar.svg"), "utf8");

  console.log("[brand] Rasterizing SVGs via headless browser...");
  const rasters = await rasterizeSvgsWithChrome([
    { id: "master", svgText: svgMaster, width: 2048, height: 2048 },
    { id: "trayDark", svgText: svgTrayDark, width: 1024, height: 1024 },
    { id: "trayLight", svgText: svgTrayLight, width: 1024, height: 1024 },
    { id: "trayMac", svgText: svgTrayMac, width: 1024, height: 1024 },
    { id: "dmgBg", svgText: svgDmgBg, width: 1320, height: 800 },
    { id: "nsisHeader", svgText: svgNsisHeader, width: 600, height: 228 },
    { id: "nsisSidebar", svgText: svgNsisSidebar, width: 656, height: 1256 },
  ]);

  const master = rasters.get("master");
  const trayDark = rasters.get("trayDark");
  const trayLight = rasters.get("trayLight");
  const trayMac = rasters.get("trayMac");
  const dmgBg = rasters.get("dmgBg");
  const nsisHeaderHi = rasters.get("nsisHeader");
  const nsisSidebarHi = rasters.get("nsisSidebar");

  const iconAt = (size, sharpen = false) => {
    const res = resampleLanczos3(master, 2048, 2048, size, size);
    return sharpen ? subtleUnsharp(res, size, size, size <= 24 ? 0.25 : 0.18) : res;
  };

  console.log("[brand] Generating brand masters and UI logos...");
  const logo1024 = iconAt(1024);
  const logo580 = iconAt(580);
  const logo512 = iconAt(512);
  const logo256 = iconAt(256);
  const logo128 = iconAt(128);
  const logo64 = iconAt(64);
  const logo32 = iconAt(32, true);

  writePng("luchikey/brand/logo-1024.png", 1024, 1024, logo1024);
  writePng("luchikey/brand/logo-580.png", 580, 580, logo580);
  writePng("src/assets/icons/luchikey-logo.png", 512, 512, logo512);
  writePng("src/icons/extracted/luchikey.png", 256, 256, logo256);

  console.log("[brand] Generating Tauri core PNG icons...");
  writePng("src-tauri/icons/icon.png", 512, 512, logo512);
  writePng("src-tauri/icons/128x128@2x.png", 256, 256, logo256);
  writePng("src-tauri/icons/128x128.png", 128, 128, logo128);
  writePng("src-tauri/icons/64x64.png", 64, 64, logo64);
  writePng("src-tauri/icons/32x32.png", 32, 32, logo32);

  // Windows Store / Square logos
  for (const s of [30, 44, 71, 89, 107, 142, 150, 284, 310]) {
    writePng(`src-tauri/icons/Square${s}x${s}Logo.png`, s, s, iconAt(s, s <= 44));
  }
  writePng("src-tauri/icons/StoreLogo.png", 50, 50, iconAt(50));

  // HiDPI Windows .ico (10 frames)
  console.log("[brand] Generating 10-frame HiDPI icon.ico...");
  const icoSizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
  const icoEntries = icoSizes.map((sz) => {
    const rgba = iconAt(sz, sz <= 32);
    return { size: sz, png: encodePngRgba(sz, sz, rgba) };
  });
  writeFileSync(join(root, "src-tauri/icons/icon.ico"), encodeIcoFromPngs(icoEntries));

  // macOS .icns
  console.log("[brand] Generating icon.icns...");
  const png16 = encodePngRgba(16, 16, iconAt(16, true));
  const png32 = encodePngRgba(32, 32, logo32);
  const png64 = encodePngRgba(64, 64, logo64);
  const png128 = encodePngRgba(128, 128, logo128);
  const png256 = encodePngRgba(256, 256, logo256);
  const png512 = encodePngRgba(512, 512, logo512);
  const png1024 = encodePngRgba(1024, 1024, logo1024);
  writeFileSync(
    join(root, "src-tauri/icons/icon.icns"),
    encodeIcns([
      { type: "icp4", data: png16 },
      { type: "icp5", data: png32 },
      { type: "ic11", data: png32 },
      { type: "icp6", data: png64 },
      { type: "ic12", data: png64 },
      { type: "ic07", data: png128 },
      { type: "ic08", data: png256 },
      { type: "ic13", data: png256 },
      { type: "ic09", data: png512 },
      { type: "ic14", data: png512 },
      { type: "ic10", data: png1024 },
    ]),
  );

  // iOS icons (matching existing paths)
  console.log("[brand] Generating iOS icons...");
  const iosSpecs = [
    ["AppIcon-20x20@1x.png", 20],
    ["AppIcon-20x20@2x.png", 40],
    ["AppIcon-20x20@2x-1.png", 40],
    ["AppIcon-20x20@3x.png", 60],
    ["AppIcon-29x29@1x.png", 29],
    ["AppIcon-29x29@2x.png", 58],
    ["AppIcon-29x29@2x-1.png", 58],
    ["AppIcon-29x29@3x.png", 87],
    ["AppIcon-40x40@1x.png", 40],
    ["AppIcon-40x40@2x.png", 80],
    ["AppIcon-40x40@2x-1.png", 80],
    ["AppIcon-40x40@3x.png", 120],
    ["AppIcon-60x60@2x.png", 120],
    ["AppIcon-60x60@3x.png", 180],
    ["AppIcon-76x76@1x.png", 76],
    ["AppIcon-76x76@2x.png", 152],
    ["AppIcon-83.5x83.5@2x.png", 167],
    ["AppIcon-512@2x.png", 1024],
  ];
  for (const [name, sz] of iosSpecs) {
    writePng(`src-tauri/icons/ios/${name}`, sz, sz, iconAt(sz, sz <= 40));
  }

  // Android icons
  console.log("[brand] Generating Android mipmap icons...");
  const androidSpecs = [
    ["mipmap-mdpi", 48, 108],
    ["mipmap-hdpi", 72, 162],
    ["mipmap-xhdpi", 96, 216],
    ["mipmap-xxhdpi", 144, 324],
    ["mipmap-xxxhdpi", 192, 432],
  ];
  for (const [dir, sz, fgSz] of androidSpecs) {
    const base = iconAt(sz);
    writePng(`src-tauri/icons/android/${dir}/ic_launcher.png`, sz, sz, base);
    writePng(
      `src-tauri/icons/android/${dir}/ic_launcher_round.png`,
      sz,
      sz,
      applyCircularMask(base, sz),
    );
    writePng(
      `src-tauri/icons/android/${dir}/ic_launcher_foreground.png`,
      fgSz,
      fgSz,
      makeAndroidForeground(logo512, 512, fgSz),
    );
  }

  // Tray icons (Windows dark/light adaptive 64x64 + macOS monochrome template 72x72)
  console.log("[brand] Generating Windows & macOS tray icons...");
  const winTrayDark64 = resampleLanczos3(trayDark, 1024, 1024, 64, 64);
  const winTrayLight64 = resampleLanczos3(trayLight, 1024, 1024, 64, 64);
  // macOS menu bar icon has ~18% padding inside 72x72 canvas (equivalent to ~58px artwork in 72px frame)
  const macTray72 = padIconRgba(trayMac, 1024, 72, 0.8);

  writePng("src-tauri/icons/tray/windows/tray-dark.png", 64, 64, winTrayDark64);
  writePng("src-tauri/icons/tray/windows/tray-light.png", 64, 64, winTrayLight64);
  writePng(
    "src-tauri/icons/tray/macos/statusbar_template_3x.png",
    72,
    72,
    macTray72,
  );

  // macOS DMG background (144 DPI = 5669 px/m so 1320x800 renders cleanly in 660x400 Finder window)
  console.log("[brand] Generating DMG background...");
  writePng("src-tauri/icons/dmg-background.png", 1320, 800, dmgBg, { dpi: 144 });

  // Windows NSIS 24-bit uncompressed BMPs
  console.log("[brand] Generating NSIS header.bmp (150x57) and sidebar.bmp (164x314)...");
  const nsisHeader = resampleLanczos3(nsisHeaderHi, 600, 228, 150, 57);
  const nsisSidebar = resampleLanczos3(nsisSidebarHi, 656, 1256, 164, 314);
  mkdirSync(join(root, "src-tauri/nsis"), { recursive: true });
  writeFileSync(
    join(root, "src-tauri/nsis/header.bmp"),
    encodeBmp24(150, 57, nsisHeader, [255, 255, 255]),
  );
  writeFileSync(
    join(root, "src-tauri/nsis/sidebar.bmp"),
    encodeBmp24(164, 314, nsisSidebar, [9, 21, 47]),
  );

  if (previewOut) {
    console.log(`[brand] Writing visual inspection sheet: ${previewOut}`);
    const trayDark16 = subtleUnsharp(resampleLanczos3(trayDark, 1024, 1024, 16, 16), 16, 16, 0.25);
    const trayDark24 = subtleUnsharp(resampleLanczos3(trayDark, 1024, 1024, 24, 24), 24, 24, 0.22);
    const trayLight16 = subtleUnsharp(resampleLanczos3(trayLight, 1024, 1024, 16, 16), 16, 16, 0.25);
    const trayLight24 = subtleUnsharp(resampleLanczos3(trayLight, 1024, 1024, 24, 24), 24, 24, 0.22);
    const ico16 = iconAt(16, true);
    const ico24 = iconAt(24, true);

    compositePreviewSheet(previewOut, ({ fillRect, blit }) => {
      // Main 512px icon
      blit(30, 30, logo512, 512, 512, 1);
      // 128, 64, 32, 24, 16 app icons
      blit(570, 30, logo128, 128, 128, 1);
      blit(720, 30, logo64, 64, 64, 1);
      blit(805, 30, logo32, 32, 32, 1);
      blit(855, 30, ico24, 24, 24, 1);
      blit(895, 30, ico16, 16, 16, 1);
      // Magnified 32px & 16px (4x zoom) to inspect sharpness
      blit(570, 180, logo32, 32, 32, 3);
      blit(690, 180, ico16, 16, 16, 4);

      // Windows Dark Taskbar Strip (#202020)
      fillRect(570, 270, 350, 76, [32, 32, 32]);
      blit(590, 276, winTrayDark64, 64, 64, 1);
      blit(680, 294, trayDark24, 24, 24, 1);
      blit(730, 298, trayDark16, 16, 16, 1);
      blit(780, 276, trayDark16, 16, 16, 4); // 4x zoom

      // Windows Light Taskbar Strip (#f3f3f3)
      fillRect(570, 366, 350, 76, [243, 243, 243]);
      blit(590, 372, winTrayLight64, 64, 64, 1);
      blit(680, 390, trayLight24, 24, 24, 1);
      blit(730, 394, trayLight16, 16, 16, 1);
      blit(780, 372, trayLight16, 16, 16, 4); // 4x zoom

      // macOS Tray Template (black on light, white-inverted preview not needed since it's alpha mask)
      fillRect(570, 462, 160, 88, [238, 240, 244]);
      blit(582, 470, macTray72, 72, 72, 1);
      blit(670, 482, resampleLanczos3(macTray72, 72, 72, 24, 24), 24, 24, 2);

      // NSIS Sidebar (164x314) & Header (150x57)
      blit(940, 30, nsisSidebar, 164, 314, 1);
      blit(940, 366, nsisHeader, 150, 57, 1);
    });
  }

  console.log("[brand] All brand assets generated successfully.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
