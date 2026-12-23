// Runs the same scripts on RunDOM and the installed jsdom, so repeated getElementsBy* calls return the same collection objects.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Document = Window["document"];
type Element = InstanceType<Window["Element"]>;
type HTMLElement = InstanceType<Window["HTMLElement"]>;
type HTMLCollection = InstanceType<Window["HTMLCollection"]>;
type Target = Element | Document;

const HTML_NS = "http://www.w3.org/1999/xhtml";

/** The collections each step reads, by label. */
const queries: readonly (readonly [string, (target: Target) => HTMLCollection])[] = [
  ["tag li", (target) => target.getElementsByTagName("li")],
  ["tag LI", (target) => target.getElementsByTagName("LI")],
  ["tag *", (target) => target.getElementsByTagName("*")],
  ["class x", (target) => target.getElementsByClassName("x")],
  ["class x y", (target) => target.getElementsByClassName("x y")],
  ["ns html li", (target) => target.getElementsByTagNameNS(HTML_NS, "li")],
  ["ns * *", (target) => target.getElementsByTagNameNS("*", "*")],
];

const MARKUP =
  `<section id=outer><div id=root class=x><ul id=list><li id=l1 class=x>one</li>` +
  `<li id=l2 class="x y">two</li></ul></div><div id=other><li id=o1 class=x></li></div></section>`;

interface Scene {
  readonly document: Document;
  /** Where the collections are read from: the root element, the document or a detached root. */
  readonly target: Target;
  readonly outer: HTMLElement;
  readonly root: HTMLElement;
  readonly list: HTMLElement;
  readonly first: HTMLElement;
  readonly second: HTMLElement;
  readonly other: HTMLElement;
}

type TargetKind = "element" | "document" | "detached";

const isHTMLElement = (node: Element | null): node is HTMLElement =>
  node !== null && "dataset" in node;

const found = (scope: Element | Document, selector: string): HTMLElement => {
  const match = scope.querySelector(selector);
  if (!isHTMLElement(match)) throw new Error(`Expected HTML ${selector}`);
  return match;
};

/** Labels a collection's members so two implementations compare by content. */
const members = (collection: HTMLCollection): (string | null)[] =>
  Array.from(collection, (node) => (node ? node.id || node.localName : null));

/**
 * Reads every query, runs `mutate`, then records for each query whether a fresh call returns the
 * object held from before, whether two fresh calls agree, and the held object's live members.
 */
/** What one query shows after one mutation. */
interface Step {
  readonly label: string;
  readonly repeated: boolean | undefined;
  readonly keptAcrossMutation: boolean;
  readonly freshRepeated: boolean;
  readonly held: (string | null)[];
  readonly fresh: (string | null)[];
}

function trace(
  Constructor: typeof JSDOM,
  kind: TargetKind,
  mutate: (scene: Scene) => void,
): Step[] {
  const { window } = new Constructor(`<body>${MARKUP}</body>`);
  try {
    const { document } = window;
    let outer = found(document, "#outer");
    if (kind === "detached") {
      // A detached copy: the same tree in a <section> that was never inserted.
      const copy = document.createElement("div");
      copy.innerHTML = outer.outerHTML;
      outer = found(copy, "#outer");
      outer.remove();
    }
    const root = found(outer, "#root");
    const scene: Scene = {
      document,
      target: kind === "document" ? document : root,
      outer,
      root,
      list: found(outer, "#list"),
      first: found(outer, "#l1"),
      second: found(outer, "#l2"),
      other: found(outer, "#other"),
    };
    const held = queries.map(([, query]) => query(scene.target));
    const repeated = queries.map(([, query]) => query(scene.target) === query(scene.target));
    mutate(scene);
    return queries.map(([label, query], index): Step => {
      const before = held[index];
      if (!before) throw new Error("Expected a held collection");
      const fresh = query(scene.target);
      return {
        label,
        repeated: repeated[index],
        keptAcrossMutation: fresh === before,
        freshRepeated: fresh === query(scene.target),
        held: members(before),
        fresh: members(fresh),
      };
    });
  } finally {
    window.close();
  }
}

/** Asserts RunDOM's trace of `mutate` equals jsdom's for every kind of target. */
function expectSameAsJsdom(mutate: (scene: Scene) => void): void {
  for (const kind of ["element", "document", "detached"] as const)
    expect({ kind, trace: trace(JSDOM, kind, mutate) }).toEqual({
      kind,
      trace: trace(reference.JSDOM, kind, mutate),
    });
}

/** The document element of a document that has one. */
const rootOf = (document: Document): Element => {
  if (!document.documentElement) throw new Error("Expected a document element");
  return document.documentElement;
};

/** The body of a document that has one. */
const bodyOf = (document: Document): HTMLElement => {
  if (!document.body) throw new Error("Expected a body");
  return document.body;
};

/** A second document in the scene's Window. */
const otherDocument = ({ document }: Scene): Document =>
  document.implementation.createHTMLDocument("other");

describe("getElementsByTagName, getElementsByClassName and getElementsByTagNameNS identity", () => {
  // Each case: Given held collections on a root, When one mutation runs, Then identity and live
  // contents of held and fresh collections match jsdom for an element, document and detached root.
  const cases: readonly (readonly [string, (scene: Scene) => void])[] = [
    ["no mutation", () => {}],
    ["a child inserted under the root", (s) => s.list.append(s.document.createElement("li"))],
    ["a child inserted outside the root", (s) => s.other.append(s.document.createElement("li"))],
    ["a child inserted in an ancestor", (s) => s.outer.append(s.document.createElement("p"))],
    ["a descendant removed", (s) => s.first.remove()],
    ["an attribute written on a descendant", (s) => s.first.setAttribute("data-k", "v")],
    ["an attribute written on the root", (s) => s.root.setAttribute("data-k", "v")],
    ["an attribute written on an ancestor", (s) => s.outer.setAttribute("data-k", "v")],
    ["an attribute written outside the root", (s) => s.other.setAttribute("data-k", "v")],
    ["an attribute rewritten with its own value", (s) => s.first.setAttribute("class", "x")],
    ["an attribute removed", (s) => s.second.removeAttribute("class")],
    ["a class written", (s) => (s.second.className = "z")],
    ["a classList token added", (s) => s.first.classList.add("y")],
    ["an id written", (s) => (s.first.id = "renamed")],
    ["a dataset entry written", (s) => (s.first.dataset["k"] = "v")],
    ["an inline style written", (s) => s.first.style.setProperty("color", "red")],
    [
      "text data changed",
      (s) => {
        const text = s.first.firstChild;
        if (!text) throw new Error("Expected text");
        text.nodeValue = "uno";
      },
    ],
    ["textContent set on a descendant", (s) => (s.first.textContent = "uno")],
    ["innerHTML set on a descendant", (s) => (s.list.innerHTML = "<li class=x id=n>new</li>")],
    ["the root moved to another parent", (s) => s.other.append(s.root)],
    ["the root removed from its parent", (s) => s.root.remove()],
    ["the root adopted into another document", (s) => otherDocument(s).adoptNode(s.root)],
    [
      "the root's ancestor adopted into another document",
      (s) => otherDocument(s).adoptNode(s.outer),
    ],
    [
      "the root adopted away and back",
      (s) => s.document.adoptNode(otherDocument(s).adoptNode(s.root)),
    ],
    [
      "the root inserted into another document and back",
      (s) => {
        rootOf(otherDocument(s)).append(s.root);
        s.other.append(s.root);
      },
    ],

    [
      "a mutation in another document",
      (s) => {
        const other = otherDocument(s);
        rootOf(other).append(other.createElement("li"));
      },
    ],
  ];
  for (const [name, mutate] of cases)
    it(`should match jsdom after ${name}`, () => expectSameAsJsdom(mutate));

  it("should keep a descendant root's collections live but not renewed when an ancestor adopts away and back", () => {
    // Given: held collections on the root. When: its ancestor is adopted into another document and
    // back. Then: contents match jsdom; jsdom returns new objects, RunDOM keeps the held ones.
    // RunDOM voids descendants' entries by comparing their document, which a round trip restores.
    const roundTrip = (s: Scene) => s.document.adoptNode(otherDocument(s).adoptNode(s.outer));
    const withoutIdentity = (steps: Step[]) =>
      steps.map(({ label, held, fresh, repeated, freshRepeated }) => ({
        label,
        held,
        fresh,
        repeated,
        freshRepeated,
      }));
    const kept = (steps: Step[]) => steps.map((step) => step.keptAcrossMutation);
    const ours = trace(JSDOM, "element", roundTrip);
    const theirs = trace(reference.JSDOM, "element", roundTrip);
    expect(withoutIdentity(ours)).toEqual(withoutIdentity(theirs));
    expect(new Set(kept(theirs))).toEqual(new Set([false]));
    expect(new Set(kept(ours))).toEqual(new Set([true]));
  });
});

/** Runs `script` on a fresh Window of {@link MARKUP} through each implementation; returns both logs. */
function both(script: (document: Document) => unknown): { rundom: unknown; jsdom: unknown } {
  const run = (Constructor: typeof JSDOM): unknown => {
    const { window } = new Constructor(`<body>${MARKUP}</body>`);
    try {
      return script(window.document);
    } finally {
      window.close();
    }
  };
  return { rundom: run(JSDOM), jsdom: run(reference.JSDOM) };
}

/** Calls a method reflectively, so arguments outside its declared types can be passed. */
const call = (target: object, name: string, ...args: unknown[]): unknown =>
  Reflect.apply(Reflect.get(target, name), target, args);

describe("getElementsBy* argument keys", () => {
  it("should share a collection between equal and differently spelled arguments like jsdom", () => {
    // Given: pairs of arguments. When: each pair is passed to one root. Then: identity matches jsdom.
    const { rundom, jsdom } = both((document) => {
      const root = found(document, "#root");
      const pairs: readonly (readonly [string, unknown[], unknown[]])[] = [
        ["getElementsByTagName", ["A"], ["a"]],
        ["getElementsByTagName", ["li"], ["li"]],
        ["getElementsByTagName", ["*"], ["*"]],
        ["getElementsByTagName", [1], ["1"]],
        ["getElementsByTagName", [null], ["null"]],
        ["getElementsByTagName", [undefined], ["undefined"]],
        ["getElementsByClassName", ["a b"], ["b a"]],
        ["getElementsByClassName", ["a b"], [" a  b "]],
        ["getElementsByClassName", ["a b"], ["a b"]],
        ["getElementsByClassName", [null], ["null"]],
        ["getElementsByClassName", [""], [" "]],
        ["getElementsByTagNameNS", [null, "li"], ["", "li"]],
        ["getElementsByTagNameNS", [undefined, "li"], [null, "li"]],
        ["getElementsByTagNameNS", [HTML_NS, "li"], [HTML_NS, "LI"]],
        ["getElementsByTagNameNS", ["*", "li"], ["*", "li"]],
        ["getElementsByTagNameNS", [1, 2], ["1", "2"]],
      ];
      return pairs.map(([name, left, right]) => [
        name,
        String(left),
        call(root, name, ...left) === call(root, name, ...right),
        call(document, name, ...left) === call(document, name, ...right),
      ]);
    });
    expect(rundom).toEqual(jsdom);
  });

  it("should give two roots their own collections for the same argument like jsdom", () => {
    const { rundom, jsdom } = both((document) => {
      const [left, right] = [found(document, "#root"), found(document, "#other")];
      return [
        left.getElementsByTagName("li") === right.getElementsByTagName("li"),
        left.getElementsByClassName("x") === right.getElementsByClassName("x"),
        left.getElementsByTagNameNS(HTML_NS, "li") === right.getElementsByTagNameNS(HTML_NS, "li"),
        left.getElementsByTagName("li") === left.getElementsByClassName("li"),
        document.getElementsByTagName("li") === left.getElementsByTagName("li"),
      ];
    });
    expect(rundom).toEqual(jsdom);
  });

  it("should keep a collection's identity through many distinct arguments like jsdom", () => {
    // Given: a held collection. When: 300 other class names are queried. Then: identity matches jsdom.
    const { rundom, jsdom } = both((document) => {
      const root = found(document, "#root");
      const held = root.getElementsByClassName("x");
      for (let index = 0; index < 300; index++) root.getElementsByClassName(`c${index}`);
      return [held === root.getElementsByClassName("x"), held.length];
    });
    expect(rundom).toEqual(jsdom);
  });
});

describe("Other collection and query identity", () => {
  it("should match jsdom's identity for repeated reads of other collections and queries", () => {
    // Given: one document. When: each accessor is read twice. Then: identity matches jsdom.
    const { rundom, jsdom } = both((document) => {
      bodyOf(document).insertAdjacentHTML(
        "beforeend",
        `<form id=f><input name=n><select id=s><option>o</option></select></form>` +
          `<table id=t><tr><td>1</td></tr></table><img><a href=x></a><a name=q></a><embed>`,
      );
      const root = found(document, "#root");
      const form = found(document, "#f");
      const select = found(document, "#s");
      const table = found(document, "#t");
      const input = found(document, "input");
      const reads: readonly (readonly [string, () => unknown])[] = [
        ["children", () => root.children],
        ["childNodes", () => root.childNodes],
        ["classList", () => root.classList],
        ["attributes", () => root.attributes],
        ["dataset", () => Reflect.get(root, "dataset")],
        ["style", () => Reflect.get(root, "style")],
        ["forms", () => document.forms],
        ["images", () => document.images],
        ["links", () => document.links],
        ["scripts", () => document.scripts],
        ["embeds", () => document.embeds],
        ["plugins", () => document.plugins],
        ["anchors", () => document.anchors],
        ["applets", () => Reflect.get(document, "applets")],
        ["all", () => Reflect.get(document, "all")],
        ["form.elements", () => Reflect.get(form, "elements")],
        ["select.options", () => Reflect.get(select, "options")],
        ["select.selectedOptions", () => Reflect.get(select, "selectedOptions")],
        ["table.rows", () => Reflect.get(table, "rows")],
        ["table.tBodies", () => Reflect.get(table, "tBodies")],
        ["input.labels", () => Reflect.get(input, "labels")],
        ["getElementsByName", () => document.getElementsByName("n")],
        ["querySelectorAll", () => root.querySelectorAll("li")],
        ["document.querySelectorAll", () => document.querySelectorAll("li")],
      ];
      const repeated = reads.map(([label, read]) => [label, read() === read()]);
      const images = document.images;
      const plugins = document.plugins === document.embeds;
      bodyOf(document).append(document.createElement("img"));
      return {
        repeated,
        plugins,
        imagesKept: images === document.images,
        imagesLive: images.length,
        fragmentHasQueries: "getElementsByTagName" in document.createDocumentFragment(),
      };
    });
    expect(rundom).toEqual(jsdom);
  });
});

describe("getElementsBy* identity while parsing", () => {
  it("should match jsdom when inline scripts query around parser insertions", () => {
    // Given: scripts that hold collections. When: the parser inserts between them. Then: identity matches jsdom.
    const script = (Constructor: typeof JSDOM): unknown => {
      const { window } = new Constructor(
        `<div id=r><i></i><script>held = [r.getElementsByTagName("i"), document.getElementsByTagName("i")];` +
          `log = [held[0] === r.getElementsByTagName("i")]</script><i></i>` +
          `<script>log.push(held[0] === r.getElementsByTagName("i"), held[1] === document.getElementsByTagName("i"), held[0].length)</script></div>`,
        { runScripts: "dangerously" },
      );
      try {
        return Reflect.get(window, "log");
      } finally {
        window.close();
      }
    };
    expect(script(JSDOM)).toEqual(script(reference.JSDOM));
  });
});
