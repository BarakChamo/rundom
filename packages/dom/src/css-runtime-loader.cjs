// Loads optional build-host compilation data; V8 rejects caches built under other flags and compiles
// the original source once, which this loader always runs.
const { readFileSync, existsSync } = require("node:fs");
const { isAscii } = require("node:buffer");
const { hash } = require("node:crypto");
const { createRequire, wrap } = require("node:module");
const { Script } = require("node:vm");
// Serves every code-cached CSS artifact: <name>.cjs loads <name>-implementation.cjs with <name>.cache.
const artifact = __filename.slice(0, -".cjs".length);
const filename = artifact + "-implementation.cjs";
// Hash the file bytes (the UTF-8 the digest was built from) and decode ASCII builds as latin1;
// both avoid re-encoding a multi-megabyte string on every process start.
const bytes = readFileSync(filename);
const source = isAscii(bytes) ? bytes.latin1Slice(0, bytes.length) : bytes.toString("utf8");
const cachefile = artifact + ".cache";
const cache = existsSync(cachefile) ? readFileSync(cachefile) : undefined;
// Cache layout: "<build V8 version>\n", the SHA-256 of the implementation bytes, then V8 data.
// Data from another V8 version is never handed to V8; the digest binds it to current source.
const header = process.versions.v8 + "\n";
const cachedData =
  cache?.toString("latin1", 0, header.length) === header &&
  cache.subarray(header.length, header.length + 32).equals(hash("sha256", bytes, "buffer"))
    ? cache.subarray(header.length + 32)
    : undefined;
const script = new Script(wrap(source), { filename, cachedData });
Reflect.apply(script.runInThisContext(), module.exports, [
  module.exports,
  createRequire(filename),
  module,
  filename,
  __dirname,
]);
