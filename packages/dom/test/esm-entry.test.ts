// Checks that the package's import and require conditions share one code-cached implementation.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
// Records every file Node loads, through either import or require.
const recordLoads = `data:text/javascript,${encodeURIComponent(
  'import { registerHooks } from "node:module"; globalThis.loaded = new Set(); registerHooks({ load(url, context, next) { if (url.startsWith("file:")) globalThis.loaded.add(url); return next(url, context); } });',
)}`;
const probe = `
import { createRequire } from "node:module";
const esm = await import("@run-dom/dom");
const cjs = createRequire(process.cwd() + "/package.json")("@run-dom/dom");
esm.createWindow("<p>shared</p>").window.close();
console.log(JSON.stringify({
  esmNames: Object.keys(esm).sort(),
  cjsNames: Object.keys(cjs).sort(),
  identical: Object.keys(cjs).filter((name) => esm[name] === cjs[name]).sort(),
  loaded: [...globalThis.loaded].map((url) => url.replace(${JSON.stringify(
    new URL("..", import.meta.url).href,
  )}, "")),
}));`;

describe("@run-dom/dom entry conditions", () => {
  it("should give import and require the same exports from one code-cached implementation", () => {
    // Given: a fresh Node process resolving the package by name from its own root.
    // When: it imports and requires the package, then creates a Window.
    const result: unknown = JSON.parse(
      execFileSync(
        process.execPath,
        ["--import", recordLoads, "--input-type=module", "-e", probe],
        { cwd: packageRoot, encoding: "utf8" },
      ),
    );

    // Then: every CommonJS export is the identical object through import, and the only files
    // loaded are the ESM shim, the code-cached CommonJS entry and its shared loader, with no
    // bundled second copy.
    expect(result).toMatchObject({
      esmNames: ["createDocumentFragment", "createWindow"],
      cjsNames: ["createDocumentFragment", "createWindow"],
      identical: ["createDocumentFragment", "createWindow"],
    });
    expect(result).toHaveProperty("loaded", [
      "dist/window.js",
      "dist/window.cjs",
      "dist/code-cache.cjs",
    ]);
  });
});
