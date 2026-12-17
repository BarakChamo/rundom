// Pins one own-key list per raw node kind across every creation path, so each kind keeps one hidden class.
import { html, parse, type DefaultTreeAdapterTypes as Raw } from "parse5";
import { describe, expect, it } from "vitest";
import { parseOwnedHTMLFragment } from "../src/html-fragment.js";
import { parseLiteralDocument } from "../src/inactive-parser.js";
import { compileInactiveTemplate, copyInactiveTemplate } from "../src/private-template-copy.js";
import {
  createRawComment,
  createRawDoctype,
  createRawDocument,
  createRawElement,
  createRawFragment,
  createRawText,
  handleSlot,
  hintSlot,
  rawTreeAdapter,
  withRawTreeAdapter,
} from "../src/raw-nodes.js";
import { parseXML, parseXMLFragment } from "../src/xml.js";

const ownKeys = (node: object): (string | symbol)[] => Reflect.ownKeys(node);
const expected: Record<string, (string | symbol)[]> = {
  element: ownKeys(createRawElement("p", html.NS.HTML, [])),
  "#text": ownKeys(createRawText("x")),
  "#comment": ownKeys(createRawComment("x")),
  "#documentType": ownKeys(createRawDoctype("html", "", "")),
  "#document": ownKeys(createRawDocument()),
  "#document-fragment": ownKeys(createRawFragment()),
};

// Template copies materialize lazily: a branch or leaf is a class instance with an accessor for its children.
function isPacked(node: Raw.Node): boolean {
  return Object.getPrototypeOf(node) !== Object.prototype;
}

/** Every node under `root`, template contents included, with the key list it was born with. */
function keyLists(root: Raw.Node): { kind: string; keys: (string | symbol)[]; node: Raw.Node }[] {
  const found: { kind: string; keys: (string | symbol)[]; node: Raw.Node }[] = [];
  const pending: Raw.Node[] = [root];
  for (let node = pending.pop(); node; node = pending.pop()) {
    const keys = ownKeys(node).filter((key) => key !== "content");
    found.push({ kind: "tagName" in node ? "element" : node.nodeName, keys, node });
    if ("childNodes" in node) pending.push(...node.childNodes);
    if ("content" in node) pending.push((node as Raw.Template).content);
  }
  return found;
}

const markup =
  "<!doctype html><html><head><title>t</title></head><body><p class=a>one<!--c--><b>two</b></p>" +
  "<template><i>in</i><!--x--></template><svg><circle/></svg><table><td>cell</table>text" +
  "<ul><li>a</li><li>b</li></ul></body></html>";
const longMarkup = markup.replace("text", "x".repeat(2048));

const paths: Record<string, () => Raw.Node> = {
  "parse5 document parse": () => parse(markup, withRawTreeAdapter({})),
  "inactive literal parse": () => parseLiteralDocument(longMarkup, withRawTreeAdapter({}), true),
  "innerHTML fragment": () =>
    parseOwnedHTMLFragment({
      context: createRawElement("div", html.NS.HTML, []),
      markup: "<p>one<!--c--></p><template><b>t</b></template>two",
      options: { scriptingEnabled: false },
    }),
  "one-pass fragment scanner": () =>
    parseOwnedHTMLFragment({
      context: createRawElement("div", html.NS.HTML, []),
      markup: "<p class=a>one &amp; two<!--c--><b>x</b></p><style>p{}</style>text",
      options: { scriptingEnabled: false },
    }),
  "XML document": () => {
    const document = createRawDocument();
    parseXML({
      document,
      markup: '<!--c--><root xmlns="urn:x"><a>t<![CDATA[d]]></a><?pi data?></root>',
      url: "about:blank",
    });
    return document;
  },
  "XML fragment": () =>
    parseXMLFragment({ markup: "<a>t</a><!--c-->", url: "about:blank", context: null }),
  "template copy": () => {
    const source = parse(markup, withRawTreeAdapter({}));
    // keyLists reads every child list, which materializes the copy as a first walk would.
    return copyInactiveTemplate(compileInactiveTemplate(source, keyLists(source).length));
  },
  "adapter text and doctype insertion": () => {
    const document = rawTreeAdapter.createDocument();
    rawTreeAdapter.setDocumentType(document, "html", "", "");
    const fragment = rawTreeAdapter.createDocumentFragment();
    rawTreeAdapter.insertText(fragment, "a");
    rawTreeAdapter.insertTextBefore(fragment, "b", fragment.childNodes[0] as Raw.ChildNode);
    rawTreeAdapter.appendChild(document, fragment.childNodes[0] as Raw.ChildNode);
    return document;
  },
};

describe("raw node creators", () => {
  it.each(Object.keys(paths))("should give %s nodes the creator key list of their kind", (name) => {
    // Given: a tree built by one creation path
    const root = paths[name]?.();
    if (!root) throw new Error(`Unknown path ${name}`);
    // When: every node's own keys, symbols included, are listed in definition order
    const lists = keyLists(root);
    // Then: each matches the creator of its kind; lazily packed copies still carry both slots
    expect(lists.length).toBeGreaterThan(2);
    for (const { kind, keys, node } of lists) {
      if (isPacked(node)) {
        expect(keys).toEqual(expect.arrayContaining([handleSlot, hintSlot]));
        continue;
      }
      expect({ kind, keys }).toEqual({ kind, keys: expected[kind] });
    }
  });

  it("should declare the handle and hint slots on every kind", () => {
    // Given/When: the reference key lists. Then: both slots are present from birth, after parse5's fields.
    for (const keys of Object.values(expected))
      expect(keys.slice(-2)).toEqual([handleSlot, hintSlot]);
  });
});
