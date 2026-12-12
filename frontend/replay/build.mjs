import { buildSync } from "esbuild";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const samples = JSON.parse(readFileSync(resolve(root, "measured.json"), "utf-8"));
const out = resolve(root, "dist");
const bundle = buildSync({
  entryPoints: [resolve(root, "main.tsx")], outfile: "app.js", bundle: true,
  minify: true, write: false, jsx: "automatic", target: "es2022",
  define: { __SAMPLES__: JSON.stringify(samples), "process.env.NODE_ENV": '"production"' },
});
const code = ext => bundle.outputFiles.find(file => file.path.endsWith(ext)).text;
const html = [
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  "<title>SkillGo · 智能体回放</title><style>", code(".css"),
  '</style></head><body><div id="root"></div><script>',
  code(".js").replace(/<\/script/gi, "<\\/script"),
  "</script></body></html>",
].join("");
mkdirSync(out, { recursive: true });
writeFileSync(resolve(out, "index.html"), html);
console.log(resolve(out, "index.html"));
