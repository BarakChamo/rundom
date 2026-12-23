// Runs the same mutations on RunDOM and the installed jsdom, so live collections that survive unrelated changes never serve a stale list.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { expectLinear } from "./scaling.js";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Document = Window["document"];
type Element = InstanceType<Window["Element"]>;
type HTMLElement = InstanceType<Window["HTMLElement"]>;

const HTML = "http://www.w3.org/1999/xhtml";

const fixture = `<body>
<ul id=u><li id=l1 class=x name=n>one</li><li id=l2 class="x y">two</li><li id=l3>three</li></ul>
<form id=f><input id=i1 name=n><input id=i2 type=image name=img><fieldset id=fs><select id=s name=s><option id=o1>a</option><optgroup id=og><option id=o2>b</option></optgroup></select><button id=b1 name=n></button></fieldset><img id=im1 name=pic></form>
<form id=f2></form><input id=i3 name=a form=f2><input id=i4 form=f>
<table id=t><thead id=th><tr id=r0><th id=c0>h</th></tr></thead><tbody id=tb><tr id=r1><td id=c1>a</td><td id=c2>b</td></tr><tr id=r2><td id=c3>c</td></tr></tbody></table>
<a id=a1 href=x>l</a><a id=a2 name=an>m</a><map id=m><area id=ar1 href=y></map><embed id=e1><script id=sc></script>
<datalist id=dl><option id=o3>z</option></datalist><details id=dt><summary>s</summary></details>
<p id=p>text<span id=sp class=x>more</span></p>
</body>`;

/** Reads every held collection, and the derived lookups that share its caches, through stable labels. */
type Reader = () => Record<string, unknown>;

interface Scene {
  /** The implementation under test, for building a second Window. */
  readonly Constructor: typeof JSDOM;
  readonly window: Window;
  readonly document: Document;
  /** Another document of the same Window. */
  readonly other: Document;
  /** Another Window's document. */
  readonly foreign: Document;
  readonly byId: (id: string) => HTMLElement;
  /** The current view of every held collection. */
  readonly read: Reader;
  /** Adds a value to the compared log. */
  readonly note: (value: unknown) => void;
}

/** Labels elements by first sight, so equal histories label equally in both implementations. */
function labeller(): (node: unknown) => unknown {
  const serials = new WeakMap<object, string>();
  let next = 0;
  const label = (node: unknown): unknown => {
    if (node === null || node === undefined) return null;
    if (typeof node !== "object") return node;
    const name: unknown = Reflect.get(node, "localName");
    if (typeof name !== "string") {
      // A RadioNodeList or other list answered by a named lookup.
      const length: unknown = Reflect.get(node, "length");
      return typeof length === "number"
        ? Array.from({ length }, (_, index) => label(Reflect.get(node, index)))
        : String(node);
    }
    let serial = serials.get(node);
    if (serial === undefined) {
      serial = `${name}${next++}`;
      serials.set(node, serial);
    }
    return serial;
  };
  return label;
}

/** Visits element descendants through sibling pointers, which no live collection serves. */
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

/** Holds about thirty live collections over the fixture and returns a reader for all of them. */
function holdCollections(W: Window, label: (node: unknown) => unknown): Reader {
  const document = W.document;
  const byId = (id: string): HTMLElement => {
    const found = document.getElementById(id);
    if (!(found instanceof W.HTMLElement)) throw new Error(`Expected #${id}`);
    return found;
  };
  const ul = byId("u");
  const form = byId("f");
  const form2 = byId("f2");
  const table = byId("t");
  const tbody = byId("tb");
  const row = byId("r1");
  const select = byId("s");
  const fieldset = byId("fs");
  const map = byId("m");
  const datalist = byId("dl");
  if (
    !(form instanceof W.HTMLFormElement) ||
    !(form2 instanceof W.HTMLFormElement) ||
    !(table instanceof W.HTMLTableElement) ||
    !(tbody instanceof W.HTMLTableSectionElement) ||
    !(row instanceof W.HTMLTableRowElement) ||
    !(select instanceof W.HTMLSelectElement) ||
    !(fieldset instanceof W.HTMLFieldSetElement) ||
    !(map instanceof W.HTMLMapElement) ||
    !(datalist instanceof W.HTMLDataListElement)
  )
    throw new Error("Expected the fixture's element types");
  const body = document.body;
  if (!body) throw new Error("Expected a body");
  const lists: Record<string, { readonly length: number; item: (index: number) => unknown }> = {
    tagLi: document.getElementsByTagName("li"),
    tagAllUnderList: ul.getElementsByTagName("*"),
    tagUpper: document.getElementsByTagName("TD"),
    tagNS: document.getElementsByTagNameNS(HTML, "input"),
    tagAnyNS: form.getElementsByTagNameNS("*", "*"),
    classX: document.getElementsByClassName("x"),
    classXY: document.getElementsByClassName("x y"),
    classYUnderList: ul.getElementsByClassName("y"),
    nameN: document.getElementsByName("n"),
    nameA: document.getElementsByName("a"),
    listChildren: ul.children,
    bodyChildren: body.children,
    formChildren: form.children,
    tableRows: table.rows,
    bodyRows: tbody.rows,
    cells: row.cells,
    tBodies: table.tBodies,
    elements: form.elements,
    elements2: form2.elements,
    fieldsetElements: fieldset.elements,
    options: select.options,
    datalistOptions: datalist.options,
    areas: map.areas,
    forms: document.forms,
    images: document.images,
    links: document.links,
    anchors: document.anchors,
    scripts: document.scripts,
    embeds: document.embeds,
  };
  return () => {
    const view: Record<string, unknown> = {};
    for (const [key, list] of Object.entries(lists)) {
      const length = list.length;
      view[key] = Array.from({ length }, (_, index) => label(list.item(index)));
    }
    view.named = ["n", "a", "i1", "img", "pic", "s", "x"].map((name) => [
      label(form.elements.namedItem(name)),
      label(form2.elements.namedItem(name)),
    ]);
    // Table positions share the member cache's lifetime. They are read reflectively, because a
    // node moved in from another Window keeps that Window's prototype in jsdom.
    view.rowIndex = Array.from(document.getElementsByTagName("tr"), (tr) =>
      tr ? [label(tr), Reflect.get(tr, "rowIndex"), Reflect.get(tr, "sectionRowIndex")] : null,
    );
    view.cellIndex = Array.from(document.getElementsByTagName("td"), (td) =>
      td ? [label(td), Reflect.get(td, "cellIndex")] : null,
    );
    view.query = [
      label(document.querySelector("[name=n]")),
      document.querySelectorAll(".x").length,
      label(ul.querySelector("li:last-child")),
    ];
    return view;
  };
}

/** Runs `script` against a fresh fixture whose collections were read once, logging each view. */
function trace(Constructor: typeof JSDOM, script: (scene: Scene) => void): unknown[] {
  const { window } = new Constructor(fixture);
  const foreignWindow = new Constructor("<body></body>").window;
  try {
    const document = window.document;
    const label = labeller();
    // Fixture elements get serials in tree order before any mutation.
    if (document.documentElement) elementsUnder(document.documentElement).forEach(label);
    const read = holdCollections(window, label);
    const byId = (id: string): HTMLElement => {
      const found = document.getElementById(id);
      if (!(found instanceof window.HTMLElement)) throw new Error(`Expected #${id}`);
      return found;
    };
    const other = document.implementation.createHTMLDocument("other");
    const log: unknown[] = [read()];
    const note = (value: unknown): void => void log.push(value);
    script({
      Constructor,
      window,
      document,
      other,
      foreign: foreignWindow.document,
      byId,
      read,
      note,
    });
    log.push(read());
    return log;
  } finally {
    foreignWindow.close();
    window.close();
  }
}

/** Asserts RunDOM's trace of `script` equals jsdom's. */
function expectSameAsJsdom(script: (scene: Scene) => void): void {
  expect(trace(JSDOM, script)).toEqual(trace(reference.JSDOM, script));
}

const bodyOf = (document: Document): HTMLElement => {
  if (!document.body) throw new Error("Expected a body");
  return document.body;
};

const asInput = (scene: Scene, id: string) => {
  const node = scene.byId(id);
  if (!(node instanceof scene.window.HTMLInputElement)) throw new Error(`Expected input #${id}`);
  return node;
};

const asTable = (scene: Scene, id: string) => {
  const node = scene.byId(id);
  if (!(node instanceof scene.window.HTMLTableElement)) throw new Error(`Expected table #${id}`);
  return node;
};

const asSelect = (scene: Scene) => {
  const node = scene.byId("s");
  if (!(node instanceof scene.window.HTMLSelectElement)) throw new Error("Expected the select");
  return node;
};

const firstText = (scene: Scene, id: string) => {
  const node = scene.byId(id).firstChild;
  if (!(node instanceof scene.window.Text)) throw new Error(`Expected text in #${id}`);
  return node;
};

/**
 * Every mutation path that bumps a change counter (the A3.2 inventory), each run once on a fresh
 * fixture. Attribute paths run on names each cache reads (`id`, `class`, `name`, `form`, `type`,
 * `href`) and on names none reads (`aria-expanded`, `data-*`, `style`, `title`).
 */
const mutationPaths: Record<string, (scene: Scene) => void> = {
  // Attribute added, changed and removed through every entry point.
  "setAttribute class (add)": (s) => s.byId("l3").setAttribute("class", "x y"),
  "setAttribute class (change)": (s) => s.byId("l1").setAttribute("class", "y"),
  "setAttribute id (change)": (s) => s.byId("i1").setAttribute("id", "img"),
  "setAttribute name (add)": (s) => s.byId("l3").setAttribute("name", "n"),
  "setAttribute name (change)": (s) => s.byId("i1").setAttribute("name", "a"),
  "setAttribute form (add)": (s) => s.byId("i1").setAttribute("form", "f2"),
  "setAttribute form (change)": (s) => s.byId("i3").setAttribute("form", "f"),
  "setAttribute type image": (s) => s.byId("i1").setAttribute("type", "image"),
  "setAttribute href (add)": (s) => s.byId("a2").setAttribute("href", "z"),
  "setAttribute aria-expanded": (s) => s.byId("l1").setAttribute("aria-expanded", "true"),
  "setAttribute data-state": (s) => s.byId("r1").setAttribute("data-state", "open"),
  "setAttribute uppercase NAME": (s) => s.byId("l2").setAttribute("NAME", "n"),
  "setAttributeNS null class": (s) => s.byId("l3").setAttributeNS(null, "class", "x"),
  "setAttributeNS namespaced name": (s) => s.byId("l3").setAttributeNS("urn:x", "p:name", "n"),
  "removeAttribute class": (s) => s.byId("l1").removeAttribute("class"),
  "removeAttribute name": (s) => s.byId("i1").removeAttribute("name"),
  "removeAttribute form": (s) => s.byId("i3").removeAttribute("form"),
  "removeAttribute type": (s) => s.byId("i2").removeAttribute("type"),
  "removeAttribute href": (s) => s.byId("a1").removeAttribute("href"),
  "removeAttribute id": (s) => s.byId("f2").removeAttribute("id"),
  "removeAttributeNS null name": (s) => s.byId("l1").removeAttributeNS(null, "name"),
  "toggleAttribute name on": (s) => s.byId("a1").toggleAttribute("name"),
  "toggleAttribute class off": (s) => s.byId("l1").toggleAttribute("class"),
  "setAttributeNode new class": (s) => {
    const attr = s.document.createAttribute("class");
    attr.value = "x";
    s.byId("l3").setAttributeNode(attr);
  },
  "setAttributeNode replacing name": (s) => {
    const attr = s.document.createAttribute("name");
    attr.value = "a";
    s.byId("i1").setAttributeNode(attr);
  },
  "removeAttributeNode class": (s) => {
    const node = s.byId("l2");
    const attr = node.getAttributeNode("class");
    if (attr) node.removeAttributeNode(attr);
  },
  "attr.value = class": (s) => {
    const attr = s.byId("l1").getAttributeNode("class");
    if (attr) attr.value = "y";
  },
  "attr.value = name": (s) => {
    const attr = s.byId("i1").getAttributeNode("name");
    if (attr) attr.value = "a";
  },
  "attributes.setNamedItem name": (s) => {
    const attr = s.document.createAttribute("name");
    attr.value = "n";
    s.byId("a2").attributes.setNamedItem(attr);
  },
  "attributes.removeNamedItem class": (s) => s.byId("l2").attributes.removeNamedItem("class"),
  "el.id =": (s) => (s.byId("i3").id = "n"),
  "el.className =": (s) => (s.byId("l3").className = "x"),
  "classList.add": (s) => s.byId("l3").classList.add("x", "y"),
  "classList.remove": (s) => s.byId("l2").classList.remove("x"),
  "classList.toggle": (s) => s.byId("l1").classList.toggle("x"),
  "classList.replace": (s) => s.byId("l2").classList.replace("y", "z"),
  "dataset.x =": (s) => (s.byId("l1").dataset.x = "1"),
  "style.color =": (s) => (s.byId("l1").style.color = "red"),
  "input.type =": (s) => (asInput(s, "i2").type = "text"),
  "input.name =": (s) => (asInput(s, "i1").name = "a"),
  "input.defaultChecked =": (s) => (asInput(s, "i1").defaultChecked = true),
  "hidden =": (s) => (s.byId("l2").hidden = true),
  "details.open =": (s) => {
    const details = s.byId("dt");
    if (details instanceof s.window.HTMLDetailsElement) details.open = true;
  },
  "a.href =": (s) => {
    const anchor = s.byId("a2");
    if (anchor instanceof s.window.HTMLAnchorElement) anchor.href = "q";
  },
  "a.name =": (s) => {
    const anchor = s.byId("a1");
    if (anchor instanceof s.window.HTMLAnchorElement) anchor.name = "an";
  },
  // Child-list changes.
  appendChild: (s) => s.byId("u").appendChild(s.document.createElement("li")).classList.add("x"),
  insertBefore: (s) => s.byId("tb").insertBefore(s.document.createElement("tr"), s.byId("r1")),
  removeChild: (s) => s.byId("u").removeChild(s.byId("l2")),
  remove: (s) => s.byId("r1").remove(),
  replaceChild: (s) => s.byId("f").replaceChild(s.document.createElement("textarea"), s.byId("i1")),
  replaceWith: (s) => s.byId("l1").replaceWith(s.document.createElement("li")),
  "before/after/prepend/append": (s) => {
    s.byId("l2").before(s.document.createElement("li"));
    s.byId("l2").after("text", s.document.createElement("li"));
    s.byId("f").prepend(s.document.createElement("input"));
    s.byId("f").append(s.byId("i4"));
  },
  replaceChildren: (s) => s.byId("u").replaceChildren(s.byId("l3"), s.document.createElement("li")),
  "innerHTML =": (s) => (s.byId("u").innerHTML = "<li class=x name=n>a</li><li id=l9></li>"),
  "outerHTML =": (s) => (s.byId("l2").outerHTML = "<li class=y></li><li name=n></li>"),
  insertAdjacentHTML: (s) => s.byId("f").insertAdjacentHTML("beforeend", "<input name=n>"),
  insertAdjacentElement: (s) =>
    s.byId("u").insertAdjacentElement("afterbegin", s.document.createElement("li")),
  "element.textContent =": (s) => (s.byId("u").textContent = "gone"),
  normalize: (s) => {
    s.byId("p").append("", "x");
    s.byId("p").normalize();
  },
  splitText: (s) => firstText(s, "p").splitText(2),
  "table.insertRow/deleteRow": (s) => {
    const table = asTable(s, "t");
    table.insertRow(1);
    table.deleteRow(0);
  },
  "row.insertCell/deleteCell": (s) => {
    const row = s.byId("r1");
    if (!(row instanceof s.window.HTMLTableRowElement)) throw new Error("Expected a row");
    row.insertCell(0);
    row.deleteCell(2);
  },
  "table.createTBody/deleteTHead": (s) => {
    const table = asTable(s, "t");
    table.createTBody();
    table.deleteTHead();
  },
  "select.add/remove/length": (s) => {
    const select = asSelect(s);
    select.add(new s.window.Option("c"));
    select.remove(0);
    select.length = 4;
  },
  "Range.deleteContents": (s) => {
    const range = s.document.createRange();
    range.setStart(s.byId("u"), 1);
    range.setEnd(s.byId("u"), 3);
    range.deleteContents();
  },
  "Range.extractContents": (s) => {
    const range = s.document.createRange();
    range.selectNodeContents(s.byId("tb"));
    s.byId("u").append(range.extractContents());
  },
  "Range.insertNode": (s) => {
    const range = s.document.createRange();
    range.setStart(s.byId("u"), 0);
    range.insertNode(s.document.createElement("li"));
  },
  "Range.surroundContents": (s) => {
    const range = s.document.createRange();
    range.selectNodeContents(s.byId("p"));
    range.surroundContents(s.document.createElement("form"));
  },
  "adoptNode into another document": (s) => bodyOf(s.other).append(s.other.adoptNode(s.byId("u"))),
  "move into another document and back": (s) => {
    const list = s.byId("u");
    bodyOf(s.other).append(list);
    list.append(s.other.createElement("li"));
    bodyOf(s.document).append(list);
  },
  "importNode and append": (s) =>
    bodyOf(s.document).append(s.document.importNode(bodyOf(s.other), true)),
  "move into another Window": (s) => bodyOf(s.foreign).append(s.byId("t")),
  "move into another Window, edit, and back": (s) => {
    const form = s.byId("f");
    bodyOf(s.foreign).append(form);
    form.append(s.foreign.createElement("input"));
    form.querySelector("input")?.setAttribute("name", "a");
    bodyOf(s.document).prepend(form);
  },
  "adopt a detached root into another Window, edit, and adopt back": (s) => {
    // Only the other Window sees the edit, so the move itself must void this Window's lists.
    const list = s.byId("u");
    list.remove();
    s.note(s.read());
    s.foreign.adoptNode(list);
    list.append(s.foreign.createElement("li"));
    list.firstElementChild?.setAttribute("class", "y");
    s.document.adoptNode(list);
    s.note(s.read());
    s.other.adoptNode(list);
    list.lastElementChild?.remove();
    s.document.adoptNode(list);
  },
  "document.open/write/close": (s) => {
    // jsdom keeps the form owner of a control removed with an ancestor, so these leave first.
    s.byId("i3").remove();
    s.byId("i4").remove();
    s.document.open();
    s.document.write("<ul><li class=x name=n></li></ul><form><input name=n></form>");
    s.document.close();
  },
  // Text changes.
  "text.data =": (s) => (firstText(s, "p").data = "changed"),
  appendData: (s) => firstText(s, "p").appendData("!"),
  replaceData: (s) => firstText(s, "l1").replaceData(0, 1, ""),
  deleteData: (s) => firstText(s, "l1").deleteData(0, 3),
  "text.nodeValue =": (s) => (firstText(s, "p").nodeValue = ""),
  "text.textContent =": (s) => (firstText(s, "o1").textContent = "zz"),
};

describe("scoped invalidation of live collections", () => {
  // Block 1 (A3.2): the change counters are internal and add no surface, so they are observed through
  // the caches that depend on them. Each path below bumps the kinds it affects; a cache built before
  // it must answer exactly as jsdom afterwards, which fails if a path skips a kind a cache reads.
  it.each(Object.keys(mutationPaths))("should match jsdom after %s", (name) => {
    // Given: every collection read once. When: the path runs. Then: every collection reads as in jsdom.
    const path = mutationPaths[name];
    if (!path) throw new Error(`Unknown path ${name}`);
    expectSameAsJsdom(path);
  });

  it("should match jsdom when every path runs in sequence with reads between", () => {
    // Given: one fixture. When: every path runs in turn, each followed by a read. Then: views match.
    expectSameAsJsdom((scene) => {
      for (const path of Object.values(mutationPaths)) {
        if (path === mutationPaths["document.open/write/close"]) continue;
        try {
          path(scene);
        } catch {
          // Earlier paths can remove what a later path needs; both implementations skip it alike.
        }
        scene.read();
      }
    });
  });

  it("should keep getElementsByTagName membership through attribute writes and update on insert", () => {
    // Given: a held tag collection. When: unrelated attributes change, then a matching element is
    // inserted and one removed. Then: the collection follows jsdom at each step.
    expectSameAsJsdom((s) => {
      const items = s.document.getElementsByTagName("li");
      const node = s.byId("l1");
      for (const [name, value] of [
        ["aria-expanded", "true"],
        ["data-state", "open"],
        ["style", "color: red"],
        ["class", "z"],
        ["id", "moved"],
      ] as const) {
        node.setAttribute(name, value);
        s.note(items.length);
      }
      s.byId("u").append(s.document.createElement("li"));
      s.note(items.length);
      s.byId("l2").remove();
      s.note(items.length);
    });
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

const attributeNames = ["id", "class", "name", "form", "type", "href", "data-x", "aria-expanded"];
const attributeValues = ["", "x", "y", "x y", "n", "a", "f", "f2", "image", "text", "u", "t"];
const tagNames = [
  "li",
  "ul",
  "div",
  "input",
  "button",
  "form",
  "table",
  "tbody",
  "tr",
  "td",
  "a",
  "area",
  "map",
  "img",
  "select",
  "option",
  "fieldset",
  "embed",
];
const listedTags = new Set(["a", "area", "input", "button", "li", "tr", "td", "option"]);
const snippets = [
  "<li class=x>a</li><li name=n>b</li>",
  "<input name=n><input type=image name=n>",
  "<tr><td>c</td></tr>",
  "<table><tbody><tr><td>c</td><td>d</td></tr></tbody><tr><td>e</td></tr></table>",
  "<a href=x name=an>q</a><img name=pic>",
  "text only",
  "<option>o</option>",
  "",
];

/** One random step: a structure, attribute or text edit, or a move across documents or Windows. */
function randomStep(scene: Scene, next: (limit: number) => number, held: readonly Element[]): void {
  const pick = <T>(items: readonly T[]): T => {
    const item = items[next(items.length)];
    if (item === undefined) throw new Error("Expected a non-empty choice");
    return item;
  };
  const roots = [scene.document, scene.other, scene.foreign]
    .map((document) => document.body)
    .filter((body): body is HTMLElement => body !== null);
  const all = roots.flatMap(elementsUnder).filter((node) => !roots.includes(node as HTMLElement));
  // Half the targets are elements some list's predicate names, so attribute edits change membership.
  const named = all.filter((node) => listedTags.has(node.localName));
  const target =
    named.length && next(2) ? pick(named) : all.length && next(4) ? pick(all) : pick(held);
  const parentChoices = [...roots, ...all, ...held];
  const document = target.ownerDocument ?? scene.document;
  const attribute = pick(attributeNames);
  const value = pick(attributeValues);
  switch (next(16)) {
    case 0:
    case 1:
      return target.setAttribute(attribute, value);
    case 2:
      return target.removeAttribute(attribute);
    case 3:
      target.toggleAttribute(attribute);
      return;
    case 4: {
      const token = pick(["x", "y", "z"]);
      if (next(2)) target.classList.toggle(token);
      else target.className = `${token} ${pick(["x", "y", ""])}`;
      return;
    }
    case 5: {
      const node = document.createElement(pick(tagNames));
      if (next(2)) node.setAttribute(attribute, value);
      const parent = pick(parentChoices);
      if (parent.contains(target)) return;
      if (next(2)) parent.append(node);
      else target.append(node);
      return;
    }
    case 6:
      return target.remove();
    case 7: {
      const parent = pick(parentChoices);
      if (target.contains(parent)) return;
      // Moves cross documents and Windows when the parent lives elsewhere.
      parent.insertBefore(target, next(2) ? parent.firstChild : null);
      return;
    }
    case 8:
      target.innerHTML = pick(snippets);
      return;
    case 9: {
      const text = target.firstChild;
      if (text && text.nodeType === 3 && "data" in text) {
        if (next(2)) text.data = pick(["", "t", "longer"]);
        else if ("splitText" in text && typeof text.splitText === "function" && text.data)
          text.splitText(0);
      } else target.append(pick(["", "t"]));
      return;
    }
    case 10: {
      if (!target.parentNode) return;
      const range = document.createRange();
      range.selectNodeContents(target);
      if (next(2)) range.deleteContents();
      else pick(parentChoices).append(range.extractContents());
      return;
    }
    case 11:
      target.setAttributeNS(next(2) ? null : "urn:x", next(2) ? "name" : "p:class", value);
      return;
    case 12: {
      const other = next(2) ? scene.other : scene.foreign;
      if (target.parentNode) other.adoptNode(target);
      return;
    }
    case 13:
      if (target.parentNode) target.insertAdjacentHTML("afterend", pick(snippets));
      return;
    case 14:
      target.parentNode?.normalize();
      return;
    default:
      // Refills a document that random removals have emptied.
      if (all.length < 40) pick(roots).insertAdjacentHTML("beforeend", snippets.join(""));
      else target.textContent = pick(["", "t"]);
  }
}

describe("scoped invalidation under random mutation", () => {
  it("should match jsdom after every one of 5,000 random mutations", () => {
    // Given: about thirty held collections over two documents and two Windows.
    // When: random structure, attribute, text, Range and cross-realm edits run, each followed by a read.
    // Then: every read equals jsdom's, step by step.
    const run = (Constructor: typeof JSDOM): unknown[] => {
      const steps: unknown[] = [];
      trace(Constructor, (scene) => {
        const next = random(0x5eed);
        // Held roots stay in play after removal, so detached subtrees are exercised too.
        const held = ["u", "f", "t", "tb", "s", "fs", "m"].map(scene.byId);
        for (let step = 0; step < 5_000; step++) {
          let error = "";
          try {
            randomStep(scene, next, held);
          } catch (cause) {
            error = cause instanceof Error ? cause.name : String(cause);
          }
          // jsdom resets a form owner only for the inserted or removed node itself, so after random
          // subtree moves its form lists differ from RunDOM's by design; the path matrix covers them.
          const { elements, elements2, named, ...view } = scene.read();
          void [elements, elements2, named];
          steps.push([error, view]);
        }
      });
      return steps;
    };
    const ours = run(JSDOM);
    const theirs = run(reference.JSDOM);
    const first = ours.findIndex((step, index) => !isDeepEqual(step, theirs[index]));
    expect(first === -1 ? null : [first, ours[first]]).toEqual(
      first === -1 ? null : [first, theirs[first]],
    );
    expect(ours.length).toBe(theirs.length);
  });
});

function isDeepEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

interface ListFixture {
  readonly window: Window;
  readonly list: Element;
  readonly items: readonly Element[];
}

/** A `<ul>` of `size` `<li class=x>` children in its own Window. */
const listOf = (size: number): ListFixture => {
  const { window } = new JSDOM(`<ul>${"<li class=x></li>".repeat(size)}</ul>`);
  const list = window.document.querySelector("ul");
  if (!list) throw new Error("Expected the list fixture");
  return { window, list, items: elementsUnder(list).slice(1) };
};

const closeList = ({ window }: ListFixture): void => window.close();

describe("scoped invalidation scaling", () => {
  // Each case: given a list of n items, when the loop runs at two sizes, then time grows linearly,
  // which holds only while the member list survives the attribute write in each iteration.
  expectLinear(
    "writes data-x on each child, then reads parent.children[i]",
    listOf,
    ({ list, items }) => {
      const children = list.children;
      let seen = 0;
      for (let index = 0; index < items.length; index++) {
        items[index]?.setAttribute("data-x", String(index));
        if (children[index]) seen++;
      }
      return seen;
    },
    closeList,
  );

  expectLinear(
    "writes aria-expanded, then counts getElementsByTagName('li')",
    listOf,
    ({ list, items }) => {
      const all = list.getElementsByTagName("li");
      let total = 0;
      for (const item of items) {
        item.setAttribute("aria-expanded", "true");
        total += all.length;
      }
      return total;
    },
    closeList,
  );

  expectLinear(
    "toggles a class on one element, then counts getElementsByTagName('li')",
    listOf,
    ({ list, items }) => {
      const all = list.getElementsByTagName("li");
      const first = items[0];
      let total = 0;
      for (let index = 0; index < items.length; index++) {
        first?.classList.toggle("on");
        total += all.length;
      }
      return total;
    },
    closeList,
  );

  expectLinear(
    "writes data-x on each row, then reads its rowIndex",
    (size) => {
      const { window } = new JSDOM(`<table>${"<tr><td></td></tr>".repeat(size)}</table>`);
      const list = window.document.querySelector("tbody");
      if (!list) throw new Error("Expected the table fixture");
      return { window, list, items: elementsUnder(list).filter((node) => node.localName === "tr") };
    },
    ({ window, items }) => {
      let total = 0;
      for (const row of items) {
        row.setAttribute("data-x", "1");
        if (row instanceof window.HTMLTableRowElement) total += row.rowIndex;
      }
      return total;
    },
    closeList,
  );
});
