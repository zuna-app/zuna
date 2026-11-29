// Builds zuna.chat: the browser's bundle, then each page prerendered into its own HTML file.

import { readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";
import { CONTENT_SECURITY_POLICY } from "./policy.mjs";

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, "dist");
const ssr = join(dist, ".ssr");

await build({ root, logLevel: "warn" });
await build({ root, logLevel: "warn", build: { ssr: "src/render.tsx", outDir: ssr, emptyOutDir: true } });

const { PAGES, SITE, render, head } = await import(pathToFileURL(join(ssr, "render.js")).href);
const template = await readFile(join(dist, "index.html"), "utf8");
// Each page's policy and content go where these markers are, and a page without them would
// go out with neither, which nothing else would notice.
for (const marker of ["<!--csp-->", '<div id="root"><!--app--></div>']) {
  if (!template.includes(marker)) throw new Error(`index.html has lost its ${marker} marker`);
}
for (const page of PAGES) {
  const html = template
    .replace("<!--csp-->", `<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}" />`)
    .replace(/<title>.*?<\/title>/, head(page))
    .replace('<div id="root"><!--app--></div>', `<div id="root" data-page="${page.id}">${await render(page)}</div>`);
  const file = join(dist, page.file);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, html);
}
await rm(ssr, { recursive: true, force: true });

const listed = PAGES.filter((page) => page.id !== "missing");
await writeFile(
  join(dist, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${listed
    .map((page) => `  <url><loc>${SITE}${page.path}</loc></url>`)
    .join("\n")}\n</urlset>\n`,
);
await writeFile(join(dist, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);

console.log(`Built ${PAGES.length} pages into ${dist}`);
