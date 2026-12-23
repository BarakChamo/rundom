// Prepares a code-cached CommonJS artifact: an ASCII bundle stamped with its build id, its shipped V8
// compilation data (with the flag probe) and its dist/<name>.cjs loader.
import { createHash } from "node:crypto";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { basename, dirname, resolve } from "node:path";
import { Script } from "node:vm";

import { buildSync } from "esbuild";

const { packShipped, warm, ID_PREFIX, ID_LENGTH } = createRequire(import.meta.url)(
  "../src/code-cache.cjs",
);

// V8 retains the complete source of a cached CommonJS module. Keep it one-byte representable and
// carry the input source map through the syntax-aware rewrite. The id placeholder is replaced in place
// with the same number of characters, so the source map stays exact.
function encodeCachedBundle(filename) {
  const placeholder = "0".repeat(ID_LENGTH);
  buildSync({
    entryPoints: [filename],
    outfile: filename,
    allowOverwrite: true,
    target: "esnext",
    platform: "node",
    charset: "ascii",
    // The package ships its TypeScript sources next to dist, so maps need no copy of them. Only the
    // Window's map is published (package.json "files"); the others stay for local profiling.
    sourcemap: basename(filename).startsWith("window-") ? "linked" : "external",
    sourcesContent: false,
    minifyWhitespace: true,
    legalComments: "inline",
    banner: { js: `${ID_PREFIX}${placeholder}*/` },
  });
  const source = readFileSync(filename, "latin1");
  if (!source.startsWith(`${ID_PREFIX}${placeholder}*/`))
    throw new Error(`${filename} does not start with its build id placeholder`);
  const id = createHash("sha256").update(source).digest("hex").slice(0, ID_LENGTH);
  const stamped = ID_PREFIX + id + source.slice(ID_PREFIX.length + ID_LENGTH);
  writeFileSync(filename, stamped, "latin1");
  return { id, source: stamped };
}

/**
 * Builds dist/<name>.cache for dist/<name>-implementation.cjs and installs its loader. The module is
 * registered as dist/<name>.cjs, so artifacts cached later in the same process share this instance.
 */
export function cacheArtifact(name) {
  const filename = resolve(`dist/${name}-implementation.cjs`);
  const loader = resolve(`dist/${name}.cjs`);
  copyFileSync("src/code-cache.cjs", "dist/code-cache.cjs");
  copyFileSync("src/code-cached-loader.cjs", loader);
  const { id, source } = encodeCachedBundle(filename);
  const script = new Script(Module.wrap(source), { filename });
  const module = new Module(loader);
  module.filename = loader;
  module.loaded = true;
  Module._cache[loader] = module;
  Reflect.apply(script.runInThisContext(), module.exports, [
    module.exports,
    createRequire(filename),
    module,
    filename,
    dirname(filename),
  ]);
  warm[name](module.exports);
  writeFileSync(`dist/${name}.cache`, packShipped(id, readFileSync(filename), script));
}
