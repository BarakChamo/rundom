// Runs the same mutation scripts on RunDOM and the installed jsdom, so lookups that RunDOM answers from a
// cached id index or a cached table position never serve a stale answer.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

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
    // jsdom 31.0.1 keeps answering with the removed control here, so this pins the spec answer instead.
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
    // jsdom 31.0.1 has no form named properties, so this pins the spec answers on RunDOM alone.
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
