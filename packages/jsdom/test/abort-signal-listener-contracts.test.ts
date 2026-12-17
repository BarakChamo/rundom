// Runs the same signal-bound listener sequences on RunDOM and the installed jsdom, so per-signal abort steps remove listeners in the same order and at the same moment, and release removed listeners.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");
const entry = fileURLToPath(new URL("../dist/jsdom.cjs", import.meta.url));

type Window = JSDOM["window"];

/** A target and a log; `listen` adds a listener that logs its name for event type `x`. */
function scene(window: Window) {
  const target = window.document.createElement("div");
  const log: string[] = [];
  const fire = (label: string) => {
    log.push(`fire ${label}`);
    target.dispatchEvent(new window.Event("x"));
  };
  const listener = (name: string, body: () => void = () => {}) => {
    const named = () => {
      log.push(name);
      body();
    };
    return named;
  };
  return { target, log, fire, listener };
}

/** Each sequence returns the log it produced; both implementations must produce the same one. */
const sequences: Record<string, (window: Window) => string[]> = {
  "listeners bound to one signal are gone before its abort listeners run": (window) => {
    const { target, log, fire, listener } = scene(window);
    const controller = new window.AbortController();
    controller.signal.addEventListener("abort", () => fire("in abort listener"));
    target.addEventListener("x", listener("a"), { signal: controller.signal });
    target.addEventListener("x", listener("b"));
    target.addEventListener("x", listener("c"), { signal: controller.signal, capture: true });
    controller.signal.addEventListener("abort", () => fire("in later abort listener"));
    fire("before abort");
    controller.abort();
    fire("after abort");
    return log;
  },
  "an abort during dispatch skips later listeners bound to the signal": (window) => {
    const { target, log, fire, listener } = scene(window);
    const controller = new window.AbortController();
    target.addEventListener(
      "x",
      listener("a", () => controller.abort()),
      {
        signal: controller.signal,
      },
    );
    target.addEventListener("x", listener("b"), { signal: controller.signal });
    target.addEventListener("x", listener("c"));
    fire("first");
    fire("second");
    return log;
  },
  "a removed and re-added listener no longer follows the old signal": (window) => {
    const { target, log, fire, listener } = scene(window);
    const first = new window.AbortController();
    const second = new window.AbortController();
    const a = listener("a");
    target.addEventListener("x", a, { signal: first.signal });
    target.removeEventListener("x", a);
    target.addEventListener("x", a, { signal: second.signal });
    const b = listener("b");
    target.addEventListener("x", b, { signal: first.signal });
    target.removeEventListener("x", b);
    target.addEventListener("x", b);
    first.abort();
    fire("after first abort");
    second.abort();
    fire("after second abort");
    target.addEventListener("x", a, { signal: second.signal });
    target.addEventListener("x", a);
    fire("after adding with an aborted signal");
    return log;
  },
  "one signal shared by several targets and types removes all of them": (window) => {
    const { target, log, fire, listener } = scene(window);
    const other = window.document.createElement("span");
    const controller = new window.AbortController();
    target.addEventListener("x", listener("a"), { signal: controller.signal });
    target.addEventListener("y", listener("y"), { signal: controller.signal });
    other.addEventListener("x", listener("other"), { signal: controller.signal });
    target.addEventListener("x", listener("once"), { signal: controller.signal, once: true });
    fire("before abort");
    controller.abort();
    fire("after abort");
    target.dispatchEvent(new window.Event("y"));
    other.dispatchEvent(new window.Event("x"));
    return log;
  },
  "a dependent signal from AbortSignal.any removes its listeners": (window) => {
    const { target, log, fire, listener } = scene(window);
    const source = new window.AbortController();
    const dependent = window.AbortSignal.any([source.signal]);
    target.addEventListener("x", listener("a"), { signal: dependent });
    target.addEventListener("x", listener("b"), { signal: source.signal });
    dependent.addEventListener("abort", () => fire("in dependent abort listener"));
    source.abort();
    fire("after abort");
    return log;
  },
};

describe("EventTarget.addEventListener signal", () => {
  for (const [name, sequence] of Object.entries(sequences)) {
    it(`should match jsdom: ${name}`, () => {
      // Given / When: the same listeners, signals and aborts on both implementations
      const run = (Implementation: typeof JSDOM) => {
        const { window } = new Implementation("<!doctype html>");
        try {
          return sequence(window);
        } finally {
          window.close();
        }
      };
      // Then: the same listeners run at the same moments
      expect(run(JSDOM)).toEqual(run(reference.JSDOM));
    });
  }

  it("should still remove a listener bound to a signal from Node's own AbortController", () => {
    // Given: a listener bound to a signal no Window created
    const { window } = new JSDOM("<!doctype html>");
    const { target, log, fire, listener } = scene(window);
    const controller = new AbortController();
    // Node's signal type is not the Window's, so the call goes through Reflect.
    Reflect.apply(target.addEventListener, target, [
      "x",
      listener("a"),
      { signal: controller.signal },
    ]);
    // When: that signal aborts
    fire("before abort");
    controller.abort();
    fire("after abort");
    // Then: the listener ran only before the abort
    expect(log).toEqual(["fire before abort", "a", "fire after abort"]);
    window.close();
  });

  it("should release listeners removed from a live signal or by an abort", () => {
    // Given: a listener removed from a long-lived signal, and one whose own signal aborted
    // When: both listeners are dropped and garbage collected
    // Then: neither the signal nor the live target keeps them reachable
    execFileSync(
      process.execPath,
      [
        "--expose-gc",
        "-e",
        `
        const assert = require("node:assert/strict");
        const { setImmediate: turn } = require("node:timers/promises");
        const { JSDOM } = require(process.argv[1]);
        const { window } = new JSDOM("<!doctype html>");
        const controller = new window.AbortController();
        const target = window.document.createElement("div");
        function bind() {
          const listener = () => {};
          target.addEventListener("x", listener, { signal: controller.signal });
          target.addEventListener("x", () => {}, { signal: controller.signal });
          target.removeEventListener("x", listener);
          const aborted = new window.AbortController();
          const abortedListener = () => {};
          target.addEventListener("x", abortedListener, { signal: aborted.signal });
          aborted.abort();
          return [new WeakRef(listener), new WeakRef(abortedListener)];
        }
        (async () => {
          const refs = bind();
          for (let i = 0; i < 10 && refs.some((ref) => ref.deref()); i++) {
            await turn();
            global.gc();
          }
          assert.deepEqual(refs.map((ref) => ref.deref() === undefined), [true, true]);
          globalThis.keep = [controller, target];
        })().catch((error) => {
          console.error(error.message);
          process.exitCode = 1;
        });
        `,
        entry,
      ],
      { timeout: 30000, stdio: ["ignore", "ignore", "pipe"] },
    );
  });
});
