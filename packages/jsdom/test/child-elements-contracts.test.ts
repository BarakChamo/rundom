// Runs the same mutation scripts on RunDOM and the installed jsdom, so a held `children` collection never serves a stale list.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Element = InstanceType<Window["Element"]>;
type HTMLElement = InstanceType<Window["HTMLElement"]>;
type HTMLCollection = InstanceType<Window["HTMLCollection"]>;

/** Everything a caller can read from `children`, each through a different path. */
function view(parent: Element, children: HTMLCollection): unknown {
  const length = children.length;
  // Named lookups may answer with a non-element, so labels read members reflectively.
  const label = (node: unknown): unknown =>
    node && typeof node === "object"
      ? Reflect.get(node, "id") || Reflect.get(node, "localName")
      : null;
  return {
    length,
    ids: Array.from(children, label),
    indexed: [label(children[0]), label(children[length - 1]), label(children[length])],
    item: label(children.item(length >> 1)),
    named: [label(children.namedItem("b")), label(Reflect.get(children, "b"))],
    count: parent.childElementCount,
  };
}

interface Scene {
  /** The implementation under test, for building a second Window. */
  readonly Constructor: typeof JSDOM;
  readonly window: Window;
  readonly parent: Element;
  readonly children: HTMLCollection;
  /** Records the held collection's current view. */
  readonly record: () => void;
}

/** Runs `script` on a fresh `<div>` of children `a`, text, `b`, `c` whose collection is read first. */
function trace(Constructor: typeof JSDOM, script: (scene: Scene) => void): unknown[] {
  const { window } = new Constructor(
    `<body><div id=p><i id=a></i>text<b id=b></b><s id=c></s></div><div id=q></div></body>`,
  );
  try {
    const parent = window.document.getElementById("p");
    if (!parent) throw new Error("Expected the parent fixture");
    const children = parent.children;
    const log: unknown[] = [];
    const record = () => log.push(view(parent, children));
    record();
    script({ Constructor, window, parent, children, record });
    return log;
  } finally {
    window.close();
  }
}

/** Asserts RunDOM's trace of `script` equals jsdom's. */
function expectSameAsJsdom(script: (scene: Scene) => void): void {
  expect(trace(JSDOM, script)).toEqual(trace(reference.JSDOM, script));
}

/** The document's body, which every fixture here has. */
const bodyOf = (document: Window["document"]): HTMLElement => {
  if (!document.body) throw new Error("Expected a body");
  return document.body;
};

const byId = (window: Window, id: string): Element => {
  const found = window.document.getElementById(id);
  if (!found) throw new Error(`Expected #${id}`);
  return found;
};

describe("Element.children", () => {
  it("should follow append, insertBefore, remove and replaceChild like jsdom", () => {
    // Given: a held collection already read. When: each child-list mutation runs. Then: every view matches jsdom.
    expectSameAsJsdom(({ window, parent, record }) => {
      const d = window.document;
      parent.append(d.createElement("u"));
      record();
      parent.insertBefore(d.createElement("em"), parent.firstChild);
      record();
      byId(window, "b").remove();
      record();
      parent.replaceChild(d.createElement("b"), byId(window, "a"));
      record();
      parent.replaceChild(d.createTextNode("x"), byId(window, "c"));
      record();
    });
  });

  it("should follow replaceChildren, innerHTML, textContent and insertAdjacentHTML like jsdom", () => {
    expectSameAsJsdom(({ window, parent, record }) => {
      parent.replaceChildren(window.document.createElement("b"), "t", byId(window, "c"));
      record();
      parent.innerHTML = "<p id=x></p>y<p id=b></p>";
      record();
      parent.insertAdjacentHTML("afterbegin", "<a id=z></a>");
      record();
      parent.textContent = "only text";
      record();
      parent.innerHTML = "<i></i>";
      record();
    });
  });

  it("should follow a child moving to another parent and back like jsdom", () => {
    expectSameAsJsdom(({ window, record }) => {
      const other = byId(window, "q");
      const otherChildren = other.children;
      other.append(byId(window, "b"));
      record();
      byId(window, "p").prepend(byId(window, "b"));
      record();
      void otherChildren.length;
      other.append(byId(window, "a"), byId(window, "c"));
      record();
    });
  });

  it("should follow adoption into another document and mutation there like jsdom", () => {
    expectSameAsJsdom(({ window, parent, record }) => {
      const other = window.document.implementation.createHTMLDocument("other");
      bodyOf(other).append(other.adoptNode(parent));
      record();
      parent.append(other.createElement("u"));
      record();
      parent.firstElementChild?.remove();
      record();
      bodyOf(window.document).append(parent);
      parent.append(window.document.createElement("em"));
      record();
    });
  });

  it("should follow a move into another Window's document like jsdom", () => {
    expectSameAsJsdom(({ Constructor, parent, record }) => {
      const foreign = new Constructor().window;
      try {
        bodyOf(foreign.document).append(parent);
        record();
        parent.append(foreign.document.createElement("u"));
        record();
        parent.replaceChildren(foreign.document.createElement("b"));
        record();
        parent.innerHTML = "<i id=a></i><b id=b></b>";
        record();
      } finally {
        foreign.close();
      }
    });
  });

  it("should follow Range deleteContents and extractContents like jsdom", () => {
    expectSameAsJsdom(({ window, parent, record }) => {
      const range = window.document.createRange();
      range.setStart(parent, 1);
      range.setEnd(parent, 3);
      range.deleteContents();
      record();
      parent.append(window.document.createElement("u"), window.document.createElement("em"));
      range.selectNodeContents(parent);
      range.setStart(parent, 1);
      bodyOf(window.document).append(range.extractContents());
      record();
      range.selectNodeContents(parent);
      range.insertNode(window.document.createElement("b"));
      record();
    });
  });

  it("should keep a held index live while children are removed before it like jsdom", () => {
    expectSameAsJsdom(({ window, parent, children, record }) => {
      const seen: (string | null)[] = [];
      for (let index = 0; index < children.length; index++) {
        const child = children[index];
        seen.push(child?.id ?? null);
        if (index === 1) parent.removeChild(children[0] as Element);
      }
      record();
      for (let index = children.length - 1; index >= 0; index--) children[index]?.remove();
      record();
      expect(seen.length).toBeGreaterThan(0);
      parent.append(window.document.createElement("b"));
      record();
    });
  });

  it("should follow parser insertions read by inline scripts like jsdom", () => {
    // Given: inline scripts read a held collection while the parser is still adding its children.
    const script = (Constructor: typeof JSDOM): unknown => {
      const { window } = new Constructor(
        `<ul id=l><li id=a></li><script>held = l.children; log = [held.length]</script>` +
          `<li id=b></li><script>log.push(held.length, held[2] && held[2].id); document.write("<li id=w></li>")</script>` +
          `<li></li><script>log.push(held.length, Array.from(held, (e) => e.id || e.localName).join())</script></ul>`,
        { runScripts: "dangerously" },
      );
      try {
        return Reflect.get(window, "log");
      } finally {
        window.close();
      }
    };
    // When: the page finishes parsing. Then: each script saw what jsdom's scripts saw.
    expect(script(JSDOM)).toEqual(script(reference.JSDOM));
  });
});
