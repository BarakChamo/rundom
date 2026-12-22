// Checks that code-cached artifacts always run their current source, accept shipped or written V8 data
// only for the exact artifact and flags, and fill a cache for later processes without ever failing.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const sources = new URL("../src/", import.meta.url);
const ID = "0123456789abcdef";
// Both bodies have the same length, so V8's own source-length check cannot tell their data apart:
// only the loader's checks keep data compiled from one away from the other.
const ORIGINAL = `/*rundom-build:${ID}*/module.exports = [require("./sibling.cjs"), "original", this === exports, __filename];`;
const CHANGED = ORIGINAL.replace('"original"', '"changed!"');

// Reports each implementation compile as none (no data given), accepted or rejected.
const RUN = `
const vm = require("node:vm");
const data = [];
vm.Script = class extends vm.Script {
  constructor(source, options) {
    super(source, options);
    if (options?.filename?.endsWith("-implementation.cjs"))
      data.push(options.cachedData === undefined ? "none" : this.cachedDataRejected ? "rejected" : "accepted");
  }
};
const first = require(process.argv[1]);
const cached = Object.keys(require.cache).some((path) => path.endsWith("-implementation.cjs"));
console.log(JSON.stringify({ value: first[1], receiver: first[2], filename: first[3], same: first === require(process.argv[1]), data, cached }));
`;
// Writes compilation data for argv[2] the way the build does, under this child's default flags.
const SHIP = `
const { packShipped } = require(process.argv[1]);
const { Script } = require("node:vm");
const { wrap } = require("node:module");
const [, , file, source, id, filename] = process.argv;
require("node:fs").writeFileSync(file, packShipped(id, Buffer.from(source), new Script(wrap(source), { filename })));
`;

let root: string;
afterEach(() => rmSync(root, { recursive: true, force: true }));

// Lays out an installed artifact: <root>/<dist>/fixture.cjs loads fixture-implementation.cjs.
function install(source: string, dist = join("node_modules", "@run-dom", "dom", "dist")) {
  root = realpathSync(mkdtempSync(join(tmpdir(), "run-dom-code-cache-")));
  const directory = join(root, dist);
  mkdirSync(directory, { recursive: true });
  copyFileSync(new URL("code-cache.cjs", sources), join(directory, "code-cache.cjs"));
  copyFileSync(new URL("code-cached-loader.cjs", sources), join(directory, "fixture.cjs"));
  writeFileSync(join(directory, "sibling.cjs"), 'module.exports = "loaded";');
  const implementation = join(directory, "fixture-implementation.cjs");
  writeFileSync(implementation, source);
  return { directory, implementation, entry: join(directory, "fixture.cjs") };
}

function ship(directory: string, source: string, id = ID) {
  execFileSync(process.execPath, [
    "-e",
    SHIP,
    join(directory, "code-cache.cjs"),
    join(directory, "fixture.cache"),
    source,
    id,
    join(directory, "fixture-implementation.cjs"),
  ]);
}

function load(entry: string, flags: string[] = [], env: Record<string, string> = {}) {
  return JSON.parse(
    execFileSync(process.execPath, [...flags, "-e", RUN, entry], {
      encoding: "utf8",
      env: { ...process.env, RUN_DOM_CODE_CACHE: "", ...env },
    }),
  ) as {
    value: string;
    receiver: boolean;
    filename: string;
    same: boolean;
    data: string[];
    cached: boolean;
  };
}

const written = () => join(root, "node_modules", ".cache", "run-dom");

describe("code-cache load", () => {
  it("should run the current source from accepted shipped data with CommonJS semantics", () => {
    // Given: an artifact with shipped data built from the same source under default flags
    const { directory, implementation, entry } = install(ORIGINAL);
    ship(directory, ORIGINAL);
    // When: a process loads the entry twice
    const result = load(entry);
    // Then: V8 accepts the data; receiver, filename, sibling resolution and identity hold; nothing is written
    expect(result).toEqual({
      value: "original",
      receiver: true,
      filename: implementation,
      same: true,
      data: ["accepted"],
      cached: false,
    });
    expect(existsSync(written())).toBe(false);
  });

  it("should compile once and write data the next process accepts when flags differ from the build", () => {
    // Given: shipped data built under default flags
    const { directory, entry } = install(ORIGINAL);
    ship(directory, ORIGINAL);
    // When: processes run under a flag that changes V8's flag hash, then under default flags
    const first = load(entry, ["--stack-trace-limit=50"]);
    const second = load(entry, ["--stack-trace-limit=50"]);
    const plain = load(entry);
    // Then: the probe keeps the shipped data away, one compile fills the cache, and both caches serve
    expect([first.data, second.data, plain.data]).toEqual([["none"], ["accepted"], ["accepted"]]);
    expect(second.value).toBe("original");
    expect(readdirSync(written())).toHaveLength(1);
  });

  it("should fill the cache when no shipped data exists", () => {
    // Given: an artifact without shipped data
    const { entry } = install(ORIGINAL);
    // When: two processes load it
    const results = [load(entry), load(entry)];
    // Then: the first compiles from source and the second accepts the data the first wrote
    expect(results.map(({ data, value }) => [data, value])).toEqual([
      [["none"], "original"],
      [["accepted"], "original"],
    ]);
  });

  it("should never hand data from another V8 version to V8", () => {
    // Given: shipped data whose header names another V8 version
    const { directory, entry } = install(ORIGINAL);
    ship(directory, ORIGINAL);
    const file = join(directory, "fixture.cache");
    const cache = readFileSync(file);
    writeFileSync(file, Buffer.concat([Buffer.from("0.0.0"), cache.subarray(cache.indexOf(10))]));
    // When: a process loads the artifact
    // Then: it compiles from source
    expect(load(entry).data).toEqual(["none"]);
  });

  it("should not apply shipped data built for another artifact", () => {
    // Given: shipped data for a different build of a same-length source
    const { directory, entry } = install(CHANGED.replace(ID, "fedcba9876543210"));
    ship(directory, ORIGINAL);
    // When: a process loads the artifact
    const result = load(entry);
    // Then: the current source runs
    expect([result.value, result.data]).toEqual(["changed!", ["none"]]);
  });

  it("should not apply shipped data when the artifact was edited after the build", () => {
    // Given: a same-length in-place edit that keeps the build id, made after the shipped data
    const { directory, implementation, entry } = install(ORIGINAL);
    ship(directory, ORIGINAL);
    writeFileSync(implementation, CHANGED);
    const later = statSync(join(directory, "fixture.cache")).mtime.getTime() / 1000 + 10;
    utimesSync(implementation, later, later);
    // When: a process loads the artifact
    const result = load(entry);
    // Then: the edited source runs
    expect([result.value, result.data]).toEqual(["changed!", ["none"]]);
  });

  it("should accept shipped data when the unchanged artifact was unpacked after it", () => {
    // Given: an install that wrote the cache first, so the artifact carries the later time
    const { directory, implementation, entry } = install(ORIGINAL);
    ship(directory, ORIGINAL);
    const later = statSync(join(directory, "fixture.cache")).mtime.getTime() / 1000 + 10;
    utimesSync(implementation, later, later);
    // When: a process loads the artifact
    const result = load(entry);
    // Then: V8 accepts the shipped data and nothing is written
    expect([result.value, result.data]).toEqual(["original", ["accepted"]]);
    expect(existsSync(written())).toBe(false);
  });

  it("should not apply written data recorded for an earlier state of the artifact", () => {
    // Given: data written for the original source, then a same-length edit that keeps the build id
    const { implementation, entry } = install(ORIGINAL);
    load(entry);
    writeFileSync(implementation, CHANGED);
    const later = Date.now() / 1000 + 10;
    utimesSync(implementation, later, later);
    // When: processes load the edited artifact
    const results = [load(entry), load(entry)];
    // Then: the edit runs, and fresh data replaces the stale entry
    expect(results.map(({ data, value }) => [data, value])).toEqual([
      [["none"], "changed!"],
      [["accepted"], "changed!"],
    ]);
  });

  it("should load normally when the cache directory cannot be created", () => {
    // Given: node_modules/.cache is a regular file
    const { entry } = install(ORIGINAL);
    writeFileSync(join(root, "node_modules", ".cache"), "");
    // When: two processes load the artifact
    const results = [load(entry), load(entry)];
    // Then: both compile from source without failing
    expect(results.map(({ data, value }) => [data, value])).toEqual([
      [["none"], "original"],
      [["none"], "original"],
    ]);
  });

  it("should write a private per-user directory outside node_modules", () => {
    // Given: an artifact outside node_modules and an empty temporary directory
    const { entry } = install(ORIGINAL, "dist");
    const temporary = join(root, "tmp");
    mkdirSync(temporary);
    // When: two processes load it
    const results = [
      load(entry, [], { TMPDIR: temporary }),
      load(entry, [], { TMPDIR: temporary }),
    ];
    // Then: data goes to a directory only this user can enter, and the second process accepts it
    expect(results.map(({ data }) => data)).toEqual([["none"], ["accepted"]]);
    const directory = join(temporary, `run-dom-${process.getuid?.()}`);
    expect(statSync(directory).mode & 0o777).toBe(0o700);
  });

  it("should neither read nor write a temporary directory other users can write", () => {
    // Given: a world-writable run-dom directory holding valid data compiled from another source
    const { implementation, entry } = install(ORIGINAL, "dist");
    const temporary = join(root, "tmp");
    mkdirSync(temporary);
    load(entry, [], { TMPDIR: temporary });
    const directory = join(temporary, `run-dom-${process.getuid?.()}`);
    writeFileSync(implementation, CHANGED);
    utimesSync(implementation, Date.now() / 1000 + 10, Date.now() / 1000 + 10);
    const name = readdirSync(directory)[0] ?? "";
    const planted = readFileSync(join(directory, name));
    const { size, mtimeMs } = statSync(implementation);
    const header = planted.subarray(0, planted.indexOf(10, planted.indexOf(10) + 1) + 1);
    writeFileSync(
      join(directory, name),
      Buffer.concat([
        header,
        Buffer.from(`${size}:${mtimeMs}\n`),
        planted.subarray(planted.indexOf(10, header.length) + 1),
      ]),
    );
    chmodSync(directory, 0o777);
    // When: a process loads the edited artifact
    const result = load(entry, [], { TMPDIR: temporary });
    // Then: the planted data is ignored and nothing new is written there
    expect([result.value, result.data]).toEqual(["changed!", ["none"]]);
    expect(readdirSync(directory)).toEqual([name]);
  });

  it("should neither read nor write data when RUN_DOM_CODE_CACHE is 0", () => {
    // Given: an artifact without shipped data and the opt-out set
    const { entry } = install(ORIGINAL);
    // When: two processes load it
    const results = [0, 1].map(() => load(entry, [], { RUN_DOM_CODE_CACHE: "0" }));
    // Then: both compile from source and no cache directory appears
    expect(results.map(({ data }) => data)).toEqual([["none"], ["none"]]);
    expect(existsSync(written())).toBe(false);
  });

  it("should use ordinary loading in source-map mode", () => {
    // Given: shipped data for the artifact
    const { directory, entry } = install(ORIGINAL);
    ship(directory, ORIGINAL);
    // When: a process loads it with source maps enabled
    const result = load(entry, ["--enable-source-maps"]);
    // Then: require() evaluates the implementation, with the same exports identity
    expect([result.value, result.data, result.cached, result.same]).toEqual([
      "original",
      [],
      true,
      true,
    ]);
  });

  it("should decode a non-ASCII artifact as UTF-8", () => {
    // Given: an artifact with non-ASCII text and matching shipped data
    const source = ORIGINAL.replace('"original"', '"originál \u{1F600}"');
    const { directory, entry } = install(source);
    ship(directory, source);
    // When: a process loads it
    // Then: the text survives
    expect(load(entry).value).toBe("originál \u{1F600}");
  });
});
