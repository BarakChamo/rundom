// Guards TreeWalker and NodeIterator against quadratic cost on wide trees, and pins their live-cursor behaviour to jsdom.
import { JSDOM } from "@run-dom/jsdom";
import { describe, expect, it } from "vitest";
import { expectLinear } from "./scaling.js";

type Window = JSDOM["window"];
type Node = InstanceType<Window["Node"]>;

interface TreeFixture {
  readonly window: Window;
  readonly root: Node;
}

// A native indexOf over 2,048 children is too fast for its quadratic term to clear the linear cost,
// so each fixture holds this many times the helper's size.
const SPREAD = 8;

const fromMarkup = (markup: string): TreeFixture => {
  const { window } = new JSDOM(`<div id="root">${markup}</div>`);
  const root = window.document.getElementById("root");
  if (!root) throw new Error("Expected the root fixture");
  return { window, root };
};

/** `<div>` with `size * SPREAD` children that each hold one child: every step climbs out of a subtree. */
const wide = (size: number): TreeFixture => fromMarkup("<p><b></b></p>".repeat(size * SPREAD));

/** Flat leaf children: no climbing at all. */
const flat = (size: number): TreeFixture => fromMarkup("<p></p>".repeat(size * SPREAD));

const COMB_DEPTH = 32;

/** `size * SPREAD / 32` chains of depth 32: deep but narrow, built without the parser's nesting limits. */
const comb = (size: number): TreeFixture => {
  const fixture = fromMarkup("");
  const { document } = fixture.window;
  for (let tooth = 0; tooth < (size * SPREAD) / COMB_DEPTH; tooth++) {
    let parent: Node = fixture.root;
    for (let level = 0; level < COMB_DEPTH; level++)
      parent = parent.appendChild(document.createElement("i"));
  }
  return fixture;
};

const close = ({ window }: TreeFixture): void => window.close();

const walkerOf = ({ window, root }: TreeFixture, mask: number = window.NodeFilter.SHOW_ALL) =>
  window.document.createTreeWalker(root, mask);

const iteratorOf = ({ window, root }: TreeFixture) =>
  window.document.createNodeIterator(root, window.NodeFilter.SHOW_ALL);

/** Calls `step` until it returns null; the input is finite because every step advances in tree order. */
const drain = (step: () => unknown): number => {
  let count = 0;
  while (step() !== null) count++;
  return count;
};

describe("TreeWalker and NodeIterator scaling", () => {
  // Each case: given a fixture of n nodes built untimed, when one full pass runs at two sizes, then time grows linearly.
  expectLinear(
    "TreeWalker.nextNode walks out of every subtree of a wide parent",
    wide,
    (fixture) => {
      const walker = walkerOf(fixture);
      return drain(() => walker.nextNode());
    },
    close,
  );

  expectLinear(
    "TreeWalker.previousNode walks back from the end of a wide parent",
    wide,
    (fixture) => {
      const walker = walkerOf(fixture);
      walker.currentNode = fixture.root.lastChild ?? fixture.root;
      return drain(() => walker.previousNode());
    },
    close,
  );

  expectLinear(
    "NodeIterator.nextNode walks forward over a wide parent",
    wide,
    (fixture) => {
      const iterator = iteratorOf(fixture);
      return drain(() => iterator.nextNode());
    },
    close,
  );

  expectLinear(
    "NodeIterator.previousNode walks backward over a wide parent",
    wide,
    (fixture) => {
      const iterator = iteratorOf(fixture);
      while (iterator.nextNode() !== null);
      return drain(() => iterator.previousNode());
    },
    close,
  );

  expectLinear(
    "TreeWalker.nextSibling across every child and previousSibling back",
    wide,
    (fixture) => {
      const walker = walkerOf(fixture);
      walker.firstChild();
      return drain(() => walker.nextSibling()) + drain(() => walker.previousSibling());
    },
    close,
  );

  expectLinear(
    "TreeWalker firstChild, lastChild and parentNode on a wide parent",
    wide,
    (fixture) => {
      const walker = walkerOf(fixture);
      let moves = 0;
      for (let index = 0; index < fixture.root.childNodes.length; index++) {
        if (walker.firstChild() !== null) moves++;
        if (walker.parentNode() !== null) moves++;
        if (walker.lastChild() !== null) moves++;
        if (walker.parentNode() !== null) moves++;
      }
      return moves;
    },
    close,
  );

  expectLinear(
    "TreeWalker showing only text skips the elements between matches",
    (size) => fromMarkup("<p>text</p>".repeat(size * SPREAD)),
    (fixture) => {
      const walker = walkerOf(fixture, fixture.window.NodeFilter.SHOW_TEXT);
      return drain(() => walker.nextNode());
    },
    close,
  );

  expectLinear(
    "TreeWalker filter rejecting every other subtree and skipping its leaves",
    (size) => fromMarkup('<p class="out"><b></b></p><p><b></b></p>'.repeat((size * SPREAD) / 2)),
    (fixture) => {
      const { NodeFilter } = fixture.window;
      const walker = fixture.window.document.createTreeWalker(
        fixture.root,
        NodeFilter.SHOW_ELEMENT,
        (node) => {
          if (node.nodeName === "B") return NodeFilter.FILTER_SKIP;
          if (node instanceof fixture.window.Element && node.className === "out")
            return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      );
      return drain(() => walker.nextNode());
    },
    close,
  );

  expectLinear(
    "TreeWalker.nextNode over flat leaf children",
    flat,
    (fixture) => {
      const walker = walkerOf(fixture);
      return drain(() => walker.nextNode());
    },
    close,
  );

  expectLinear(
    "TreeWalker.nextNode and previousNode over deep narrow chains",
    comb,
    (fixture) => {
      const walker = walkerOf(fixture);
      return drain(() => walker.nextNode()) + drain(() => walker.previousNode());
    },
    close,
  );
});

const MUTATION_MARKUP =
  '<main id="r"><p id="a"><b id="a1"></b></p><p id="b"><b id="b1"></b><i id="b2"></i></p><p id="c"></p><p id="d"></p></main>';

/** A Window over `markup` with helpers that label nodes as `tag#id` and find elements by id. */
const mutationFixture = (markup = MUTATION_MARKUP) => {
  const { window } = new JSDOM(markup);
  const document = window.document;
  const byId = (id: string): InstanceType<Window["Element"]> => {
    const element = document.getElementById(id);
    if (!element) throw new Error(`Expected #${id}`);
    return element;
  };
  const named = (id: string): InstanceType<Window["Element"]> => {
    const element = document.createElement(id.charAt(0));
    element.id = id;
    return element;
  };
  const label = (node: Node | null): string => {
    if (node === null) return "null";
    if (!(node instanceof window.Element)) return node.nodeName;
    return node.id ? `${node.localName}#${node.id}` : node.localName;
  };
  /** Labels the results of `count` calls to `step`. */
  const steps = (step: () => Node | null, count: number): string[] =>
    Array.from({ length: count }, () => label(step()));
  return { window, document, root: byId("r"), byId, named, label, steps };
};

// Expected sequences were recorded from jsdom 31.3.0 running the same scripts.
describe("TreeWalker and NodeIterator under mutation match jsdom", () => {
  it("NodeIterator moves its reference forward when the node after the pointer is removed", () => {
    // Given: an iterator whose reference is the last node of the first paragraph.
    const { window, document, root, byId, label, steps } = mutationFixture();
    const iterator = document.createNodeIterator(root, window.NodeFilter.SHOW_ELEMENT);
    const out = steps(() => iterator.nextNode(), 3);
    // When: the following paragraph is removed.
    byId("b").remove();
    out.push(label(iterator.referenceNode), String(iterator.pointerBeforeReferenceNode));
    out.push(...steps(() => iterator.nextNode(), 3));
    // Then: the cursor keeps its reference and continues with the next live paragraph.
    expect(out).toEqual(["main#r", "p#a", "b#a1", "b#a1", "false", "p#c", "p#d", "null"]);
    window.close();
  });

  it("NodeIterator moves a before-pointer to the following node when its reference is removed", () => {
    // Given: a pointer before a paragraph after stepping back.
    const { window, document, root, byId, label, steps } = mutationFixture();
    const iterator = document.createNodeIterator(root, window.NodeFilter.SHOW_ELEMENT);
    const out = steps(() => iterator.nextNode(), 4);
    out.push(label(iterator.previousNode()));
    // When: the reference paragraph is removed.
    byId("b").remove();
    out.push(label(iterator.referenceNode), String(iterator.pointerBeforeReferenceNode));
    out.push(...steps(() => iterator.nextNode(), 3));
    // Then: the pointer stays before the next node in tree order.
    expect(out).toEqual([
      "main#r",
      "p#a",
      "b#a1",
      "p#b",
      "p#b",
      "p#c",
      "true",
      "p#c",
      "p#d",
      "null",
    ]);
    window.close();
  });

  it("NodeIterator falls back to the preceding node when its reference's ancestor is removed", () => {
    // Given: a reference inside the second paragraph.
    const { window, document, root, byId, label, steps } = mutationFixture();
    const iterator = document.createNodeIterator(root, window.NodeFilter.SHOW_ELEMENT);
    const out = steps(() => iterator.nextNode(), 5);
    // When: that paragraph is removed.
    byId("b").remove();
    out.push(label(iterator.referenceNode), String(iterator.pointerBeforeReferenceNode));
    out.push(...steps(() => iterator.previousNode(), 2), ...steps(() => iterator.nextNode(), 4));
    // Then: the reference becomes the last node before the removed subtree.
    expect(out).toEqual([
      "main#r",
      "p#a",
      "b#a1",
      "p#b",
      "b#b1",
      "b#a1",
      "false",
      "b#a1",
      "p#a",
      "p#a",
      "b#a1",
      "p#c",
      "p#d",
    ]);
    window.close();
  });

  it("NodeIterator sees nodes inserted before and after its reference", () => {
    // Given: a reference on the second paragraph.
    const { window, document, root, byId, named, steps } = mutationFixture();
    const iterator = document.createNodeIterator(root, window.NodeFilter.SHOW_ELEMENT);
    const out = steps(() => iterator.nextNode(), 4);
    // When: siblings are inserted on both sides of it.
    byId("b").before(named("x"));
    byId("b").after(named("y"));
    out.push(...steps(() => iterator.nextNode(), 5), ...steps(() => iterator.previousNode(), 7));
    // Then: forward walks reach the later insertion and backward walks the earlier one.
    expect(out).toEqual([
      "main#r",
      "p#a",
      "b#a1",
      "p#b",
      "b#b1",
      "i#b2",
      "y#y",
      "p#c",
      "p#d",
      "p#d",
      "p#c",
      "y#y",
      "i#b2",
      "b#b1",
      "p#b",
      "x#x",
    ]);
    window.close();
  });

  it("NodeIterator resumes from the root when innerHTML replaces the root's children", () => {
    // Given: a reference inside the root's children.
    const { window, document, root, label, steps } = mutationFixture();
    const iterator = document.createNodeIterator(root, window.NodeFilter.SHOW_ELEMENT);
    const out = steps(() => iterator.nextNode(), 4);
    // When: innerHTML replaces them.
    root.innerHTML = '<s id="s1"></s><s id="s2"></s>';
    out.push(label(iterator.referenceNode), String(iterator.pointerBeforeReferenceNode));
    out.push(...steps(() => iterator.nextNode(), 3));
    // Then: the cursor moves to the root and walks the new children.
    expect(out).toEqual([
      "main#r",
      "p#a",
      "b#a1",
      "p#b",
      "main#r",
      "false",
      "s#s1",
      "s#s2",
      "null",
    ]);
    window.close();
  });

  it("NodeIterator resumes from the root when replaceChildren replaces the root's children", () => {
    // Given: a reference inside the root's children.
    const { window, document, root, named, label, steps } = mutationFixture();
    const iterator = document.createNodeIterator(root, window.NodeFilter.SHOW_ELEMENT);
    const out = steps(() => iterator.nextNode(), 4);
    // When: replaceChildren replaces them.
    root.replaceChildren(named("s1"), named("s2"));
    out.push(label(iterator.referenceNode), String(iterator.pointerBeforeReferenceNode));
    out.push(...steps(() => iterator.nextNode(), 3));
    // Then: the cursor moves to the root and walks the new children.
    expect(out).toEqual([
      "main#r",
      "p#a",
      "b#a1",
      "p#b",
      "main#r",
      "false",
      "s#s1",
      "s#s2",
      "null",
    ]);
    window.close();
  });

  it("NodeIterator continues when its filter removes the node it is given", () => {
    // Given: a filter that removes every <b> it sees.
    const { window, document, root, steps } = mutationFixture();
    const iterator = document.createNodeIterator(root, window.NodeFilter.SHOW_ELEMENT, (node) => {
      if (node.nodeName === "B") node.parentNode?.removeChild(node);
      return window.NodeFilter.FILTER_ACCEPT;
    });
    // When: the iterator walks forward and back.
    const out = [
      ...steps(() => iterator.nextNode(), 7),
      ...steps(() => iterator.previousNode(), 6),
    ];
    out.push(root.innerHTML);
    // Then: removed nodes are returned once and then skipped.
    expect(out).toEqual([
      "main#r",
      "p#a",
      "b#a1",
      "p#b",
      "b#b1",
      "i#b2",
      "p#c",
      "p#c",
      "i#b2",
      "p#b",
      "p#a",
      "main#r",
      "null",
      '<p id="a"></p><p id="b"><i id="b2"></i></p><p id="c"></p><p id="d"></p>',
    ]);
    window.close();
  });

  it("NodeIterator continues when its filter removes the next sibling", () => {
    // Given: a filter that removes the element after each paragraph.
    const { window, document, root, steps } = mutationFixture();
    const iterator = document.createNodeIterator(root, window.NodeFilter.SHOW_ELEMENT, (node) => {
      if (node instanceof window.Element && node.localName === "p")
        node.nextElementSibling?.remove();
      return window.NodeFilter.FILTER_ACCEPT;
    });
    // When: the iterator walks forward and back.
    const out = [
      ...steps(() => iterator.nextNode(), 6),
      ...steps(() => iterator.previousNode(), 5),
    ];
    out.push(root.innerHTML);
    // Then: removed siblings are never visited.
    expect(out).toEqual([
      "main#r",
      "p#a",
      "b#a1",
      "p#c",
      "null",
      "null",
      "p#c",
      "b#a1",
      "p#a",
      "main#r",
      "null",
      '<p id="a"><b id="a1"></b></p>',
    ]);
    window.close();
  });

  it("NodeIterator continues when its filter moves the current node under a later parent", () => {
    // Given: a filter that moves the first <b> into the last paragraph.
    const { window, document, root, byId, steps } = mutationFixture();
    const last = byId("d");
    const iterator = document.createNodeIterator(root, window.NodeFilter.SHOW_ELEMENT, (node) => {
      if (node instanceof window.Element && node.id === "a1") last.append(node);
      return window.NodeFilter.FILTER_ACCEPT;
    });
    // When: the iterator walks forward and back.
    const out = [
      ...steps(() => iterator.nextNode(), 8),
      ...steps(() => iterator.previousNode(), 8),
    ];
    out.push(root.innerHTML);
    // Then: the moved node is returned where it was found and not again at its new place.
    expect(out).toEqual([
      "main#r",
      "p#a",
      "b#a1",
      "p#b",
      "b#b1",
      "i#b2",
      "p#c",
      "p#d",
      "p#d",
      "p#c",
      "i#b2",
      "b#b1",
      "p#b",
      "p#a",
      "main#r",
      "null",
      '<p id="a"></p><p id="b"><b id="b1"></b><i id="b2"></i></p><p id="c"></p><p id="d"><b id="a1"></b></p>',
    ]);
    window.close();
  });

  it("NodeIterator keeps its state when its filter throws", () => {
    // Given: a filter that can be armed to throw on the second paragraph.
    const { window, document, root, label, steps } = mutationFixture();
    let isArmed = false;
    const iterator = document.createNodeIterator(root, window.NodeFilter.SHOW_ELEMENT, (node) => {
      if (isArmed && node instanceof window.Element && node.id === "b") throw new Error("boom");
      return window.NodeFilter.FILTER_ACCEPT;
    });
    const out = steps(() => iterator.nextNode(), 3);
    // When: the armed filter throws during a step.
    isArmed = true;
    expect(() => iterator.nextNode()).toThrow("boom");
    out.push(label(iterator.referenceNode), String(iterator.pointerBeforeReferenceNode));
    isArmed = false;
    out.push(...steps(() => iterator.nextNode(), 2));
    // Then: the reference is unchanged and the next step retries the same node.
    expect(out).toEqual(["main#r", "p#a", "b#a1", "b#a1", "false", "p#b", "b#b1"]);
    window.close();
  });

  it("NodeIterator rejects a re-entrant nextNode from its filter", () => {
    // Given: a filter that calls nextNode on its own iterator.
    const { window, document, root, steps } = mutationFixture();
    let inner = "not called";
    const iterator = document.createNodeIterator(root, window.NodeFilter.SHOW_ELEMENT, (node) => {
      if (node instanceof window.Element && node.id === "a") {
        try {
          iterator.nextNode();
        } catch (error) {
          inner = error instanceof Error ? error.name : String(error);
        }
      }
      return window.NodeFilter.FILTER_ACCEPT;
    });
    // When: the outer walk reaches that node.
    const out = steps(() => iterator.nextNode(), 2);
    // Then: the inner call fails with InvalidStateError and the outer call still returns the node.
    // jsdom's next outer call then throws a TypeError from its cleared reference; that step is not compared.
    expect([...out, inner]).toEqual(["main#r", "p#a", "InvalidStateError"]);
    window.close();
  });

  it("TreeWalker steps from a currentNode set outside its root", () => {
    // Given: a walker rooted at the second paragraph.
    const { window, document, byId, label } = mutationFixture();
    const walker = document.createTreeWalker(byId("b"), window.NodeFilter.SHOW_ELEMENT);
    // When: currentNode is set to nodes outside the root and the walker steps.
    walker.currentNode = byId("c");
    const out = [label(walker.nextNode()), label(walker.currentNode)];
    walker.currentNode = byId("a1");
    out.push(label(walker.nextNode()), label(walker.nextNode()), label(walker.nextNode()));
    walker.currentNode = byId("d");
    out.push(
      label(walker.previousNode()),
      label(walker.parentNode()),
      label(walker.previousSibling()),
    );
    walker.currentNode = byId("a");
    out.push(label(walker.nextSibling()), label(walker.nextSibling()), label(walker.parentNode()));
    // Then: each step follows jsdom's tree order from the outside node.
    expect(out).toEqual([
      "p#d",
      "p#d",
      "p#b",
      "b#b1",
      "i#b2",
      "p#c",
      "main#r",
      "null",
      "p#b",
      "null",
      "null",
    ]);
    window.close();
  });

  it("TreeWalker keeps walking after its currentNode is detached", () => {
    // Given: a walker positioned inside the second paragraph.
    const { window, document, root, byId, label, steps } = mutationFixture();
    const walker = document.createTreeWalker(root, window.NodeFilter.SHOW_ELEMENT);
    const out = steps(() => walker.nextNode(), 4);
    const detached = byId("b1");
    // When: the paragraph holding the current node is removed.
    byId("b").remove();
    out.push(
      label(walker.currentNode),
      ...steps(() => walker.nextNode(), 2),
      label(walker.currentNode),
    );
    out.push(label(walker.parentNode()), label(walker.previousNode()), label(walker.nextSibling()));
    walker.currentNode = detached;
    out.push(label(walker.previousSibling()), label(walker.nextSibling()));
    out.push(label(walker.parentNode()), label(walker.firstChild()));
    // Then: the walker moves within the detached subtree as jsdom does.
    expect(out).toEqual([
      "p#a",
      "b#a1",
      "p#b",
      "b#b1",
      "b#b1",
      "i#b2",
      "null",
      "i#b2",
      "p#b",
      "null",
      "null",
      "null",
      "i#b2",
      "p#b",
      "b#b1",
    ]);
    window.close();
  });

  it("TreeWalker finds its way when an ancestor of the current node moves", () => {
    // Given: a walker positioned inside the first paragraph.
    const { window, document, root, byId, label, steps } = mutationFixture();
    const walker = document.createTreeWalker(root, window.NodeFilter.SHOW_ELEMENT);
    const out = steps(() => walker.nextNode(), 2);
    // When: that paragraph moves later among its siblings, and later the last one moves first.
    byId("c").before(byId("a"));
    out.push(label(walker.nextNode()), label(walker.parentNode()), label(walker.nextSibling()));
    out.push(label(walker.previousSibling()), label(walker.previousSibling()));
    walker.currentNode = byId("a1");
    root.prepend(byId("d"));
    out.push(label(walker.parentNode()), label(walker.previousSibling()));
    out.push(
      label(walker.previousNode()),
      label(walker.previousNode()),
      ...steps(() => walker.nextNode(), 7),
    );
    // Then: every step uses the nodes' current positions.
    expect(out).toEqual([
      "p#a",
      "b#a1",
      "p#c",
      "main#r",
      "null",
      "null",
      "null",
      "p#a",
      "p#b",
      "p#d",
      "main#r",
      "p#d",
      "p#b",
      "b#b1",
      "i#b2",
      "p#a",
      "b#a1",
      "p#c",
    ]);
    window.close();
  });

  it("TreeWalker reaches siblings appended ahead of it", () => {
    // Given: a walker over a root with one paragraph.
    const { window, document, root, label, steps } = mutationFixture(
      '<main id="r"><p id="p0"></p></main>',
    );
    const walker = document.createTreeWalker(root, window.NodeFilter.SHOW_ELEMENT);
    const out: string[] = [];
    // When: a paragraph is appended after each of the first three steps.
    for (let step = 1; step <= 5; step++) {
      out.push(label(walker.nextNode()));
      if (step < 4) root.append(Object.assign(document.createElement("p"), { id: `p${step}` }));
    }
    out.push(...steps(() => walker.previousNode(), 5), ...steps(() => walker.previousSibling(), 1));
    walker.currentNode = root.firstChild ?? root;
    out.push(...steps(() => walker.nextSibling(), 5));
    // Then: every appended paragraph is visited in order.
    expect(out).toEqual([
      "p#p0",
      "p#p1",
      "p#p2",
      "p#p3",
      "null",
      "p#p2",
      "p#p1",
      "p#p0",
      "main#r",
      "null",
      "null",
      "p#p1",
      "p#p2",
      "p#p3",
      "null",
      "null",
    ]);
    window.close();
  });

  it("NodeIterator reaches siblings appended ahead of it", () => {
    // Given: an iterator over a root with one paragraph.
    const { window, document, root, label, steps } = mutationFixture(
      '<main id="r"><p id="p0"></p></main>',
    );
    const iterator = document.createNodeIterator(root, window.NodeFilter.SHOW_ELEMENT);
    const out: string[] = [];
    // When: a paragraph is appended after each of the first three steps.
    for (let step = 1; step <= 6; step++) {
      out.push(label(iterator.nextNode()));
      if (step < 4) root.append(Object.assign(document.createElement("p"), { id: `p${step}` }));
    }
    out.push(...steps(() => iterator.previousNode(), 6));
    // Then: every appended paragraph is visited in order, both ways.
    expect(out).toEqual([
      "main#r",
      "p#p0",
      "p#p1",
      "p#p2",
      "p#p3",
      "null",
      "p#p3",
      "p#p2",
      "p#p1",
      "p#p0",
      "main#r",
      "null",
    ]);
    window.close();
  });
});
