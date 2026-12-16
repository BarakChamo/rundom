// Checks that a dropped Window's memoized getElementsBy* collections stop costing later Windows an ancestor walk per mutation.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const entry = fileURLToPath(new URL("../dist/jsdom.cjs", import.meta.url));

/**
 * Runs a fresh process that optionally memoizes a collection in a Window and drops it, then
 * counts WeakMap lookups during one setAttribute at depth 4 and at depth 256 in a new Window.
 * The ancestor walk does one memo lookup per ancestor, so a walk shows as about 252 extra lookups.
 */
function lookups(
  poison: boolean,
  close: boolean,
): { collected: boolean; shallow: number; deep: number } {
  const output = execFileSync(
    process.execPath,
    [
      "--expose-gc",
      "-e",
      `
      const { setImmediate: turn } = require("node:timers/promises");
      const { JSDOM } = require(process.argv[1]);
      function discard() {
        const { window } = new JSDOM("<div><p><b>x</b></p></div>");
        window.document.querySelector("b").getElementsByTagName("i");
        window.document.getElementsByClassName("a");
        const ref = new WeakRef(window.document);
        ${close ? "window.close();" : ""}
        return ref;
      }
      function chain(document, depth) {
        let node = document.body;
        for (let i = 0; i < depth; i++) node = node.appendChild(document.createElement("div"));
        return node;
      }
      function count(node, value) {
        const get = WeakMap.prototype.get;
        let calls = 0;
        WeakMap.prototype.get = function (key) {
          calls++;
          return get.call(this, key);
        };
        try {
          node.setAttribute("data-x", value);
        } finally {
          WeakMap.prototype.get = get;
        }
        return calls;
      }
      (async () => {
        let collected = true;
        if (${poison}) {
          const ref = discard();
          for (let i = 0; i < 10 && ref.deref() !== undefined; i++) {
            await turn();
            global.gc();
          }
          collected = ref.deref() === undefined;
          // Finalization callbacks run in a task after the collection that cleared the target.
          for (let i = 0; i < 3; i++) await turn();
        }
        const { window } = new JSDOM("");
        const shallow = chain(window.document, 4), deep = chain(window.document, 256);
        count(shallow, "warm");
        count(deep, "warm");
        process.stdout.write(JSON.stringify({ collected, shallow: count(shallow, "x"), deep: count(deep, "x") }));
      })().catch((error) => {
        console.error(error);
        process.exitCode = 1;
      });
      `,
      entry,
    ],
    { timeout: 30000, encoding: "utf8" },
  );
  return JSON.parse(output);
}

describe("getElementsBy* memo invalidation cost", () => {
  it("does not walk ancestors on mutation in a process that never memoized a collection", () => {
    // Given: a process with no memoized collection
    // When: an attribute changes at depth 4 and at depth 256
    const result = lookups(false, false);
    // Then: both writes do the same lookups, independent of depth
    expect(result.deep - result.shallow).toBeLessThan(16);
  });

  for (const close of [false, true]) {
    it(`stops walking ancestors after a memoizing Window is ${close ? "closed and " : ""}dropped`, () => {
      // Given: a Window memoized getElementsByTagName and getElementsByClassName, then was dropped and collected
      const result = lookups(true, close);
      expect(result.collected).toBe(true);
      // When: an attribute changes at depth 4 and at depth 256 in a new Window
      // Then: neither write walks its ancestors
      expect(result.deep - result.shallow).toBeLessThan(16);
    });
  }
});
