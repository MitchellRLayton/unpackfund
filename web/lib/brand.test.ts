import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
vi.mock("@/components/shell/SearchPalette", () => ({ SearchPalette: () => null }));

const { Sidebar } = await import("@/components/shell/Sidebar");

const WEB_ROOT = process.cwd();
const CSS = readFileSync(join(WEB_ROOT, "app/globals.css"), "utf8");

function blockAfter(pattern: RegExp): string {
  const start = CSS.search(pattern);
  if (start < 0) throw new Error(`globals.css is missing ${pattern}`);
  const match = CSS.slice(start).match(/:root\s*\{([\s\S]*?)\n\s*\}/);
  const body = match?.[1];
  if (body === undefined) throw new Error("globals.css missing :root block");
  return body;
}

function declarations(block: string): Record<string, string> {
  const found: Record<string, string> = {};
  const withoutComments = block.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of withoutComments.matchAll(/--([\w-]+):\s*([^;]+);/g)) {
    const [, name, value] = match;
    if (name && value) found[name] = value.trim();
  }
  return found;
}

function resolve(theme: Record<string, string>, name: string, depth = 0): string {
  const value = theme[name];
  if (value === undefined) throw new Error(`missing token --${name}`);
  if (depth > 8) throw new Error(`alias loop at --${name}`);
  const reference = /^var\(--([\w-]+)\)$/.exec(value);
  if (reference?.[1]) return resolve(theme, reference[1], depth + 1);
  return value;
}

function linearFromOklch(value: string): [number, number, number] {
  const match = /^oklch\(\s*([\d.]+)%?\s+([\d.]+)\s+([\d.]+)/.exec(value);
  if (!match) throw new Error(`not an oklch colour: ${value}`);
  const [, rawL, rawC, rawH] = match;
  const lightness = Number(rawL) > 1 ? Number(rawL) / 100 : Number(rawL);
  const chroma = Number(rawC);
  const hue = (Number(rawH) * Math.PI) / 180;

  const a = chroma * Math.cos(hue);
  const b = chroma * Math.sin(hue);

  const lPrime = lightness + 0.3963377774 * a + 0.2158037573 * b;
  const mPrime = lightness - 0.1055613458 * a - 0.0638541728 * b;
  const sPrime = lightness - 0.0894841775 * a - 1.291485548 * b;

  const l = lPrime ** 3;
  const m = mPrime ** 3;
  const s = sPrime ** 3;

  const clamp = (channel: number) => Math.min(1, Math.max(0, channel));
  return [
    clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

function hexFromOklch(value: string): string {
  const encode = (channel: number) => {
    const clamped = Math.min(1, Math.max(0, channel));
    const srgb =
      clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
    return Math.round(srgb * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return "#" + linearFromOklch(value).map(encode).join("");
}

function luminance(value: string): number {
  const [r, g, b] = linearFromOklch(value);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next" || name === "out") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walkFiles(full, out);
    else if (/\.(ts|tsx|css|svg|webmanifest|md)$/.test(name)) out.push(full);
  }
  return out;
}

const LIGHT_RAW = declarations(blockAfter(/:root\s*\{/));
const DARK_RAW = declarations(blockAfter(/@media\s*\(prefers-color-scheme:\s*dark\)/));
const DARK_MERGED = { ...LIGHT_RAW, ...DARK_RAW };

afterEach(cleanup);

describe("Forest & Emerald brand identity", () => {
  it("resolves exact light-mode palette hexes from OKLCH tokens", () => {
    expect(hexFromOklch(resolve(LIGHT_RAW, "brand-primary"))).toBe("#064e3b");
    expect(hexFromOklch(resolve(LIGHT_RAW, "brand-primary-fg"))).toBe("#ffffff");
    expect(hexFromOklch(resolve(LIGHT_RAW, "brand-accent"))).toBe("#10b981");
    expect(hexFromOklch(resolve(LIGHT_RAW, "brand-wordmark"))).toBe("#064e3b");
    expect(hexFromOklch(resolve(LIGHT_RAW, "paper"))).toBe("#f8fafc");
    expect(hexFromOklch(resolve(LIGHT_RAW, "surface"))).toBe("#ffffff");
  });

  it("meets WCAG AA (>= 4.5:1) for brand text pairs in both light and dark modes", () => {
    const pairs: Array<[string, string]> = [
      ["brand-primary", "paper"],
      ["brand-primary", "surface"],
      ["brand-primary-fg", "brand-primary"],
      ["brand-wordmark", "paper"],
      ["brand-wordmark", "surface"],
    ];
    for (const [schemeName, theme] of [
      ["light", LIGHT_RAW],
      ["dark", DARK_MERGED],
    ] as const) {
      for (const [fg, bg] of pairs) {
        const ratio = contrast(resolve(theme, fg), resolve(theme, bg));
        expect(ratio, `${schemeName}: --${fg} on --${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("ships matching 3-square SVG favicons with stroke-width 4", () => {
    const appIcon = readFileSync(join(WEB_ROOT, "app/icon.svg"), "utf8").trim();
    const publicFavicon = readFileSync(
      join(WEB_ROOT, "public/favicon.svg"),
      "utf8",
    ).trim();
    expect(appIcon).toBe(publicFavicon);
    expect(appIcon).toContain('fill="#064E3B"');
    expect(appIcon).toContain('fill="#10B981"');
    expect(appIcon).toContain('fill="#FFFFFF"');
    expect(appIcon).toContain('stroke="#064E3B"');
    expect(appIcon).toContain('stroke-width="4"');
    expect(appIcon.toLowerCase()).not.toContain("f18b71");
  });

  it("sets #064E3B theme color in manifest and viewport metadata", () => {
    const manifest = JSON.parse(
      readFileSync(join(WEB_ROOT, "app/manifest.webmanifest"), "utf8"),
    ) as { theme_color: string; background_color: string };
    expect(manifest.theme_color).toBe("#064E3B");
    expect(manifest.background_color).toBe("#F8FAFC");

    const layout = readFileSync(join(WEB_ROOT, "app/layout.tsx"), "utf8");
    expect(layout).toContain('themeColor: "#064E3B"');
  });

  it("renders the 3-square logo and UnpackFund wordmark in Sidebar without UF badge", () => {
    const { container } = render(createElement(Sidebar));
    const brand = container.querySelector("a.app-sidebar__brand");
    expect(brand).not.toBeNull();
    expect(brand?.textContent?.trim()).toBe("UnpackFund");
    expect(brand?.querySelector(".app-sidebar__brand-mark")).toBeNull();
    expect(container.textContent).not.toContain("UF");

    const rects = [...(brand?.querySelectorAll("svg rect") ?? [])];
    expect(rects).toHaveLength(3);
    expect(rects.map((rect) => rect.getAttribute("fill"))).toEqual([
      "#064E3B",
      "#10B981",
      "#FFFFFF",
    ]);
    expect(rects[2]?.getAttribute("stroke")).toBe("#064E3B");
    expect(rects[2]?.getAttribute("stroke-width")).toBe("2.5");
  });

  it("leaves zero old coral hex references in web source and DESIGN.md", () => {
    const staleHex = new RegExp(["f18b", "71"].join(""), "i");
    const files = [
      ...walkFiles(join(WEB_ROOT, "app")),
      ...walkFiles(join(WEB_ROOT, "components")),
      ...walkFiles(join(WEB_ROOT, "lib")),
      join(WEB_ROOT, "DESIGN.md"),
    ].filter((file) => !file.endsWith("brand.test.ts"));

    const hits = files.filter((file) => staleHex.test(readFileSync(file, "utf8")));
    expect(hits).toEqual([]);
  });
});
