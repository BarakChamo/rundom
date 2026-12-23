// Runs the same mutation scripts on RunDOM and the installed jsdom, so lookups that RunDOM answers from a
// cached id index or a cached table position never serve a stale answer.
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
type ParentNode = Document | Element | InstanceType<Window["DocumentFragment"]>;

/** An element's label in a trace: its id, else its local name, else null. */
const name = (node: unknown): unknown =>
  node && typeof node === "object"
    ? Reflect.get(node, "id") || Reflect.get(node, "localName")
    : null;

/** Every label's control and form, and every control's form, under `root`. */
function labelView(window: Window, root: ParentNode): unknown {
  const labels = Array.from(root.querySelectorAll("label"), (label) =>
    label instanceof window.HTMLLabelElement
      ? [name(label), name(label.control), name(label.form)]
      : null,
  );
  const forms = Array.from(root.querySelectorAll("input"), (input) =>
    input instanceof window.HTMLInputElement ? [name(input), name(input.form)] : null,
  );
  return { labels, forms };
}

/**
 * {@link labelView} plus every control's labels. Only for controls that keep their root: jsdom's
 * `labels` list keeps querying the root it was first read in, which RunDOM does not copy.
 */
function formView(window: Window, root: ParentNode): unknown {
  const labels = Array.from(root.querySelectorAll("label"), (label) =>
    label instanceof window.HTMLLabelElement
      ? [name(label), name(label.control), name(label.form)]
      : null,
  );
  const controls = Array.from(root.querySelectorAll("input, select, div"), (control) =>
    control instanceof window.HTMLInputElement || control instanceof window.HTMLSelectElement
      ? [name(control), Array.from(control.labels ?? [], name), name(control.form)]
      : null,
  );
  return { labels, controls };
}

/** Every row's indices and every cell's index under `root`. */
function tableView(window: Window, root: ParentNode): unknown {
  const rows = Array.from(root.querySelectorAll("tr"), (row) =>
    row instanceof window.HTMLTableRowElement
      ? [name(row), row.rowIndex, row.sectionRowIndex]
      : null,
  );
  const cells = Array.from(root.querySelectorAll("td, th"), (cell) =>
    cell instanceof window.HTMLTableCellElement ? [name(cell), cell.cellIndex] : null,
  );
  return { rows, cells };
}

/** A document's body, which every document here has. */
const bodyOf = (document: Document): HTMLElement => {
  if (!document.body) throw new Error("Expected a body");
  return document.body;
};

interface Scene {
  /** The implementation under test, for building a second Window. */
  readonly Constructor: typeof JSDOM;
  readonly window: Window;
  readonly document: Document;
  /** The element with `id` in the main document. */
  readonly byId: (id: string) => Element;
  /** Records `view` of `root` twice, so both the first read and a repeated read are compared. */
  readonly record: (view: (window: Window, root: ParentNode) => unknown, root?: ParentNode) => void;
}

/** Runs `script` on a fresh Window built from `markup` and returns everything it recorded. */
function trace(
  Constructor: typeof JSDOM,
  markup: string,
  script: (scene: Scene) => void,
): unknown[] {
  const { window } = new Constructor(markup);
  try {
    const document = window.document;
    const log: unknown[] = [];
    const byId = (id: string): Element => {
      const found = document.getElementById(id);
      if (!found) throw new Error(`Expected #${id}`);
      return found;
    };
    const record: Scene["record"] = (view, root = document) => {
      log.push(view(window, root), view(window, root));
    };
    script({ Constructor, window, document, byId, record });
    return log;
  } finally {
    window.close();
  }
}

/** Asserts RunDOM's trace of `script` on `markup` equals jsdom's. */
function expectSameAsJsdom(markup: string, script: (scene: Scene) => void): void {
  expect(trace(JSDOM, markup, script)).toEqual(trace(reference.JSDOM, markup, script));
}

// Leading padding puts the ids past the first 64 nodes, so RunDOM builds its document id index.
const labelled =
  `${"<p></p>".repeat(80)}<form id=f><label id=la for=a>A</label><input id=a>` +
  `<label id=lb for=b>B</label><input id=b>` +
  `<label id=lc for=c>C</label><div id=c></div>` +
  `<label id=ld for=d>D</label><input id=d type=hidden>` +
  `<label id=le for="">E</label>` +
  `<label id=lf>F <input id=nested></label>` +
  `<label id=lg for=g>G</label></form>` +
  `<form id=g></form><input id=outside form=f><input id=other form=g>`;

describe("HTMLLabelElement.control and form", () => {
  it("should follow id, for and form attribute changes like jsdom", () => {
    expectSameAsJsdom(labelled, ({ byId, record }) => {
      record(formView);
      byId("a").id = "a2";
      record(formView);
      byId("lb").setAttribute("for", "a2");
      record(formView);
      byId("c").className = "x";
      byId("la").setAttribute("for", "nested");
      record(formView);
      byId("lf").removeAttribute("for");
      byId("le").removeAttribute("for");
      record(formView);
      byId("d").setAttribute("type", "text");
      byId("outside").setAttribute("form", "g");
      record(formView);
      byId("g").id = "f";
      byId("f").id = "gone";
      record(formView);
    });
  });

  it("should resolve duplicate ids to the first in tree order like jsdom", () => {
    expectSameAsJsdom(labelled, ({ document, byId, record }) => {
      record(formView);
      const first = document.createElement("input");
      first.id = "b";
      byId("la").before(first);
      record(formView);
      first.remove();
      record(formView);
      byId("lb").before(first);
      byId("b").remove();
      record(formView);
      const select = document.createElement("select");
      select.id = "b";
      byId("f").prepend(select);
      record(formView);
      select.id = "";
      record(formView);
    });
  });

  it("should follow inserts, removals and moves of labels and controls like jsdom", () => {
    expectSameAsJsdom(labelled, ({ document, byId, record }) => {
      record(formView);
      const body = document.body;
      if (!body) throw new Error("Expected a body");
      body.append(byId("a"));
      record(formView);
      byId("f").innerHTML += `<label id=lz for=z>Z</label><input id=z>`;
      record(formView);
      byId("z").replaceWith(document.createElement("textarea"));
      record(formView);
      const textarea = document.querySelector("textarea");
      if (!textarea) throw new Error("Expected a textarea");
      textarea.id = "z";
      record(formView);
      byId("f").textContent = "";
      record(formView);
    });
  });

  it("should match jsdom for labels in detached subtrees and fragments", () => {
    expectSameAsJsdom(labelled, ({ window, document, byId, record }) => {
      record(labelView);
      const detached = document.createElement("div");
      detached.innerHTML = `<label id=dl for=b>D</label><input id=b><label id=dm for=a>M</label>`;
      record(labelView, detached);
      const lone = document.createElement("label");
      lone.setAttribute("for", "a");
      if (!(lone instanceof window.HTMLLabelElement)) throw new Error("Expected a label");
      expect(lone.control).toBeNull();
      record(() => [name(lone.control), name(lone.form)]);
      const fragment = document.createDocumentFragment();
      fragment.append(byId("lb"), byId("b"), byId("la"));
      record(labelView, fragment);
      record(labelView);
      bodyOf(document).append(fragment);
      record(labelView);
    });
  });

  it("should match jsdom for labels inside a shadow root", () => {
    expectSameAsJsdom(labelled, ({ document, byId, record }) => {
      record(labelView);
      const host = document.createElement("section");
      bodyOf(document).append(host);
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = `<label id=sl for=a>S</label><input id=a><label id=sm for=b>M</label>`;
      record(labelView, shadow);
      record(labelView);
      const shadowInput = shadow.getElementById("a");
      if (!shadowInput) throw new Error("Expected the shadow input");
      shadowInput.id = "b";
      record(labelView, shadow);
      shadow.append(byId("lb"));
      record(labelView, shadow);
      record(labelView);
    });
  });

  it("should follow adoption into another document and another Window like jsdom", () => {
    expectSameAsJsdom(labelled, ({ Constructor, document, byId, record }) => {
      record(labelView);
      const other = document.implementation.createHTMLDocument("other");
      bodyOf(other).append(other.adoptNode(byId("f")));
      record(labelView, other);
      record(labelView);
      const input = other.getElementById("b");
      if (!input) throw new Error("Expected the adopted input");
      input.id = "a";
      record(labelView, other);
      bodyOf(document).prepend(bodyOf(other).firstChild ?? "");
      record(labelView);
      const foreign = new Constructor(labelled).window;
      try {
        const label = foreign.document.getElementById("lb");
        if (!label) throw new Error("Expected the foreign label");
        bodyOf(document).prepend(label);
        record(labelView);
        foreign.document.getElementById("b")?.remove();
        record(labelView);
      } finally {
        foreign.close();
      }
    });
  });
});

const table =
  `<table id=t>\n<caption>c</caption>\n<tbody id=b1>\n<tr id=r1><td id=c1>1</td> <th id=c2>2</th>\n<td id=c3>3</td></tr>\n` +
  `<tr id=r2><td id=c4>4</td></tr>\n</tbody>\n<tfoot id=f1><tr id=r3><td>5</td></tr></tfoot>\n` +
  `<thead id=h1><tr id=r4><th>h</th></tr></thead>\n<tbody id=b2><tr id=r5></tr>\n<tr id=r6></tr></tbody>\n</table>`;

describe("HTMLTableRowElement.rowIndex, sectionRowIndex and HTMLTableCellElement.cellIndex", () => {
  it("should follow inserts and removals of rows, cells and earlier siblings like jsdom", () => {
    expectSameAsJsdom(table, ({ window, document, byId, record }) => {
      record(tableView);
      byId("b1").prepend(document.createElement("tr"));
      record(tableView);
      byId("r1").remove();
      record(tableView);
      byId("b2").insertBefore(document.createTextNode(" "), byId("r6"));
      byId("b2").insertBefore(document.createElement("tr"), byId("r6"));
      record(tableView);
      const tableElement = byId("t");
      if (!(tableElement instanceof window.HTMLTableElement)) throw new Error("Expected a table");
      tableElement.insertRow(0).id = "new0";
      tableElement.deleteRow(-1);
      record(tableView);
      const row = byId("r2");
      if (!(row instanceof window.HTMLTableRowElement)) throw new Error("Expected a row");
      row.insertCell(0).id = "new-cell";
      row.prepend(document.createElement("span"));
      record(tableView);
      row.deleteCell(0);
      byId("c4").before(document.createElement("th"));
      record(tableView);
    });
  });

  it("should follow rows moved between sections and to the table like jsdom", () => {
    expectSameAsJsdom(table, ({ document, byId, record }) => {
      record(tableView);
      byId("h1").append(byId("r6"));
      record(tableView);
      byId("t").append(byId("r2"));
      record(tableView);
      byId("t").prepend(byId("r5"));
      record(tableView);
      byId("t").prepend(byId("b2"));
      record(tableView);
      byId("f1").replaceWith(document.createElement("tbody"));
      record(tableView);
      byId("b1").innerHTML = "<tr id=x1></tr> <tr id=x2><td>a</td><td id=x3>b</td></tr>";
      record(tableView);
    });
  });

  it("should match jsdom for rows outside an HTML table", () => {
    expectSameAsJsdom(table, ({ document, byId, record }) => {
      record(tableView);
      const detached = document.createElement("tbody");
      detached.append(byId("r1"), byId("r2"));
      record(tableView, detached);
      const [r3, r4, h1] = [byId("r3"), byId("r4"), byId("h1")];
      const fragment = document.createDocumentFragment();
      fragment.append(byId("t"));
      record(tableView, fragment);
      const foreignTable = document.createElementNS("urn:x", "table");
      foreignTable.append(r3);
      record(tableView, fragment);
      record(tableView, foreignTable);
      const foreignRow = document.createElementNS("urn:x", "tr");
      foreignRow.append(document.createElement("td"));
      h1.append(foreignRow);
      record(tableView, fragment);
      const div = document.createElement("div");
      div.append(r4);
      record(tableView, div);
      bodyOf(document).append(fragment);
      record(tableView);
    });
  });

  it("should follow adoption into another document and another Window like jsdom", () => {
    expectSameAsJsdom(table, ({ Constructor, document, byId, record }) => {
      record(tableView);
      const other = document.implementation.createHTMLDocument("other");
      const adopted = other.adoptNode(byId("t"));
      bodyOf(other).append(adopted);
      record(tableView, other);
      other.getElementById("r1")?.remove();
      other.getElementById("b2")?.prepend(other.createElement("tr"));
      record(tableView, other);
      bodyOf(document).append(adopted);
      record(tableView);
      const foreign = new Constructor(table).window;
      try {
        bodyOf(foreign.document).append(adopted);
        record(tableView, foreign.document);
        foreign.document.getElementById("r2")?.remove();
        foreign.document.getElementById("c2")?.remove();
        record(tableView, foreign.document);
      } finally {
        foreign.close();
      }
    });
  });
});

const controls =
  `<form id=f><input id=a name=x><input name=x id=b><select name=s></select>` +
  `<img id=pic name=photo><input name=length><fieldset name=fs><input id=y></fieldset></form>` +
  `<input id=late form=f name=x><img id=stray name=photo>`;

const probes = ["a", "b", "x", "s", "y", "pic", "photo", "length", "fs", "late", "elements", "z"];

/** A named lookup's answer in a trace: a RadioNodeList's members, or one element's label. */
const lookupName = (window: Window, value: unknown): unknown =>
  value instanceof window.RadioNodeList ? Array.from(value, name) : name(value);

/** The form's controls and its named lookups through `elements`. */
function controlsView(window: Window, root: ParentNode): unknown {
  const form = root.querySelector("form");
  if (!(form instanceof window.HTMLFormElement)) return null;
  const elements = form.elements;
  return {
    length: [elements.length, Array.from(elements, name)],
    named: probes.map((key) => [
      lookupName(window, elements.namedItem(key)),
      lookupName(window, Reflect.get(elements, key)),
    ]),
  };
}

describe("HTMLFormElement.elements named lookups", () => {
  it("should follow control inserts, removals and name or id changes like jsdom", () => {
    expectSameAsJsdom(controls, ({ document, byId, record }) => {
      record(controlsView);
      byId("b").setAttribute("name", "z");
      record(controlsView);
      byId("a").id = "x";
      record(controlsView);
      const extra = document.createElement("textarea");
      extra.setAttribute("name", "x");
      byId("f").prepend(extra);
      record(controlsView);
      byId("late").remove();
      extra.remove();
      record(controlsView);
      byId("y").setAttribute("name", "s");
      byId("f").append(byId("stray"));
      record(controlsView);
      byId("pic").removeAttribute("name");
      byId("pic").id = "length";
      record(controlsView);
    });
  });

  it("should follow form attributes, moves and adoption like jsdom", () => {
    expectSameAsJsdom(controls, ({ document, byId, record }) => {
      record(controlsView);
      const outside = document.createElement("input");
      outside.setAttribute("name", "s");
      outside.setAttribute("form", "f");
      bodyOf(document).append(outside);
      record(controlsView);
      outside.setAttribute("form", "none");
      byId("a").setAttribute("form", "none");
      record(controlsView);
      const other = document.implementation.createHTMLDocument("other");
      const form = byId("f");
      bodyOf(other).append(other.adoptNode(form));
      record(controlsView, other);
      bodyOf(document).prepend(form);
      record(controlsView);
    });
  });

  it("should drop a control removed inside an adopting document", () => {
    // jsdom 31.3.0 keeps answering with the removed control here, so this pins the spec answer instead.
    // Given: a form adopted into a second document of the same Window, its collection already read.
    const { window } = new JSDOM(controls);
    try {
      const form = window.document.getElementById("f");
      if (!(form instanceof window.HTMLFormElement)) throw new Error("Expected the form");
      const other = window.document.implementation.createHTMLDocument("other");
      bodyOf(other).append(other.adoptNode(form));
      expect(form.elements.namedItem("b")).not.toBeNull();
      // When: a control is removed there.
      form.querySelector("#b")?.remove();
      // Then: the collection and the form's named properties no longer list it.
      expect([form.elements.length, form.elements.namedItem("b"), Reflect.get(form, "b")]).toEqual([
        5,
        null,
        undefined,
      ]);
    } finally {
      window.close();
    }
  });

  it("should answer form named properties from current images after each mutation", () => {
    // jsdom 31.3.0 has no form named properties, so this pins the spec answers on RunDOM alone.
    // Given: a form whose image named property was already read.
    const { window } = new JSDOM(controls);
    try {
      const document = window.document;
      const form = document.getElementById("f");
      const body = document.body;
      if (!(form instanceof window.HTMLFormElement) || !body) throw new Error("Expected the form");
      const read = (key: string): unknown => name(Reflect.get(form, key));
      const steps: unknown[] = [read("photo"), read("fresh")];
      // When: images are added to, renamed in and moved out of the form.
      const fresh = document.createElement("img");
      fresh.setAttribute("name", "fresh");
      fresh.id = "fresh-img";
      form.append(fresh);
      steps.push(read("fresh"));
      const pic = document.getElementById("pic");
      if (!pic) throw new Error("Expected the image");
      body.append(pic);
      steps.push(read("photo"), read("pic"));
      const stray = document.getElementById("stray");
      if (!stray) throw new Error("Expected the stray image");
      stray.id = "moved";
      form.append(stray);
      steps.push(read("moved"), read("photo"));
      // Then: every read reflects the form's images at that moment.
      expect(steps).toEqual(["pic", null, "fresh-img", null, null, "moved", "moved"]);
    } finally {
      window.close();
    }
  });
});

/** Labels elements by first sight, and lists by their members, so equal histories label equally. */
function labeller(): (value: unknown) => unknown {
  const serials = new WeakMap<object, string>();
  let next = 0;
  const label = (value: unknown): unknown => {
    if (value === null || value === undefined || typeof value !== "object") return value ?? null;
    if (!("localName" in value) && "length" in value)
      return Array.from(value as ArrayLike<unknown>, label);
    let serial = serials.get(value);
    if (serial === undefined) {
      serial = `${String(Reflect.get(value, "localName"))}${next++}`;
      serials.set(value, serial);
    }
    return serial;
  };
  return label;
}

// No fixture element starts with id q.
const idPool = ["a", "b", "c", "x", "y", "q"];

/**
 * Every id-keyed answer under `root`: `getElementById`, `#id`, named access on `window` for the
 * main document, label controls, and form and list associations.
 */
function idView(
  label: (value: unknown) => unknown,
  byName = false,
): (window: Window, root: ParentNode) => unknown {
  return (window, root) => {
    const isMain = root === window.document;
    const reads = idPool.map((id) => [
      "getElementById" in root ? label(root.getElementById(id)) : null,
      label(root.querySelector(`#${id}`)),
      isMain ? label(Reflect.get(window, id)) : null,
    ]);
    const controls = Array.from(root.querySelectorAll("label, input"), (node) => {
      if (!node) return null;
      if (byName)
        return node.localName === "label"
          ? label(Reflect.get(node, "control"))
          : [label(Reflect.get(node, "form")), label(Reflect.get(node, "list"))];
      if (node instanceof window.HTMLLabelElement) return label(node.control);
      if (node instanceof window.HTMLInputElement) return [label(node.form), label(node.list)];
      return null;
    });
    const empty = "getElementById" in root ? label(root.getElementById("")) : null;
    return { reads, controls, empty };
  };
}

// Padding puts the ids past the first 64 nodes, so RunDOM builds its document id index.
const idMarkup =
  `${"<p></p>".repeat(80)}<div id=x><span id=a>1</span><span id=a>2</span></div>` +
  `<form id=b></form><label id=l for=a>L</label><input id=i form=b list=c>` +
  `<datalist id=c></datalist><map name=m id=y></map><img usemap=#y>`;
// A doctype selects no-quirks mode, where RunDOM may answer `#id` from its id index.
const idModes = { "no-quirks": `<!doctype html>${idMarkup}`, quirks: idMarkup };

/** An element created in `document` with `id`. */
function withId(document: Document, tag: string, id: string): Element {
  const element = document.createElement(tag);
  element.id = id;
  return element;
}

describe("Document.getElementById and other id lookups after id changes", () => {
  for (const [mode, markup] of Object.entries(idModes)) {
    it(`should resolve duplicates to the first in tree order through removal, moves and renames like jsdom (${mode})`, () => {
      expectSameAsJsdom(markup, ({ window, document, byId, record }) => {
        // Given: two elements with id a, a form, a list and a label naming a.
        const view = idView(labeller());
        record(view);
        const first = byId("a");
        const second = first.nextElementSibling;
        if (!second) throw new Error("Expected the second a");
        const label = byId("l");
        // Two writes with no lookup between: the second must not claim a key awaiting repair.
        first.id = "q";
        label.id = "a";
        record(view);
        label.id = "l";
        first.id = "a";
        record(view);
        // When: the first holder is removed, put back, moved after, renamed, emptied and dropped.
        // Then: every lookup names the first remaining holder in tree order, as jsdom does.
        first.remove();
        record(view);
        second.before(first);
        record(view);
        bodyOf(document).append(first);
        record(view);
        second.id = "c";
        record(view);
        first.id = "";
        record(view);
        first.removeAttribute("id");
        record(view);
        second.toggleAttribute("id");
        record(view);
        const detached = withId(document, "input", "a");
        detached.id = "y";
        const child = detached.appendChild(withId(document, "i", "a"));
        child.id = "q";
        record(view);
        bodyOf(document).prepend(detached);
        record(view);
        detached.setAttributeNS(null, "id", "c");
        byId("x").setAttributeNS("urn:x", "p:id", "b");
        record(view);
        const attr = document.createAttribute("id");
        attr.value = "x";
        second.setAttributeNode(attr);
        record(view);
        attr.value = "b";
        record(view);
        byId("i").setAttribute("list", "a");
        byId("l").setAttribute("for", "c");
        record(view);
      });
    });
  }

  it("should follow elements moved between documents and Windows like jsdom", () => {
    expectSameAsJsdom(idModes["no-quirks"], ({ Constructor, document, byId, record }) => {
      // Given: the id fixture, another document and another Window built from the same markup.
      const view = idView(labeller());
      record(view);
      const other = document.implementation.createHTMLDocument("other");
      // When: holders move out, change id there, come back, and arrive from the other Window.
      // Then: both documents answer like jsdom after each step.
      bodyOf(other).append(other.adoptNode(byId("a")), other.importNode(byId("b"), true));
      record(view);
      record(view, other);
      const moved = other.getElementById("a");
      if (!moved) throw new Error("Expected the adopted element");
      moved.id = "q";
      record(view);
      moved.id = "b";
      record(view, other);
      bodyOf(document).prepend(moved);
      record(view);
      record(view, other);
      const foreign = new Constructor(idModes["no-quirks"]).window;
      try {
        const label = foreign.document.getElementById("c");
        if (!label) throw new Error("Expected the foreign datalist");
        byId("x").before(label);
        record(view);
        label.id = "a";
        record(view);
        foreign.document.body?.prepend(label);
        record(view);
        record(view, foreign.document);
      } finally {
        foreign.close();
      }
      bodyOf(document).append(byId("x").cloneNode(true));
      record(view);
    });
  });

  it("should keep shadow trees, fragments and templates apart from the document like jsdom", () => {
    expectSameAsJsdom(idModes["no-quirks"], ({ window, document, byId, record }) => {
      // Given: a shadow root, a fragment and a template, each holding ids the document also has.
      const view = idView(labeller());
      const host = document.createElement("section");
      bodyOf(document).prepend(host);
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = `<span id=a></span><label for=x></label><input id=x list=b><b id=b></b>`;
      record(view);
      record(view, shadow);
      // When: ids change inside the shadow tree and elements cross its boundary and the fragment's.
      // Then: each root answers only from its own tree, like jsdom.
      const inner = shadow.getElementById("a");
      if (!inner) throw new Error("Expected the shadow span");
      inner.id = "q";
      record(view);
      inner.id = "y";
      record(view, shadow);
      shadow.prepend(byId("a"));
      record(view);
      record(view, shadow);
      bodyOf(document).append(inner);
      record(view);
      const fragment = document.createDocumentFragment();
      fragment.append(withId(document, "i", "c"), byId("x"));
      record(view, fragment);
      record(view);
      const late = fragment.querySelector("#c");
      if (late) late.id = "b";
      record(view, fragment);
      bodyOf(document).prepend(fragment);
      record(view);
      const template = document.createElement("template");
      if (!(template instanceof window.HTMLTemplateElement)) throw new Error("Expected a template");
      template.innerHTML = `<p id=a></p><p id=y></p>`;
      bodyOf(document).prepend(template);
      record(view);
      record(view, template.content);
    });
  });
});

const idSnippets = [
  `<span id=a></span><span id=b></span>`,
  `<label for=c>L</label><input id=c form=b list=x>`,
  `<datalist id=x></datalist><form id=b></form>`,
  `<i id=y><i id=a></i></i>`,
  "",
];
const idTags = ["span", "input", "label", "form", "datalist"];
const idValues = [...idPool, "", "A"];

/** Every element under `root`, in tree order. */
const elementsIn = (root: ParentNode): Element[] =>
  Array.from(root.querySelectorAll("*")).filter((node): node is Element => node !== undefined);

/** One random id step: an id write by any route, a structure edit, or a move between trees. */
function randomIdStep(
  scene: Scene,
  next: (limit: number) => number,
  roots: readonly ParentNode[],
  held: readonly Element[],
): void {
  const pick = <T>(items: readonly T[]): T => {
    const item = items[next(items.length)];
    if (item === undefined) throw new Error("Expected a non-empty choice");
    return item;
  };
  const all = roots.flatMap(elementsIn);
  const local = elementsIn(bodyOf(scene.document));
  const target =
    local.length && next(3) ? pick(local) : all.length && next(2) ? pick(all) : pick(held);
  const document = target.ownerDocument ?? scene.document;
  const id = pick(idValues);
  switch (next(13)) {
    case 0:
    case 1:
      target.setAttribute("id", id);
      break;
    case 2:
      target.id = id;
      break;
    case 3:
      target.removeAttribute("id");
      break;
    case 4:
      target.toggleAttribute("id");
      break;
    case 5:
      // An unprefixed namespaced id would meet RunDOM's older `id` setter difference: it writes the
      // first attribute with qualified name id, where jsdom writes the null-namespace one.
      if (next(2)) target.setAttributeNS(null, "id", id);
      else target.setAttributeNS("urn:x", "p:id", id);
      break;
    case 6: {
      const created = withId(document, pick(idTags), id);
      if (next(2)) target.append(created);
      else target.before(created);
      break;
    }
    case 7:
      target.remove();
      break;
    case 8: {
      const parent = pick([...roots, ...all, ...held]);
      if (!target.contains(parent)) parent.insertBefore(target, next(2) ? parent.firstChild : null);
      break;
    }
    case 9:
      target.innerHTML = pick(idSnippets);
      break;
    case 10:
      target.replaceWith(withId(document, pick(idTags), id));
      break;
    case 11: {
      const attr = target.getAttributeNode("id");
      if (attr) attr.value = id;
      break;
    }
    default:
      // Refills a document that random removals have emptied, else duplicates a subtree.
      if (local.length < 20)
        bodyOf(scene.document).insertAdjacentHTML("beforeend", idSnippets.join(""));
      else target.after(target.cloneNode(true));
  }
}

describe("Document.getElementById under random id mutation", () => {
  it("should match jsdom after every one of 3,000 random id mutations", () => {
    // Given: a document, a shadow root, another document and another Window, plus detached elements.
    // When: random id writes, structure edits and moves between those trees run.
    // Then: after each step every id lookup in the document and the shadow root equals jsdom's.
    const run = (Constructor: typeof JSDOM): unknown[] => {
      const steps: unknown[] = [];
      trace(Constructor, idModes["no-quirks"], (scene) => {
        const next = random(0x1d5);
        const view = idView(labeller());
        // The host sits outside body, so no step disconnects it: RunDOM and jsdom already differ on
        // the form owner of a control in a disconnected shadow tree.
        const host = scene.document.createElement("section");
        bodyOf(scene.document).after(host);
        const shadow = host.attachShadow({ mode: "open" });
        shadow.innerHTML = idSnippets.join("");
        const other = scene.document.implementation.createHTMLDocument("other");
        bodyOf(other).innerHTML = idSnippets.join("");
        const foreign = new scene.Constructor(idModes["no-quirks"]).window;
        try {
          const roots = [bodyOf(scene.document), shadow, bodyOf(other), bodyOf(foreign.document)];
          const held = ["span", "input", "i"].map((tag) => withId(scene.document, tag, "a"));
          for (let step = 0; step < 3_000; step++) {
            let error = "";
            try {
              randomIdStep(scene, next, roots, held);
            } catch (cause) {
              error = cause instanceof Error ? cause.name : String(cause);
            }
            steps.push([error, view(scene.window, scene.document), view(scene.window, shadow)]);
          }
        } finally {
          foreign.close();
        }
      });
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

const idStructurePool: StructurePool = {
  snippets: idSnippets,
  decorate: (element, next) => {
    if (next(3)) element.id = idValues[next(idValues.length)] ?? "";
  },
};

describe("Document.getElementById and other id lookups after structure changes", () => {
  const kinds = Object.keys(structureChanges({} as never, idStructurePool));
  for (const kind of kinds) {
    it(`should match jsdom after ${kind} of duplicate, unique and container holders`, () => {
      // Given: the id fixture with its index built, two holders of id a, another document and
      // another Window.
      // When: the same kind of structure change hits the first a, the second a and the container x.
      // Then: every id lookup answers like jsdom after each change.
      expectSameAsJsdom(idModes["no-quirks"], ({ Constructor, document, record }) => {
        const view = idView(labeller());
        record(view);
        const other = document.implementation.createHTMLDocument("other");
        bodyOf(other).innerHTML = idSnippets.join("");
        const foreign = new Constructor(idModes["no-quirks"]).window;
        try {
          const change = structureChanges(
            { document, other, foreign: foreign.document },
            idStructurePool,
          )[kind];
          const next = random(kind.length);
          const first = document.getElementById("a");
          const targets = [first, first?.nextElementSibling, document.getElementById("x")];
          for (const target of targets) {
            if (!target) continue;
            let error = "ok";
            try {
              change?.(target, next);
            } catch (cause) {
              error = cause instanceof Error ? cause.name : String(cause);
            }
            record(() => error);
            record(view);
          }
        } finally {
          foreign.close();
        }
      });
    });
  }

  it("should match jsdom after every one of 3,000 random structure changes", () => {
    // Given: the id fixture, another document and another Window.
    // When: random structure changes of every kind run on elements of all three.
    // Then: after each step every id lookup in the document equals jsdom's.
    const run = (Constructor: typeof JSDOM): unknown[] => {
      const steps: unknown[] = [];
      trace(Constructor, idModes["no-quirks"], ({ document, window }) => {
        const next = random(0x3b7);
        // By name: a node moved through another Window can come back with that Window's wrapper in
        // RunDOM where jsdom keeps this Window's, which `instanceof` would report as an id difference.
        const view = idView(labeller(), true);
        const other = document.implementation.createHTMLDocument("other");
        bodyOf(other).innerHTML = idSnippets.join("");
        const foreign = new Constructor(idModes["no-quirks"]).window;
        try {
          const changes = Object.values(
            structureChanges({ document, other, foreign: foreign.document }, idStructurePool),
          );
          for (let step = 0; step < 3_000; step++) {
            const local = elementsWithin(bodyOf(document));
            if (local.length < 40) bodyOf(document).insertAdjacentHTML("beforeend", idMarkup);
            const pool = next(4) ? local : elementsWithin(bodyOf(other));
            const target =
              pool[next(pool.length)] ?? bodyOf(document).appendChild(document.createElement("i"));
            let error = "";
            try {
              changes[next(changes.length)]?.(target, next);
            } catch (cause) {
              error = cause instanceof Error ? cause.name : String(cause);
            }
            steps.push([error, view(window, document)]);
          }
        } finally {
          foreign.close();
        }
      });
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

  it("should match jsdom for ids the parser inserts during document.write", () => {
    // Given: a page whose scripts look ids up, then write more holders, then look up again.
    // When: the parser inserts the written holders after the id index exists.
    // Then: every recorded answer equals jsdom's.
    const page =
      `<!doctype html><body>${"<p></p>".repeat(80)}<i id=a class=one></i><script>` +
      `window.log = [];` +
      `const read = () => window.log.push(["a", "w", "q"].map((id) => [document.getElementById(id)?.className ?? null, document.querySelector("#" + id)?.className ?? null]));` +
      `read(); read();` +
      `document.write("<b id=w class=two></b><b id=a class=three></b>");` +
      `read();` +
      `</script><script>read(); document.write("<u id=q class=four></u>"); document.getElementById("a").remove(); read();</script></body>`;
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

  it("should name the first holder when a replacement follows an id write to a key awaiting repair", () => {
    // Given: two holders of id x with the index built, the first removed so x awaits repair.
    // When: a later element takes id x, then is replaced by another element with id x.
    // Then: the lookup names the remaining first holder in tree order, as jsdom does.
    expectSameAsJsdom(
      `<!doctype html><div id=x class=a></div><div id=x class=b></div><div class=c></div>${"<p></p>".repeat(100)}`,
      ({ document, record }) => {
        const read = () => document.getElementById("x")?.className ?? null;
        for (let index = 0; index < 6; index++) document.getElementById(`z${index}`);
        record(read);
        document.querySelector("#x")?.remove();
        const later = document.querySelector(".c");
        if (!later) throw new Error("Expected the third div");
        later.id = "x";
        const replacement = document.createElement("div");
        replacement.className = "d";
        replacement.id = "x";
        later.replaceWith(replacement);
        record(read);
      },
    );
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

interface RowFixture {
  readonly window: Window;
  readonly rows: readonly Element[];
}

/** A no-quirks document of `size` list rows, each with its own id. */
const rowsOf = (size: number): RowFixture => {
  let markup = "<!doctype html><ul>";
  for (let index = 0; index < size; index++) markup += `<li id=row${index}></li>`;
  const { window } = new JSDOM(`${markup}</ul>`);
  return { window, rows: elementsIn(window.document).filter((node) => node.localName === "li") };
};

// Fresh ids across calibration repeats, so every write is a change to an unused id.
let renamed = 0;

/** Gives one row a fresh id per row, then counts the rows `find` returns for that id. */
function renameThenFind({ rows }: RowFixture, find: (id: string) => Element | null): number {
  let found = 0;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[(index * 4093) % rows.length];
    if (!row) continue;
    const id = `unique${renamed++}`;
    row.id = id;
    if (find(id) === row) found++;
  }
  return found;
}

describe("id change then lookup scaling", () => {
  // Each case: given n rows with ids, when one row's id changes to an unused value before each of
  // n lookups, then time grows linearly, which holds only while no lookup walks the document.
  expectLinear(
    "changes a row's id, then finds it with getElementById",
    rowsOf,
    (fixture) => renameThenFind(fixture, (id) => fixture.window.document.getElementById(id)),
    ({ window }) => window.close(),
  );

  expectLinear(
    "changes a row's id, then finds it with querySelector('#id')",
    rowsOf,
    (fixture) => renameThenFind(fixture, (id) => fixture.window.document.querySelector(`#${id}`)),
    ({ window }) => window.close(),
  );
});

describe("structure change then lookup scaling", () => {
  // Each case: given n rows with ids, when one node enters or leaves before each of n lookups of
  // its id, then time grows linearly, which holds only while the id index follows the change.
  expectLinear(
    "appends a row with a fresh id, then finds it with getElementById",
    rowsOf,
    ({ window, rows }) => {
      const list = rows[0]?.parentNode;
      let found = 0;
      for (let index = 0; index < rows.length; index++) {
        const row = window.document.createElement("li");
        row.id = `unique${renamed++}`;
        list?.appendChild(row);
        if (window.document.getElementById(row.id) === row) found++;
        row.remove();
      }
      return found;
    },
    ({ window }) => window.close(),
  );

  expectLinear(
    "removes a row, then misses its id with getElementById",
    rowsOf,
    ({ window, rows }) => {
      let missed = 0;
      for (let index = 0; index < rows.length; index++) {
        const row = rows[(index * 4093) % rows.length];
        const next = row?.nextSibling ?? null;
        const parent = row?.parentNode;
        if (!row || !parent) continue;
        row.remove();
        if (window.document.getElementById(row.id) === null) missed++;
        parent.insertBefore(row, next);
      }
      return missed;
    },
    ({ window }) => window.close(),
  );
});
