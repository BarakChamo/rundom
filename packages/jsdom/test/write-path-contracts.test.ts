// Runs the same attribute, text and tree writes on RunDOM and the installed jsdom while observers, XPath
// results, custom elements and style sheets come and go, so a write-path shortcut never hides an effect.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const reference: { JSDOM: typeof JSDOM } = createRequire(import.meta.url)("jsdom");

type Window = JSDOM["window"];
type Element = InstanceType<Window["Element"]>;
type Node = InstanceType<Window["Node"]>;
type Records = ReturnType<InstanceType<Window["MutationObserver"]>["takeRecords"]>;

const XHTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";

/** Runs `script` on both implementations and expects equal logs. */
function expectSameAsJsdom(script: (Constructor: typeof JSDOM) => unknown[]): void {
  expect(script(JSDOM)).toEqual(script(reference.JSDOM));
}

/** Runs `script` and returns the error name it throws, or its result. */
function attempt(script: () => unknown): unknown {
  try {
    return script();
  } catch (cause) {
    return cause instanceof Error ? `throws ${cause.name}` : String(cause);
  }
}

/** Summarises records as plain values so both implementations compare by content. */
function summary(records: Records): string[] {
  const name = (node: { nodeName: string; textContent: string | null } | null) =>
    node ? `${node.nodeName}:${node.textContent ?? ""}` : "-";
  return records.map((record) =>
    [
      record.type,
      name(record.target),
      record.attributeName ?? "-",
      record.attributeNamespace ?? "-",
      record.oldValue ?? "-",
      `+${Array.from(record.addedNodes, name).join(",")}`,
      `-${Array.from(record.removedNodes, name).join(",")}`,
      name(record.previousSibling),
      name(record.nextSibling),
    ].join(" "),
  );
}

/** A seeded generator, so both implementations take the same random path. */
function random(seed: number): (limit: number) => number {
  // mulberry32: unlike a plain LCG, its low bits do not cycle with a short period.
  let state = seed >>> 0;
  return (limit) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
  };
}

describe("Element.setAttribute name handling", () => {
  it("should validate, fold and find names as jsdom does whichever name was written last", () => {
    // Given: an HTML element, an SVG element and an element of an XML document
    // When: valid, invalid, empty and mixed-case names are written and read in turn on each
    // Then: every result, thrown error and stored name equals jsdom's
    expectSameAsJsdom((Constructor) => {
      const { window } = new Constructor("<div id=h></div><svg id=s></svg>");
      const { document } = window;
      const xml = new window.DOMParser().parseFromString("<r/>", "application/xml");
      const targets = [
        document.getElementById("h"),
        document.getElementById("s"),
        xml.documentElement,
        document.createElementNS(XHTML, "p"),
        document.createElementNS(SVG, "g"),
      ].filter((node): node is Element => node !== null);
      const names = ["", "data-x", "", "DATA-X", "data-x", "a b", "data-x", "x=", "Data-Y"];
      const log: unknown[] = [];
      for (const target of targets) {
        for (const [index, name] of [...names, ...names.toReversed()].entries()) {
          log.push(attempt(() => target.setAttribute(name, String(index))));
          for (const read of [name, name.toLowerCase(), name.toUpperCase(), "data-x"])
            log.push(attempt(() => [target.getAttribute(read), target.hasAttribute(read)]));
          log.push(target.getAttributeNames());
        }
        log.push(attempt(() => target.toggleAttribute("")));
        log.push(
          attempt(() => target.removeAttribute("DATA-X")),
          target.getAttributeNames(),
        );
      }
      // Interleaved, so a name kept as written on one element is next folded on another.
      for (const name of names)
        for (const target of targets) {
          log.push(attempt(() => [target.getAttribute(name), target.hasAttribute(name)]));
          log.push(
            attempt(() => target.setAttribute(name, "i")),
            target.getAttributeNames(),
          );
        }
      return log;
    });
  });
});

describe("attribute writes and computed style", () => {
  it("should restyle exactly when a selector-only attribute value changes or goes", () => {
    // Given: author rules on data-*, aria-*, role and class, read before every write
    // When: values are rewritten unchanged, changed, removed, re-added and written with a namespace
    // Then: every computed colour equals jsdom's
    expectSameAsJsdom((Constructor) => {
      const { window } = new Constructor(
        `<style>[data-x="1"]{color:red}[data-x]{background-color:blue}[aria-busy=true]{color:green}
        [role=tab]{color:purple}.on{color:orange}</style><p id=p>t</p>`,
      );
      const p = window.document.getElementById("p");
      if (!p) throw new Error("Expected the fixture");
      const log: unknown[] = [];
      const read = () => {
        const style = window.getComputedStyle(p);
        log.push([style.color, style.getPropertyValue("background-color")]);
      };
      const writes: (() => void)[] = [
        () => p.setAttribute("data-x", "1"),
        () => p.setAttribute("data-x", "1"),
        () => p.setAttribute("data-x", "2"),
        () => p.setAttribute("data-x", "1"),
        () => p.removeAttribute("data-x"),
        () => p.setAttributeNS("urn:x", "q:data-x", "1"),
        () => p.setAttribute("DATA-X", "1"),
        () => p.removeAttributeNS("urn:x", "data-x"),
        () => p.setAttribute("aria-busy", "true"),
        () => p.setAttribute("aria-busy", "false"),
        () => p.removeAttribute("data-x"),
        () => p.setAttribute("role", "tab"),
        () => p.toggleAttribute("role"),
        () => (p.className = "on"),
        () => (p.className = "on"),
        () => p.classList.remove("on"),
      ];
      for (const write of writes) {
        read();
        write();
        read();
      }
      return log;
    });
  });
});

describe("attribute writes with and without observers of any kind", () => {
  it("should report records, iterator invalidation and callbacks only while something observes", () => {
    // Given: a document with no observer, XPath result or custom element definition
    // When: an observer, an XPath iterator and a defined custom element each appear, then go
    // Then: records, iterator errors and attributeChangedCallback calls equal jsdom's at every step
    expectSameAsJsdom((Constructor) => {
      const { window } = new Constructor("<main id=m><x-a id=a></x-a><p id=p></p></main>");
      const { document } = window;
      const a = document.getElementById("a");
      const p = document.getElementById("p");
      const main = document.getElementById("m");
      if (!a || !p || !main) throw new Error("Expected the fixture");
      const log: unknown[] = [];
      const writeAll = (round: number) => {
        for (const target of [a, p, main]) {
          target.setAttribute("data-v", String(round));
          target.setAttribute("title", String(round));
          target.removeAttribute("hidden");
          target.setAttributeNS("urn:x", "q:data-v", String(round));
        }
      };
      writeAll(0);
      const observer = new window.MutationObserver(() => {});
      observer.observe(p, { attributes: true, attributeOldValue: true });
      writeAll(1);
      log.push(summary(observer.takeRecords()));
      observer.disconnect();
      writeAll(2);
      log.push(summary(observer.takeRecords()));
      // jsdom invalidates an iterator result on any mutation of its document.
      const result = document.evaluate("//p", document, null, 5, null);
      writeAll(3);
      log.push(attempt(() => result.iterateNext()?.nodeName));
      const fresh = document.evaluate("//p", document, null, 5, null);
      log.push(attempt(() => fresh.iterateNext()?.nodeName));
      window.customElements.define(
        "x-a",
        class extends window.HTMLElement {
          static observedAttributes = ["data-v", "title"];
          attributeChangedCallback(name: string, old: string | null, value: string | null) {
            log.push(["callback", name, old, value]);
          }
        },
      );
      writeAll(4);
      log.push(a.getAttributeNames(), p.getAttributeNames());
      return log;
    });
  });
});

describe("MutationObserver delivery under random writes", () => {
  it("should deliver the same records as jsdom after every one of 600 random steps", async () => {
    // Given: a tree where observers with and without subtree, filters and old values are
    // registered, re-registered and disconnected at random
    // When: random attribute, text, character data and tree writes run, with delivery after each
    // Then: every delivered record list equals jsdom's, step by step
    const run = async (Constructor: typeof JSDOM): Promise<unknown[]> => {
      const { window } = new Constructor(
        "<main id=m><section id=s><p id=p class=a>one</p><p id=q>two</p></section><ul id=u><li>x</li></ul></main>",
      );
      const { document } = window;
      const next = random(0x5ee);
      const pick = <T>(items: readonly T[]): T => {
        const item = items[next(items.length)];
        if (item === undefined) throw new Error("Expected a non-empty choice");
        return item;
      };
      const log: unknown[] = [];
      const observers = Array.from({ length: 4 }, (_, index) => {
        const observer = new window.MutationObserver((records) => {
          log.push([index, summary(records)]);
        });
        return observer;
      });
      const options = [
        { attributes: true },
        { attributes: true, subtree: true },
        { attributes: true, attributeFilter: ["data-x", "class"], attributeOldValue: true },
        { characterData: true, subtree: true, characterDataOldValue: true },
        { childList: true },
        { childList: true, subtree: true, attributes: true, attributeOldValue: true },
        { attributes: true, characterData: true, childList: true },
      ];
      const names = ["data-x", "DATA-X", "class", "id", "title", "data-y"];
      for (let step = 0; step < 600; step++) {
        const connected = Array.from(document.querySelectorAll("main, main *")).filter(
          (node): node is Element => node !== undefined,
        );
        const target = pick(connected);
        let error = "";
        try {
          switch (next(12)) {
            case 0:
              pick(observers).observe(target, pick(options));
              break;
            case 1:
              pick(observers).disconnect();
              break;
            case 2:
              log.push(["taken", summary(pick(observers).takeRecords())]);
              break;
            case 3:
            case 4:
              target.setAttribute(pick(names), String(step % 3));
              break;
            case 5:
              target.removeAttribute(pick(names));
              break;
            case 6:
              target.textContent = pick(["", "t", String(step)]);
              break;
            case 7: {
              const text = target.firstChild;
              if (text && "data" in text) text.data = String(step);
              else target.append(String(step));
              break;
            }
            case 8:
              target.append(document.createElement(pick(["b", "i"])));
              break;
            case 9:
              if (target.localName !== "main") target.remove();
              break;
            case 10: {
              const parent = pick(connected);
              if (!target.contains(parent) && target.localName !== "main") parent.prepend(target);
              break;
            }
            default:
              if (target.localName !== "main") target.innerHTML = pick(["<b>x</b>", "y", ""]);
          }
        } catch (cause) {
          error = cause instanceof Error ? cause.name : String(cause);
        }
        // Delivery runs in a microtask queued during the step.
        await Promise.resolve();
        log.push([step, error]);
        // Keeps the observed tree populated after random removals.
        if (document.querySelectorAll("main *").length < 4)
          document.querySelector("main")?.insertAdjacentHTML("beforeend", "<p class=a>r</p>");
      }
      for (const observer of observers) observer.disconnect();
      return log;
    };
    expect(await run(JSDOM)).toEqual(await run(reference.JSDOM));
  }, 60_000);
});

describe("MutationObserver records for a move within one parent", () => {
  it.each([
    ["prepended again", (parent: Element, child: Node) => parent.prepend(child)],
    ["appended again", (parent: Element, child: Node) => parent.append(child)],
    ["inserted before itself", (parent: Element, child: Node) => parent.insertBefore(child, child)],
    [
      "inserted before its next sibling",
      (parent: Element, child: Node) => parent.insertBefore(child, child.nextSibling),
    ],
    [
      "moved to the front",
      (parent: Element, child: Node) => parent.prepend(parent.lastChild ?? child),
    ],
    [
      "replacing its next sibling",
      (parent: Element, child: Node) => {
        const next = child.nextSibling;
        if (next) parent.replaceChild(child, next);
      },
    ],
    ["replacing itself", (parent: Element, child: Node) => parent.replaceChild(child, child)],
  ])("should report the siblings jsdom reports when a child is %s", (_, move) => {
    // Given: an observed parent with three children
    // When: one child moves within that parent
    // Then: every record names the siblings jsdom names, which jsdom reads before the child
    // leaves, as the DOM standard's insert and replace steps do
    const recordsOf = (Constructor: typeof JSDOM): unknown => {
      const { window } = new Constructor("<p><b>x</b><i>y</i><u>z</u></p>");
      try {
        const parent = window.document.querySelector("p");
        const child = parent?.firstChild;
        if (!parent || !child) throw new Error("Expected the fixture");
        const observer = new window.MutationObserver(() => {});
        observer.observe(parent, { childList: true });
        move(parent, child);
        return observer
          .takeRecords()
          .map((record) => [
            Array.from(record.addedNodes, (node) => node?.nodeName),
            Array.from(record.removedNodes, (node) => node?.nodeName),
            record.previousSibling?.nodeName ?? null,
            record.nextSibling?.nodeName ?? null,
          ]);
      } finally {
        window.close();
      }
    };
    expect(recordsOf(JSDOM)).toEqual(recordsOf(reference.JSDOM));
  });
});
