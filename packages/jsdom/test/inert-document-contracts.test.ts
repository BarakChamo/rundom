// Runs the same steps on RunDOM and the installed jsdom for documents without a Window and pages without scripting.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Document = Window["document"];
type Template = InstanceType<Window["HTMLTemplateElement"]>;
type Options = NonNullable<ConstructorParameters<typeof JSDOM>[1]>;

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected a value");
  return value;
}

/** What `steps` returns on RunDOM, once jsdom has returned the same. */
function onBoth(markup: string, options: Options, steps: (window: Window) => unknown): unknown {
  const [ours, theirs] = [JSDOM, reference.JSDOM].map((Constructor) => {
    const { window } = new Constructor(markup, options);
    try {
      return steps(window);
    } finally {
      window.close();
    }
  });
  expect(ours).toEqual(theirs);
  return ours;
}

function script(document: Document, text: string) {
  const element = document.createElement("script");
  element.textContent = text;
  return element;
}

const asyncOf = (root: Pick<Document, "querySelectorAll">) =>
  Array.from(root.querySelectorAll("script"), (node) => Reflect.get(required(node), "async"));

const inertDocuments: Record<string, (window: Window) => Document> = {
  "createHTMLDocument()": ({ document }) => document.implementation.createHTMLDocument(),
  "DOMParser HTML": (window) => new window.DOMParser().parseFromString("<p>", "text/html"),
  "DOMParser XHTML": (window) =>
    new window.DOMParser().parseFromString(
      "<html xmlns='http://www.w3.org/1999/xhtml'><body/></html>",
      "application/xhtml+xml",
    ),
  "a cloned page": ({ document }) => document.cloneNode(true) as Document,
};

describe.each(Object.entries(inertDocuments))("Scripts moved out of %s", (_, create) => {
  it("should never run a complete script that was first inserted there", () => {
    // Given: scripts inserted directly, in a detached subtree, in a fragment and in a shadow tree
    const ran = onBoth("<p>", { runScripts: "dangerously" }, (window) => {
      const { document } = window;
      const inert = create(window);
      const inertBody = required(inert.querySelector("body"));
      const body = required(document.body);
      const log: unknown[] = [];
      Reflect.set(window, "log", log);
      const direct = script(document, "log.push('direct')");
      const outer = document.createElement("div");
      const middle = document.createElement("div");
      middle.append(script(document, "log.push('nested')"));
      outer.append(middle);
      const fragment = document.createDocumentFragment();
      const member = script(document, "log.push('fragment')");
      fragment.append(member);
      const host = document.createElement("div");
      host.attachShadow({ mode: "open" }).append(script(document, "log.push('shadow')"));
      // When: each moves from the inert document to the page, with a copy
      for (const [inserted, moved] of [
        [direct, direct],
        [outer, outer],
        [fragment, member],
        [host, host],
      ] as const) {
        inertBody.append(inserted);
        body.append(moved, moved.cloneNode(true));
      }
      return [...log];
    });
    // Then
    expect(ran).toEqual([]);
  });

  it("should run a script completed only after it left", () => {
    // Given: an empty script, one of an unknown type, and one never inserted there
    const ran = onBoth("<p>", { runScripts: "dangerously" }, (window) => {
      const { document } = window;
      const inert = create(window);
      const inertBody = required(inert.querySelector("body"));
      const log: unknown[] = [];
      Reflect.set(window, "log", log);
      const empty = document.createElement("script");
      const unknown = script(document, "log.push('unknown')");
      unknown.setAttribute("type", "text/plain");
      inertBody.append(empty, unknown);
      empty.textContent = "log.push('empty')";
      empty.remove();
      unknown.remove();
      unknown.removeAttribute("type");
      // When: they enter the page
      required(document.body).append(unknown, script(inert, "log.push('created there')"));
      return [...log];
    });
    // Then
    expect(ran).toEqual(["unknown", "created there"]);
  });
});

const parsedScripts =
  "<script>1</script><script></script><script type=text/plain>1</script>" +
  "<script async>1</script><template><script>1</script></template>";

describe("HTMLScriptElement.async on parser-created scripts", () => {
  it.each([undefined, "outside-only", "dangerously"] as const)(
    "should be false for a complete script when runScripts is %s",
    (runScripts) => {
      // Given: complete, empty, unknown and async scripts in the page and in parsed markup
      const read = onBoth(parsedScripts, runScripts ? { runScripts } : {}, (window) => {
        const { document } = window;
        const page = asyncOf(document);
        const last = required(document.querySelector("script[async]"));
        last.removeAttribute("async");
        // When: the flag is read from every parser entry point
        const parser = new window.DOMParser();
        const range = document.createRange();
        range.selectNodeContents(required(document.body));
        return {
          page,
          afterRemoval: Reflect.get(last, "async"),
          clone: asyncOf(document.cloneNode(true) as Document),
          html: asyncOf(parser.parseFromString(parsedScripts, "text/html")),
          xml: asyncOf(
            parser.parseFromString(
              "<r xmlns='http://www.w3.org/1999/xhtml'><script>1</script><script/></r>",
              "text/xml",
            ),
          ),
          fragment: asyncOf(range.createContextualFragment("<script>1</script><script></script>")),
        };
      });
      // Then: only scripts the parser finished preparing are not async
      expect(read).toMatchObject({
        page: [false, true, true, true],
        afterRemoval: false,
        html: [false, true, true, true],
        xml: [false, true],
        fragment: [false, false],
      });
    },
  );

  it("should be false for a complete script of an XHTML page and of JSDOM.fragment", () => {
    // Given: an XHTML page without scripting
    const markup =
      "<html xmlns='http://www.w3.org/1999/xhtml'><script>1</script><script/><script async=''>1</script></html>";
    // When/Then
    expect(
      onBoth(markup, { contentType: "application/xhtml+xml" }, ({ document }) => asyncOf(document)),
    ).toEqual([false, true, true]);
    const fragments = [JSDOM, reference.JSDOM].map((Constructor) =>
      asyncOf(Constructor.fragment("<script>1</script><script></script>")),
    );
    expect(fragments).toEqual([
      [false, false],
      [false, false],
    ]);
  });
});

describe("noscript in documents without a Window", () => {
  it.each([undefined, "dangerously"] as const)(
    "should hold raw text unless DOMParser made the document (runScripts: %s)",
    (runScripts) => {
      // Given: every way to make a document, and the page
      const serialized = onBoth("<p>", runScripts ? { runScripts } : {}, (window) => {
        const { document } = window;
        const documents: Record<string, Document> = {
          page: document,
          template: required(
            (document.createElement("template") as Template).content.ownerDocument,
          ) as Document,
          "cloned inert": document.implementation.createHTMLDocument().cloneNode(true) as Document,
        };
        for (const [name, create] of Object.entries(inertDocuments))
          documents[name] = create(window);
        const result: Record<string, unknown> = {};
        for (const [name, owner] of Object.entries(documents)) {
          const holder = owner.createElementNS("http://www.w3.org/1999/xhtml", "div");
          const noscript = owner.createElementNS("http://www.w3.org/1999/xhtml", "noscript");
          noscript.append("a<b>&c");
          holder.append(noscript);
          // When: text is serialized, and markup is parsed and serialized again
          const written = holder.innerHTML;
          holder.innerHTML = "<noscript><b>1</b>&lt;</noscript>";
          result[name] = [written, holder.innerHTML, holder.firstChild?.childNodes.length];
        }
        return result;
      });
      // Then
      const raw = ["<noscript>a<b>&c</noscript>", "<noscript><b>1</b>&lt;</noscript>", 1];
      const escaped = ["<noscript>a&lt;b&gt;&amp;c</noscript>", raw[1], 2];
      expect(serialized).toMatchObject({
        page: runScripts ? raw : escaped,
        template: raw,
        "cloned inert": raw,
        "createHTMLDocument()": raw,
        "a cloned page": raw,
        "DOMParser HTML": escaped,
      });
    },
  );

  it("should parse written, template and JSDOM.fragment markup as text", () => {
    // Given: a page without scripting
    const markup = "<noscript><b>1</b>&lt;</noscript>";
    const parsed = onBoth("<p>", {}, ({ document }) => {
      const template = document.createElement("template") as Template;
      const written = document.implementation.createHTMLDocument();
      // When: a template and an opened inert document receive markup
      template.innerHTML = markup;
      written.open();
      written.write(markup);
      written.close();
      return [
        template.content.firstChild?.childNodes.length,
        template.innerHTML,
        required(written.documentElement).outerHTML,
      ];
    });
    // Then
    expect(parsed).toEqual([
      1,
      "<noscript>&lt;b&gt;1&lt;/b&gt;&amp;lt;</noscript>",
      `<html><head>${markup}</head><body></body></html>`,
    ]);
    for (const Constructor of [JSDOM, reference.JSDOM])
      expect(Constructor.fragment(markup).firstChild?.childNodes).toHaveLength(1);
  });
});

describe("Document.styleSheets without a Window", () => {
  it.each(Object.entries(inertDocuments))("should stay empty in %s", (_, create) => {
    // Given: a page sheet, and an inert document with a sheet in its tree and in a shadow tree
    const counts = onBoth("<style>a {}</style>", {}, (window) => {
      const { document } = window;
      const inert = create(window);
      const inertBody = required(inert.querySelector("body"));
      const style = document.createElement("style");
      style.textContent = "p {}";
      const host = document.createElement("div");
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = "<style>b {}</style>";
      inertBody.append(style, host);
      const count = () => [document, inert, shadow].map(({ styleSheets }) => styleSheets.length);
      // When: the sheets are counted there, in the page, and there again
      const result = [count(), Object.keys(inert.styleSheets), inert.styleSheets.item(0)];
      required(document.body).append(style, host);
      result.push(count());
      inertBody.append(style, host);
      return [...result, count()];
    });
    // Then
    expect(counts).toEqual([[1, 0, 0], [], null, [2, 0, 1], [1, 0, 0]]);
  });
});
