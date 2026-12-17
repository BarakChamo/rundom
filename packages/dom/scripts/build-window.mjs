// Bundles the Window for CommonJS, routing CSS reference requests into the shared code-cached reference artifact,
// and emits the ESM entry as a re-export of the CommonJS entry so import and require share one cached copy.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

// Bun rejects Node's compilation data; loading the CSS reference below must not write data for Bun.
process.env.RUN_DOM_CODE_CACHE = "0";

const sources = fileURLToPath(new URL("../src/", import.meta.url));
const shim = sources + "css-reference-require.ts";
const routeReference = {
  name: "css-reference-require",
  setup(build) {
    build.onResolve({ filter: /^node:module$/ }, ({ importer }) =>
      importer.startsWith(sources) &&
      importer !== shim &&
      readFileSync(importer, "utf8").includes('"rundom-css-reference/')
        ? { path: shim }
        : undefined,
    );
  },
};
const shared = {
  entrypoints: ["src/window.ts"],
  outdir: "dist",
  target: "node",
  plugins: [routeReference],
};
const result = await Bun.build({
  ...shared,
  format: "cjs",
  naming: "window-implementation.cjs",
  minify: { whitespace: true, syntax: true },
  sourcemap: "linked",
  define: { "import.meta.url": "RUN_DOM_MODULE_URL" },
  banner: 'const RUN_DOM_MODULE_URL = require("node:url").pathToFileURL(__filename).href;',
});
if (!result.success) throw new AggregateError(result.logs, "Window build failed");

// Every statically named reference request must be bundled; a raw fallback would split the module graph.
const reference = createRequire(import.meta.url)("../dist/css-reference.cjs");
const source = readFileSync("dist/window-implementation.cjs", "utf8");
for (const [, path] of source.matchAll(/"rundom-css-reference\/([^"]+\.js)"/g))
  reference.load(path);
if (source.includes('"rundom-css-reference/') && !source.includes("./css-reference.cjs"))
  throw new Error("Window bundle requests the CSS reference without the routing require");

// The loader assigns exports at run time, which cjs-module-lexer cannot see, so the names come from the real exports.
// require() rather than import: Node's ESM translator would lex the loader and then the whole implementation.
const names = Object.keys(createRequire(import.meta.url)("../dist/window-implementation.cjs"));
writeFileSync(
  "dist/window.js",
  `// Re-exports the code-cached CommonJS entry so import and require share one implementation.
import { createRequire } from "node:module";

const api = createRequire(import.meta.url)("./window.cjs");

export const { ${names.join(", ")} } = api;
`,
);
