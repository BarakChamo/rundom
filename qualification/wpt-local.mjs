// Runs selected Web Platform Tests on this machine with jsdom's own expectations, without mocha or /etc/hosts entries.
// usage: node qualification/wpt-local.mjs serve
//        node qualification/wpt-local.mjs run [--reference] [--jobs N] [--entry jsdom.cjs] [--out report.json] [--known] [--titles list.txt] [--quiet] [title substring...]
// WPT_CHECKOUT names a jsdom checkout whose test/web-platform-tests/tests holds the pinned archive that qualify.yml
// downloads (default .cache/jsdom-reference). `run` needs `serve` running; its report has the shape gate.py reads.
import { fork, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));
const checkout = resolve(process.env.WPT_CHECKOUT ?? join(root, ".cache/jsdom-reference"));
const suite = join(checkout, "test/web-platform-tests");
const self = fileURLToPath(import.meta.url);
const testTimeoutMs = 300_000;

await main();

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "serve") serve();
  else if (command === "run") await run(rest);
  else if (command === "worker") work();
  else throw new Error("Usage: node qualification/wpt-local.mjs <serve|run> [options]");
}

function serve() {
  const servers = ["wpt-config.json", "tuwpt-config.json"].map((name) => {
    const config = JSON.parse(readFileSync(join(suite, name), "utf8"));
    writeFileSync(
      join(suite, `local-${name}`),
      JSON.stringify({ ...config, server_host: "127.0.0.1", check_subdomains: false }),
    );
    return spawn(
      process.env.PYTHON ?? "python3",
      ["./wpt.py", "serve", "--config", `../local-${name}`],
      { cwd: join(suite, "tests"), stdio: "inherit" },
    );
  });
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => {
      for (const server of servers) server.kill("SIGINT");
    });
}

/** Collects every test jsdom would run, as [full title, start]. */
function collect() {
  const require = createRequire(join(suite, "run-wpts.js"));
  const tests = [];
  let group = "";
  const specify = ({ title, fn }) => tests.push([`${group} ${title}`, fn]);
  specify.skip = () => {};
  // The real module refuses to load outside mocha.
  const sugar = require.resolve("mocha-sugar-free");
  require.cache[sugar] = { id: sugar, filename: sugar, loaded: true, exports: { specify } };
  const { readManifest, getPossibleTestFilePaths } = require("./wpt-manifest-utils.js");
  const {
    checkToRunFile,
    checkToUpstreamExpectations,
    runTestWithExpectations,
  } = require("./expectations-utils.js");
  const runner = require("./run-single-wpt.js");
  const { getURLPrefix } = require("./utils.js");
  const prefix = (http, https) => {
    const urls = [`http://web-platform.test:${http}/`, `https://web-platform.test:${https}/`];
    return (path) => getURLPrefix(urls, path);
  };

  const upstream = getPossibleTestFilePaths(readManifest(join(suite, "wpt-manifest.json")));
  const runUpstream = runner(prefix(9000, 9443), "to-run.yaml");
  for (const { dir, expectationDataByTestFilePath, testFilePaths } of checkToRunFile(
    join(suite, "to-run.yaml"),
    upstream,
  )) {
    group = `web-platform-tests ${dir}`;
    for (const path of testFilePaths)
      if (!/tentative[./]/.test(path))
        runTestWithExpectations(path, expectationDataByTestFilePath, {
          runSingleWPT: runUpstream,
          prefix: `${dir}/`,
        });
  }

  const local = getPossibleTestFilePaths(readManifest(join(suite, "tuwpt-manifest.json")));
  const expectations = checkToUpstreamExpectations(
    join(suite, "to-upstream-expectations.yaml"),
    local,
  );
  const runLocal = runner(prefix(10_000, 10_443), "to-upstream-expectations.yaml");
  group = "Local tests in web-platform-test format (to-upstream)";
  for (const path of local) runTestWithExpectations(path, expectations, { runSingleWPT: runLocal });
  return tests;
}

function work() {
  const tests = new Map(collect());
  if (process.env.WPT_LOCAL_LIST === "1") {
    process.send({ titles: [...tests.keys()] }, () => process.exit(0));
    return;
  }
  // As in CI, an uncaught error fails the test that is running and an unhandled rejection does not.
  let uncaught;
  process.on("uncaughtException", (error, origin) => {
    if (origin === "uncaughtException") uncaught ??= String(error?.message ?? error);
  });
  process.on("message", async (title) => {
    const start = performance.now();
    let message;
    uncaught = undefined;
    try {
      await tests.get(title)();
    } catch (error) {
      message = String(error?.message ?? error);
    }
    message ??= uncaught;
    process.send({ title, duration: Math.round(performance.now() - start), message });
  });
  process.send({ ready: true });
}

async function waitForServers() {
  const deadline = Date.now() + 30_000;
  for (const port of [9000, 10_000]) {
    while (
      !(await fetch(`http://127.0.0.1:${port}/`).then(
        () => true,
        () => false,
      ))
    ) {
      if (Date.now() > deadline)
        throw new Error("No test server answers; start `node qualification/wpt-local.mjs serve`");
      await setTimeout(500);
    }
  }
}

async function run(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      reference: { type: "boolean" },
      known: { type: "boolean" },
      quiet: { type: "boolean" },
      jobs: { type: "string", default: "4" },
      out: { type: "string" },
      titles: { type: "string" },
      entry: { type: "string", default: join(root, "packages/jsdom/dist/jsdom.cjs") },
    },
  });
  const start = (list) =>
    fork(self, ["worker"], {
      stdio: ["ignore", "ignore", list ? "inherit" : "ignore", "ipc"],
      execArgv: [],
      env: {
        ...process.env,
        WPT_CHECKOUT: checkout,
        WPT_LOCAL_LIST: list ? "1" : "",
        NODE_OPTIONS: `--import=${pathToFileURL(join(root, "qualification/wpt-local-preload.mjs")).href}`,
        WPT_LOCAL_ENTRY: values.reference ? "" : resolve(values.entry),
      },
    });
  const { titles } = await new Promise((done, fail) => {
    const lister = start(true);
    lister.once("message", done);
    lister.once("exit", (code) =>
      fail(new Error(`Listing the tests failed with exit code ${code}`)),
    );
  });
  const recorded = () => JSON.parse(readFileSync(join(root, "qualification/wpt-known-gaps.json")));
  const only = values.titles
    ? new Set(readFileSync(values.titles, "utf8").split("\n"))
    : values.known && new Set(Object.keys(recorded()));
  const queue = titles.filter(
    (title) =>
      (!only || only.has(title)) &&
      (positionals.length === 0 || positionals.some((part) => title.includes(part))),
  );
  if (queue.length === 0) throw new Error("No test matches");

  await waitForServers();
  const report = { passes: [], failures: [] };
  const record = ({ title, duration, message }) => {
    const test = { fullTitle: title, duration, err: message === undefined ? {} : { message } };
    (message === undefined ? report.passes : report.failures).push(test);
    if (message !== undefined && !values.quiet)
      console.log(`\n## ${title} (${duration} ms)\n${message}`);
  };
  const lane = () =>
    new Promise((done) => {
      let current;
      let timer;
      const next = (worker) => {
        clearTimeout(timer);
        current = queue.shift();
        if (current === undefined) {
          worker.removeAllListeners("exit");
          worker.kill();
          done();
          return;
        }
        timer = globalThis.setTimeout(() => worker.kill("SIGKILL"), testTimeoutMs);
        worker.send(current);
      };
      const launch = () => {
        const worker = start(false);
        worker.on("message", (result) => {
          if (result.title !== undefined) record(result);
          next(worker);
        });
        worker.on("exit", (code, signal) => {
          if (current !== undefined)
            record({
              title: current,
              duration: 0,
              message: `The test process ended (${signal ?? code})`,
            });
          current = undefined;
          launch();
        });
      };
      launch();
    });
  await Promise.all(Array.from({ length: Math.min(Number(values.jobs), queue.length) }, lane));
  // Files that load hundreds of frames at once make the local server refuse connections, to their neighbours too.
  const starved = report.failures.filter(({ err }) =>
    /ECONNRE|EPIPE|harness should not timeout/.test(err.message),
  );
  if (starved.length > 0) {
    report.failures = report.failures.filter((test) => !starved.includes(test));
    queue.push(...starved.map(({ fullTitle }) => fullTitle));
    console.log(
      `\nRetrying ${starved.length} files the server or the clock interrupted, one at a time`,
    );
    await lane();
  }
  if (values.out) writeFileSync(values.out, JSON.stringify(report));
  console.log(`\n${report.passes.length} passed, ${report.failures.length} failed`);
}
