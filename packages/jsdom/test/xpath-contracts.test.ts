// Compares XPath evaluation, compilation errors and the XPath interfaces with the installed jsdom.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const reference: { JSDOM: typeof JSDOM } = createRequire(import.meta.url)("jsdom");

type Window = JSDOM["window"];

const html = `<!doctype html><!--lead--><main id=m lang=en xml:lang=en-GB>
  <div class=a id=x title="b c">one<a href=1></a><b>two</b></div>
  <div class=b id=y><a href=2></a><p>three<!--in--></p></div>
  <svg id=s viewBox="0 0 1 1"><linearGradient id=g></linearGradient></svg>
</main>`;
const xml = `<?xml version="1.0"?><?pi some data?><root xmlns="urn:d" xmlns:p="urn:p" p:k="v">
  <p:item id="1"><![CDATA[cd]]>t</p:item><item id="2"/><other xmlns=""/></root>`;

/** Names a node by its position in its tree, so nodes of two implementations compare equal. */
function describeNode(node: unknown): string {
  if (typeof node !== "object" || node === null) return String(node);
  const { nodeName, nodeType, nodeValue } = node as InstanceType<Window["Node"]>;
  return `${nodeType}:${nodeName}:${nodeValue ?? ""}`;
}

function read(window: Window, script: () => InstanceType<Window["XPathResult"]>): unknown {
  try {
    const result = script();
    switch (result.resultType) {
      case 1:
        return result.numberValue;
      case 2:
        return result.stringValue;
      case 3:
        return result.booleanValue;
      default: {
        const nodes: string[] = [];
        for (let node = result.iterateNext(); node; node = result.iterateNext())
          nodes.push(describeNode(node));
        return nodes;
      }
    }
  } catch (cause) {
    return `${(cause as Error).name} ${cause instanceof window.DOMException}`;
  }
}

function expectSameAsJsdom(script: (Constructor: typeof JSDOM) => unknown): void {
  expect(script(JSDOM)).toEqual(script(reference.JSDOM));
}

describe("Document.evaluate", () => {
  it("should select, convert and reject HTML expressions as jsdom does", () => {
    // Given: an HTML document with attributes, comments and foreign elements
    // When: expressions cover every axis, node test, operator family and compile error
    // Then: values, node order and error names equal jsdom's
    const expressions = [
      "//DIV",
      "//div/a/@href",
      "//a/ancestor::*",
      "//p/preceding::node()",
      "//a[1]/following::*",
      "//b/preceding-sibling::node()",
      "//@*",
      "/comment()",
      "/node()",
      "//lineargradient | //*[local-name()='linearGradient']",
      "id('y x')/@id",
      "id(//div/@title)",
      "count(//div[last()]//node())",
      "//div[@id='y']/p",
      "//DIV[@ID='y']",
      "//node()[2]",
      "//a[position()=1]",
      "//div[not(position()=2)]",
      "//a[-1+2]",
      "//a[string-length('1')]",
      "//a['2'][1]",
      "//div[a[1]]",
      "//div[(a|p)[last()]]",
      "//div[count(a)=1][last()]",
      "string(//div)",
      "//div[contains(@class,'b')] = 'three'",
      "sum(//a/@href) div 2 - -1",
      "1 div 0",
      "string(0.0000001)",
      "//div[lang('en')]",
      "boolean(//nope)",
      "$variable",
      "//div[",
      "//div[nope()]",
      "count()",
      "//q:div",
      "count(1)",
      "child::text(1)",
      "//div/position()",
      "/div(2)",
    ];
    expectSameAsJsdom((Constructor) => {
      const { window } = new Constructor(html);
      const { document } = window;
      const main = document.getElementById("m");
      const attribute = document.getElementById("x")?.getAttributeNode("class");
      if (!main || !attribute) throw new Error("Expected the fixture");
      const contexts = [document, main, attribute, main.cloneNode(true)];
      return expressions.map((expression) =>
        contexts.map((context) =>
          read(window, () => document.evaluate(expression, context, null, 0, null)),
        ),
      );
    });
  });

  it("should resolve names in XML documents without the document's default namespace", () => {
    // Given: an XML document with a default namespace, a prefix, CDATA and an instruction
    // When: names are tested with and without a resolver
    // Then: only resolver namespaces apply, as in jsdom
    expectSameAsJsdom((Constructor) => {
      const { window } = new Constructor(xml, { contentType: "application/xml" });
      const { document } = window;
      const namespaces: Record<string, string> = { d: "urn:d", q: "urn:p", none: "" };
      return [
        "//item",
        "//d:item",
        "//q:*/text()",
        "//none:*",
        "//@q:k",
        "//processing-instruction('pi')",
        "name(//q:*)",
        "namespace-uri(/*)",
        "//x:item",
      ].map((expression) =>
        read(window, () =>
          document.evaluate(expression, document, (prefix) => namespaces[prefix] ?? null, 0, null),
        ),
      );
    });
  });

  it("should reject unsupported contexts, result types and arguments", () => {
    // Given: a document type, a fragment, an unknown result type and missing or wrong arguments
    // When: each is passed to evaluate or createExpression
    // Then: the errors have jsdom's names and belong to the Window's DOMException or TypeError
    expectSameAsJsdom((Constructor) => {
      const { window } = new Constructor(html);
      const { document } = window;
      const call = (...args: unknown[]) =>
        read(window, () => Reflect.apply(document.evaluate, document, args));
      const lengths = [document.evaluate.length, document.createExpression.length];
      return [
        lengths,
        call("//p", document.doctype),
        call("//p", document.createDocumentFragment()),
        call("//p", document, null, 10),
        call("//p", document, null, 65537),
        call("1", document, null, 7),
        call("//p"),
        call("//p", {}),
        call("//p", document, 1),
        call("//p", document, null, 0, {}),
        "XPathException" in window,
      ];
    });
  });
});
