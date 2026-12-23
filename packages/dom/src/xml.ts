// Adapts namespace-aware XML parsing and serialization to the shared raw DOM tree.
import { createRequire } from "node:module";
import { html, type DefaultTreeAdapterTypes as Raw } from "parse5";
import type { SaxesParser as Parser } from "saxes";

import { rawTreeAdapter as tree } from "./raw-nodes.js";

const require = createRequire(import.meta.url);
type Special = { kind: "cdata" } | { kind: "instruction"; target: string };
const specialNodes = new WeakMap<Raw.CommentNode, Special>();

let createdXMLData = false;

/** Whether any CDATA section or processing instruction exists, which few pages create. */
export function hasXMLData(): boolean {
  return createdXMLData;
}

/** Returns XML-specific metadata for raw nodes with character data. */
export function xmlSpecial(node: Raw.Node): Special | undefined {
  return tree.isCommentNode(node) ? specialNodes.get(node) : undefined;
}

/** Creates character data using the raw comment representation shared with XML parsing. */
export function createXMLData(data: string, special: Special): Raw.CommentNode {
  const node = tree.createCommentNode(data);
  createdXMLData = true;
  specialNodes.set(node, special);
  return node;
}

// XML 1.0 NameStartChar and the additional NameChar ranges.
const nameStart =
  ":A-Z_a-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\u{10000}-\u{EFFFF}";
const xmlName = new RegExp(
  "^[" + nameStart + "][" + nameStart + "0-9.\\-\u00B7\u0300-\u036F\u203F-\u2040]*$",
  "u",
);

/** Checks the XML Name production used by processing instruction targets. */
export function isXMLName(name: string): boolean {
  return xmlName.test(name);
}

const elementPrefixes = new WeakMap<Raw.Element, string>();

/** Reads the explicit namespace prefix without inferring one from a colon in a local name. */
export function rawElementPrefix(node: Raw.Element): string | null {
  return elementPrefixes.get(node) ?? null;
}

/** Reads the local part of a raw element's name, preserving literal unprefixed colons. */
export function elementLocalName(node: Raw.Element): string {
  if (!node.tagName.includes(":")) return node.tagName;
  const prefix = rawElementPrefix(node);
  return prefix === null ? node.tagName : node.tagName.slice(prefix.length + 1);
}

/** Records a prefix on a freshly created raw element. */
export function setRawElementPrefix(node: Raw.Element, prefix: string): void {
  elementPrefixes.set(node, prefix);
}

type XMLTreeAdapter = Pick<typeof tree, "appendChild" | "insertText" | "setDocumentType"> & {
  createElement: (
    name: string,
    namespace: html.NS,
    attrs: Raw.Element["attrs"],
    prefix?: string,
  ) => Raw.Element;
};

type XMLInput = {
  document: Raw.Document | Raw.DocumentFragment;
  markup: string;
  url: string;
  namespaces?: Record<string, string>;
  onScript?: (script: Raw.Element) => Promise<void> | undefined;
  active?: () => boolean;
  /** Tree construction that runs constructors and queues records; the plain adapter otherwise. */
  adapter?: XMLTreeAdapter;
  DOMException?: typeof globalThis.DOMException;
};

// https://html.spec.whatwg.org/multipage/xhtml.html#parsing-xhtml-documents
const htmlEntityPublicIds = new Set([
  "-//W3C//DTD XHTML 1.0 Transitional//EN",
  "-//W3C//DTD XHTML 1.1//EN",
  "-//W3C//DTD XHTML 1.0 Strict//EN",
  "-//W3C//DTD XHTML 1.0 Frameset//EN",
  "-//W3C//DTD XHTML Basic 1.0//EN",
  "-//W3C//DTD XHTML 1.1 plus MathML 2.0//EN",
  "-//W3C//DTD XHTML 1.1 plus MathML 2.0 plus SVG 1.1//EN",
  "-//W3C//DTD MathML 2.0//EN",
  "-//WAPFORUM//DTD XHTML Mobile 1.0//EN",
  "-//WAPFORUM//DTD XHTML Mobile 1.1//EN",
  "-//WAPFORUM//DTD XHTML Mobile 1.2//EN",
]);
// Loaded on the first document that names one of those doctypes.
let htmlEntities: Record<string, string> | undefined;

/** Parses XML into a document or contextual fragment and rejects malformed markup. */
export function parseXML(input: XMLInput): Promise<void> | undefined {
  const { SaxesParser }: { SaxesParser: typeof Parser } = require("saxes");
  const parser = new SaxesParser({
    xmlns: true,
    fileName: input.url,
    ...(input.namespaces === undefined
      ? {}
      : { fragment: true, additionalNamespaces: input.namespaces }),
  });
  const live = input.adapter ?? tree;
  let parent: Raw.ParentNode = input.document;
  let blocking: Promise<void> | undefined;
  const stack: Raw.ParentNode[] = [];

  function addData(data: string, special?: Special): void {
    live.appendChild(parent, special ? createXMLData(data, special) : tree.createCommentNode(data));
  }

  parser.on("error", (error) => {
    const Exception = input.DOMException ?? globalThis.DOMException;
    throw new Exception(error.message, "SyntaxError");
  });
  parser.on("opentag", (tag) => {
    // The adapter stores namespace strings verbatim. Its enum only lists HTML parser namespaces.
    const node: Raw.Element = live.createElement(
      tag.name,
      tag.uri as html.NS,
      Object.values(tag.attributes).map((attr) => ({
        name: attr.local,
        value: attr.value,
        ...(attr.prefix ? { prefix: attr.prefix } : {}),
        ...(attr.uri ? { namespace: attr.uri } : {}),
      })),
      tag.prefix,
    );
    if (tag.prefix) setRawElementPrefix(node, tag.prefix);
    live.appendChild(parent, node);
    stack.push(parent);
    if (tag.uri === html.NS.HTML && tag.local === "template") {
      const content = tree.createDocumentFragment();
      Object.assign(node, { content });
      parent = content;
    } else parent = node;
  });
  parser.on("closetag", (tag) => {
    const closed = parent;
    const next = stack.pop();
    if (next) parent = next;
    if (
      input.onScript &&
      (tag.uri === html.NS.HTML || tag.uri === html.NS.SVG) &&
      tag.local === "script" &&
      tree.isElementNode(closed)
    )
      blocking = input.onScript(closed);
  });
  parser.on("text", (value) => {
    if (parent !== input.document || input.namespaces !== undefined) live.insertText(parent, value);
  });
  parser.on("comment", (value) => addData(value));
  parser.on("cdata", (value) => addData(value, { kind: "cdata" }));
  parser.on("processinginstruction", ({ target, body }) =>
    addData(body, { kind: "instruction", target }),
  );
  parser.on("doctype", (declaration) => {
    const parts =
      /^\s*([^\s[]+)(?:\s+PUBLIC\s+(["'])(.*?)\2\s+(["'])(.*?)\4|\s+SYSTEM\s+(["'])(.*?)\6)?/s.exec(
        declaration,
      );
    if (parts?.[1] && input.document.nodeName === "#document")
      live.setDocumentType(input.document, parts[1], parts[3] ?? "", parts[5] ?? parts[7] ?? "");
    // jsdom registers simple quoted declarations as literal, nonrecursive replacements.
    for (const [, name, value] of declaration.matchAll(
      /<!ENTITY\s+(\S+)\s+("[^"]*"|'[^']*')\s*>/g,
    )) {
      if (name && value !== undefined && !(name in parser.ENTITIES))
        parser.ENTITIES[name] = value.slice(1, -1);
    }
    // As a prototype, HTML's entities stay behind the document's own declarations.
    if (htmlEntityPublicIds.has(parts?.[3] ?? "")) {
      htmlEntities ??= Object.assign(
        Object.create(null) as Record<string, string>,
        (require("character-entities") as { characterEntities: Record<string, string> })
          .characterEntities,
      );
      Object.setPrototypeOf(parser.ENTITIES, htmlEntities);
    }
  });
  if (!input.active) {
    parser.write(input.markup).close();
    return;
  }
  let offset = 0;
  function resume(): Promise<void> | undefined {
    while (input.active?.() && offset < input.markup.length) {
      const boundary = input.markup.indexOf(">", offset);
      const end = boundary < 0 ? input.markup.length : boundary + 1;
      const chunk = input.markup.slice(offset, end);
      offset = end;
      parser.write(chunk);
      if (blocking) {
        const pending = blocking;
        blocking = undefined;
        return pending.then(resume);
      }
    }
    if (input.active?.()) parser.close();
  }
  return resume();
}

/** Parses a fragment with the in-scope namespace declarations of its context. */
export function parseXMLFragment(input: {
  markup: string;
  url: string;
  context: Raw.ParentNode | null;
  DOMException?: typeof globalThis.DOMException;
}): Raw.DocumentFragment {
  const bindings = new Map<string, string>();
  // The chain is finite and the nearest declaration wins.
  for (let node = input.context; node && tree.isElementNode(node); node = node.parentNode) {
    for (const attr of node.attrs) {
      if (attr.namespace !== html.NS.XMLNS) continue;
      const prefix = attr.prefix ? attr.name : "";
      if (!bindings.has(prefix)) bindings.set(prefix, attr.value);
    }
    // A DOM-created element can carry a namespace without an explicit xmlns attribute.
    const prefix = rawElementPrefix(node) ?? "";
    if (node.namespaceURI && !bindings.has(prefix)) bindings.set(prefix, node.namespaceURI);
  }
  const document = tree.createDocumentFragment();
  parseXML({
    document,
    markup: input.markup,
    url: input.url,
    namespaces: Object.fromEntries(bindings),
    ...(input.DOMException === undefined ? {} : { DOMException: input.DOMException }),
  });
  return document;
}

/** Serializes independent XML fragment children, translating declared serialization failures. */
export function serializeXML(
  nodes: readonly Raw.ChildNode[],
  options: { requireWellFormed?: boolean; DOMException?: typeof globalThis.DOMException } = {},
): string {
  try {
    return nodes.map((node) => serializeXMLNode(node, options)).join("");
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const Exception = options.DOMException ?? globalThis.DOMException;
    throw new Exception(error.message, "InvalidStateError");
  }
}

function serializationView(node: Raw.Node): object {
  if (tree.isElementNode(node)) {
    const prefix = rawElementPrefix(node);
    const localName = prefix === null ? node.tagName : node.tagName.slice(prefix.length + 1);
    let children: object[] | undefined;
    let content: object | undefined;
    return {
      nodeType: 1,
      namespaceURI: node.namespaceURI || null,
      prefix,
      localName,
      attributes: node.attrs.map((attr) => ({
        namespaceURI: attr.namespace || null,
        prefix: attr.prefix ?? null,
        localName: attr.name,
        value: attr.value,
      })),
      get childNodes() {
        return (children ??= node.childNodes.map(serializationView));
      },
      get content() {
        return "content" in node
          ? (content ??= serializationView((node as Raw.Template).content))
          : undefined;
      },
    };
  }
  if (tree.isTextNode(node)) return { nodeType: 3, data: node.value };
  if (tree.isCommentNode(node)) {
    const special = xmlSpecial(node);
    if (special?.kind === "instruction")
      return { nodeType: 7, data: node.data, target: special.target };
    return { nodeType: special?.kind === "cdata" ? 4 : 8, data: node.data };
  }
  if (tree.isDocumentTypeNode(node)) {
    return { nodeType: 10, name: node.name, publicId: node.publicId, systemId: node.systemId };
  }
  let children: object[] | undefined;
  return {
    nodeType: node.nodeName === "#document" ? 9 : 11,
    get childNodes() {
      return (children ??= node.childNodes.map(serializationView));
    },
  };
}

/** Serializes a standalone DOM node, repairing namespace bindings where necessary. */
export function serializeXMLNode(
  node: Raw.Node,
  options: { requireWellFormed?: boolean } = {},
): string {
  const serialize: (
    root: object,
    options: { requireWellFormed?: boolean },
  ) => string = require("w3c-xmlserializer");
  return serialize(serializationView(node), options);
}
