/**
 * Emit `web/out/_headers` with exact SHA-256 hashes of every Next.js inline bootstrap/RSC script.
 *
 * Why at build time rather than static `'unsafe-inline'`: Next.js `output: "export"` emits
 * inline `<script>` tags for Turbopack runtime, `__next_f` bootstrap, and per-route RSC payloads.
 * Hashing them after `next build` keeps `script-src` strictly pinned (no `'unsafe-inline'`) while
 * guaranteeing Next.js hydration never breaks across future builds. Static fund pages under `/f/*`
 * carry zero JavaScript and receive `script-src 'none'`.
 */

import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

const CLOUDFLARE_MAX_HEADER_LINE = 2000;
const webRoot = resolve(import.meta.dirname, "..");
const outDir = resolve(webRoot, "out");

async function* htmlFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      // Static fund pages are generated after `next build` and have zero scripts.
      if (relative(outDir, full).split("/")[0] === "f") continue;
      yield* htmlFiles(full);
    } else if (entry.isFile() && entry.name.endsWith(".html")) {
      yield full;
    }
  }
}

const hashes = new Set();
const inlineScriptRe = /<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;

for await (const file of htmlFiles(outDir)) {
  const html = await readFile(file, "utf8");
  for (const match of html.matchAll(inlineScriptRe)) {
    const body = match[1] ?? "";
    if (!body) continue;
    const digest = createHash("sha256").update(body, "utf8").digest("base64");
    hashes.add(`'sha256-${digest}'`);
  }
}

const scriptHashes = [...hashes].sort().join(" ");
const appScriptSrc = scriptHashes ? `'self' ${scriptHashes}` : "'self'";
const appCsp = [
  "default-src 'self'",
  `script-src ${appScriptSrc}`,
  "style-src 'self' 'unsafe-inline'",
  "connect-src 'self' https://data.unpackfund.com",
  "img-src 'self' data:",
  "font-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const appHeaderLine = `  Content-Security-Policy: ${appCsp}`;
if (appHeaderLine.length >= CLOUDFLARE_MAX_HEADER_LINE) {
  throw new Error(
    `_headers CSP line is ${appHeaderLine.length} chars (Cloudflare static assets cap is ${CLOUDFLARE_MAX_HEADER_LINE})`,
  );
}

const contents = `/*
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
${appHeaderLine}

/f/*
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Content-Security-Policy: default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
`;

await writeFile(resolve(outDir, "_headers"), contents, "utf8");
process.stdout.write(
  `headers: out/_headers written (${hashes.size} inline script hash(es), ${appHeaderLine.length} chars)\n`,
);
