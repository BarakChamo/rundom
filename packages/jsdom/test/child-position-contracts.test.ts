// Verifies sibling links agree with child indexes after every mutation kind, so a remembered position never leaks.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Node = InstanceType<Window["Node"]>;
type Element = InstanceType<Window["Element"]>;
type ParentNode = Element | InstanceType<Window["DocumentFragment"]>;

const ELEMENT_NODE = 1;

/** Appends `node` to `document`'s body. */
function mount(document: Window["document"], node: Node): void {
  if (!document.body) throw new Error("Expected a body");
  document.body.append(node);
}

/** Detaches `node` from its parent, if it has both. */
function detach(node: Node | null | undefined): void {
  if (node?.parentNode) node.parentNode.removeChild(node);
}

/** Lists every sibling link of `parent`'s children that disagrees with index arithmetic. */
function linkMismatches(parent: Node): string[] {
  const nodes = Array.from(parent.childNodes);
  const mismatches: string[] = [];
  const elementAfter = (index: number, step: 1 | -1): Node | null => {
    for (let at = index + step; at >= 0 && at < nodes.length; at += step) {
      const candidate = nodes[at];
      if (candidate?.nodeType === ELEMENT_NODE) return candidate;
    }
    return null;
  };
  nodes.forEach((node, index) => {
    if (!node) return;
    const expected = {
      parentNode: parent,
      previousSibling: nodes[index - 1] ?? null,
      nextSibling: nodes[index + 1] ?? null,
      previousElementSibling: elementAfter(index, -1),
      nextElementSibling: elementAfter(index, 1),
    };
    for (const [name, value] of Object.entries(expected)) {
      // Document type and processing nodes lack element-sibling getters; only compare where defined.
      if (!(name in node)) continue;
      if (Reflect.get(node, name) !== value) mismatches.push(`${node.nodeName}#${index}.${name}`);
    }
  });
  return mismatches;
}

/** Reads every sibling link once, so each child holds whatever position the engine remembers. */
function walk(parent: Node): void {
  for (let node = parent.firstChild; node; node = node.nextSibling) void node.nextSibling;
  for (let node = parent.lastChild; node; node = node.previousSibling) void node.previousSibling;
  if ("firstElementChild" in parent) {
    const element = parent as ParentNode;
    for (let node = element.firstElementChild; node; node = node.nextElementSibling);
    for (let node = element.lastElementChild; node; node = node.previousElementSibling);
  }
}

/** Builds a `<div id=p>` of `count` children alternating `<i>` elements and text, already walked. */
function fixture(window: Window, count = 8): Element {
  const parent = window.document.createElement("div");
  for (let index = 0; index < count; index++)
    parent.append(index % 2 ? `t${index}` : window.document.createElement("i"));
  mount(window.document, parent);
  walk(parent);
  return parent;
}

const implementations = [
  { name: "RunDOM", Constructor: JSDOM },
  { name: "jsdom", Constructor: reference.JSDOM },
];

describe.each(implementations)("$name sibling links", ({ Constructor }) => {
  const withWindow = (test: (window: Window) => void) => () => {
    const { window } = new Constructor();
    try {
      test(window);
    } finally {
      window.close();
    }
  };

  it(
    "agree with indexes after inserting before an already walked child",
    withWindow((window) => {
      // Given: a walked list. When: a node is inserted before a middle child.
      const parent = fixture(window);
      parent.insertBefore(window.document.createElement("b"), parent.childNodes[4] ?? null);
      parent.insertBefore(window.document.createTextNode("x"), parent.firstChild);
      // Then: every child's links follow the new indexes.
      expect(linkMismatches(parent)).toEqual([]);
    }),
  );

  it(
    "agree with indexes after removing an earlier sibling",
    withWindow((window) => {
      const parent = fixture(window);
      detach(parent.childNodes[1]);
      detach(parent.firstChild);
      detach(parent.lastChild);
      expect(linkMismatches(parent)).toEqual([]);
    }),
  );

  it(
    "agree with indexes after a node moves to another parent and back at a different index",
    withWindow((window) => {
      // Given: two walked lists. When: a node leaves for the other list, is walked there, and returns elsewhere.
      const first = fixture(window);
      const second = fixture(window);
      const moving = first.childNodes[2];
      if (!moving) throw new Error("Expected a child to move");
      second.insertBefore(moving, second.childNodes[5] ?? null);
      walk(second);
      first.insertBefore(moving, first.childNodes[6] ?? null);
      // Then: both lists stay consistent.
      expect([...linkMismatches(first), ...linkMismatches(second)]).toEqual([]);
    }),
  );

  it(
    "agree with indexes after replaceChildren, innerHTML and insertAdjacentHTML",
    withWindow((window) => {
      const parent = fixture(window);
      const kept = parent.childNodes[3];
      if (!kept) throw new Error("Expected a child to keep");
      parent.replaceChildren(window.document.createElement("b"), kept, "tail");
      expect(linkMismatches(parent)).toEqual([]);
      walk(parent);
      parent.innerHTML = "<i></i>a<b></b>b<s></s>";
      expect(linkMismatches(parent)).toEqual([]);
      walk(parent);
      const middle = parent.children[1];
      middle?.insertAdjacentHTML("beforebegin", "<u></u>c");
      middle?.insertAdjacentHTML("afterend", "d<u></u>");
      parent.insertAdjacentHTML("afterbegin", "<q></q>");
      parent.insertAdjacentHTML("beforeend", "e");
      expect(linkMismatches(parent)).toEqual([]);
    }),
  );

  it(
    "agree with indexes after normalize merges text and splitText divides it",
    withWindow((window) => {
      const parent = window.document.createElement("div");
      parent.append("a", "b", window.document.createElement("i"), "c", "", "d", "e");
      walk(parent);
      parent.normalize();
      expect(parent.childNodes.length).toBe(3);
      expect(linkMismatches(parent)).toEqual([]);
      const text = parent.lastChild;
      if (!(text instanceof window.Text)) throw new Error("Expected trailing text");
      text.splitText(1).splitText(0);
      expect(linkMismatches(parent)).toEqual([]);
      expect(Array.from(parent.childNodes, (node) => node?.textContent)).toEqual([
        "ab",
        "",
        "c",
        "",
        "de",
      ]);
    }),
  );

  it(
    "agree with indexes after adoption into another document and another Window",
    withWindow((window) => {
      // Given: a walked list in this Window, a second document, and a second Window.
      const parent = fixture(window);
      const other = window.document.implementation.createHTMLDocument("");
      const otherDocumentHost = other.createElement("div");
      mount(other, otherDocumentHost);
      otherDocumentHost.append("x", other.createElement("i"), "y");
      walk(otherDocumentHost);
      const { window: foreign } = new Constructor();
      try {
        const foreignParent = fixture(foreign);
        // When: nodes are adopted, imported and appended across documents and Windows.
        const adopted = other.adoptNode(parent.childNodes[2] as Node);
        otherDocumentHost.insertBefore(adopted, otherDocumentHost.childNodes[1] ?? null);
        otherDocumentHost.insertBefore(
          other.importNode(parent.childNodes[1] as Node, true),
          otherDocumentHost.firstChild,
        );
        foreignParent.insertBefore(
          parent.childNodes[3] as Node,
          foreignParent.childNodes[2] ?? null,
        );
        parent.append(foreignParent.childNodes[5] as Node);
        // Then: every list involved stays consistent.
        expect([
          ...linkMismatches(parent),
          ...linkMismatches(otherDocumentHost),
          ...linkMismatches(foreignParent),
        ]).toEqual([]);
      } finally {
        foreign.close();
      }
    }),
  );

  it(
    "agree with indexes after fragment insertion and Range.extractContents",
    withWindow((window) => {
      const parent = fixture(window);
      const fragment = window.document.createDocumentFragment();
      fragment.append(window.document.createElement("b"), "f", window.document.createElement("b"));
      walk(fragment);
      parent.insertBefore(fragment, parent.childNodes[3] ?? null);
      expect(linkMismatches(parent)).toEqual([]);
      expect(fragment.childNodes.length).toBe(0);
      walk(parent);
      const range = window.document.createRange();
      range.setStart(parent, 2);
      range.setEnd(parent, 6);
      const extracted = range.extractContents();
      expect([...linkMismatches(parent), ...linkMismatches(extracted)]).toEqual([]);
      expect(extracted.childNodes.length).toBe(4);
    }),
  );

  it(
    "agree with indexes in a deep clone, before and after mutating it",
    withWindow((window) => {
      // Given: a walked list. When: it is deep-cloned and the clone is changed.
      const parent = fixture(window);
      const clone = parent.cloneNode(true);
      expect(linkMismatches(clone)).toEqual([]);
      clone.insertBefore(window.document.createElement("b"), clone.firstChild);
      detach(clone.childNodes[4]);
      // Then: the clone and the original are each consistent and separate.
      expect([...linkMismatches(clone), ...linkMismatches(parent)]).toEqual([]);
      expect(parent.childNodes.length).toBe(8);
    }),
  );
});

/** Deterministic 32-bit generator, so a failing sequence reproduces exactly. */
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Applies the same seeded mixed mutations in one Window and returns its tree shape after every check. */
function randomSequence(Constructor: typeof JSDOM): { shapes: string[]; mismatches: string[] } {
  const { window } = new Constructor();
  try {
    const { document } = window;
    const random = mulberry32(0x5eed);
    const pick = <T>(items: readonly T[]): T | undefined =>
      items[Math.floor(random() * items.length)];
    const parents = [0, 1, 2].map(() => fixture(window, 12));
    const pool: Node[] = [];
    let created = 0;
    const fresh = (): Node =>
      random() < 0.5
        ? document.createElement(`n${created++}`)
        : document.createTextNode(`n${created++}`);
    const anyChild = (): Node | undefined =>
      pick(parents.flatMap((parent) => Array.from(parent.childNodes)));
    const operations: (() => void)[] = [
      () => {
        const child = anyChild();
        child?.parentNode?.insertBefore(pool.pop() ?? fresh(), child);
      },
      () => pick(parents)?.appendChild(pool.pop() ?? fresh()),
      () => {
        const parent = pick(parents);
        parent?.insertBefore(pool.pop() ?? fresh(), pick(Array.from(parent.childNodes)) ?? null);
      },
      () => {
        const child = anyChild();
        if (child) pool.push(child.parentNode?.removeChild(child) ?? child);
      },
      () => {
        const child = anyChild();
        if (child && "after" in child) (child as Element).after(pool.pop() ?? fresh());
      },
      () => {
        const child = anyChild();
        if (child && "before" in child) (child as Element).before(fresh(), fresh());
      },
      () => {
        const child = anyChild();
        if (child && "replaceWith" in child) {
          (child as Element).replaceWith(pool.pop() ?? fresh());
          pool.push(child);
        }
      },
      () => pick(parents)?.normalize(),
      () => {
        const parent = pick(parents);
        const child = parent && pick(Array.from(parent.childNodes));
        if (child) for (let node: Node | null = child; node; node = node.nextSibling);
      },
      () => {
        const parent = pick(parents);
        const child = parent && pick(Array.from(parent.children));
        if (child) for (let node: Element | null = child; node; node = node.previousElementSibling);
      },
    ];
    const shapes: string[] = [];
    const mismatches: string[] = [];
    // Bounded: 2,000 operations, checked every 50.
    for (let step = 1; step <= 2_000; step++) {
      pick(operations)?.();
      if (step % 50) continue;
      for (const parent of parents)
        mismatches.push(...linkMismatches(parent).map((m) => `${step}:${m}`));
      shapes.push(
        parents
          .map((parent) =>
            Array.from(parent.childNodes, (node) =>
              node ? node.nodeName + (node.nodeValue ?? "") : "",
            ).join(","),
          )
          .join("|"),
      );
    }
    return { shapes, mismatches };
  } finally {
    window.close();
  }
}

describe("Sibling links under a seeded random mutation sequence", () => {
  it("stay consistent every 50 operations and build the same trees as jsdom", () => {
    // Given: one seed. When: 2,000 mixed inserts, removals, moves, normalizations and walks run in each engine.
    const ours = randomSequence(JSDOM);
    const theirs = randomSequence(reference.JSDOM);
    // Then: no link ever disagrees with indexes, and both engines hold identical trees at every check.
    expect(ours.mismatches).toEqual([]);
    expect(theirs.mismatches).toEqual([]);
    expect(ours.shapes).toEqual(theirs.shapes);
  });
});

/** Records every tracked node's links from inside custom element reactions fired by `act`. */
function reactionLinks(
  Constructor: typeof JSDOM,
  act: (scope: {
    window: Window;
    parent: Element;
    x: Element;
    a: Element;
    make: (tag: string, name: string) => Node;
  }) => void,
): string[] {
  const { window } = new Constructor(`<div id=p></div>`);
  try {
    const { document } = window;
    const labels = new Map<unknown, string>();
    const tracked: Node[] = [];
    const rows: string[] = [];
    const label = (node: unknown): string =>
      node == null ? "" : (labels.get(node) ?? `?${(node as Node).nodeName}`);
    const record = (who: string) => {
      const links = tracked.map((node) => {
        const value = (name: string) => (name in node ? label(Reflect.get(node, name)) : "-");
        const names = [
          "previousSibling",
          "nextSibling",
          "previousElementSibling",
          "nextElementSibling",
        ];
        return `${label(node)}=${names.map(value).join(",")}^${label(node.parentNode)}`;
      });
      const parents = new Set(
        tracked.map((node) => node.parentNode).filter((node) => node !== null),
      );
      const broken = [...parents].flatMap((parent) => (parent ? linkMismatches(parent) : []));
      rows.push(`${who}: ${links.join(" ")}${broken.length ? ` BROKEN ${broken.join(",")}` : ""}`);
    };
    window.customElements.define(
      "x-probe",
      class extends window.HTMLElement {
        connectedCallback() {
          record(`connected ${label(this)}`);
        }
        disconnectedCallback() {
          record(`disconnected ${label(this)}`);
        }
      },
    );
    const make = (tag: string, name: string): Node => {
      const node = tag === "#text" ? document.createTextNode(name) : document.createElement(tag);
      labels.set(node, name);
      tracked.push(node);
      return node;
    };
    const parent = document.getElementById("p");
    if (!parent) throw new Error("Expected the parent");
    labels.set(parent, "P");
    const a = make("i", "a") as Element;
    const x = make("x-probe", "x") as Element;
    parent.append(a, x, make("#text", "t"), make("b", "b"));
    walk(parent);
    rows.length = 0;
    act({ window, parent, x, a, make });
    // Reaction order across one operation is not part of this contract.
    return rows.toSorted();
  } finally {
    window.close();
  }
}

const reentrantCases: [string, Parameters<typeof reactionLinks>[1]][] = [
  [
    "replaceChildren",
    ({ parent, make }) => parent.replaceChildren(make("x-probe", "y"), make("u", "u")),
  ],
  ["innerHTML", ({ parent }) => void (parent.innerHTML = "<x-probe></x-probe><s></s>")],
  ["textContent", ({ parent }) => void (parent.textContent = "z")],
  ["replaceWith", ({ x, make }) => x.replaceWith(make("x-probe", "y"), "s")],
  ["remove", ({ x }) => x.remove()],
  [
    "append of a fragment",
    ({ window, parent, make }) => {
      const fragment = window.document.createDocumentFragment();
      fragment.append(make("u", "u"), make("x-probe", "y"), make("v", "v"));
      parent.append(fragment);
    },
  ],
  ["insertBefore within the same parent", ({ parent, a, x }) => parent.insertBefore(x, a)],
  ["insertBefore to the end of the same parent", ({ parent, x }) => parent.insertBefore(x, null)],
  [
    "Range.deleteContents",
    ({ window, parent }) => {
      const range = window.document.createRange();
      range.setStart(parent, 1);
      range.setEnd(parent, 3);
      range.deleteContents();
    },
  ],
  [
    "Range.extractContents",
    ({ window, parent }) => {
      const range = window.document.createRange();
      range.setStart(parent, 0);
      range.setEnd(parent, 2);
      range.extractContents();
    },
  ],
];

describe("Sibling links read from custom element reactions", () => {
  it.each(reentrantCases)("match jsdom during %s", (_name, act) => {
    // Given: a walked parent holding a custom element. When: the operation fires its reactions.
    // Then: every reaction sees the same, index-consistent links that jsdom reports.
    const ours = reactionLinks(JSDOM, act);
    expect(ours.join("\n")).not.toContain("BROKEN");
    expect(ours).toEqual(reactionLinks(reference.JSDOM, act));
  });

  it("stay index-consistent when Range.surroundContents fires reactions", () => {
    // Given/When: surroundContents moves a custom element. RunDOM fires its reactions while the
    // extracted contents still sit in a fragment, earlier than jsdom; that timing is a separate gap.
    const act: Parameters<typeof reactionLinks>[1] = ({ window, parent, make }) => {
      const range = window.document.createRange();
      range.setStart(parent, 1);
      range.setEnd(parent, 3);
      range.surroundContents(make("em", "em"));
    };
    // Then: whatever state each reaction sees, its links agree with indexes.
    expect(reactionLinks(JSDOM, act).join("\n")).not.toContain("BROKEN");
    expect(reactionLinks(reference.JSDOM, act).join("\n")).not.toContain("BROKEN");
  });
});
