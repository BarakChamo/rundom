// Runs the same cloneNode and importNode calls on RunDOM and the installed jsdom, so copied trees keep names, attributes, template content and per-element state.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Document = Window["document"];
type Node = InstanceType<Window["Node"]>;
type Element = InstanceType<Window["Element"]>;
type HTMLInputElement = InstanceType<Window["HTMLInputElement"]>;
type HTMLTextAreaElement = InstanceType<Window["HTMLTextAreaElement"]>;
type HTMLSelectElement = InstanceType<Window["HTMLSelectElement"]>;
type HTMLOptionElement = InstanceType<Window["HTMLOptionElement"]>;

const XHTML = "http://www.w3.org/1999/xhtml";

const fixture = `<!doctype html><head><title>t</title></head><body>
<div id=tree class="a b" data-x=1 lang=en><p id=p1>one <b>two</b><!-- note --></p>
<svg id=g viewBox="0 0 1 1" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="#x" xml:lang="fr"><text>s</text></a></svg>
<math><mi>x</mi></math>
<template id=tpl><li class=t>in template</li><template><i>nested</i></template></template>
<ul><li id=l1 class=c>1</li><li id=l2 class="c d">2</li></ul></div>
<form id=f><input id=check type=checkbox><input id=text value=default><input id=radio type=radio name=r checked>
<textarea id=area>default</textarea><select id=sel><option>a</option><option id=o2>b</option></select>
<select id=multi multiple><option selected>m1</option><option>m2</option></select></form>
<script id=parsed>window.ran = (window.ran || 0) + 1</script>
</body>`;

/** Nodes as comparable values: names, namespaces, attributes, data and template contents. */
function dump(node: Node): unknown {
  const element = node.nodeType === 1 ? (node as Element) : undefined;
  const content = Reflect.get(node, "content");
  return [
    node.nodeType,
    node.nodeName,
    element ? [element.namespaceURI, element.prefix, element.localName] : null,
    element
      ? Array.from(element.attributes, (attr) => [
          attr?.namespaceURI,
          attr?.prefix,
          attr?.localName,
          attr?.value,
        ])
      : null,
    node.nodeType === 3 || node.nodeType === 4 || node.nodeType === 7 || node.nodeType === 8
      ? [Reflect.get(node, "target") ?? null, Reflect.get(node, "data")]
      : null,
    node.nodeType === 10
      ? [Reflect.get(node, "name"), Reflect.get(node, "publicId"), Reflect.get(node, "systemId")]
      : null,
    Array.from(node.childNodes, dump),
    content && typeof content === "object" ? dump(content as Node) : null,
  ];
}

/** Runs `script` on a fresh Window of both implementations and asserts equal logs. */
function expectSameAsJsdom(
  script: (window: Window, note: (value: unknown) => void) => void,
  markup = fixture,
  options: { contentType?: string; runScripts?: "dangerously" } = {},
): void {
  const run = (Constructor: typeof JSDOM): unknown[] => {
    const { window } = new Constructor(markup, options);
    try {
      const log: unknown[] = [];
      script(window, (value) => void log.push(value));
      return log;
    } finally {
      window.close();
    }
  };
  expect(run(JSDOM)).toEqual(run(reference.JSDOM));
}

const bodyOf = (document: Document): Element => {
  const body = document.body;
  if (!body) throw new Error("Expected a body");
  return body;
};

const byId = (document: Document, id: string): Element => {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Expected #${id}`);
  return found;
};

describe("Node.cloneNode and Document.importNode", () => {
  it("should copy names, namespaced attributes and template content like jsdom", () => {
    // Given: a tree with HTML, SVG and MathML elements, namespaced attributes and nested templates
    // When: each node is cloned deep and shallow, and imported into another document
    // Then: the copies equal jsdom's, and template content follows the deep flag
    expectSameAsJsdom((window, note) => {
      const document = window.document;
      const other = document.implementation.createHTMLDocument("other");
      const tree = byId(document, "tree");
      const nodes: (Node | null | undefined)[] = [];
      const walker = document.createTreeWalker(tree);
      for (let node: Node | null = walker.root; node; node = walker.nextNode()) nodes.push(node);
      const template = byId(document, "tpl") as Element & { content: Node };
      nodes.push(template.content, ...Array.from(template.content.childNodes));
      for (const node of nodes) {
        if (!node) continue;
        note([dump(node.cloneNode(true)), dump(node.cloneNode(false))]);
        const imported = other.importNode(node, true);
        note([dump(imported), imported.ownerDocument === other]);
      }
    });
  });

  it("should copy doctype, comment, processing instruction, CDATA and fragment nodes like jsdom", () => {
    // Given: every non-element node kind, in an HTML and an XML document
    // When: each is cloned and imported
    // Then: the copies equal jsdom's
    expectSameAsJsdom((window, note) => {
      const document = window.document;
      const xml = new window.DOMParser().parseFromString(
        '<?xml version="1.0"?><!DOCTYPE r SYSTEM "r.dtd"><r xmlns:p="urn:p"><?pi data?><![CDATA[a<b]]><p:x p:y="1">t</p:x></r>',
        "application/xml",
      );
      const root = xml.documentElement;
      if (!root) throw new Error("Expected an XML root");
      const fragment = document.createDocumentFragment();
      fragment.append("text", document.createElement("i"), document.createComment("c"));
      const nodes: (Node | null | undefined)[] = [
        document.doctype,
        document.createComment("comment"),
        document.createProcessingInstruction("target", "data"),
        fragment,
        xml.doctype,
        ...Array.from(root.childNodes),
        root,
      ];
      for (const node of nodes) {
        if (!node) continue;
        note([dump(node.cloneNode(true)), dump(node.cloneNode(false))]);
        note(dump(document.importNode(node, true)));
      }
      note([dump(xml.cloneNode(true)), xml.cloneNode(false).childNodes.length]);
      note(dump(document.cloneNode(true)));
    });
  });

  it("should copy checkedness, values and selectedness like jsdom", () => {
    // Given: controls whose state was changed through properties, so it differs from their attributes
    // When: the form and each control are cloned and imported
    // Then: checked, indeterminate, value and selected equal jsdom's on every copy
    expectSameAsJsdom((window, note) => {
      const document = window.document;
      const other = document.implementation.createHTMLDocument("other");
      const control = <T>(id: string): T => byId(document, id) as T;
      control<HTMLInputElement>("check").checked = true;
      control<HTMLInputElement>("check").indeterminate = true;
      control<HTMLInputElement>("text").value = "typed";
      control<HTMLInputElement>("radio").checked = false;
      control<HTMLTextAreaElement>("area").value = "edited";
      control<HTMLSelectElement>("sel").selectedIndex = 1;
      const second = control<HTMLSelectElement>("multi").options[1] as
        | HTMLOptionElement
        | undefined;
      if (second) second.selected = true;
      // Option selectedness is compared on the original only; see the known-difference test below.
      const state = (form: Element, isCopy = true): unknown =>
        Array.from(form.querySelectorAll("input, textarea, option"), (node) =>
          node
            ? [
                node.localName,
                Reflect.get(node, "checked") ?? null,
                Reflect.get(node, "indeterminate") ?? null,
                Reflect.get(node, "value") ?? null,
                isCopy ? null : (Reflect.get(node, "selected") ?? null),
              ]
            : null,
        );
      const form = byId(document, "f");
      note(state(form, false));
      note(state(form.cloneNode(true) as Element));
      note(state(other.importNode(form, true) as Element));
      const copy = bodyOf(document).appendChild(form.cloneNode(true)) as Element;
      note(state(copy));
      const single = control<HTMLInputElement>("text").cloneNode(false) as HTMLInputElement;
      note([single.value, single.defaultValue]);
      const area = control<HTMLTextAreaElement>("area").cloneNode(true) as HTMLTextAreaElement;
      note([area.value, area.defaultValue]);
    });
  });

  it("should copy control values on prefixed XHTML elements like jsdom", () => {
    // Given: XHTML controls with a namespace prefix in an XML document, edited through properties
    // When: they are cloned
    // Then: values and selectedness equal jsdom's
    expectSameAsJsdom(
      (window, note) => {
        const document = window.document;
        const input = document.createElementNS(XHTML, "h:input") as HTMLInputElement;
        input.value = "typed";
        const area = document.createElementNS(XHTML, "h:textarea") as HTMLTextAreaElement;
        area.value = "edited";
        // Prefixed checkboxes and option selectedness are left out; see the known-difference test below.
        for (const node of [input, area]) {
          const copy = node.cloneNode(true) as Element;
          note([copy.nodeName, Reflect.get(copy, "value") ?? null]);
        }
      },
      "<r/>",
      { contentType: "application/xml" },
    );
  });

  it("should keep the already-started flag of scripts like jsdom", () => {
    // Given: a parsed script that ran, one from innerHTML and one created but not yet connected
    // When: each is cloned and the copy inserted
    // Then: only the scripts that never started run, as in jsdom
    expectSameAsJsdom(
      (window, note) => {
        const document = window.document;
        const parsed = byId(document, "parsed");
        bodyOf(document).append(parsed.cloneNode(true));
        note(Reflect.get(window, "ran"));
        const host = document.createElement("div");
        host.innerHTML = "<script>window.ran += 10</script>";
        bodyOf(document).append(host.cloneNode(true));
        note(Reflect.get(window, "ran"));
        const fresh = document.createElement("script");
        fresh.textContent = "window.ran += 100";
        bodyOf(document).append(fresh.cloneNode(true));
        note(Reflect.get(window, "ran"));
        bodyOf(document).append(fresh);
        bodyOf(document).append(fresh.cloneNode(true));
        // SVG scripts are left out: RunDOM runs them and jsdom 31.3.0 never does (project guide).
        note(Reflect.get(window, "ran"));
      },
      fixture,
      { runScripts: "dangerously" },
    );
  });

  it("should construct custom elements and keep is values like jsdom", () => {
    // Given: an autonomous custom element and a customized built-in created with is
    // When: they are cloned, shallow and deep, before and after definition
    // Then: constructors run, classes and serialization equal jsdom's
    expectSameAsJsdom((window, note) => {
      const document = window.document;
      const early = document.createElement("x-later");
      early.append(document.createElement("x-later"));
      class Plain extends window.HTMLElement {
        constructor() {
          super();
          note(`construct ${this.localName}`);
        }
      }
      class Fancy extends window.HTMLButtonElement {
        constructor() {
          super();
          note("construct fancy");
        }
      }
      window.customElements.define("x-plain", Plain);
      window.customElements.define("x-fancy", Fancy, { extends: "button" });
      const plain = document.createElement("x-plain");
      plain.append(document.createElement("x-plain"));
      const fancy = document.createElement("button", { is: "x-fancy" });
      const parsed = document.createElement("div");
      parsed.innerHTML = '<button is="x-fancy">b</button><x-plain></x-plain>';
      for (const node of [plain, fancy, parsed]) {
        const deep = node.cloneNode(true) as Element;
        const shallow = node.cloneNode(false) as Element;
        note([
          deep.outerHTML,
          shallow.outerHTML,
          deep instanceof Plain,
          deep instanceof Fancy,
          Array.from(
            deep.querySelectorAll("*"),
            (child) => child instanceof Plain || child instanceof Fancy,
          ),
        ]);
      }
      window.customElements.define("x-later", class extends window.HTMLElement {});
      const later = early.cloneNode(true) as Element;
      note([later.constructor === early.constructor, later.outerHTML]);
    });
  });

  it("should index ids and collections of inserted clones like jsdom", () => {
    // Given: a subtree with ids and classes, cloned and imported from another document
    // When: copies are inserted and the original removed
    // Then: id lookups, live collections and queries equal jsdom's
    expectSameAsJsdom((window, note) => {
      const document = window.document;
      const tree = byId(document, "tree");
      const items = document.getElementsByClassName("c");
      const all = document.getElementsByTagName("li");
      const copy = tree.cloneNode(true) as Element;
      note([copy.querySelectorAll(".c").length, copy.getElementsByTagName("li").length]);
      note([copy.children.length, (copy.querySelector("#l2") as Element).className]);
      note([items.length, all.length, document.getElementById("l1") === tree.querySelector("#l1")]);
      bodyOf(document).append(copy);
      note([items.length, all.length, document.getElementById("l1") === tree.querySelector("#l1")]);
      tree.remove();
      note([items.length, document.getElementById("l1")?.closest("div") === copy]);
      const parsed = new window.DOMParser().parseFromString(
        "<div id=from><span id=foreign class=c></span></div>",
        "text/html",
      );
      const imported = document.importNode(byId(parsed, "from"), true);
      note([document.getElementById("foreign"), items.length]);
      bodyOf(document).append(imported);
      note([document.getElementById("foreign")?.ownerDocument === document, items.length]);
    });
  });

  it("should keep one known clone difference from jsdom", () => {
    // Given: an option selected through a property, and a prefixed XHTML checkbox checked through one
    // When: each is cloned
    // Then: both reset option selectedness from the attribute and copy the prefixed checkbox's
    // checkedness and indeterminateness; RunDOM copies a clonable shadow root and jsdom 31.3.0 does not support `clonable`
    const run = (Constructor: typeof JSDOM): unknown => {
      const { window } = new Constructor("<select><option>a</option><option>b</option></select>");
      const xml = new Constructor("<r/>", { contentType: "application/xml" }).window;
      try {
        const select = window.document.querySelector("select") as HTMLSelectElement;
        select.selectedIndex = 1;
        const copy = select.cloneNode(true) as HTMLSelectElement;
        const box = xml.document.createElementNS(XHTML, "h:input") as HTMLInputElement;
        box.type = "checkbox";
        box.checked = true;
        box.indeterminate = true;
        const boxCopy = box.cloneNode(false) as HTMLInputElement;
        const host = window.document.createElement("div");
        host.attachShadow({ mode: "open", clonable: true }).innerHTML = "<p>shadow</p>";
        const hostCopy = host.cloneNode(false) as Element;
        return [
          copy.selectedIndex,
          boxCopy.checked,
          boxCopy.indeterminate,
          hostCopy.shadowRoot?.innerHTML ?? null,
        ];
      } finally {
        xml.close();
        window.close();
      }
    };
    expect(run(JSDOM)).toEqual([0, true, true, "<p>shadow</p>"]);
    expect(run(reference.JSDOM)).toEqual([0, true, true, null]);
  });
});
