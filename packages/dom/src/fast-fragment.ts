// Builds raw (parse5 default-adapter shaped) fragment trees in one pass for a proven subset of "in body"
// markup, so fragment parsing can skip parse5's tokenizer and tree builder for ordinary markup.
import { html, type DefaultTreeAdapterTypes as Raw } from "parse5";

import {
  createRawComment,
  createRawElement,
  createRawFragment,
  rawTreeAdapter as tree,
} from "./raw-nodes.js";

type Attribute = Raw.Element["attrs"][number];

// Contexts whose tokenizer state or insertion mode is not data/"in body" (parse5 8.1
// `_initTokenizerForFragmentParsing` and `_resetInsertionMode`; head, td and th reset to "in body"
// as a context). The context element itself is never on the stack of open elements.
const otherModeContexts = new Set([
  "html",
  "frameset",
  "table",
  "tbody",
  "thead",
  "tfoot",
  "tr",
  "caption",
  "colgroup",
  "select",
  "template",
  "title",
  "textarea",
  "style",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "noscript",
  "script",
  "plaintext",
]);
// Start tags whose tree-construction rule lies outside the subset: other insertion modes,
// foreign content, attribute adoption, ignored tokens, markers, renames and other tokenizer states.
const unsupportedStartTags = new Set([
  "html",
  "head",
  "body",
  "frameset",
  "frame",
  "plaintext",
  "table",
  "caption",
  "col",
  "colgroup",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "select",
  "option",
  "optgroup",
  "textarea",
  "xmp",
  "iframe",
  "noembed",
  "noscript",
  "noframes",
  "template",
  "title",
  "math",
  "svg",
  "image",
  "nobr",
  "applet",
  "marquee",
  "object",
  "rb",
  "rtc",
  "rp",
  "rt",
  "isindex",
  "selectedcontent",
]);
// One native pass over the markup finds the usual late bail-outs (unsupported start tags, doctypes,
// CDATA, processing instructions, CR and NUL) before any node is built.
const unsupportedMarkup = new RegExp(
  `<(?:${[...unsupportedStartTags].join("|")})[\\t\\n\\f\\r />]|<[!?](?!--)|[\\r\\0]`,
  "i",
);
// Elements "in body" inserts and immediately pops (including the "in head" void elements).
const voidElements = new Set([
  "area",
  "br",
  "embed",
  "img",
  "keygen",
  "wbr",
  "input",
  "param",
  "source",
  "track",
  "hr",
  "link",
  "meta",
  "base",
  "basefont",
  "bgsound",
]);
// Start tags that close a `p` element in button scope before inserting themselves.
const paragraphClosers = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "center",
  "details",
  "dialog",
  "dir",
  "div",
  "dl",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "header",
  "hgroup",
  "main",
  "menu",
  "nav",
  "ol",
  "p",
  "search",
  "section",
  "summary",
  "ul",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "pre",
  "listing",
  "li",
  "dd",
  "dt",
  "hr",
]);
// Implied end tags that can be open in the subset (option, optgroup and ruby parts bail).
const impliedEndTags = new Set(["p", "li", "dd", "dt"]);
// End tags whose "in body" rule generates implied end tags and pops until their element.
const impliedEndClosers = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "button",
  "center",
  "details",
  "dialog",
  "dir",
  "div",
  "dl",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "header",
  "hgroup",
  "listing",
  "main",
  "menu",
  "nav",
  "ol",
  "pre",
  "search",
  "section",
  "summary",
  "ul",
  "li",
  "dd",
  "dt",
  "p",
]);
// The HTML "special" category, consulted by the li/dd/dt start-tag loop.
const specialElements = new Set([
  "address",
  "applet",
  "area",
  "article",
  "aside",
  "base",
  "basefont",
  "bgsound",
  "blockquote",
  "body",
  "br",
  "button",
  "caption",
  "center",
  "col",
  "colgroup",
  "dd",
  "details",
  "dir",
  "div",
  "dl",
  "dt",
  "embed",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "frame",
  "frameset",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "head",
  "header",
  "hgroup",
  "hr",
  "html",
  "iframe",
  "img",
  "input",
  "keygen",
  "li",
  "link",
  "listing",
  "main",
  "marquee",
  "menu",
  "meta",
  "nav",
  "noembed",
  "noframes",
  "noscript",
  "object",
  "ol",
  "p",
  "param",
  "plaintext",
  "pre",
  "script",
  "search",
  "section",
  "select",
  "source",
  "style",
  "summary",
  "table",
  "tbody",
  "td",
  "template",
  "textarea",
  "tfoot",
  "th",
  "thead",
  "title",
  "tr",
  "track",
  "ul",
  "wbr",
  "xmp",
]);
// Named references decoded here. Each is a complete `name;` entry and no other entry extends it,
// so the tokenizer's longest match is the same entry; any other name falls back to parse5.
const namedReferences: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "©",
  reg: "®",
  trade: "™",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  times: "×",
  middot: "·",
  bull: "•",
  laquo: "«",
  raquo: "»",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  larr: "←",
  rarr: "→",
  deg: "°",
  euro: "€",
};

const NUL = 0,
  TAB = 9,
  LF = 10,
  FF = 12,
  CR = 13,
  SPACE = 32,
  BANG = 33,
  DOUBLE_QUOTE = 34,
  HASH = 35,
  AMPERSAND = 38,
  SINGLE_QUOTE = 39,
  SLASH = 47,
  SEMICOLON = 59,
  LESS_THAN = 60,
  EQUALS = 61,
  GREATER_THAN = 62,
  QUESTION = 63;

// Scanner outputs beside each reader's return value; set only on success and read at once.
let scannedEnd = 0;
let scannedName = "";
let scannedAttributes: Attribute[] = [];

function isWhitespace(code: number): boolean {
  return code === SPACE || code === LF || code === TAB || code === FF;
}
function isAsciiAlpha(code: number): boolean {
  const lower = code | 32;
  return lower >= 97 && lower <= 122;
}
function isAsciiAlphanumeric(code: number): boolean {
  return isAsciiAlpha(code) || (code >= 48 && code <= 57);
}
function isHeading(name: string): boolean {
  return (
    name.length === 2 &&
    name.charCodeAt(0) === 104 &&
    name.charCodeAt(1) >= 49 &&
    name.charCodeAt(1) <= 54
  );
}
// Tag and attribute name characters: CR, NUL and other controls bail, so ASCII lowercasing is exact.
function isNameCode(code: number): boolean {
  return code > SPACE && code !== SLASH && code !== GREATER_THAN;
}
function lowerAscii(name: string): string {
  return /[A-Z]/.test(name) ? name.replace(/[A-Z]+/g, (upper) => upper.toLowerCase()) : name;
}

/** Decodes the reference at `markup[at] === "&"`, or returns undefined when parse5 must decide. */
function readCharacterReference(markup: string, at: number): string | undefined {
  const first = markup.charCodeAt(at + 1);
  // The tokenizer reads "&" literally unless an alphanumeric or "#" follows.
  if (!isAsciiAlphanumeric(first) && first !== HASH) {
    scannedEnd = at + 1;
    return "&";
  }
  if (first === HASH) {
    const isHex = (markup.charCodeAt(at + 2) | 32) === 120;
    const start = isHex ? at + 3 : at + 2;
    let value = 0;
    let index = start;
    // Six digits cover every value accepted below.
    for (; index - start < 7; index++) {
      const code = markup.charCodeAt(index);
      const lower = code | 32;
      if (code >= 48 && code <= 57) value = value * (isHex ? 16 : 10) + code - 48;
      else if (isHex && lower >= 97 && lower <= 102) value = value * 16 + lower - 87;
      else break;
    }
    if (index === start || index - start > 6 || markup.charCodeAt(index) !== SEMICOLON)
      return undefined;
    // Excludes NUL, CR, controls, the C1 remapping table, surrogates and astral values.
    const isPlain =
      value === TAB ||
      value === LF ||
      (value >= 32 && value <= 126) ||
      (value >= 160 && value <= 0xd7ff);
    if (!isPlain) return undefined;
    scannedEnd = index + 1;
    return String.fromCharCode(value);
  }
  let index = at + 1;
  // The longest decoded name has six letters.
  while (index - at <= 7 && isAsciiAlpha(markup.charCodeAt(index))) index++;
  if (markup.charCodeAt(index) !== SEMICOLON) return undefined;
  const name = markup.slice(at + 1, index);
  const decoded = Object.hasOwn(namedReferences, name) ? namedReferences[name] : undefined;
  if (decoded === undefined) return undefined;
  scannedEnd = index + 1;
  return decoded;
}

/** Appends the character run at `start` to `parent`; returns the next index, or -1 to bail. */
function readText(markup: string, start: number, parent: Raw.ParentNode): number {
  let text = "";
  let runStart = start;
  let index = start;
  // Each step consumes at least one character, so the loop is bounded by the markup length.
  while (index < markup.length) {
    const code = markup.charCodeAt(index);
    if (code === LESS_THAN) {
      const next = markup.charCodeAt(index + 1);
      // "<" not followed by a letter, "!", "/" or "?" is emitted as a character.
      if (isAsciiAlpha(next) || next === BANG || next === SLASH || next === QUESTION) break;
      index++;
    } else if (code === AMPERSAND) {
      const decoded = readCharacterReference(markup, index);
      if (decoded === undefined) return -1;
      text += markup.slice(runStart, index) + decoded;
      index = runStart = scannedEnd;
    } else if (code === CR || code === NUL) {
      return -1;
    } else {
      index++;
    }
  }
  text += markup.slice(runStart, index);
  if (text) tree.insertText(parent, text);
  return index;
}

/** Appends the comment at `markup[at..at+4] === "<!--"`; returns the next index, or -1 to bail. */
function readComment(markup: string, at: number, parent: Raw.ParentNode): number {
  if (markup.charCodeAt(at + 2) !== 45 || markup.charCodeAt(at + 3) !== 45) return -1;
  const start = at + 4;
  const end = markup.indexOf("-->", start);
  if (end < 0) return -1;
  const data = markup.slice(start, end);
  // Abrupt closings (`<!-->`, `<!--->`), `--!>` and characters the tokenizer rewrites.
  if (
    data.charCodeAt(0) === GREATER_THAN ||
    data.startsWith("->") ||
    data.includes("--!") ||
    /[\r\0]/.test(data)
  )
    return -1;
  tree.appendChild(parent, createRawComment(data));
  return end + 3;
}

/** Reads `</name>` at `at`; sets `scannedEnd` and returns the lowercase name, or undefined to bail. */
function readEndTag(markup: string, at: number): string | undefined {
  const start = at + 2;
  if (!isAsciiAlpha(markup.charCodeAt(start))) return undefined;
  let index = start + 1;
  while (isNameCode(markup.charCodeAt(index))) index++;
  if (markup.charCodeAt(index) !== GREATER_THAN) return undefined;
  scannedEnd = index + 1;
  return lowerAscii(markup.slice(start, index));
}

/** Reads an attribute value at `at` (after `=` and whitespace); sets `scannedEnd`. */
function readAttributeValue(markup: string, at: number): string | undefined {
  const quote = markup.charCodeAt(at);
  const isQuoted = quote === DOUBLE_QUOTE || quote === SINGLE_QUOTE;
  const start = isQuoted ? at + 1 : at;
  let value = "";
  let runStart = start;
  let index = start;
  // Each step consumes at least one character; reaching the end of the markup bails.
  for (;;) {
    const code = markup.charCodeAt(index);
    if (isQuoted ? code === quote : isWhitespace(code) || code === GREATER_THAN) break;
    if (code === AMPERSAND) {
      const decoded = readCharacterReference(markup, index);
      if (decoded === undefined) return undefined;
      value += markup.slice(runStart, index) + decoded;
      index = runStart = scannedEnd;
      continue;
    }
    // Controls (CR and NUL among them) and the end of the markup (NaN fails the test) bail.
    if (!(code >= SPACE) && !isWhitespace(code)) return undefined;
    index++;
  }
  if (!isQuoted && index === start) return undefined;
  value += markup.slice(runStart, index);
  scannedEnd = isQuoted ? index + 1 : index;
  return value;
}

/** Reads a start tag at `at`; sets `scannedName`, `scannedAttributes` and `scannedEnd`. */
function readStartTag(markup: string, at: number): boolean {
  let index = at + 1;
  while (isNameCode(markup.charCodeAt(index))) index++;
  const name = lowerAscii(markup.slice(at + 1, index));
  const attributes: Attribute[] = [];
  // Each attribute consumes at least one character; reaching the end of the markup bails.
  for (;;) {
    let code = markup.charCodeAt(index);
    while (isWhitespace(code)) code = markup.charCodeAt(++index);
    if (code === GREATER_THAN) break;
    if (code === SLASH) {
      // A solidus not directly before ">" is ignored by the tokenizer; leave that to parse5.
      if (markup.charCodeAt(index + 1) !== GREATER_THAN) return false;
      index++;
      break;
    }
    // A name starting with "=", or containing a quote, "<" or "=" , is an error case.
    const nameStart = index;
    while (isNameCode(code) && code !== EQUALS && code !== DOUBLE_QUOTE && code !== SINGLE_QUOTE) {
      if (code === LESS_THAN) return false;
      code = markup.charCodeAt(++index);
    }
    if (index === nameStart || !(code >= SPACE || isWhitespace(code))) return false;
    const attributeName = lowerAscii(markup.slice(nameStart, index));
    while (isWhitespace(code)) code = markup.charCodeAt(++index);
    let value = "";
    if (code === EQUALS) {
      do code = markup.charCodeAt(++index);
      while (isWhitespace(code));
      const read = readAttributeValue(markup, index);
      if (read === undefined) return false;
      value = read;
      index = scannedEnd;
    } else if (code !== GREATER_THAN && code !== SLASH && !isNameCode(code)) {
      return false;
    }
    // The tokenizer drops a repeated attribute, keeping the first.
    if (!attributes.some((attribute) => attribute.name === attributeName))
      attributes.push({ name: attributeName, value });
  }
  scannedName = name;
  scannedAttributes = attributes;
  scannedEnd = index + 1;
  return true;
}

/** Reads `style`/`script` raw text after its start tag at `start`; sets `scannedEnd` past the end tag. */
function readRawText(markup: string, start: number, name: string): string | undefined {
  let from = start;
  // Each step moves past one "</", so the loop is bounded by the markup length.
  for (;;) {
    const close = markup.indexOf("</", from);
    if (close < 0) return undefined;
    const nameEnd = close + 2 + name.length;
    if (lowerAscii(markup.slice(close + 2, nameEnd)) === name) {
      const after = markup.charCodeAt(nameEnd);
      if (after === GREATER_THAN) {
        const text = markup.slice(start, close);
        // Script escape states start at "<!--"; CR and NUL are rewritten by the tokenizer.
        if (/[\r\0]/.test(text) || (name === "script" && text.includes("<!--"))) return undefined;
        scannedEnd = nameEnd + 1;
        return text;
      }
      // An appropriate end tag carrying whitespace, a solidus or attributes.
      if (!isAsciiAlphanumeric(after) && after !== 45 && after !== 95) return undefined;
    }
    from = close + 2;
  }
}

/** Closes a `p` in button scope as "in body" does; false when it is not the current node. */
function closeParagraph(open: Raw.Element[]): boolean {
  for (let index = open.length - 1; index >= 0; index--) {
    const name = open[index]?.tagName;
    // Every other button-scope boundary is an unsupported start tag, so never open here.
    if (name === "button") return true;
    if (name === "p") {
      if (index !== open.length - 1) return false;
      open.pop();
      return true;
    }
  }
  return true;
}

/** The index of the open list item the li/dd/dt start-tag loop would close, or -1. */
function closedListItem(open: Raw.Element[], name: string): number {
  for (let index = open.length - 1; index >= 0; index--) {
    const current = open[index]?.tagName ?? "";
    if (name === "li" ? current === "li" : current === "dd" || current === "dt") return index;
    if (
      specialElements.has(current) &&
      current !== "address" &&
      current !== "div" &&
      current !== "p"
    )
      return -1;
  }
  return -1;
}

/**
 * The stack length after an end tag for `name`, or -1 when parse5 must decide. The current node
 * closes itself; a block, list-item or `p` end tag also closes the open elements above it when they
 * all have implied end tags, since "generate implied end tags" pops exactly those.
 */
function closedLength(open: Raw.Element[], name: string): number {
  let index = open.length - 1;
  while (
    index >= 0 &&
    open[index]?.tagName !== name &&
    impliedEndTags.has(open[index]?.tagName ?? "")
  )
    index--;
  if (index < 0 || open[index]?.tagName !== name) return -1;
  return index === open.length - 1 || impliedEndClosers.has(name) ? index : -1;
}

function hasOpen(open: Raw.Element[], name: string): boolean {
  return open.some((element) => element.tagName === name);
}

/** Whether parse5 starts with a form element pointer (the context or an ancestor is a form). */
function contextInForm(context: Raw.Element): boolean {
  for (let node: Raw.ParentNode | null = context; node; node = tree.getParentNode(node))
    if ("tagName" in node && node.tagName === "form") return true;
  return false;
}

/** Applies the "in body" start-tag rule for `name`; false when it lies outside the subset. */
function prepareStartTag({
  open,
  name,
  context,
  markup,
  next,
}: {
  open: Raw.Element[];
  name: string;
  context: Raw.Element;
  markup: string;
  next: number;
}): boolean {
  if (paragraphClosers.has(name)) {
    // A form start tag is ignored while the form element pointer is set.
    if (name === "form" && (hasOpen(open, "form") || contextInForm(context))) return false;
    if (!closeParagraph(open)) return false;
    const current = open.at(-1)?.tagName;
    if (isHeading(name) && current !== undefined && isHeading(current)) return false;
    if (name === "li" || name === "dd" || name === "dt") {
      // Only a current list item closes without popping elements that may need reconstruction.
      const item = closedListItem(open, name);
      if (item >= 0 && item !== open.length - 1) return false;
      if (item >= 0) open.pop();
    }
    // A newline token right after pre/listing is dropped, including one from a reference.
    const following = markup.charCodeAt(next);
    if ((name === "pre" || name === "listing") && (following === LF || following === AMPERSAND))
      return false;
    return true;
  }
  // Nested a and button run the adoption agency or close the open one.
  if (name === "a" || name === "button") return !hasOpen(open, name);
  return true;
}

/**
 * Parses `markup` as parse5 8.1 `parseFragment` would in `context` with `rawTreeAdapter`,
 * when every construct is inside the proven subset.
 *
 * @param onElement - Called for each created element in creation order, only after success, so a
 *   bail-out never reports an element twice.
 * @returns A fragment identical to parse5's (record shapes, key order, attribute order, parent
 *   links), or undefined when parse5 must parse the markup from the start.
 */
export function scanFragment({
  context,
  markup,
  onElement,
}: {
  context: Raw.Element;
  markup: string;
  onElement: ((node: Raw.Element) => void) | undefined;
}): Raw.DocumentFragment | undefined {
  if (
    context.namespaceURI !== html.NS.HTML ||
    otherModeContexts.has(context.tagName) ||
    unsupportedMarkup.test(markup)
  )
    return undefined;
  const fragment = createRawFragment();
  const open: Raw.Element[] = [];
  const created: Raw.Element[] | undefined = onElement ? [] : undefined;
  let index = 0;
  // Each step consumes at least one character, so the loop is bounded by the markup length.
  while (index < markup.length) {
    const parent: Raw.ParentNode = open.at(-1) ?? fragment;
    if (markup.charCodeAt(index) !== LESS_THAN) {
      index = readText(markup, index, parent);
      if (index < 0) return undefined;
      continue;
    }
    const next = markup.charCodeAt(index + 1);
    if (next === SLASH) {
      const name = readEndTag(markup, index);
      const length = name === undefined ? -1 : closedLength(open, name);
      if (length < 0) return undefined;
      open.length = length;
      index = scannedEnd;
      continue;
    }
    if (next === BANG) {
      index = readComment(markup, index, parent);
      if (index < 0) return undefined;
      continue;
    }
    if (!isAsciiAlpha(next)) {
      // "<" before end of input or a non-letter was emitted as text by readText; "<?" is bogus.
      index = readText(markup, index, parent);
      if (index < 0 || markup.charCodeAt(index) === LESS_THAN) return undefined;
      continue;
    }
    if (!readStartTag(markup, index)) return undefined;
    const name = scannedName;
    if (unsupportedStartTags.has(name)) return undefined;
    if (!prepareStartTag({ open, name, context, markup, next: scannedEnd })) return undefined;
    const element = createRawElement(name, html.NS.HTML, scannedAttributes);
    tree.appendChild(open.at(-1) ?? fragment, element);
    created?.push(element);
    index = scannedEnd;
    if (name === "style" || name === "script") {
      const text = readRawText(markup, index, name);
      if (text === undefined) return undefined;
      if (text) tree.insertText(element, text);
      index = scannedEnd;
    } else if (!voidElements.has(name)) {
      open.push(element);
    }
  }
  if (onElement && created) for (const element of created) onElement(element);
  return fragment;
}
