// Checks that module-level fast-path memos in style views and selector matching do not keep a discarded Window alive.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";

const entry = fileURLToPath(new URL("../dist/jsdom.cjs", import.meta.url));

// Each touch runs the last DOM operation on the Window before it is dropped. The attribute
// selector is costly enough to go through the selector signature filter.
const touches = {
  "an inline style write": "el.style.color = 'red';",
  "an inline style method call": "el.style.getPropertyValue('color');",
  "a computed style read": "void window.getComputedStyle(el).display;",
  "an attribute selector match": "el.matches('[data-x]');",
};

function assertCollected(touch: string, close: boolean): void {
  execFileSync(
    process.execPath,
    [
      "--expose-gc",
      "-e",
      `
      const assert = require("node:assert/strict");
      const { setImmediate: turn } = require("node:timers/promises");
      const { JSDOM } = require(process.argv[1]);
      function discard() {
        const { window } = new JSDOM('<div class="a" data-x="1">x</div>');
        const el = window.document.querySelector("div");
        ${touch}
        const refs = { window: new WeakRef(window), document: new WeakRef(window.document) };
        ${close ? "window.close();" : ""}
        return refs;
      }
      (async () => {
        const refs = discard();
        let alive = Object.keys(refs);
        for (let i = 0; i < 10 && alive.length > 0; i++) {
          await turn();
          global.gc();
          alive = alive.filter((name) => refs[name].deref() !== undefined);
        }
        assert.deepEqual(alive, [], "still reachable after 10 collections: " + alive.join(", "));
      })().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
      });
      `,
      entry,
    ],
    { timeout: 30000, stdio: ["ignore", "ignore", "pipe"] },
  );
}

describe("Window lifetime after style and selector fast paths", () => {
  for (const [name, touch] of Object.entries(touches)) {
    it(`collects a closed Window whose last operation was ${name}`, () => {
      // Given: a Window whose last DOM operation went through a memoized fast path
      // When: the Window is closed and dropped, and no other Window is ever touched
      // Then: its Window and document are collected within a few turns
      assertCollected(touch, true);
    });

    it(`collects an unclosed, dropped Window whose last operation was ${name}`, () => {
      // Given: a Window whose last DOM operation went through a memoized fast path
      // When: the Window is dropped without close(), and no other Window is ever touched
      // Then: its Window and document are collected within a few turns
      assertCollected(touch, false);
    });
  }
});
