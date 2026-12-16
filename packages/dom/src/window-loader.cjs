// Loads optional build-host V8 compilation data for the CommonJS Window implementation.
const { existsSync, readFileSync } = require("node:fs");
const { isAscii } = require("node:buffer");
const { hash } = require("node:crypto");
const { createRequire, getSourceMapsSupport, wrap } = require("node:module");
const { Script } = require("node:vm");

const filename = __dirname + "/window-implementation.cjs";
const cachefile = __dirname + "/window.cache";
// Cache layout: "<build V8 version>\n", the SHA-256 of the implementation bytes, then V8 data.
const header = process.versions.v8 + "\n";
const cache =
  getSourceMapsSupport?.().enabled || !existsSync(cachefile) ? undefined : readFileSync(cachefile);
// Data from another V8 version is never handed to V8; the digest binds it to current source.
const bytes = cache?.toString("latin1", 0, header.length) === header && readFileSync(filename);
const cachedData =
  bytes && cache.subarray(header.length, header.length + 32).equals(hash("sha256", bytes, "buffer"))
    ? cache.subarray(header.length + 32)
    : undefined;
if (!bytes || !cachedData) {
  module.exports = require("./window-implementation.cjs");
} else {
  // The build emits ASCII; latin1 decoding avoids re-encoding the multi-megabyte string.
  const source = isAscii(bytes) ? bytes.latin1Slice(0, bytes.length) : bytes.toString("utf8");
  // V8 compiles the source itself when it rejects the data (other flags), so the script always
  // runs here: falling back to require() would compile the implementation a second time.
  Reflect.apply(
    new Script(wrap(source), { filename, cachedData }).runInThisContext(),
    module.exports,
    [module.exports, createRequire(filename), module, filename, __dirname],
  );
}
