// The generated walkthrough is a single offline HTML file. Never bundle server modules.
import { build } from "esbuild";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const base = dirname(fileURLToPath(import.meta.url));
const root = resolve(base, "../..");
const destination = resolve(process.argv[2] || resolve(root, ".artifacts/Try-Corgtex.html"));
const bundle = await build({
  entryPoints: [resolve(base, "walkthrough.tsx")],
  nodePaths: [resolve(root, "apps/web/node_modules")],
  jsx: "automatic",
  bundle: true, minify: true, legalComments: "inline", write: false,
  platform: "browser", target: "es2022", format: "iife",
  define: { "process.env.NODE_ENV": '"production"' },
});
const script = bundle.outputFiles[0].text;
// The same Latin faces as the marketing site, embedded for offline use.
const fonts = await Promise.all([
  ["Inter", "100 900", "inter-latin.woff2"],
  ["Playfair Display", "400 900", "playfair-display-latin.woff2"],
  ["Montserrat", "900", "montserrat-latin-900.woff2"],
].map(async ([family, weight, file]) => {
  const data = await readFile(resolve(base, "fonts", file), "base64");
  return `@font-face {
  font-family: "${family}";
  font-weight: ${weight};
  font-style: normal;
  font-display: swap;
  src: url("data:font/woff2;base64,${data}") format("woff2");
}`;
}));
const css = await readFile(resolve(base, "walkthrough.css"), "utf8");
const replyStyles = await readFile(resolve(root, "apps/web/app/styles/replies.css"), "utf8");
const queueStyles = await readFile(resolve(root, "apps/web/app/styles/queue-actions.css"), "utf8");
const style = [...fonts, css, replyStyles, queueStyles].join("\n").replaceAll("\r\n", "\n");
const hash = content => "'sha256-" + createHash("sha256").update(content).digest("base64") + "'";
const notices = await Promise.all([
  "LICENSE", "node_modules/react/LICENSE", "node_modules/react-dom/LICENSE",
  "node_modules/scheduler/LICENSE", "apps/web/node_modules/lucide-react/LICENSE",
  "scripts/try-corgtex/fonts/OFL.txt",
].map(async name => name + "\n" + await readFile(resolve(root, name), "utf8")));
if (/<\/script/i.test(script) || /<\/style/i.test(style)) throw Error("Unsafe inline content");
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${hash(script)}; style-src ${hash(style)}; font-src data:; base-uri 'none'; form-action 'none'">
<title>Try Corgtex · Fieldnote Studio</title>
<style>${style}</style>
</head>
<body>
<div id="root"><p>Open this offline walkthrough in a browser with JavaScript enabled.</p></div>
<script>${script}</script>
<!-- License notices for Corgtex, React, React DOM, Scheduler, Lucide and fonts
${notices.join("\n\n").replaceAll("-->", "-- >")} -->
</body></html>`;
await mkdir(dirname(destination), { recursive: true });
await writeFile(destination, html);
console.log("Wrote", destination, Buffer.byteLength(html), "bytes");
