/**
 * App icons + PWA manifest (v11) — the phone home-screen
 * Chrome shortcuts showed a generic grey "A" because the app had no
 * favicon, apple-touch-icon or manifest at all (no public/ dir;
 * favicon.ico 404, manifest/icon paths 307 to /login).
 * These tests pin the files, the manifest, the middleware layer and
 * the layout wiring. The live check (served HTML contains the
 * <link rel="manifest"> / icon links) is in the deploy record.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";

const PUBLIC_DIR = join(process.cwd(), "public");

function pngSize(path: string): { width: number; height: number } {
  const b = readFileSync(path);
  expect(b.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  expect(b.toString("ascii", 12, 16)).toBe("IHDR");
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

/** Minimal RGB8 PNG decoder — enough to check the maskable padding. */
function pngPixels(path: string): { width: number; height: number; at: (x: number, y: number) => [number, number, number] } {
  const b = readFileSync(path);
  const width = b.readUInt32BE(16);
  const height = b.readUInt32BE(20);
  expect(b[24]).toBe(8); // bit depth
  expect(b[25]).toBe(2); // colour type 2 = RGB
  const idat: Buffer[] = [];
  let off = 8;
  while (off < b.length) {
    const len = b.readUInt32BE(off);
    const type = b.toString("ascii", off + 4, off + 8);
    if (type === "IDAT") idat.push(b.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 3;
  const px = Buffer.alloc(height * stride);
  let p = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[p++];
    const row = raw.subarray(p, p + stride);
    p += stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= 3 ? px[y * stride + x - 3] : 0;
      const bb = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= 3 && y > 0 ? px[(y - 1) * stride + x - 3] : 0;
      let v = row[x];
      if (filter === 1) v = (v + a) & 0xff;
      else if (filter === 2) v = (v + bb) & 0xff;
      else if (filter === 3) v = (v + ((a + bb) >> 1)) & 0xff;
      else if (filter === 4) {
        const pa = Math.abs(bb - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + bb - 2 * c);
        const pred = pa <= pb && pa <= pc ? a : pb <= pc ? bb : c;
        v = (v + pred) & 0xff;
      }
      px[y * stride + x] = v;
    }
  }
  return {
    width,
    height,
    at: (x, y) => [px[y * stride + x * 3], px[y * stride + x * 3 + 1], px[y * stride + x * 3 + 2]],
  };
}

function icoSizes(path: string): Array<[number, number]> {
  const b = readFileSync(path);
  expect(b.readUInt16LE(0)).toBe(0);
  expect(b.readUInt16LE(2)).toBe(1); // ICO
  const count = b.readUInt16LE(4);
  const sizes: Array<[number, number]> = [];
  for (let i = 0; i < count; i++) {
    const o = 6 + i * 16;
    sizes.push([b[o] === 0 ? 256 : b[o], b[o + 1] === 0 ? 256 : b[o + 1]]);
  }
  return sizes;
}

describe("app icons — files exist with the right dimensions", () => {
  it("1. icon-192.png is a 192x192 PNG", () => {
    expect(existsSync(join(PUBLIC_DIR, "icon-192.png"))).toBe(true);
    expect(pngSize(join(PUBLIC_DIR, "icon-192.png"))).toEqual({ width: 192, height: 192 });
  });
  it("2. icon-512.png is a 512x512 PNG", () => {
    expect(existsSync(join(PUBLIC_DIR, "icon-512.png"))).toBe(true);
    expect(pngSize(join(PUBLIC_DIR, "icon-512.png"))).toEqual({ width: 512, height: 512 });
  });
  it("3. apple-touch-icon.png is a 180x180 PNG", () => {
    expect(existsSync(join(PUBLIC_DIR, "apple-touch-icon.png"))).toBe(true);
    expect(pngSize(join(PUBLIC_DIR, "apple-touch-icon.png"))).toEqual({ width: 180, height: 180 });
  });
  it("4. favicon.ico is a valid ICO with 16x16 and 32x32 entries", () => {
    expect(existsSync(join(PUBLIC_DIR, "favicon.ico"))).toBe(true);
    const sizes = icoSizes(join(PUBLIC_DIR, "favicon.ico"));
    expect(sizes).toContainEqual([16, 16]);
    expect(sizes).toContainEqual([32, 32]);
  });
  it("5. icon-512.png is maskable-safe: the outer 10% border is the plain dark background", () => {
    const img = pngPixels(join(PUBLIC_DIR, "icon-512.png"));
    const bg: [number, number, number] = [0, 2, 19]; // sampled logo background #000213
    for (const [x, y] of [
      [0, 0], [511, 0], [0, 511], [511, 511], [256, 0], [256, 511], [0, 256], [511, 256], [25, 25], [486, 486],
    ] as Array<[number, number]>) {
      expect(img.at(x, y)).toEqual(bg);
    }
  });
});

describe("PWA manifest — parses and matches the files", () => {
  it("6. manifest.json has the app identity, standalone display and the app theme colours", () => {
    const m = JSON.parse(readFileSync(join(PUBLIC_DIR, "manifest.json"), "utf-8"));
    expect(m.name).toBe("School OS");
    expect(m.short_name).toBe("School OS");
    expect(m.display).toBe("standalone");
    expect(m.theme_color).toBe("#0f766e");
    expect(m.background_color).toBe("#f1f5f9");
    expect(m.start_url).toBe("/");
  });
  it("7. every manifest icon exists on disk with the declared size", () => {
    const m = JSON.parse(readFileSync(join(PUBLIC_DIR, "manifest.json"), "utf-8"));
    expect(Array.isArray(m.icons)).toBe(true);
    expect(m.icons.length).toBeGreaterThanOrEqual(2);
    for (const icon of m.icons) {
      const file = join(PUBLIC_DIR, icon.src.replace(/^\//, ""));
      expect(existsSync(file)).toBe(true);
      const [w, h] = icon.sizes.split("x").map(Number);
      expect(pngSize(file)).toEqual({ width: w, height: h });
    }
  });
});

describe("middleware — icon/manifest paths are public (no session)", () => {
  it.each(["/favicon.ico", "/manifest.json", "/apple-touch-icon.png", "/icon-192.png", "/icon-512.png"])(
    "8. %s returns 200 without any session (was 307 to /login before v11)",
    (path) => {
      const req = new NextRequest(`http://localhost${path}`);
      expect(middleware(req).status).toBe(200);
    },
  );
});

describe("layout — metadata wires the manifest and icons", () => {
  it("9. root layout generateMetadata returns manifest + icon links", () => {
    const src = readFileSync(join(process.cwd(), "src/app/layout.tsx"), "utf-8");
    expect(src).toContain('manifest: "/manifest.json"');
    expect(src).toContain('"/favicon.ico"');
    expect(src).toContain('"/icon-192.png"');
    expect(src).toContain('"/apple-touch-icon.png"');
  });
});
