// Runs the same innerHTML writes on RunDOM and the installed jsdom, so markup that parses to one text node keeps jsdom's tree, records and side effects in every context.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Document = Window["document"];
type Node = InstanceType<Window["Node"]>;
type Element = InstanceType<Window["Element"]>;
type HTMLTextAreaElement = InstanceType<Window["HTMLTextAreaElement"]>;
type HTMLSelectElement = InstanceType<Window["HTMLSelectElement"]>;
type HTMLOptionElement = InstanceType<Window["HTMLOptionElement"]>;

const SVG = "http://www.w3.org/2000/svg";
const MATHML = "http://www.w3.org/1998/Math/MathML";

/** Every insertion mode and tokenizer state a fragment context can select, plus foreign content. */
const contexts: readonly (readonly [namespace: string | null, ...path: string[]])[] = [
  ...[
    "div",
    "p",
    "span",
    "a",
    "body",
    "html",
    "head",
    "frameset",
    "frame",
    "pre",
    "listing",
    "textarea",
    "title",
    "script",
    "style",
    "noscript",
    "plaintext",
    "xmp",
    "iframe",
    "noembed",
    "noframes",
    "template",
    "select",
    "option",
    "optgroup",
    "table",
    "tbody",
    "thead",
    "tfoot",
    "tr",
    "td",
    "th",
    "caption",
    "colgroup",
    "col",
    "ul",
    "li",
    "button",
    "form",
    "x-text",
  ].map((name) => [null, name] as const),
  [SVG, "svg"],
  [SVG, "svg", "foreignObject"],
  [SVG, "svg", "title"],
  [SVG, "svg", "desc"],
  [MATHML, "math"],
  [MATHML, "math", "mi"],
  [MATHML, "math", "annotation-xml"],
];

/** Text the fast path must take or decline, including every character the tokenizer rewrites. */
const markups = [
  "",
  "plain",
  " ",
  "\n",
  "  \t\f ",
  "\nlead",
  "\n\nlead",
  "\r\nlead",
  "a\rb",
  "a\r\nb",
  "a\0b",
  "\0",
  "a&b",
  "&amp;",
  "a&",
  "a<b",
  "<",
  "</",
  "a>b",
  "x y",
  "\ud800 lone",
  "￾￿",
  "line one\nline two",
  "]]>",
  "\"quoted\" and 'single'",
  "text".repeat(300),
];

/** Nodes as comparable values, template contents included. */
function dump(node: Node): unknown {
  const children = Array.from(node.childNodes, dump);
  const content = Reflect.get(node, "content");
  return [
    node.nodeType,
    node.nodeName,
    node.nodeType === 3 || node.nodeType === 8 ? Reflect.get(node, "data") : null,
    children,
    content && typeof content === "object" ? dump(content as Node) : null,
  ];
}

/** An implementation's error as a comparable value, since messages differ between them. */
const attempt = (run: () => unknown): unknown => {
  try {
    return run();
  } catch (error) {
    return `throws ${error instanceof Error ? error.name : String(error)}`;
  }
};

/** The document's head and body, which every fixture here has. */
function parts(document: Document): { head: Element; body: Element } {
  const { head, body } = document;
  if (!head || !body) throw new Error("Expected a head and a body");
  return { head, body };
}

/** Builds the context path under `parent`, returning the innermost element. */
function build(
  document: Document,
  parent: Element,
  [namespace, ...path]: readonly [string | null, ...string[]],
): Element {
  let host = parent;
  for (const name of path) {
    const element = namespace
      ? document.createElementNS(namespace, name)
      : document.createElement(name);
    host.append(element);
    host = element;
  }
  return host;
}

/** Writes every markup into every context, connected, detached and in a held subtree, and logs the result. */
function contextTrace(Constructor: typeof JSDOM): unknown[] {
  const { window } = new Constructor("<!doctype html><body>");
  try {
    const document = window.document;
    const { body } = parts(document);
    const log: unknown[] = [];
    for (const context of contexts)
      for (const markup of markups) {
        const connected = build(document, body, context);
        const detached = build(document, document.createElement("div"), context);
        for (const target of [connected, detached]) {
          target.append("old", document.createElement("b"));
          log.push([
            context.join(" "),
            JSON.stringify(markup.slice(0, 20)),
            attempt(() => {
              target.innerHTML = markup;
              // Known difference, not from this path: with scripting off jsdom escapes
              // noscript text when serializing and RunDOM writes it raw.
              const serialized = target.localName === "noscript" ? null : target.innerHTML;
              return [dump(target), serialized, target.textContent];
            }),
          ]);
        }
        body.textContent = "";
      }
    return log;
  } finally {
    window.close();
  }
}

/** Runs `script` on a fresh Window of both implementations and asserts equal logs. */
function expectSameAsJsdom(
  script: (window: Window, note: (value: unknown) => void) => void,
  markup = "<!doctype html><body>",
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

describe("Element.innerHTML with text-only markup", () => {
  it("should build the same children as jsdom in every context", () => {
    // Given: each context element, connected and detached, holding old children
    // When: each markup, including the characters the tokenizer rewrites, is written
    // Then: children, serialization and text equal jsdom's
    const ours = contextTrace(JSDOM);
    const theirs = contextTrace(reference.JSDOM);
    const index = ours.findIndex(
      (entry, at) => JSON.stringify(entry) !== JSON.stringify(theirs[at]),
    );
    expect(index === -1 ? null : [ours[index], theirs[index]]).toEqual(null);
    expect(ours.length).toBe(theirs.length);
  });

  it("should parse text with the XML parser in an XML document", () => {
    // Given: an XML document's element holding old children
    // When: plain text, entities and markup characters are written
    // Then: the XML parser's result or error equals jsdom's
    expectSameAsJsdom(
      (window, note) => {
        const root = window.document.documentElement;
        if (!root) throw new Error("Expected a root");
        for (const markup of ["", "plain", "a&amp;b", "a&b", "a<b", "\nx", "a\r\nb", "]]>"]) {
          root.append("old");
          note(attempt(() => ((root.innerHTML = markup), dump(root))));
        }
      },
      "<root><x/></root>",
      { contentType: "application/xml" },
    );
  });

  it("should queue the same mutation records as jsdom", () => {
    // Given: observed targets with and without old children
    // When: text is written, then written again, then cleared
    // Then: record types, targets, added and removed nodes equal jsdom's
    expectSameAsJsdom((window, note) => {
      const document = window.document;
      const { body } = parts(document);
      const target = document.createElement("div");
      body.append(target);
      target.append("a", document.createElement("i"));
      const observer = new window.MutationObserver(() => undefined);
      observer.observe(body, { childList: true, subtree: true, characterData: true });
      for (const markup of ["one", "two", "", "", "three"]) target.innerHTML = markup;
      note(
        observer
          .takeRecords()
          .map((record) => [
            record.type,
            record.target.nodeName,
            Array.from(record.addedNodes, dump),
            Array.from(record.removedNodes, dump),
            record.previousSibling?.nodeName ?? null,
            record.nextSibling?.nodeName ?? null,
          ]),
      );
    });
  });

  it("should run custom-element reactions and keep held ranges and collections like jsdom", () => {
    // Given: custom elements, a range into the old children and live collections over the target
    // When: text replaces the children
    // Then: reactions, range boundaries and collection contents equal jsdom's
    expectSameAsJsdom((window, note) => {
      const document = window.document;
      class Watched extends window.HTMLElement {
        connectedCallback(): void {
          note(`connected ${this.id}`);
        }
        disconnectedCallback(): void {
          note(`disconnected ${this.id}`);
        }
      }
      window.customElements.define("x-watched", Watched);
      class Host extends window.HTMLElement {}
      window.customElements.define("x-host", Host);
      const target = document.createElement("x-host");
      parts(document).body.append(target);
      target.innerHTML = "<x-watched id=a></x-watched>old<x-watched id=b></x-watched>";
      const range = document.createRange();
      const text = target.childNodes[1];
      if (!text) throw new Error("Expected old text");
      range.setStart(text, 1);
      range.setEnd(target, 3);
      const children = target.childNodes;
      const tags = target.getElementsByTagName("x-watched");
      const all = document.getElementsByTagName("*");
      const before = [children.length, tags.length, all.length];
      target.innerHTML = "new text";
      note([
        before,
        children.length,
        tags.length,
        all.length,
        range.startContainer.nodeName,
        range.startOffset,
        range.endContainer.nodeName,
        range.endOffset,
        range.collapsed,
        target.firstChild === children[0],
      ]);
      const shadow = document.createElement("div").attachShadow({ mode: "open" });
      shadow.innerHTML = "<x-watched id=c></x-watched>";
      shadow.innerHTML = "shadow text";
      note(dump(shadow));
    });
  });

  it("should update element state that depends on text children like jsdom", () => {
    // Given: title, textarea, option, style and connected script elements
    // When: text is written into each
    // Then: document title, control values, computed style and script execution equal jsdom's
    expectSameAsJsdom(
      (window, note) => {
        const document = window.document;
        const { head, body } = parts(document);
        const title = head.appendChild(document.createElement("title"));
        title.innerHTML = "first title";
        note(document.title);
        const textarea = body.appendChild(
          document.createElement("textarea"),
        ) as HTMLTextAreaElement;
        textarea.innerHTML = "\ndefault";
        note([textarea.value, textarea.defaultValue]);
        textarea.value = "dirty";
        textarea.innerHTML = "changed";
        note([textarea.value, textarea.defaultValue]);
        const select = body.appendChild(document.createElement("select")) as HTMLSelectElement;
        select.innerHTML = "<option>a</option><option>b</option>";
        const option = select.options[1] as HTMLOptionElement | undefined;
        if (!option) throw new Error("Expected an option");
        option.innerHTML = "renamed";
        note([select.value, option.text, option.value, select.selectedIndex]);
        const paragraph = body.appendChild(document.createElement("p"));
        const style = head.appendChild(document.createElement("style"));
        style.innerHTML = "p { color: red }";
        note([window.getComputedStyle(paragraph).color, document.styleSheets.length]);
        style.innerHTML = "";
        note([window.getComputedStyle(paragraph).color, document.styleSheets.length]);
        const script = body.appendChild(document.createElement("script"));
        script.innerHTML = "window.ran = (window.ran || 0) + 1";
        script.innerHTML = "window.ran = (window.ran || 0) + 10";
        note(Reflect.get(window, "ran"));
        const id = body.appendChild(document.createElement("div"));
        id.innerHTML = '<span id="gone"></span>';
        note(document.getElementById("gone") !== null);
        id.innerHTML = "gone";
        note(document.getElementById("gone"));
      },
      "<!doctype html><head></head><body>",
      { runScripts: "dangerously" },
    );
  });
});
