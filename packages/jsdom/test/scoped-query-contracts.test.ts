// Runs the same mutations on RunDOM and the installed jsdom, so remembered query results and the query index that survive unrelated attribute writes never answer stale.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { expectLinear } from "./scaling.js";
import { elementsWithin, structureChanges, type StructurePool } from "./structure-steps.js";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Document = Window["document"];
type Element = InstanceType<Window["Element"]>;
type HTMLElement = InstanceType<Window["HTMLElement"]>;

const XLINK = "http://www.w3.org/1999/xlink";

// Standards mode keeps id and class matching case-sensitive; quirks-mode matching has its own block below.
const fixture = `<!doctype html><body>
<ul id=u><li id=l1 class=a data-x=1>one</li><li id=l2 class="a b" data-x=A aria-expanded=true></li><li id=l3 title=t>three</li></ul>
<div id=d><p id=p1 class=b>text</p><p id=p2 data-x=2><span id=s1 aria-expanded=false></span></p></div>
<form id=f><input id=i1 required><input id=i2 type=checkbox checked><input id=i3 disabled data-x=1></form>
<svg id=g viewBox="0 0 1 1"><a id=ga></a></svg>
</body>`;

/** Held and re-run by string, so each read after the first can be answered by a remembered result. */
const selectors = [
  "[data-x]",
  '[data-x="1"]',
  ":not([data-x])",
  "li:not([data-x])",
  ":has([data-x])",
  ':has(> [aria-expanded="true"])',
  "[DATA-X]",
  "[Data-X='a' i]",
  '[data-x="a" i]',
  '[data-x="a" s]',
  '[data-x="A" s]',
  "[class~=a]",
  "[id=a]",
  "#a",
  ".a",
  "li.b",
  "li:empty",
  "p:empty",
  ":checked",
  ":disabled",
  ":required",
  "input:not(:required)",
  "li:nth-child(2)",
  "li:nth-child(odd)[data-x]",
  ":is(li, p)[data-x]",
  ":where([aria-expanded])",
  "li[data-x], p.b",
  "[title]",
  "[style]",
  "[hidden]",
  "[href]",
  "[aria-expanded=true]",
  "ul > li.a + li",
  "[viewBox]",
  "[viewbox]",
  "svg [data-x]",
  "[*|data-x]",
  "[*|href]",
  '[*|href="#"]',
];

interface Scene {
  readonly window: Window;
  readonly document: Document;
  /** Another document of the same Window. */
  readonly other: Document;
  /** Another Window's document. */
  readonly foreign: Document;
  readonly byId: (id: string) => HTMLElement;
  /** Every selector's answers from the document, a held list and held probes. */
  readonly read: () => unknown;
  /** Adds a value to the compared log. */
  readonly note: (value: unknown) => void;
}

/** Labels elements by first sight, so equal histories label equally in both implementations. */
function labeller(): (node: unknown) => unknown {
  const serials = new WeakMap<object, string>();
  let next = 0;
  return (node) => {
    if (node === null || node === undefined) return null;
    if (typeof node !== "object") return node;
    let serial = serials.get(node);
    if (serial === undefined) {
      serial = `${String(Reflect.get(node, "localName"))}${next++}`;
      serials.set(node, serial);
    }
    return serial;
  };
}

/** Visits element descendants through sibling pointers, which no query serves. */
function elementsUnder(root: Element): Element[] {
  const found: Element[] = [];
  const pending: Element[] = [root];
  while (pending.length) {
    const node = pending.pop();
    if (!node) break;
    found.push(node);
    const children: Element[] = [];
    for (let child = node.firstElementChild; child; child = child.nextElementSibling)
      children.push(child);
    pending.push(...children.reverse());
  }
  return found;
}

/** An implementation's error as a comparable value, since messages differ between them. */
const attempt = (run: () => unknown): unknown => {
  try {
    return run();
  } catch (error) {
    return `throws ${error instanceof Error ? error.name : String(error)}`;
  }
};

/** Answers `selector` through all four entry points from the given roots and probes. */
function answers(
  selector: string,
  roots: readonly (Document | Element)[],
  probes: readonly Element[],
  label: (node: unknown) => unknown,
): unknown {
  return [
    // A result is remembered per selector string for one root, and a first-match query may reuse
    // an all-matches result. So each root gets its own spelling (leading spaces) and asks for all
    // matches first: every read after the first is then answered from a remembered result.
    roots.map((root, index) => {
      const spelling = " ".repeat(index) + selector;
      return [
        attempt(() => Array.from(root.querySelectorAll(spelling), label)),
        attempt(() => label(root.querySelector(spelling))),
      ];
    }),
    probes.map((probe) => [
      attempt(() => probe.matches(selector)),
      attempt(() => label(probe.closest(selector))),
    ]),
  ];
}

/** Runs `script` against a fresh document whose selectors were all answered once, logging each read. */
function trace(
  Constructor: typeof JSDOM,
  script: (scene: Scene) => void,
  markup = fixture,
  options: { contentType?: string } = {},
  pool: readonly string[] = selectors,
): unknown[] {
  const { window } = new Constructor(markup, options);
  const foreignWindow = new Constructor("<!doctype html><body></body>").window;
  try {
    const document = window.document;
    const label = labeller();
    if (document.documentElement) elementsUnder(document.documentElement).forEach(label);
    const byId = (id: string): HTMLElement => {
      const found = document.getElementById(id);
      if (!found) throw new Error(`Expected #${id}`);
      return found as HTMLElement;
    };
    // Held roots and probes keep being queried after they move or leave the document.
    const held = document.querySelector("#u, root");
    const probes = ["l1", "l2", "p2", "i3", "ga", "x1", "x2"].flatMap((id) => {
      const found = document.getElementById(id);
      return found ? [found] : [];
    });
    const roots = held ? [document, held] : [document];
    const read = (): unknown =>
      pool.map((selector) => [selector, answers(selector, roots, probes, label)]);
    const other = window.document.implementation.createHTMLDocument("other");
    const log: unknown[] = [read()];
    const note = (value: unknown): void => void log.push(value);
    script({ window, document, other, foreign: foreignWindow.document, byId, read, note });
    log.push(read());
    return log;
  } finally {
    foreignWindow.close();
    window.close();
  }
}

/** Asserts RunDOM's trace of `script` equals jsdom's, naming the first differing read. */
function expectSameAsJsdom(
  script: (scene: Scene) => void,
  markup?: string,
  options?: { contentType?: string },
  pool?: readonly string[],
): void {
  const ours = trace(JSDOM, script, markup, options, pool);
  const theirs = trace(reference.JSDOM, script, markup, options, pool);
  expect(firstDifference(ours, theirs)).toEqual(null);
}

/** The first differing entry of two logs, down to the selector, or null when they are equal. */
function firstDifference(ours: readonly unknown[], theirs: readonly unknown[]): unknown {
  for (let index = 0; index < Math.max(ours.length, theirs.length); index++) {
    const left = ours[index];
    const right = theirs[index];
    if (JSON.stringify(left) === JSON.stringify(right)) continue;
    if (Array.isArray(left) && Array.isArray(right))
      for (let entry = 0; entry < Math.max(left.length, right.length); entry++)
        if (JSON.stringify(left[entry]) !== JSON.stringify(right[entry]))
          return { read: index, ours: left[entry], jsdom: right[entry] };
    return { read: index, ours: left, jsdom: right };
  }
  return null;
}

const bodyOf = (document: Document): HTMLElement => {
  if (!document.body) throw new Error("Expected a body");
  return document.body;
};

const firstText = (scene: Scene, id: string) => {
  const node = scene.byId(id).firstChild;
  if (!(node instanceof scene.window.Text)) throw new Error(`Expected text in #${id}`);
  return node;
};

const input = (scene: Scene, id: string) => {
  const node = scene.byId(id);
  if (!(node instanceof scene.window.HTMLInputElement)) throw new Error(`Expected input #${id}`);
  return node;
};

/** Every way of writing an attribute, plus the structure and text edits remembered results read. */
const mutationPaths: Record<string, (scene: Scene) => void> = {
  "setAttribute data-x (add)": (s) => s.byId("l3").setAttribute("data-x", "1"),
  "setAttribute data-x (change)": (s) => s.byId("l1").setAttribute("data-x", "2"),
  "setAttribute data-x (change case)": (s) => s.byId("l1").setAttribute("data-x", "a"),
  "setAttribute data-x (same value)": (s) => s.byId("l1").setAttribute("data-x", "1"),
  "removeAttribute data-x": (s) => s.byId("l1").removeAttribute("data-x"),
  "setAttribute DATA-X uppercase (add)": (s) => s.byId("l3").setAttribute("DATA-X", "a"),
  "setAttribute DATA-X uppercase (change)": (s) => s.byId("l2").setAttribute("DATA-X", "1"),
  "setAttribute DATA-X on an svg element": (s) => s.byId("ga").setAttribute("DATA-X", "1"),
  "setAttribute data-x on an svg element": (s) => s.byId("ga").setAttribute("data-x", "1"),
  "setAttribute viewBox (change)": (s) => s.byId("g").setAttribute("viewBox", "0 0 2 2"),
  "removeAttribute viewBox": (s) => s.byId("g").removeAttribute("viewBox"),
  "setAttribute data-y (unreferenced)": (s) => s.byId("l1").setAttribute("data-y", "1"),
  "setAttribute aria-expanded (change)": (s) => s.byId("l2").setAttribute("aria-expanded", "false"),
  "setAttribute aria-expanded under p": (s) => s.byId("s1").setAttribute("aria-expanded", "true"),
  "setAttribute title (change)": (s) => s.byId("l3").setAttribute("title", "u"),
  "setAttribute class (change)": (s) => s.byId("l1").setAttribute("class", "b"),
  "setAttribute id a": (s) => s.byId("l3").setAttribute("id", "a"),
  "el.id =": (s) => (s.byId("p1").id = "a"),
  "el.className =": (s) => (s.byId("l3").className = "a b"),
  "classList.add": (s) => s.byId("l3").classList.add("a"),
  "classList.remove": (s) => s.byId("l1").classList.remove("a"),
  "classList.toggle": (s) => s.byId("l2").classList.toggle("b"),
  "classList.replace": (s) => s.byId("l2").classList.replace("a", "c"),
  "dataset.x = (add)": (s) => (s.byId("l3").dataset.x = "1"),
  "dataset.x = (change)": (s) => (s.byId("l1").dataset.x = "a"),
  "delete dataset.x": (s) => void delete s.byId("l1").dataset.x,
  "style.color =": (s) => (s.byId("l1").style.color = "red"),
  "style.color = (again)": (s) => {
    s.byId("l1").style.color = "red";
    s.note(s.read());
    s.byId("l1").style.color = "blue";
  },
  "attr.value = data-x": (s) => {
    const attr = s.byId("l1").getAttributeNode("data-x");
    if (attr) attr.value = "A";
  },
  "attr.value = class": (s) => {
    const attr = s.byId("l2").getAttributeNode("class");
    if (attr) attr.value = "b";
  },
  "toggleAttribute hidden": (s) => s.byId("l1").toggleAttribute("hidden"),
  "toggleAttribute data-x off": (s) => s.byId("l2").toggleAttribute("data-x"),
  "removeAttributeNode data-x": (s) => {
    const node = s.byId("p2");
    const attr = node.getAttributeNode("data-x");
    if (attr) node.removeAttributeNode(attr);
  },
  "setAttributeNode data-x": (s) => {
    const attr = s.document.createAttribute("data-x");
    attr.value = "1";
    s.byId("l3").setAttributeNode(attr);
  },
  "setAttributeNS xlink:href on svg a": (s) =>
    s.byId("ga").setAttributeNS(XLINK, "xlink:href", "#"),
  "setAttributeNS xlink:href on li": (s) => s.byId("l1").setAttributeNS(XLINK, "xlink:href", "#"),
  "setAttributeNS p:data-x": (s) => s.byId("l3").setAttributeNS("urn:x", "p:data-x", "1"),
  "setAttributeNS p:class": (s) => s.byId("l3").setAttributeNS("urn:x", "p:class", "a"),
  "setAttributeNS p:id": (s) => s.byId("l3").setAttributeNS("urn:x", "p:id", "a"),
  "setAttributeNS null data-x": (s) => s.byId("l3").setAttributeNS(null, "data-x", "1"),
  "setAttributeNS xlink:href (change)": (s) => {
    s.byId("ga").setAttributeNS(XLINK, "xlink:href", "#");
    s.note(s.read());
    s.byId("ga").setAttributeNS(XLINK, "xlink:href", "#b");
  },
  "removeAttributeNS xlink:href": (s) => {
    s.byId("ga").setAttributeNS(XLINK, "xlink:href", "#");
    s.note(s.read());
    s.byId("ga").removeAttributeNS(XLINK, "href");
  },
  "removeAttribute required": (s) => s.byId("i1").removeAttribute("required"),
  "toggleAttribute disabled": (s) => s.byId("i3").toggleAttribute("disabled"),
  "removeAttribute checked": (s) => s.byId("i2").removeAttribute("checked"),
  "input.checked = false": (s) => (input(s, "i2").checked = false),
  "input.required = true": (s) => (input(s, "i3").required = true),
  "hidden =": (s) => (s.byId("l3").hidden = true),
  "text emptied": (s) => (firstText(s, "l1").data = ""),
  "text added to an empty element": (s) => s.byId("l2").append("x"),
  "text changed, staying non-empty": (s) => (firstText(s, "p1").data = "other"),
  "textContent cleared": (s) => (s.byId("p1").textContent = ""),
  "appendChild with data-x": (s) =>
    s.byId("u").appendChild(s.document.createElement("li")).setAttribute("data-x", "1"),
  "insertBefore shifts nth-child": (s) =>
    s.byId("u").insertBefore(s.document.createElement("li"), s.byId("l1")),
  "remove a match": (s) => s.byId("l2").remove(),
  "innerHTML =": (s) => (s.byId("d").innerHTML = "<p class=a data-x=1></p><p></p>"),
  "move into another document and back": (s) => {
    const list = s.byId("u");
    bodyOf(s.other).append(list);
    list.firstElementChild?.setAttribute("data-x", "9");
    s.note(s.read());
    bodyOf(s.document).append(list);
    list.firstElementChild?.setAttribute("data-x", "1");
  },
  "adoptNode into another document": (s) => s.other.adoptNode(s.byId("d")),
  "move into another Window": (s) => bodyOf(s.foreign).append(s.byId("u")),
  "move into another Window, edit, and back": (s) => {
    const list = s.byId("u");
    bodyOf(s.foreign).append(list);
    list.firstElementChild?.setAttribute("data-x", "a");
    list.lastElementChild?.classList.add("a");
    s.note(s.read());
    bodyOf(s.document).prepend(list);
    list.firstElementChild?.setAttribute("data-x", "2");
  },
  "adopt a detached root into another Window, edit, and adopt back": (s) => {
    const list = s.byId("u");
    list.remove();
    s.note(s.read());
    s.foreign.adoptNode(list);
    list.firstElementChild?.setAttribute("data-x", "z");
    list.append(s.foreign.createElement("li"));
    s.document.adoptNode(list);
    s.note(s.read());
    list.firstElementChild?.removeAttribute("data-x");
  },
  "value changes back and forth with reads between": (s) => {
    const node = s.byId("l1");
    for (const value of ["2", "1", "a", "A", "1"]) {
      node.setAttribute("data-x", value);
      s.note(s.read());
    }
  },
};

describe("scoped invalidation of remembered query results", () => {
  // Given: every selector answered once. When: the path runs. Then: every answer equals jsdom's.
  // A remembered result kept across a write it reads, or a query index kept across a bucket
  // change, answers stale here.
  it.each(Object.keys(mutationPaths))("should match jsdom after %s", (name) => {
    const path = mutationPaths[name];
    if (!path) throw new Error(`Unknown path ${name}`);
    expectSameAsJsdom(path);
  });

  it("should match jsdom when every path runs in sequence with reads between", () => {
    // Given: one document. When: every path runs in turn, each followed by a read. Then: reads match.
    expectSameAsJsdom((scene) => {
      for (const path of Object.values(mutationPaths)) {
        try {
          path(scene);
        } catch {
          // Earlier paths can remove what a later path needs; both implementations skip it alike.
        }
        scene.note(scene.read());
      }
    });
  });
});

const xml = `<root xmlns:xl="${XLINK}"><item id="x1" data-x="1" DATA-Y="2"/><item id="x2" class="a"><Item/></item><item/></root>`;
const xmlSelectors = [
  "[data-x]",
  "[DATA-X]",
  "[DATA-Y]",
  "[data-y]",
  "[data-y='2' i]",
  "item",
  "Item",
  ".a",
  "#a",
  "[id=a]",
  ":not([DATA-Y])",
  ":has([data-y])",
  "item:empty",
  "[href]",
];
const xmlPaths: Record<string, (scene: Scene) => void> = {
  "setAttribute DATA-X (add)": (s) => s.byId("x2").setAttribute("DATA-X", "1"),
  "setAttribute data-y (add, other case)": (s) => s.byId("x1").setAttribute("data-y", "3"),
  "setAttribute DATA-Y (change)": (s) => s.byId("x1").setAttribute("DATA-Y", "4"),
  "removeAttribute DATA-Y": (s) => s.byId("x1").removeAttribute("DATA-Y"),
  "removeAttribute data-y (absent case)": (s) => s.byId("x1").removeAttribute("data-y"),
  "setAttribute data-x (change)": (s) => s.byId("x1").setAttribute("data-x", "2"),
  "setAttribute class": (s) => s.byId("x1").setAttribute("class", "a"),
  "setAttribute id a": (s) => s.byId("x2").setAttribute("id", "a"),
  "setAttributeNS xlink:href": (s) => s.byId("x2").setAttributeNS(XLINK, "xl:href", "#"),
  "append a child": (s) => s.byId("x1").append(s.document.createElementNS(null, "Item")),
  "case changes with reads between": (s) => {
    const node = s.byId("x2");
    for (const name of ["data-y", "DATA-Y", "Data-Y"]) {
      node.setAttribute(name, "2");
      s.note(s.read());
      node.removeAttribute(name);
      s.note(s.read());
    }
  },
};

describe("scoped invalidation of remembered query results in XML documents", () => {
  // Attribute names keep their case in XML, so a write to one case must not be mistaken for another.
  it.each(Object.keys(xmlPaths))("should match jsdom after %s", (name) => {
    // Given: an XML document with every selector answered. When: the path runs. Then: answers match.
    const path = xmlPaths[name];
    if (!path) throw new Error(`Unknown path ${name}`);
    expectSameAsJsdom(path, xml, { contentType: "application/xml" }, xmlSelectors);
  });
});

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

const attributeNames = [
  "data-x",
  "DATA-X",
  "data-y",
  "aria-expanded",
  "class",
  "id",
  "title",
  "hidden",
  "required",
  "disabled",
  "checked",
];
const attributeValues = ["", "1", "2", "a", "A", "true", "a b", "b"];
const tagNames = ["li", "p", "span", "input", "div"];
const snippets = [
  "<li class=a data-x=1>a</li><li>b</li>",
  "<p data-x=A aria-expanded=true></p>",
  "<input required><input type=checkbox checked data-x=2>",
  "text only",
  "",
];

/** One random step: an attribute write by any route, a structure or text edit, or a move. */
function randomStep(
  scene: Scene,
  next: (limit: number) => number,
  held: readonly Element[],
): Element {
  const pick = <T>(items: readonly T[]): T => {
    const item = items[next(items.length)];
    if (item === undefined) throw new Error("Expected a non-empty choice");
    return item;
  };
  const roots = [scene.document, scene.other, scene.foreign]
    .map((document) => document.body)
    .filter((body): body is HTMLElement => body !== null);
  const all = roots.flatMap(elementsUnder).filter((node) => !roots.includes(node as HTMLElement));
  // Most targets live in the queried document, so most writes reach a remembered result.
  const local = elementsUnder(bodyOf(scene.document)).slice(1);
  const target =
    local.length && next(4) ? pick(local) : all.length && next(2) ? pick(all) : pick(held);
  const document = target.ownerDocument ?? scene.document;
  const name = pick(attributeNames);
  const value = pick(attributeValues);
  switch (next(14)) {
    case 0:
    case 1:
    case 2:
      target.setAttribute(name, value);
      break;
    case 3:
      target.removeAttribute(name);
      break;
    case 4:
      target.toggleAttribute(name);
      break;
    case 5:
      target.classList.toggle(pick(["a", "b"]));
      break;
    case 6:
      if ("dataset" in target) {
        const dataset = (target as HTMLElement).dataset;
        if (next(3)) dataset.x = value;
        else delete dataset.x;
      }
      break;
    case 7:
      target.setAttributeNS(
        next(2) ? XLINK : "urn:x",
        pick(["p:href", "p:data-x", "p:class"]),
        value,
      );
      break;
    case 8: {
      const node = document.createElement(pick(tagNames));
      if (next(2)) node.setAttribute(name, value);
      if (next(2)) target.append(node);
      else target.before(node);
      break;
    }
    case 9:
      target.remove();
      break;
    case 10: {
      const parent = pick([...roots, ...all, ...held]);
      if (!target.contains(parent)) parent.insertBefore(target, next(2) ? parent.firstChild : null);
      break;
    }
    case 11:
      target.innerHTML = pick(snippets);
      break;
    case 12: {
      const text = target.firstChild;
      if (text && text.nodeType === 3 && "data" in text) text.data = pick(["", "t"]);
      else target.append(pick(["", "t"]));
      break;
    }
    default:
      // Refills a document that random removals have emptied.
      if (local.length < 20)
        bodyOf(scene.document).insertAdjacentHTML("beforeend", snippets.join(""));
      else if (target.parentNode) target.style.color = pick(["red", "blue"]);
  }
  return target;
}

describe("scoped invalidation of remembered query results under random mutation", () => {
  it("should match jsdom after every one of 4,000 random mutations", () => {
    // Given: a document, another document and another Window, with a fixed pool of selectors.
    // When: random attribute, class, dataset, namespaced, structure, text and cross-realm edits run,
    // each followed by six selectors from the pool answered through every entry point.
    // Then: every answer equals jsdom's, step by step.
    const run = (Constructor: typeof JSDOM): unknown[] => {
      const steps: unknown[] = [];
      trace(
        Constructor,
        (scene) => {
          const next = random(0xa34);
          const label = labeller();
          const held = ["u", "d", "f"].map(scene.byId);
          for (let step = 0; step < 4_000; step++) {
            let error = "";
            let target: Element | undefined;
            try {
              target = randomStep(scene, next, held);
            } catch (cause) {
              error = cause instanceof Error ? cause.name : String(cause);
            }
            const roots = [scene.document, ...held.slice(0, 1)];
            const probes = target ? [target] : [];
            const reads: unknown[] = [];
            for (let read = 0; read < 6; read++) {
              const selector = selectors[next(selectors.length)] ?? "*";
              reads.push([selector, answers(selector, roots, probes, label)]);
            }
            steps.push([error, reads]);
          }
        },
        fixture,
        {},
        [],
      );
      return steps;
    };
    const ours = run(JSDOM);
    const theirs = run(reference.JSDOM);
    const first = ours.findIndex(
      (step, index) => JSON.stringify(step) !== JSON.stringify(theirs[index]),
    );
    expect(first === -1 ? null : [first, ours[first]]).toEqual(
      first === -1 ? null : [first, theirs[first]],
    );
    expect(ours.length).toBe(theirs.length);
  }, 120_000);
});

// Enough elements that RunDOM builds and keeps a query index for the document and the held list.
const indexedFixture = `<!doctype html><body><ul id=u>${Array.from(
  { length: 150 },
  (_, index) =>
    `<li id=r${index % 140} class=${index % 3 ? "b" : "a"} data-testid=${index % 5 ? "y" : "x"}>` +
    `<span>${index}</span></li>`,
).join("")}</ul><section id=s>${"<p class=a></p>".repeat(20)}</section></body>`;

/** Selectors the query index can narrow, plus combinators and one it cannot. */
const indexedSelectors = [
  ".a",
  ".b",
  "li",
  "p",
  "span",
  "div",
  '[data-testid="x"]',
  "[data-testid]",
  "li.a",
  "#u > .a",
  "section .b",
  "#r5",
  "#r5.a",
  "div li.b",
  "li:not(.a) span",
];

const indexedPool: StructurePool = {
  snippets: [
    `<li class=a data-testid=x id=r5><span></span></li><p class=b></p>`,
    `<div class="a b"><li data-testid=y></li></div>`,
    `<span class=a></span>text`,
    "",
  ],
  decorate: (element, next) => {
    if (next(3)) element.className = ["a", "b", "a b"][next(3)] ?? "";
    if (next(2)) element.setAttribute("data-testid", next(2) ? "x" : "y");
    if (!next(4)) element.id = `r${next(8)}`;
  },
};

describe("query index after every kind of structure change", () => {
  const kinds = Object.keys(structureChanges({} as never, indexedPool));
  for (const kind of kinds) {
    it(`should match jsdom after ${kind} near the start, middle and end`, () => {
      // Given: a document large enough to keep a query index, with every selector answered once.
      // When: the same kind of structure change hits an early, a middle and a late element.
      // Then: every selector answers like jsdom after each change.
      expectSameAsJsdom(
        (scene) => {
          const next = random(kind.length);
          const change = structureChanges(scene, indexedPool)[kind];
          for (const id of ["r1", "r70", "r139"]) {
            const target = scene.document.getElementById(id);
            if (!target) continue;
            try {
              change?.(target, next);
              scene.note("ok");
            } catch (cause) {
              scene.note(cause instanceof Error ? cause.name : String(cause));
            }
            scene.note(scene.read());
          }
        },
        indexedFixture,
        {},
        indexedSelectors,
      );
    });
  }

  it("should match jsdom after every one of 3,000 random structure changes", () => {
    // Given: the indexed document, another document and another Window.
    // When: random structure changes of every kind run, each followed by six selectors.
    // Then: every answer equals jsdom's, step by step.
    const run = (Constructor: typeof JSDOM): unknown[] => {
      const steps: unknown[] = [];
      trace(
        Constructor,
        (scene) => {
          const next = random(0x5e1);
          const label = labeller();
          const changes = Object.values(structureChanges(scene, indexedPool));
          const held = scene.byId("u");
          for (let step = 0; step < 3_000; step++) {
            const local = elementsWithin(bodyOf(scene.document));
            if (local.length < 140)
              bodyOf(scene.document).insertAdjacentHTML("beforeend", indexedFixture);
            const target = local[next(local.length)] ?? held;
            let error = "";
            try {
              changes[next(changes.length)]?.(target, next);
            } catch (cause) {
              error = cause instanceof Error ? cause.name : String(cause);
            }
            const reads: unknown[] = [];
            for (let read = 0; read < 6; read++) {
              const selector = indexedSelectors[next(indexedSelectors.length)] ?? "*";
              reads.push([selector, answers(selector, [scene.document, held], [target], label)]);
            }
            steps.push([error, reads]);
          }
        },
        indexedFixture,
        {},
        [],
      );
      return steps;
    };
    const ours = run(JSDOM);
    const theirs = run(reference.JSDOM);
    const first = ours.findIndex(
      (step, index) => JSON.stringify(step) !== JSON.stringify(theirs[index]),
    );
    expect(first === -1 ? null : [first, ours[first]]).toEqual(
      first === -1 ? null : [first, theirs[first]],
    );
    expect(ours.length).toBe(theirs.length);
  }, 180_000);

  it("should match jsdom for elements the parser inserts during document.write", () => {
    // Given: a page whose scripts query, then write more elements, then query again.
    // When: the parser inserts the written elements after the query index exists.
    // Then: every recorded answer equals jsdom's.
    const page =
      `<!doctype html><body>${"<li class=a></li><li class=b></li>".repeat(80)}<script>` +
      `window.log = [];` +
      `const read = () => window.log.push([".a", ".b", "li", "#w"].map((s) => [document.querySelectorAll(s).length, document.querySelector(s)?.className ?? null]));` +
      `read(); read(); read();` +
      `document.write("<li class=a id=w>w</li><li class=b></li>");` +
      `read();` +
      `</script><script>read(); document.write("<li class=b id=w></li>"); read();</script></body>`;
    const log = (Constructor: typeof JSDOM): unknown => {
      const { window } = new Constructor(page, { runScripts: "dangerously" });
      try {
        return Reflect.get(window, "log");
      } finally {
        window.close();
      }
    };
    expect(log(JSDOM)).toEqual(log(reference.JSDOM));
  });
});

interface ListFixture {
  readonly window: Window;
  readonly items: readonly Element[];
}

/** `size` `<li>` items, each with `data-x`; only the last carries class `a`. */
const listOf = (size: number): ListFixture => {
  const { window } = new JSDOM(
    `<ul>${"<li data-x=1></li>".repeat(size - 1)}<li class=a data-x=1></li></ul>`,
  );
  const list = window.document.querySelector("ul");
  if (!list) throw new Error("Expected the list fixture");
  return { window, items: elementsUnder(list).slice(1) };
};

const closeList = ({ window }: ListFixture): void => window.close();

describe("scoped query invalidation scaling", () => {
  // Each case: given n items, when one element's unreferenced attribute changes before each of n
  // queries, then time grows linearly, which holds only while the remembered result survives.
  expectLinear(
    "writes data-y on one element, then counts querySelectorAll('[data-x]')",
    listOf,
    ({ window, items }) => {
      const first = items[0];
      let total = 0;
      for (let index = 0; index < items.length; index++) {
        first?.setAttribute("data-y", String(index));
        total += window.document.querySelectorAll("[data-x]").length;
      }
      return total;
    },
    closeList,
  );

  expectLinear(
    "writes data-y on one element, then finds the last item with querySelector('.a')",
    listOf,
    ({ window, items }) => {
      const first = items[0];
      let found = 0;
      for (let index = 0; index < items.length; index++) {
        first?.setAttribute("data-y", String(index));
        if (window.document.querySelector(".a")) found++;
      }
      return found;
    },
    closeList,
  );

  expectLinear(
    "appends one item, then finds the last original item with querySelector('.a')",
    listOf,
    ({ window, items }) => {
      const list = items[0]?.parentNode;
      let found = 0;
      for (let index = 0; index < items.length; index++) {
        const added = window.document.createElement("li");
        list?.appendChild(added);
        if (window.document.querySelector(".a")) found++;
        added.remove();
      }
      return found;
    },
    closeList,
  );
});

describe("quirks-mode id and class matching", () => {
  const body =
    `<div id=Foo class="Bar baz É" data-x=Y><span id=foo class="bar k z K"></span>` +
    `<p class=ÉCOLE id=ÉT></p></div><svg><g id=Gee class=Cee></g></svg>` +
    `${'<i class="Row"></i>'.repeat(140)}`;
  const quirkSelectors = [
    "#FOO",
    "#foo",
    ".BAR",
    ".bar",
    "[id=foo]",
    "[class~=BAR]",
    "[class~=BAR i]",
    "#foo.BAR",
    "div#FOO",
    ":has(> .BAR)",
    "div:has(#FOO)",
    ":is(.BAZ, #x)",
    ":not(.BAR)",
    "div > .BAR",
    ".É",
    ".é",
    ".k",
    ".z",
    "#ÉT",
    "#ét",
    "#GEE",
    "g.cee",
    ".ROW",
    "i.row",
  ];
  const scenes: Record<string, (Constructor: typeof JSDOM) => Document | Element | ParentNode> = {
    "a document without a doctype": (Constructor) => new Constructor(body).window.document,
    "a document with a doctype": (Constructor) =>
      new Constructor(`<!doctype html>${body}`).window.document,
    "a document whose doctype selects parser quirks": (Constructor) =>
      new Constructor(`<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 3.2 Final//EN">${body}`).window
        .document,
    "a document whose doctype was removed after a query": (Constructor) => {
      const { document } = new Constructor(`<!doctype html>${body}`).window;
      document.querySelectorAll(".ROW");
      document.querySelector("#FOO");
      document.doctype?.remove();
      return document;
    },
    "a document that gained a doctype after a query": (Constructor) => {
      const { document } = new Constructor(body).window;
      document.querySelectorAll(".ROW");
      document.querySelector("#FOO");
      document.prepend(document.implementation.createDocumentType("html", "", ""));
      return document;
    },
    "template contents of a standards document": (Constructor) => {
      const { document } = new Constructor(`<!doctype html><template>${body}</template>`).window;
      const template = document.querySelector("template");
      if (!template || !("content" in template)) throw new Error("Expected a template");
      return template.content as ParentNode;
    },
    "a DOMParser document without a doctype": (Constructor) =>
      new new Constructor("<!doctype html>").window.DOMParser().parseFromString(body, "text/html"),
    "an element detached from a document without a doctype": (Constructor) => {
      const { document } = new Constructor(body).window;
      const section = document.createElement("section");
      section.innerHTML = body;
      return section;
    },
    "a shadow root in a document without a doctype": (Constructor) => {
      const { document } = new Constructor(body).window;
      const host = document.createElement("section");
      document.body?.append(host);
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = body;
      return shadow;
    },
  };
  type ParentNode = InstanceType<Window["DocumentFragment"]>;

  for (const [scene, build] of Object.entries(scenes)) {
    it(`should match ids and classes like jsdom in ${scene}`, () => {
      // Given: ids and classes differing from the selectors in case, including non-ASCII letters
      // When: every selector is read through every entry point, then read again
      // Then: each answer and compatMode equal jsdom's, which folds ASCII case only when the
      // document has no doctype, and keeps attribute selectors case-sensitive
      const reads = (Constructor: typeof JSDOM): unknown => {
        const root = build(Constructor);
        const owner = "ownerDocument" in root && root.ownerDocument ? root.ownerDocument : root;
        const label = labeller();
        const probe = root.querySelector("span");
        const read = () =>
          quirkSelectors.map((selector) => [
            selector,
            attempt(() => Array.from(root.querySelectorAll(selector), label)),
            attempt(() => label(root.querySelector(selector))),
            attempt(() => probe?.matches(selector)),
            attempt(() => label(probe?.closest(selector))),
          ]);
        // Fragments and shadow roots have no getElementsByClassName; their first div does.
        const holder = "getElementsByClassName" in root ? root : root.querySelector("div");
        const classes = ["BAR", "bar baz", "É", "é", "K", "row"].map((name) =>
          attempt(() => Array.from(holder?.getElementsByClassName(name) ?? [], label)),
        );
        return [Reflect.get(owner, "compatMode"), read(), read(), classes];
      };
      expect(reads(JSDOM)).toEqual(reads(reference.JSDOM));
    });
  }
});
