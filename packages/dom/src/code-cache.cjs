// Runs a code-cached CommonJS artifact. dist/<name>.cjs calls load() for <name>-implementation.cjs; V8
// compilation data comes from the shipped <name>.cache when this process's V8 version and flags accept it,
// otherwise from data an earlier process wrote after compiling the source itself.
const {
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} = require("node:fs");
const { isAscii } = require("node:buffer");
const Module = require("node:module");
const { basename, dirname, join, sep } = require("node:path");
const { Script } = require("node:vm");

// Every artifact starts with `/*rundom-build:<id>*/`, where the build sets <id> to 16 hex digits of the
// artifact's SHA-256 (taken with the id zeroed). Data is only ever used for the artifact with its id.
const ID_PREFIX = "/*rundom-build:";
const ID_LENGTH = 16;
// The shipped cache carries compilation data for this tiny source under the build's flags. V8 checks
// version and flag hash identically for every script, so the probe predicts whether it accepts the
// artifact data, at the cost of compiling one character instead of the multi-megabyte artifact.
const PROBE = "0";

// Cache layout: "<V8 version>\n<artifact id>\n<meta>\n" then data. In the shipped cache <meta> is
// "<probe length>:<CRC-32 of the artifact>", and the probe data precedes the artifact data; in a written
// cache it is the artifact's "<size>:<mtimeMs>", so an edit to the installed artifact also retires the
// data written for it.
function pack(id, meta, ...data) {
  return Buffer.concat([Buffer.from(`${process.versions.v8}\n${id}\n${meta}\n`), ...data]);
}

// The shipped cache for an artifact's bytes and the script compiled from them.
function packShipped(id, bytes, script) {
  const probe = new Script(PROBE).createCachedData();
  const meta = `${probe.length}:${require("node:zlib").crc32(bytes)}`;
  return pack(id, meta, probe, script.createCachedData());
}

function unpack(file, id) {
  let cache;
  try {
    cache = readFileSync(file);
  } catch {
    return undefined; // Absent or unreadable data only means compiling from source.
  }
  const [version, cachedId, meta] = cache.latin1Slice(0, Math.min(cache.length, 256)).split("\n");
  const start = `${version}\n${cachedId}\n${meta}\n`.length;
  // Data from another V8 version or for another artifact is never handed to V8.
  return version === process.versions.v8 && cachedId === id && meta !== undefined
    ? { meta, data: cache.subarray(start), mtimeMs: statSync(file).mtimeMs }
    : undefined;
}

// Written caches live under the nearest node_modules (anyone able to write there can already replace
// the artifact itself), else in a per-user temporary directory that must be private to this user.
function cacheDirectory(artifact) {
  const at = artifact.indexOf(`${sep}node_modules${sep}`);
  if (at >= 0) return { path: join(artifact.slice(0, at), "node_modules", ".cache", "run-dom") };
  const uid = process.getuid?.();
  return { path: join(require("node:os").tmpdir(), `run-dom-${uid ?? "user"}`), uid };
}

// A temporary directory is trusted only as a real directory owned by this user and closed to others,
// so another local user cannot plant compilation data. Windows temporary directories are per user.
function trusted(directory) {
  if (directory.uid === undefined) return true;
  const stats = lstatSync(directory.path, { throwIfNoEntry: false });
  return (
    stats === undefined ||
    (stats.isDirectory() && stats.uid === directory.uid && (stats.mode & 0o077) === 0)
  );
}

function run(script, module, filename) {
  Reflect.apply(script.runInThisContext(), module.exports, [
    module.exports,
    Module.createRequire(filename),
    module,
    filename,
    dirname(filename),
  ]);
}

// Code compiled on the warm paths is stored with the module's own top level. Each function runs on a
// throwaway instance from the same compiled script, so the caller's instance never sees warm-up state.
const warm = {
  window(implementation) {
    const { window } = implementation.createWindow("");
    window.close();
    // Also compile what a test file runs first: reading every global (as Vitest does), building and
    // querying a tree, events and innerHTML. Functions that ran are stored compiled, which cut whole
    // process instructions through a test-like workload by about 6% despite the larger cache.
    const primed = implementation.createWindow(
      '<!doctype html><main id="app"><ul class="list"></ul><form><input name="q"><button>Go</button></form></main>',
    ).window;
    for (const key of Object.getOwnPropertyNames(primed)) {
      try {
        Reflect.get(primed, key);
      } catch {
        // Opaque-origin storage getters throw; the compiled getter is what matters here.
      }
    }
    const document = primed.document;
    const list = document.querySelector(".list");
    for (let i = 0; i < 20; i++) {
      const item = document.createElement("li");
      item.className = "item i" + i;
      item.setAttribute("data-i", String(i));
      item.textContent = "row " + i;
      list.appendChild(item);
    }
    const button = document.querySelector("button");
    button.addEventListener("click", (event) => event.preventDefault());
    button.click();
    document.querySelector("input").value = "hello";
    document.querySelectorAll("li.item");
    list.innerHTML = '<li><a href="/x">x</a></li><li><span>y</span></li>';
    void document.body.textContent;
    primed.close();
  },
  // Compile initialization functions as well; the data holds code, never their mutable state.
  "css-runtime"(runtime) {
    for (const name of ["cssTree", "cssSelect", "cssColor", "cssValueParser", "cssStyle"])
      Reflect.get(runtime, name);
  },
  // Module initialization runs once per process, so its compiled factories are worth caching.
  "css-reference-interfaces": (table) => table.keys().forEach(table.load),
  "css-reference-properties": (table) => table.keys().forEach(table.load),
  "css-reference"(reference) {
    for (const path of [
      "lib/jsdom/living/css/CSSStyleDeclaration-impl.js",
      "lib/jsdom/living/css/parse/parser.js",
      "lib/jsdom/living/css/resolve.js",
    ])
      reference.load(path);
  },
};

// Compiles nothing: it warms a throwaway instance of the already compiled script and serializes it.
function compiledData(script, artifact, filename) {
  const name = basename(artifact);
  if (Object.hasOwn(warm, name)) {
    const instance = new Module(filename);
    run(script, instance, filename);
    warm[name](instance.exports);
  }
  return script.createCachedData();
}

/**
 * Evaluates `<artifact>-implementation.cjs` as `module`'s CommonJS body, compiling it at most once.
 *
 * Data written for later processes goes to `node_modules/.cache/run-dom` or a private temporary
 * directory; `RUN_DOM_CODE_CACHE=0` turns writing and reading it off. Writing is best effort: an
 * unwritable directory or a concurrent writer only means the next process compiles from source.
 *
 * @param artifact - Absolute artifact path without extension, such as `<dist>/window`.
 */
function load(module, artifact) {
  const filename = artifact + "-implementation.cjs";
  // Node source-map mode uses ordinary loading so stacks retain their original locations.
  if (Module.getSourceMapsSupport?.().enabled) {
    module.exports = require(filename);
    return;
  }
  const bytes = readFileSync(filename);
  // The build emits ASCII; latin1 decoding avoids re-encoding the multi-megabyte string.
  const source = isAscii(bytes) ? bytes.latin1Slice(0, bytes.length) : bytes.toString("utf8");
  const id =
    bytes.latin1Slice(0, ID_PREFIX.length) === ID_PREFIX
      ? bytes.latin1Slice(ID_PREFIX.length, ID_PREFIX.length + ID_LENGTH)
      : undefined;
  let cachedData;
  let written;
  let stamp;
  if (id !== undefined) {
    const artifactStats = statSync(filename);
    stamp = `${artifactStats.size}:${artifactStats.mtimeMs}`;
    const shipped = unpack(artifact + ".cache", id);
    const [probeLength, checksum] = (shipped?.meta ?? "").split(":").map(Number);
    // An artifact newer than its shipped cache was edited after the build or unpacked after the cache,
    // as npm does; its content tells which. Loading node:zlib (about 0.7 ms) is paid only then.
    if (
      shipped !== undefined &&
      (shipped.mtimeMs >= artifactStats.mtimeMs ||
        require("node:zlib").crc32(bytes) === checksum) &&
      new Script(PROBE, { cachedData: shipped.data.subarray(0, probeLength) })
        .cachedDataRejected === false
    )
      cachedData = shipped.data.subarray(probeLength);
    else if (process.env.RUN_DOM_CODE_CACHE !== "0") {
      const directory = cacheDirectory(artifact);
      if (trusted(directory)) {
        // The tag covers V8 version, flag hash and CPU features; requiring node:v8 costs about
        // 0.6 ms, paid only off the shipped path.
        const tag = require("node:v8").cachedDataVersionTag();
        written = {
          directory,
          file: join(directory.path, `${basename(artifact)}-${id}-${tag}.cache`),
        };
        const local = unpack(written.file, id);
        if (local?.meta === stamp) cachedData = local.data;
      }
    }
  }
  const script = new Script(Module.wrap(source), { filename, cachedData });
  run(script, module, filename);
  if (written !== undefined && (cachedData === undefined || script.cachedDataRejected === true))
    store(written, () => pack(id, stamp, compiledData(script, artifact, filename)));
}

// Writes atomically: concurrent workers each rename a complete file into place, and the last one wins.
function store({ directory, file }, contents) {
  const temporary = `${file}.${process.pid}-${Math.random().toString(36).slice(2)}.tmp`;
  try {
    const data = contents();
    mkdirSync(directory.path, { recursive: true, mode: 0o700 });
    if (!trusted(directory)) return;
    writeFileSync(temporary, data, { flag: "wx", mode: 0o600 });
    renameSync(temporary, file);
  } catch {
    // Best effort by contract: a read-only tree, a full disk or a failed warm-up leaves the source
    // compile as the only cost.
    try {
      unlinkSync(temporary);
    } catch {
      // Nothing was created.
    }
  }
}

module.exports = { load, packShipped, warm, ID_PREFIX, ID_LENGTH };
