// Captures compilation only: runtime state is always reconstructed from the complete CSS implementation.
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";

import { cacheArtifact } from "./encode-cached-bundle.mjs";

// Table artifacts come before the reference, so the engine's requests into them resolve to these
// registered instances. Each artifact's warm-up lives with the loader in src/code-cache.cjs.
for (const name of [
  "css-runtime",
  "css-reference-interfaces",
  "css-reference-properties",
  "css-reference",
])
  cacheArtifact(name);
// Reflection needs the ordered accessor names without evaluating the CSS engine in each worker.
const basePrototype = createRequire(import.meta.url)("cssstyle").CSSStyleDeclaration.prototype;
const properties = Object.entries(Object.getOwnPropertyDescriptors(basePrototype))
  .filter(
    ([name, descriptor]) =>
      name !== "cssText" && !name.startsWith("_") && descriptor.get && descriptor.set,
  )
  .map(([name]) => name);
// New CSSOM IDL attributes can precede support in the cssstyle parser.
const { JSDOM } = createRequire(import.meta.url)("rundom-css-reference");
const { window } = new JSDOM();
for (const [name, descriptor] of Object.entries(
  Object.getOwnPropertyDescriptors(window.CSSStyleProperties.prototype),
)) {
  if (descriptor.get && descriptor.set && !properties.includes(name)) properties.push(name);
}
const positionDescriptors = Object.keys(window.CSSPositionTryDescriptors.prototype);
writeFileSync(
  "dist/css-position-descriptor-names.cjs",
  `module.exports = ${JSON.stringify(positionDescriptors)};\n`,
);
window.close();
writeFileSync("dist/css-property-names.cjs", `module.exports = ${JSON.stringify(properties)};\n`);
