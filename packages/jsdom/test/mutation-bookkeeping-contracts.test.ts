// Pins MutationObserver registration, transient, old-value and record-identity behaviour against jsdom 31.3.0.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { JSDOM } from "@run-dom/jsdom";
import { describe, expect, it } from "vitest";

const { JSDOM: Reference }: { JSDOM: typeof JSDOM } = createRequire(import.meta.url)("jsdom");

type Win = JSDOM["window"];
type Records = ReturnType<InstanceType<Win["MutationObserver"]>["takeRecords"]>;

/** Summarises records as plain values so both implementations compare by content. */
function summary(records: Records): string[] {
  return records.map((record) => {
    const nodes = (list: Records[number]["addedNodes"]) =>
      Array.from(list, (node) => node?.nodeName).join(",");
    return [
      record.type,
      record.target.nodeName,
      record.attributeName ?? "-",
      record.oldValue ?? "-",
      `+${nodes(record.addedNodes) || "-"}`,
      `-${nodes(record.removedNodes) || "-"}`,
      record.previousSibling?.nodeName ?? "-",
      record.nextSibling?.nodeName ?? "-",
    ].join(" ");
  });
}

describe.each([
  { name: "RunDOM", Constructor: JSDOM },
  { name: "jsdom", Constructor: Reference },
])("$name MutationObserver bookkeeping", ({ name, Constructor }) => {
  // Where jsdom 31.3.0 departs from the DOM standard, each side pins its own result.
  const runDom = name === "RunDOM";
  /** Builds a Window from markup and returns it with an element lookup that throws when absent. */
  function fixture(markup: string) {
    const { window } = new Constructor(markup);
    const find = (selector: string) => {
      const node = window.document.querySelector(selector);
      if (!node) throw new Error(`Expected ${selector}`);
      return node;
    };
    return { window, document: window.document, find };
  }

  it("returns the same record members on every read, with NodeList-shaped node lists", () => {
    // Given: an observer on a parent whose middle child is replaced
    const { window, document, find } = fixture("<div><i></i><b></b><u></u></div>");
    try {
      const parent = find("div");
      const observer = new window.MutationObserver(() => {});
      observer.observe(parent, { childList: true });
      const added = document.createElement("s");

      // When: the middle child is replaced and the record is taken
      parent.replaceChild(added, find("b"));
      const [record] = observer.takeRecords();
      if (!record) throw new Error("Expected a record");

      // Then: every node member is stable and the lists look like jsdom's
      expect(record.target).toBe(record.target);
      expect(record.target).toBe(parent);
      expect(record.previousSibling).toBe(record.previousSibling);
      expect(record.previousSibling).toBe(find("i"));
      expect(record.nextSibling).toBe(record.nextSibling);
      expect(record.nextSibling).toBe(find("u"));
      expect(record.addedNodes).toBe(record.addedNodes);
      expect(record.removedNodes).toBe(record.removedNodes);
      expect(record.addedNodes[0]).toBe(added);
      for (const list of [record.addedNodes, record.removedNodes]) {
        expect(Object.getPrototypeOf(list)).toBe(window.NodeList.prototype);
        expect(list.length).toBe(1);
        expect(Reflect.ownKeys(list)).toEqual(["0"]);
        expect(Object.isFrozen(list)).toBe(false);
        expect(Object.prototype.toString.call(list)).toBe("[object NodeList]");
      }
      // jsdom keeps its [SameObject] caches under an own symbol.
      expect(Reflect.ownKeys(record).filter((key) => typeof key === "string")).toEqual([]);
      expect(Reflect.ownKeys(window.MutationRecord.prototype)).toEqual([
        "constructor",
        "type",
        "target",
        "addedNodes",
        "removedNodes",
        "previousSibling",
        "nextSibling",
        "attributeName",
        "attributeNamespace",
        "oldValue",
        Symbol.toStringTag,
      ]);
      observer.disconnect();
    } finally {
      window.close();
    }
  });

  it("empties the queue on takeRecords so the callback does not run", async () => {
    // Given: an observer with one queued record
    const { window, find } = fixture("<div></div>");
    try {
      const calls: number[] = [];
      const observer = new window.MutationObserver((records) => calls.push(records.length));
      observer.observe(find("div"), { attributes: true });
      find("div").setAttribute("a", "1");

      // When: the records are taken before delivery
      const taken = summary(observer.takeRecords());
      await Promise.resolve();

      // Then: the record came back once and the callback never ran
      expect(taken).toEqual(["attributes DIV a - +- -- - -"]);
      expect(observer.takeRecords()).toEqual([]);
      expect(calls).toEqual([]);
      observer.disconnect();
    } finally {
      window.close();
    }
  });

  it("skips a later observer that an earlier callback disconnects during delivery", async () => {
    // Given: two observers with records, the first disconnecting the second
    const { window, find } = fixture("<div></div>");
    try {
      const log: string[] = [];
      let second: InstanceType<Win["MutationObserver"]> | undefined;
      const first = new window.MutationObserver(() => {
        log.push("first");
        second?.disconnect();
      });
      second = new window.MutationObserver(() => log.push("second"));
      first.observe(find("div"), { attributes: true });
      second.observe(find("div"), { attributes: true });

      // When: one attribute changes
      find("div").setAttribute("a", "1");
      await Promise.resolve();
      find("div").setAttribute("a", "2");
      await Promise.resolve();

      // Then: only the first runs, both times
      expect(log).toEqual(["first", "first"]);
      first.disconnect();
    } finally {
      window.close();
    }
  });

  it("replaces options when one observer observes the same node again", () => {
    // Given: an attributes observer that re-observes the node for character data only
    const { window, find } = fixture("<div>t</div>");
    try {
      const observer = new window.MutationObserver(() => {});
      const div = find("div");
      observer.observe(div, { attributes: true, attributeOldValue: true });
      observer.observe(div, { characterData: true, subtree: true });

      // When: an attribute and the text change
      div.setAttribute("a", "1");
      const text = div.firstChild;
      if (!text) throw new Error("Expected text");
      text.nodeValue = "u";

      // Then: only the character data change is recorded, without an old value
      expect(summary(observer.takeRecords())).toEqual(["characterData #text - - +- -- - -"]);
      observer.disconnect();
    } finally {
      window.close();
    }
  });

  it("records once with the old value when any of one observer's registrations asks for it", () => {
    // Given: one observer on a parent (with old values) and its child (without)
    const { window, find } = fixture('<main><div a="0"></div></main>');
    try {
      const observer = new window.MutationObserver(() => {});
      observer.observe(find("main"), { attributes: true, attributeOldValue: true, subtree: true });
      observer.observe(find("div"), { attributes: true });

      // When: the child's attribute changes
      find("div").setAttribute("a", "1");

      // Then: one record carries the old value
      expect(summary(observer.takeRecords())).toEqual(["attributes DIV a 0 +- -- - -"]);
      observer.disconnect();
    } finally {
      window.close();
    }
  });

  it("gives each observer its own old-value choice, in creation order", () => {
    // Given: two observers on one node, only the second asking for old values
    const { window, find } = fixture('<div a="0">x</div>');
    try {
      const div = find("div");
      const text = div.firstChild;
      if (!text) throw new Error("Expected text");
      const plain = new window.MutationObserver(() => {});
      const old = new window.MutationObserver(() => {});
      plain.observe(div, { attributes: true, characterData: true, subtree: true });
      old.observe(div, {
        attributeOldValue: true,
        characterDataOldValue: true,
        subtree: true,
      });

      // When: the attribute and the text change
      div.setAttribute("a", "1");
      text.nodeValue = "y";

      // Then: only the second sees old values
      expect(summary(plain.takeRecords())).toEqual([
        "attributes DIV a - +- -- - -",
        "characterData #text - - +- -- - -",
      ]);
      expect(summary(old.takeRecords())).toEqual([
        "attributes DIV a 0 +- -- - -",
        "characterData #text - x +- -- - -",
      ]);
      plain.disconnect();
      old.disconnect();
    } finally {
      window.close();
    }
  });

  it("filters attributes by local name and skips namespaced attributes", () => {
    // Given: an observer filtering on "keep"
    const { window, find } = fixture("<div></div>");
    try {
      const observer = new window.MutationObserver(() => {});
      const div = find("div");
      observer.observe(div, { attributeFilter: ["keep"], attributeOldValue: true });

      // When: a filtered, an unfiltered and a namespaced attribute change
      div.setAttribute("keep", "1");
      div.setAttribute("drop", "1");
      div.setAttributeNS("urn:x", "keep", "1");
      div.setAttribute("keep", "2");

      // Then: only the plain "keep" changes are recorded; jsdom also records the namespaced one
      expect(summary(observer.takeRecords())).toEqual([
        "attributes DIV keep - +- -- - -",
        ...(runDom ? [] : ["attributes DIV keep - +- -- - -"]),
        "attributes DIV keep 1 +- -- - -",
      ]);
      observer.disconnect();
    } finally {
      window.close();
    }
  });

  it("follows a removed subtree until delivery, through nested removals", async () => {
    // Given: a subtree observer on main
    const { window, document, find } = fixture("<main><section><p><b>t</b></p></section></main>");
    try {
      const delivered: string[][] = [];
      const observer = new window.MutationObserver((records) => delivered.push(summary(records)));
      observer.observe(find("main"), {
        childList: true,
        attributes: true,
        characterData: true,
        subtree: true,
      });
      const section = find("section");
      const p = find("p");
      const b = find("b");
      const text = b.firstChild;
      if (!text) throw new Error("Expected text");

      // When: the section leaves, then its descendants change and leave in the same turn
      section.remove();
      p.setAttribute("x", "1");
      b.remove();
      text.nodeValue = "u";
      b.append(document.createElement("i"));
      await Promise.resolve();
      p.setAttribute("x", "2");
      b.setAttribute("y", "1");
      await Promise.resolve();

      // Then: all same-turn changes are recorded and later ones are not; jsdom records none
      expect(delivered).toEqual([
        [
          "childList MAIN - - +- -SECTION - -",
          ...(runDom
            ? [
                "attributes P x - +- -- - -",
                "childList P - - +- -B - -",
                "characterData #text - - +- -- - -",
                "childList B - - +I -- #text -",
              ]
            : []),
        ],
      ]);
      observer.disconnect();
    } finally {
      window.close();
    }
  });

  it("does not follow a removed subtree without the subtree option", () => {
    // Given: a childList-only observer on main
    const { window, find } = fixture("<main><section></section></main>");
    try {
      const observer = new window.MutationObserver(() => {});
      observer.observe(find("main"), { childList: true, attributes: true });
      const section = find("section");

      // When: the section leaves and then changes
      section.remove();
      section.setAttribute("x", "1");

      // Then: only the removal is recorded
      expect(summary(observer.takeRecords())).toEqual(["childList MAIN - - +- -SECTION - -"]);
      observer.disconnect();
    } finally {
      window.close();
    }
  });

  it("drops transient registrations when the source registration is observed again", () => {
    // Given: a subtree observer whose section was removed this turn
    const { window, find } = fixture("<main><section></section></main>");
    try {
      const observer = new window.MutationObserver(() => {});
      const options = { attributes: true, childList: true, subtree: true };
      observer.observe(find("main"), options);
      const section = find("section");
      section.remove();

      // When: main is observed again and the removed section changes
      observer.observe(find("main"), options);
      section.setAttribute("x", "1");

      // Then: the change inside the removed section is not recorded
      expect(summary(observer.takeRecords())).toEqual(["childList MAIN - - +- -SECTION - -"]);
      observer.disconnect();
    } finally {
      window.close();
    }
  });

  it("keeps a removed subtree followed by several observers and ancestors", async () => {
    // Given: two observers on nested ancestors, both with subtree
    const { window, find } = fixture("<main><div><section><p></p></section></div></main>");
    try {
      const log: string[] = [];
      const outer = new window.MutationObserver((records) =>
        log.push(...summary(records).map((line) => `outer ${line}`)),
      );
      const inner = new window.MutationObserver((records) =>
        log.push(...summary(records).map((line) => `inner ${line}`)),
      );
      outer.observe(find("main"), { attributes: true, subtree: true });
      inner.observe(find("div"), { attributes: true, childList: true, subtree: true });
      outer.observe(find("div"), { attributes: true, attributeOldValue: true, subtree: true });
      const p = find("p");
      p.setAttribute("x", "0");

      // When: the section leaves and its paragraph changes before delivery
      find("section").remove();
      p.setAttribute("x", "1");
      await Promise.resolve();

      // Then: each observer records once per change, outer with old values, in creation order;
      //   jsdom drops the changes inside the removed section
      expect(log).toEqual([
        "outer attributes P x - +- -- - -",
        ...(runDom ? ["outer attributes P x 0 +- -- - -"] : []),
        "inner attributes P x - +- -- - -",
        "inner childList DIV - - +- -SECTION - -",
        ...(runDom ? ["inner attributes P x - +- -- - -"] : []),
      ]);
      outer.disconnect();
      inner.disconnect();
    } finally {
      window.close();
    }
  });
});

describe("MutationObserver lifetime", () => {
  const entry = fileURLToPath(new URL("../dist/jsdom.cjs", import.meta.url));

  it("does not keep an observed, removed and dropped element alive", () => {
    // Given: a live observer watching an element and its subtree
    // When: the element is removed, delivered, and dropped while the observer stays referenced
    // Then: the element is collected
    execFileSync(
      process.execPath,
      [
        "--expose-gc",
        "-e",
        `
        const assert = require("node:assert/strict");
        const { setImmediate: turn } = require("node:timers/promises");
        const { JSDOM } = require(process.argv[1]);
        const { window } = new JSDOM("<main></main>");
        const observer = new window.MutationObserver(() => {});
        globalThis.keep = observer;
        function discard() {
          const element = window.document.createElement("section");
          window.document.querySelector("main").append(element);
          observer.observe(element, { attributes: true, subtree: true });
          observer.observe(window.document, { childList: true, subtree: true });
          element.setAttribute("x", "1");
          element.remove();
          return new WeakRef(element);
        }
        (async () => {
          const ref = discard();
          let alive = true;
          for (let i = 0; i < 10 && alive; i++) {
            await turn();
            global.gc();
            alive = ref.deref() !== undefined;
          }
          assert.equal(alive, false, "removed observed element still reachable");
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
