#!/usr/bin/env node
/**
 * Generate PWA icons and the 1200x630 OpenGraph social card for the LuchiKey
 * Switch static download page (`static.luchikey.com/luchikey-switch/`).
 *
 * Outputs (in `luchikey/brand/web/`):
 *   - icon-192.png          (192x192 RGBA PNG, transparent rounded square)
 *   - icon-512.png          (512x512 RGBA PNG, transparent rounded square)
 *   - icon-maskable-512.png (512x512 opaque navy PNG with safe-zone inset)
 *   - og-switch-1200x630.png (1200x630 Apple HIG social card PNG)
 *
 * Zero npm dependencies; uses local headless Chrome/Edge.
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
const outDir = join(root, "luchikey/brand/web");

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error("No Chromium/Chrome/Edge executable found. Set CHROME_PATH.");
}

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
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const dstOff = y * (stride + 1);
    raw[dstOff] = 1;
    const srcOff = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= 4 ? rgba[srcOff + x - 4] : 0;
      raw[dstOff + 1 + x] = (rgba[srcOff + x] - left) & 0xff;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function lanczosKernel(x, a = 3) {
  if (x === 0) return 1;
  if (Math.abs(x) >= a) return 0;
  const px = Math.PI * x;
  return (a * Math.sin(px) * Math.sin(px / a)) / (px * px);
}

function resampleLanczos3(src, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) return new Uint8ClampedArray(src);
  const a = 3;
  const premul = new Float32Array(srcW * srcH * 4);
  for (let i = 0; i < srcW * srcH; i += 1) {
    const o = i * 4;
    const alpha = src[o + 3] / 255;
    premul[o] = src[o] * alpha;
    premul[o + 1] = src[o + 1] * alpha;
    premul[o + 2] = src[o + 2] * alpha;
    premul[o + 3] = alpha * 255;
  }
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
      let r = 0, g = 0, b = 0, al = 0;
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
      let r = 0, g = 0, b = 0, al = 0;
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

function buildMaskableSvg(masterSvg) {
  // Remove outer rounded-rect background plate from master SVG so emblem sits cleanly on full-bleed navy canvas.
  const inner = masterSvg
    .replace(/<svg[^>]*>/, "")
    .replace(/<\/svg>\s*$/, "")
    .replace(/<!--\s*Rounded icon plate\s*-->[\s\S]*?<rect[^>]*stroke-opacity="0\.14"[^>]*\/>/, "");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024" fill="none">
  <defs>
    <linearGradient id="lk-mask-bg" x1="0" y1="0" x2="1024" y2="1024" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#0d1d42"/>
      <stop offset="0.55" stop-color="#09152f"/>
      <stop offset="1" stop-color="#060f24"/>
    </linearGradient>
    <radialGradient id="lk-mask-glow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(512 480) scale(460)">
      <stop offset="0" stop-color="#2554b0" stop-opacity="0.34"/>
      <stop offset="1" stop-color="#09152f" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1024" height="1024" fill="url(#lk-mask-bg)"/>
  <rect width="1024" height="1024" fill="url(#lk-mask-glow)"/>
  <g transform="translate(512 512) scale(0.72) translate(-512 -512)">
    ${inner}
  </g>
</svg>`;
}

async function rasterizeSvgs(browserPath, jobs) {
  const profileDir = mkdtempSync(join(tmpdir(), "lk-dl-assets-"));
  const results = new Map();
  let resolveAll, rejectAll;
  const donePromise = new Promise((res, rej) => {
    resolveAll = res;
    rejectAll = rej;
  });
  const payloads = jobs.map((j) => ({
    id: j.id,
    width: j.width,
    height: j.height,
    svgB64: Buffer.from(j.svgText, "utf8").toString("base64"),
  }));
  const html = `<!doctype html><html><body style="margin:0;background:transparent">
<script>
(async () => {
  for (const job of ${JSON.stringify(payloads)}) {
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
    const r = await fetch("/upload?id=" + encodeURIComponent(job.id), { method: "POST", body: data });
    if (!r.ok) throw new Error("Upload failed: " + job.id);
  }
  await fetch("/complete", { method: "POST" });
})().catch((err) => fetch("/error", { method: "POST", body: String(err) }));
</script></body></html>`;

  const server = createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      if (u.pathname === "/upload") {
        results.set(u.searchParams.get("id"), new Uint8ClampedArray(body));
        res.writeHead(200).end("ok");
      } else if (u.pathname === "/complete") {
        res.writeHead(200).end("ok");
        resolveAll();
      } else if (u.pathname === "/error") {
        res.writeHead(200).end("ok");
        rejectAll(new Error(body.toString("utf8")));
      } else {
        res.writeHead(404).end();
      }
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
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
  const timer = setTimeout(() => rejectAll(new Error("SVG rasterize timed out")), 30000);
  try {
    await donePromise;
  } finally {
    clearTimeout(timer);
    const exited = new Promise((r) => chrome.once("exit", r));
    chrome.kill();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 1500))]);
    server.close();
    try {
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch {}
  }
  return results;
}

async function renderOgCard(browserPath, masterSvg, outPath) {
  const profileDir = mkdtempSync(join(tmpdir(), "lk-og-card-"));
  const svgB64 = Buffer.from(masterSvg, "utf8").toString("base64");
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1200px;
    height: 630px;
    overflow: hidden;
    font-family: "Segoe UI Variable Display", "Microsoft YaHei UI", "PingFang SC", "Segoe UI", system-ui, sans-serif;
    background: #09142c;
    color: #f4f7ff;
    -webkit-font-smoothing: antialiased;
  }
  .card {
    position: relative;
    width: 1200px;
    height: 630px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 72px 84px;
    background:
      radial-gradient(640px 480px at 82% 48%, rgba(56, 189, 248, 0.22), transparent 64%),
      radial-gradient(720px 520px at 14% 12%, rgba(47, 91, 224, 0.28), transparent 65%),
      linear-gradient(135deg, #0d1d42 0%, #09142c 55%, #060d1f 100%);
  }
  .grid {
    position: absolute;
    inset: 0;
    background-image:
      linear-gradient(rgba(166, 200, 255, 0.045) 1px, transparent 1px),
      linear-gradient(90deg, rgba(166, 200, 255, 0.045) 1px, transparent 1px);
    background-size: 48px 48px;
    mask-image: radial-gradient(ellipse at 65% 45%, #000 18%, transparent 78%);
  }
  .frame {
    position: absolute;
    inset: 22px;
    border-radius: 28px;
    border: 1px solid rgba(180, 208, 255, 0.14);
    pointer-events: none;
  }
  .left {
    position: relative;
    z-index: 2;
    max-width: 660px;
    display: flex;
    flex-direction: column;
    gap: 22px;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    align-self: flex-start;
    padding: 9px 18px;
    border-radius: 999px;
    background: rgba(114, 232, 252, 0.12);
    border: 1px solid rgba(114, 232, 252, 0.34);
    color: #9beeff;
    font-size: 20px;
    font-weight: 600;
    letter-spacing: 0.02em;
  }
  .dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: #6ce8fc;
    box-shadow: 0 0 12px #6ce8fc;
  }
  h1 {
    font-size: 68px;
    font-weight: 800;
    letter-spacing: -0.025em;
    line-height: 1.08;
    color: #ffffff;
  }
  .subtitle {
    font-size: 28px;
    line-height: 1.48;
    color: rgba(218, 229, 255, 0.88);
    font-weight: 400;
  }
  .pills {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 6px;
  }
  .pill {
    padding: 10px 20px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.08);
    border: 1px solid rgba(255, 255, 255, 0.16);
    font-size: 20px;
    font-weight: 600;
    color: #e8efff;
  }
  .footer {
    margin-top: 14px;
    font-size: 20px;
    font-family: "Cascadia Mono", Consolas, ui-monospace, monospace;
    color: rgba(162, 185, 232, 0.78);
    letter-spacing: 0.01em;
  }
  .right {
    position: relative;
    z-index: 2;
    width: 310px;
    height: 310px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .icon-halo {
    position: absolute;
    inset: -28px;
    border-radius: 76px;
    background: radial-gradient(circle, rgba(108, 232, 252, 0.24), transparent 68%);
    filter: blur(12px);
  }
  .right img {
    position: relative;
    width: 288px;
    height: 288px;
    border-radius: 62px;
    box-shadow:
      0 28px 60px rgba(2, 8, 23, 0.62),
      0 0 0 1px rgba(186, 214, 255, 0.22);
  }
</style>
</head>
<body>
  <div class="card">
    <div class="grid"></div>
    <div class="frame"></div>
    <div class="left">
      <div class="badge"><span class="dot"></span>官方桌面端 · Ed25519 签名校验</div>
      <h1>LuchiKey Switch</h1>
      <p class="subtitle">查余额、管 API Key，一键切换<br>Claude Code · Codex · Gemini CLI</p>
      <div class="pills">
        <span class="pill">Windows</span>
        <span class="pill">macOS</span>
        <span class="pill">Linux</span>
      </div>
      <div class="footer">static.luchikey.com/luchikey-switch</div>
    </div>
    <div class="right">
      <div class="icon-halo"></div>
      <img src="data:image/svg+xml;base64,${svgB64}" alt="LuchiKey Switch">
    </div>
  </div>
</body>
</html>`;

  const htmlFile = join(profileDir, "og.html");
  writeFileSync(htmlFile, html, "utf8");
  const fileUrl = "file:///" + htmlFile.replace(/\\/g, "/");

  await new Promise((res, rej) => {
    const proc = spawn(
      browserPath,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--hide-scrollbars",
        "--force-device-scale-factor=1",
        "--window-size=1200,630",
        `--user-data-dir=${profileDir}`,
        `--screenshot=${outPath}`,
        fileUrl,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";
    proc.stderr.on("data", (d) => (stderr += d.toString()));
    const timer = setTimeout(() => {
      proc.kill();
      rej(new Error(`OG screenshot timed out\n${stderr}`));
    }, 30000);
    proc.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0 && existsSync(outPath)) res();
      else rej(new Error(`Chrome screenshot failed (code=${code})\n${stderr}`));
    });
  });

  try {
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  } catch {}
}

function readPngSize(path) {
  const b = readFileSync(path);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), bytes: b.length };
}

async function main() {
  const browserPath = findBrowser();
  const masterSvg = readFileSync(join(root, "luchikey/brand/logo-master.svg"), "utf8");
  const maskableSvg = buildMaskableSvg(masterSvg);
  mkdirSync(outDir, { recursive: true });

  const rasters = await rasterizeSvgs(browserPath, [
    { id: "master", svgText: masterSvg, width: 1024, height: 1024 },
    { id: "maskable", svgText: maskableSvg, width: 1024, height: 1024 },
  ]);

  const master = rasters.get("master");
  const maskable = rasters.get("maskable");

  writeFileSync(
    join(outDir, "icon-192.png"),
    encodePngRgba(192, 192, resampleLanczos3(master, 1024, 1024, 192, 192)),
  );
  writeFileSync(
    join(outDir, "icon-512.png"),
    encodePngRgba(512, 512, resampleLanczos3(master, 1024, 1024, 512, 512)),
  );
  writeFileSync(
    join(outDir, "icon-maskable-512.png"),
    encodePngRgba(512, 512, resampleLanczos3(maskable, 1024, 1024, 512, 512)),
  );

  const ogOut = join(outDir, "og-switch-1200x630.png");
  const regenOg = process.argv.includes("--regen-og");
  if (regenOg || !existsSync(ogOut)) {
    await renderOgCard(browserPath, masterSvg, ogOut);
  } else {
    console.log(
      "[skip] preserving curated og-switch-1200x630.png (pass --regen-og to overwrite with SVG fallback)",
    );
  }

  for (const name of ["icon-192.png", "icon-512.png", "icon-maskable-512.png", "og-switch-1200x630.png"]) {
    const info = readPngSize(join(outDir, name));
    console.log(`${name}: ${info.w}x${info.h} (${info.bytes} bytes)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
