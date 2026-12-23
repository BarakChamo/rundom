// Builds every raw node with one fixed own-key order per node kind, so each kind keeps one V8 hidden class.
import {
  defaultTreeAdapter,
  type DefaultTreeAdapterTypes as Raw,
  type ParserOptions,
  html,
  type TreeAdapter,
} from "parse5";

// Raw nodes never reach script, so these module-private keys are unobservable. A missing symbol key
// is cached by V8 where a missing private field is not, and declaring both from birth means storing
// a wrapper or a position hint later never changes a node's hidden class.
/** Memoized public wrapper of a raw node; read and written only by `wrapper-handles.ts`. */
export const handleSlot: unique symbol = Symbol("handle");
/** Last known index among siblings; read and written only by `child-position.ts`. */
export const hintSlot: unique symbol = Symbol("hint");

/** The two slots every raw node carries from birth. */
export type Slots = { [handleSlot]: object | undefined; [hintSlot]: number | undefined };

/** Same fields as parse5's default adapter, in its order, followed by the two slots. */
export function createRawElement(
  tagName: string,
  namespaceURI: html.NS,
  attrs: Raw.Element["attrs"],
): Raw.Element {
  const node: Raw.Element & Slots = {
    nodeName: tagName,
    tagName,
    attrs,
    namespaceURI,
    childNodes: [],
    parentNode: null,
    [handleSlot]: undefined,
    [hintSlot]: undefined,
  };
  return node;
}

export function createRawText(
  value: string,
  parentNode: Raw.ParentNode | null = null,
): Raw.TextNode {
  const node: Raw.TextNode & Slots = {
    nodeName: "#text",
    value,
    parentNode,
    [handleSlot]: undefined,
    [hintSlot]: undefined,
  };
  return node;
}

export function createRawComment(
  data: string,
  parentNode: Raw.ParentNode | null = null,
): Raw.CommentNode {
  const node: Raw.CommentNode & Slots = {
    nodeName: "#comment",
    data,
    parentNode,
    [handleSlot]: undefined,
    [hintSlot]: undefined,
  };
  return node;
}

export function createRawDoctype(
  name: string,
  publicId: string,
  systemId: string,
  parentNode: Raw.ParentNode | null = null,
): Raw.DocumentType {
  const node: Raw.DocumentType & Slots = {
    nodeName: "#documentType",
    name,
    publicId,
    systemId,
    parentNode,
    [handleSlot]: undefined,
    [hintSlot]: undefined,
  };
  return node;
}

export function createRawDocument(
  mode: Raw.Document["mode"] = html.DOCUMENT_MODE.NO_QUIRKS,
): Raw.Document {
  const node: Raw.Document & Slots = {
    nodeName: "#document",
    mode,
    childNodes: [],
    [handleSlot]: undefined,
    [hintSlot]: undefined,
  };
  return node;
}

export function createRawFragment(): Raw.DocumentFragment {
  const node: Raw.DocumentFragment & Slots = {
    nodeName: "#document-fragment",
    childNodes: [],
    [handleSlot]: undefined,
    [hintSlot]: undefined,
  };
  return node;
}

// The parser may create these again from the same token when markup is misnested.
const formattingTags = new Set("a b big code em font i nobr s small strike strong tt u".split(" "));

/**
 * parse5's default adapter with node construction routed through the creators above. Its text and
 * doctype insertion build literals internally, so those three methods are restated with the same
 * merge behaviour.
 */
export const rawTreeAdapter: TreeAdapter<Raw.DefaultTreeAdapterMap> = {
  ...defaultTreeAdapter,
  createDocument: () => createRawDocument(),
  createDocumentFragment: createRawFragment,
  createElement: (tagName, namespaceURI, attrs) =>
    createRawElement(
      tagName,
      namespaceURI,
      // Copies made from one token must not share attributes: editing one would edit them all.
      formattingTags.has(tagName) ? attrs.map((attribute) => ({ ...attribute })) : attrs,
    ),
  createCommentNode: (data) => createRawComment(data),
  createTextNode: (value) => createRawText(value),
  insertText(parentNode, text) {
    const { childNodes } = parentNode;
    // Reading index -1 of an empty list is a slow named-property lookup.
    const last = childNodes.length > 0 ? childNodes[childNodes.length - 1] : undefined;
    if (last && last.nodeName === "#text") (last as Raw.TextNode).value += text;
    else defaultTreeAdapter.appendChild(parentNode, createRawText(text));
  },
  insertTextBefore(parentNode, text, referenceNode) {
    const { childNodes } = parentNode;
    const index =
      childNodes[childNodes.length - 1] === referenceNode
        ? childNodes.length - 1
        : childNodes.indexOf(referenceNode);
    const previous = childNodes[index - 1];
    if (previous && previous.nodeName === "#text") (previous as Raw.TextNode).value += text;
    else defaultTreeAdapter.insertBefore(parentNode, createRawText(text), referenceNode);
  },
  setDocumentType(document, name, publicId, systemId) {
    const existing = document.childNodes.find((node) => node.nodeName === "#documentType");
    if (existing) Object.assign(existing, { name, publicId, systemId });
    else defaultTreeAdapter.appendChild(document, createRawDoctype(name, publicId, systemId));
  },
};

/** Parser options whose default adapter is `rawTreeAdapter`; an explicit adapter is kept. */
export function withRawTreeAdapter<T extends ParserOptions<Raw.DefaultTreeAdapterMap>>(
  options: T,
): T {
  return options.treeAdapter ? options : { ...options, treeAdapter: rawTreeAdapter };
}
