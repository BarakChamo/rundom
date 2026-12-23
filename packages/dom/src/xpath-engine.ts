// Compiles and evaluates XPath 1.0 expressions over any DOM-shaped tree reached through an adapter.
// Ported from jsdom 31.3.0 lib/jsdom/living/xpath/core (MIT License, Copyright (c) 2010 Elijah Insua
// and jsdom contributors); behaviour follows that engine, including its Blink and WebKit choices.

const ELEMENT_NODE = 1;
const ATTRIBUTE_NODE = 2;
const TEXT_NODE = 3;
const CDATA_SECTION_NODE = 4;
const PROCESSING_INSTRUCTION_NODE = 7;
const COMMENT_NODE = 8;
const DOCUMENT_NODE = 9;
const DOCUMENT_TYPE_NODE = 10;
const DOCUMENT_FRAGMENT_NODE = 11;
const DOCUMENT_POSITION_DISCONNECTED = 1;
const DOCUMENT_POSITION_FOLLOWING = 4;
const HTML_NS = "http://www.w3.org/1999/xhtml";
const XML_NS = "http://www.w3.org/XML/1998/namespace";
const XMLNS_NS = "http://www.w3.org/2000/xmlns/";

/**
 * The DOM operations the engine needs. Attributes are nodes of the same type `N`: `parentNode`
 * of an attribute is null and `ownerElement` links it to its element.
 */
export type XPathTree<N> = {
  nodeType: (node: N) => number;
  /** Data of character data, processing instructions and attributes. */
  nodeValue: (node: N) => string;
  localName: (node: N) => string;
  namespaceURI: (node: N) => string | null;
  prefix: (node: N) => string | null;
  target: (node: N) => string;
  parentNode: (node: N) => N | null;
  firstChild: (node: N) => N | null;
  nextSibling: (node: N) => N | null;
  previousSibling: (node: N) => N | null;
  /** Descendants in document order, excluding attributes. */
  descendants: (node: N) => Iterable<N>;
  /** The node and its descendants in reverse document order. */
  reverseInclusiveDescendants: (node: N) => Iterable<N>;
  getRootNode: (node: N) => N;
  /** `compareDocumentPosition` bits of `b` relative to `a`, for non-attribute nodes. */
  compareTreePosition: (a: N, b: N) => number;
  /** All attributes, or only those whose local name is among `names`. */
  attributes: (element: N, names?: readonly string[]) => readonly N[];
  ownerElement: (attr: N) => N | null;
  isHTMLDocument: (node: N) => boolean;
  /** `id()` lookup: the shadow root containing `node`, otherwise its node document. */
  getElementById: (node: N, id: string) => N | null;
};

/** A node-set (in document order), string, number or boolean. */
export type XPathValue<N> = N[] | string | number | boolean;

/** An engine failure; the bindings rethrow it as a DOMException named `name`. */
export class XPathError extends Error {
  override readonly name: "SyntaxError" | "NamespaceError";
  constructor(message: string, name: "SyntaxError" | "NamespaceError" = "SyntaxError") {
    super(message);
    this.name = name;
  }
}

function invariant(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

type Axis =
  | "ancestor"
  | "ancestor-or-self"
  | "attribute"
  | "child"
  | "descendant"
  | "descendant-or-self"
  | "following"
  | "following-sibling"
  | "namespace"
  | "parent"
  | "preceding"
  | "preceding-sibling"
  | "self";
type NodeTest =
  | { kind: "node" | "text" | "comment" }
  | { kind: "processing-instruction"; target: string | null }
  | {
      kind: "name";
      localName: string;
      /** `localName` in ASCII lowercase, as names in HTML documents match. */
      foldedName: string;
      namespace: string | undefined;
    };
type Step = { axis: Axis; test: NodeTest; predicates: Expression[] };
type Context<N> = { tree: XPathTree<N>; node: N; position: number; size: number };
type XPathFunction = {
  min: number;
  max: number;
  evaluate: <N>(context: Context<N>, args: XPathValue<N>[]) => XPathValue<N>;
};
/** A compiled expression; literals stand for themselves. */
export type Expression =
  | string
  | number
  | { kind: "context" | "root" }
  | { kind: "path"; base: Expression; steps: Step[] }
  | { kind: "filter"; base: Expression; predicates: Expression[] }
  | { kind: "call"; fn: XPathFunction; args: Expression[] }
  | { kind: "negate"; operand: Expression }
  | { kind: "binary"; operator: string; left: Expression; right: Expression };

// ---- Values: https://www.w3.org/TR/xpath-10/#section-Basics

function asNodeSet<N>(value: XPathValue<N> | undefined): N[] {
  if (!Array.isArray(value)) throw new XPathError("Expected a node set");
  return value;
}

// https://www.w3.org/TR/xpath-10/#function-string
function asString<N>(tree: XPathTree<N>, value: XPathValue<N>): string {
  if (Array.isArray(value)) {
    const [first] = value;
    return first === undefined ? "" : stringValue(tree, first);
  }
  const string = String(value);
  if (typeof value !== "number" || !string.includes("e")) return string;
  // XPath always uses decimal notation, including for very large and very small numbers.
  const [mantissa = "", exponent = ""] = Math.abs(value).toString().split("e");
  const digits = mantissa.replace(".", "");
  const point = 1 + Number(exponent);
  const sign = value < 0 ? "-" : "";
  if (point <= 0) return sign + "0." + "0".repeat(-point) + digits;
  return sign + digits.padEnd(point, "0");
}

const numberPattern = /^[ \t\r\n]*-?(?:\d+(?:\.\d*)?|\.\d+)[ \t\r\n]*$/;

// https://www.w3.org/TR/xpath-10/#function-number
function asNumber<N>(tree: XPathTree<N>, value: XPathValue<N>): number {
  const scalar = Array.isArray(value) ? asString(tree, value) : value;
  if (typeof scalar === "string" && !numberPattern.test(scalar)) return NaN;
  return Number(scalar);
}

function asBoolean<N>(value: XPathValue<N>): boolean {
  return Array.isArray(value) ? value.length !== 0 : Boolean(value);
}

// https://www.w3.org/TR/xpath-10/#booleans
// Node-set comparisons are existential, including `!=`. Comparing against a
// boolean converts the entire set to a boolean before doing the comparison.
function compare<N>(
  tree: XPathTree<N>,
  operator: string,
  left: XPathValue<N>,
  right: XPathValue<N>,
): boolean {
  const equality = operator === "=" || operator === "!=";
  if (typeof left === "boolean" || typeof right === "boolean") {
    if (equality || Array.isArray(left) || Array.isArray(right)) {
      left = asBoolean(left);
      right = asBoolean(right);
    }
  }
  if (Array.isArray(left)) {
    const other = right;
    return left.some((node) => compare(tree, operator, stringValue(tree, node), other));
  }
  if (Array.isArray(right)) {
    const other = left;
    return right.some((node) => compare(tree, operator, other, stringValue(tree, node)));
  }
  if (!equality || typeof left === "number" || typeof right === "number") {
    left = asNumber(tree, left);
    right = asNumber(tree, right);
  }
  switch (operator) {
    case "=":
      return left === right;
    case "!=":
      return left !== right;
    case "<":
      return left < right;
    case ">":
      return left > right;
    case "<=":
      return left <= right;
    default:
      invariant(operator === ">=", `Unknown comparison operator "${operator}"`);
      return left >= right;
  }
}

// ---- Tree: https://www.w3.org/TR/xpath-10/#data-model

function parent<N>(tree: XPathTree<N>, node: N): N | null {
  return tree.nodeType(node) === ATTRIBUTE_NODE ? tree.ownerElement(node) : tree.parentNode(node);
}

// An attribute's owner determines its tree, but an orphaned attribute has no XPath root.
function root<N>(tree: XPathTree<N>, node: N): N | null {
  const owner = tree.nodeType(node) === ATTRIBUTE_NODE ? tree.ownerElement(node) : node;
  return owner === null ? null : tree.getRootNode(owner);
}

function* preceding<N>(tree: XPathTree<N>, start: N): Generator<N> {
  let node = tree.nodeType(start) === ATTRIBUTE_NODE ? tree.ownerElement(start) : start;
  for (; node !== null; node = tree.parentNode(node)) {
    for (let sibling = tree.previousSibling(node); sibling; sibling = tree.previousSibling(sibling))
      yield* tree.reverseInclusiveDescendants(sibling);
  }
}

function* following<N>(tree: XPathTree<N>, start: N): Generator<N> {
  let node: N | null = start;
  if (tree.nodeType(start) === ATTRIBUTE_NODE) {
    node = tree.ownerElement(start);
    if (node === null) return;
    yield* tree.descendants(node);
  }
  for (; node !== null; node = tree.parentNode(node)) {
    for (let sibling = tree.nextSibling(node); sibling; sibling = tree.nextSibling(sibling)) {
      yield sibling;
      yield* tree.descendants(sibling);
    }
  }
}

// https://www.w3.org/TR/xpath-10/#axes
// Emit nodes in axis order, so e.g. `preceding-sibling::*[1]` selects the nearest sibling.
function* axisNodes<N>(tree: XPathTree<N>, node: N, axis: Axis, test: NodeTest): Generator<N> {
  switch (axis) {
    case "self":
      yield node;
      break;
    case "child":
      for (let child = tree.firstChild(node); child; child = tree.nextSibling(child)) yield child;
      break;
    case "parent": {
      const owner = parent(tree, node);
      if (owner !== null) yield owner;
      break;
    }
    case "attribute":
      if (tree.nodeType(node) === ELEMENT_NODE) {
        const names =
          test.kind === "name" && test.localName !== "*"
            ? [test.localName, test.foldedName]
            : undefined;
        for (const attr of tree.attributes(node, names))
          if (tree.namespaceURI(attr) !== XMLNS_NS) yield attr;
      }
      break;
    case "namespace":
      // Browsers expose no namespace nodes.
      break;
    case "ancestor":
    case "ancestor-or-self":
      if (axis === "ancestor-or-self") yield node;
      for (let ancestor = parent(tree, node); ancestor; ancestor = parent(tree, ancestor))
        yield ancestor;
      break;
    case "descendant":
    case "descendant-or-self":
      if (axis === "descendant-or-self") yield node;
      yield* tree.descendants(node);
      break;
    case "following-sibling":
      for (let sibling = tree.nextSibling(node); sibling; sibling = tree.nextSibling(sibling))
        yield sibling;
      break;
    case "preceding-sibling":
      for (
        let sibling = tree.previousSibling(node);
        sibling;
        sibling = tree.previousSibling(sibling)
      )
        yield sibling;
      break;
    case "following":
      yield* following(tree, node);
      break;
    case "preceding":
      yield* preceding(tree, node);
      break;
  }
}

function asciiLowercase(value: string): string {
  return value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

// https://www.w3.org/TR/xpath-10/#node-tests
// https://html.spec.whatwg.org/multipage/infrastructure.html#interactions-with-xpath-and-xslt
function matches<N>(tree: XPathTree<N>, node: N, axis: Axis, test: NodeTest): boolean {
  const type = tree.nodeType(node);
  switch (test.kind) {
    case "node":
      return true;
    case "text":
      return type === TEXT_NODE || type === CDATA_SECTION_NODE;
    case "comment":
      return type === COMMENT_NODE;
    case "processing-instruction":
      return (
        type === PROCESSING_INSTRUCTION_NODE &&
        (test.target === null || tree.target(node) === test.target)
      );
  }
  const attribute = axis === "attribute";
  if (type !== (attribute ? ATTRIBUTE_NODE : ELEMENT_NODE)) return false;
  if (test.localName === "*") {
    // Like Blink and WebKit, treat `p:*` as `*` when the resolver returns the empty string.
    return (
      test.namespace === undefined ||
      test.namespace === "" ||
      tree.namespaceURI(node) === test.namespace
    );
  }
  const html = tree.isHTMLDocument(node);
  const namespace = test.namespace ?? (html && !attribute ? HTML_NS : null);
  if (tree.namespaceURI(node) !== namespace) return false;
  const name = tree.localName(node);
  if (html && attribute && namespace === null) {
    const owner = tree.ownerElement(node);
    // `setAttributeNS()` can create an attribute whose local name contains uppercase letters.
    if (owner !== null && tree.namespaceURI(owner) === HTML_NS) return name === test.foldedName;
  }
  return (
    name === test.localName ||
    (html &&
      !attribute &&
      namespace === HTML_NS &&
      name.length === test.foldedName.length &&
      asciiLowercase(name) === test.foldedName)
  );
}

function stringValue<N>(tree: XPathTree<N>, node: N): string {
  switch (tree.nodeType(node)) {
    case DOCUMENT_TYPE_NODE:
      return "";
    case DOCUMENT_NODE:
    case DOCUMENT_FRAGMENT_NODE:
    case ELEMENT_NODE: {
      let result = "";
      for (const child of tree.descendants(node)) {
        const type = tree.nodeType(child);
        if (type === TEXT_NODE || type === CDATA_SECTION_NODE) result += tree.nodeValue(child);
      }
      return result;
    }
    default:
      return tree.nodeValue(node);
  }
}

// https://www.w3.org/TR/xpath-10/#dt-document-order
// Sort attributes immediately after their owner, in attribute list order.
function documentOrder<N>(tree: XPathTree<N>, nodes: Iterable<N>): N[] {
  const sorted = Array.from(new Set(nodes));
  return sorted.sort((a, b) => {
    if (a === b) return 0;
    const left = tree.nodeType(a) === ATTRIBUTE_NODE ? (tree.ownerElement(a) ?? a) : a;
    const right = tree.nodeType(b) === ATTRIBUTE_NODE ? (tree.ownerElement(b) ?? b) : b;
    if (left === right) {
      if (a === left) return -1;
      if (b === right) return 1;
      for (const attr of tree.attributes(left)) {
        if (attr === a || attr === b) return attr === a ? -1 : 1;
      }
    }
    const position = tree.compareTreePosition(left, right);
    if (position & DOCUMENT_POSITION_DISCONNECTED) {
      // Only `id()` can leave the context tree, by finding nodes in the
      // owner document of a detached node. Like Blink, put the document first.
      return tree.nodeType(tree.getRootNode(left)) === DOCUMENT_NODE ? -1 : 1;
    }
    return position & DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  });
}

// ---- Functions: https://www.w3.org/TR/xpath-10/#corelib

function id<N>({ tree, node }: Context<N>, [value = ""]: XPathValue<N>[]): N[] {
  const elements: N[] = [];
  const strings = Array.isArray(value)
    ? value.map((item) => stringValue(tree, item))
    : [asString(tree, value)];
  for (const string of strings) {
    for (const token of string.split(/[ \t\r\n]+/)) {
      if (token === "") continue;
      const element = tree.getElementById(node, token);
      if (element !== null) elements.push(element);
    }
  }
  return documentOrder(tree, elements);
}

function nodeName<N>(
  context: Context<N>,
  [nodes]: XPathValue<N>[],
  kind: "local-name" | "namespace-uri" | "name",
): string {
  const { tree } = context;
  let node: N | undefined = context.node;
  if (nodes !== undefined) {
    node = asNodeSet(nodes)[0];
    if (node === undefined) return "";
  }
  const type = tree.nodeType(node);
  if (type === PROCESSING_INSTRUCTION_NODE)
    return kind === "namespace-uri" ? "" : tree.target(node);
  if (type !== ELEMENT_NODE && type !== ATTRIBUTE_NODE) return "";
  if (kind === "namespace-uri") return tree.namespaceURI(node) ?? "";
  const prefix = tree.prefix(node);
  const localName = tree.localName(node);
  return kind === "name" && prefix !== null ? prefix + ":" + localName : localName;
}

function lang<N>({ tree, node }: Context<N>, [language = ""]: XPathValue<N>[]): boolean {
  const requested = asciiLowercase(asString(tree, language));
  for (let current: N | null = node; current; current = parent(tree, current)) {
    if (tree.nodeType(current) !== ELEMENT_NODE) continue;
    for (const attr of tree.attributes(current)) {
      if (tree.namespaceURI(attr) === XML_NS && tree.localName(attr) === "lang") {
        const actual = asciiLowercase(tree.nodeValue(attr));
        return actual === requested || actual.startsWith(requested + "-");
      }
    }
  }
  return false;
}

function substring<N>({ tree }: Context<N>, [value = "", start = 0, length]: XPathValue<N>[]) {
  const string = asString(tree, value);
  const first = Math.round(asNumber(tree, start));
  const end = length === undefined ? Infinity : first + Math.round(asNumber(tree, length));
  if (Number.isNaN(first) || Number.isNaN(end)) return "";
  return string.slice(Math.max(0, first - 1), Math.max(0, end - 1));
}

function translate<N>({ tree }: Context<N>, [value = "", from = "", to = ""]: XPathValue<N>[]) {
  const string = asString(tree, value);
  const source = asString(tree, from);
  const replacement = asString(tree, to);
  let result = "";
  // Code units, not code points, as in jsdom.
  for (let i = 0; i < string.length; ++i) {
    const unit = string.charAt(i);
    const index = source.indexOf(unit);
    result += index === -1 ? unit : replacement.charAt(index);
  }
  return result;
}

function stringArgument<N>({ tree, node }: Context<N>, [value]: XPathValue<N>[]): string {
  return value === undefined ? stringValue(tree, node) : asString(tree, value);
}

/** Two string arguments; arity is checked at compile time, so both are present. */
function strings<N>({ tree }: Context<N>, [first = "", second = ""]: XPathValue<N>[]) {
  return [asString(tree, first), asString(tree, second)] as const;
}

// Pin down the arity at compile time, even for calls in predicates that never run.
function define(min: number, max: number, evaluate: XPathFunction["evaluate"]): XPathFunction {
  return { min, max, evaluate };
}

const functions: Record<string, XPathFunction> = {
  last: define(0, 0, (context) => context.size),
  position: define(0, 0, (context) => context.position),
  count: define(1, 1, (_, [value]) => asNodeSet(value).length),
  id: define(1, 1, id),
  "local-name": define(0, 1, (context, args) => nodeName(context, args, "local-name")),
  "namespace-uri": define(0, 1, (context, args) => nodeName(context, args, "namespace-uri")),
  name: define(0, 1, (context, args) => nodeName(context, args, "name")),
  string: define(0, 1, stringArgument),
  concat: define(2, Infinity, ({ tree }, args) =>
    args.map((value) => asString(tree, value)).join(""),
  ),
  "starts-with": define(2, 2, (context, args) => {
    const [value, prefix] = strings(context, args);
    return value.startsWith(prefix);
  }),
  contains: define(2, 2, (context, args) => {
    const [value, search] = strings(context, args);
    return value.includes(search);
  }),
  "substring-before": define(2, 2, (context, args) => {
    const [value, search] = strings(context, args);
    const index = value.indexOf(search);
    return index === -1 ? "" : value.slice(0, index);
  }),
  "substring-after": define(2, 2, (context, args) => {
    const [value, separator] = strings(context, args);
    const index = value.indexOf(separator);
    return index === -1 ? "" : value.slice(index + separator.length);
  }),
  substring: define(2, 3, substring),
  "string-length": define(0, 1, (context, args) => stringArgument(context, args).length),
  "normalize-space": define(0, 1, (context, args) =>
    stringArgument(context, args)
      .replace(/[ \t\r\n]+/g, " ")
      .replace(/^ | $/g, ""),
  ),
  translate: define(3, 3, translate),
  boolean: define(1, 1, (_, [value = false]) => asBoolean(value)),
  not: define(1, 1, (_, [value = false]) => !asBoolean(value)),
  true: define(0, 0, () => true),
  false: define(0, 0, () => false),
  lang: define(1, 1, lang),
  number: define(0, 1, ({ tree, node }, [value]) =>
    asNumber(tree, value === undefined ? stringValue(tree, node) : value),
  ),
  sum: define(1, 1, ({ tree }, [nodes]) =>
    asNodeSet(nodes).reduce((total, node) => total + asNumber(tree, stringValue(tree, node)), 0),
  ),
  floor: define(1, 1, ({ tree }, [value = NaN]) => Math.floor(asNumber(tree, value))),
  ceiling: define(1, 1, ({ tree }, [value = NaN]) => Math.ceil(asNumber(tree, value))),
  round: define(1, 1, ({ tree }, [value = NaN]) => Math.round(asNumber(tree, value))),
};

const positionalFunctions = new Set([functions["position"], functions["last"]]);
const numericFunctions = new Set(
  ["position", "last", "count", "string-length", "number", "sum", "floor", "ceiling", "round"].map(
    (name) => functions[name],
  ),
);

function readsPosition(expression: Expression): boolean {
  if (typeof expression !== "object") return false;
  switch (expression.kind) {
    case "context":
    case "root":
      return false;
    // Nested predicates have positions of their own.
    case "path":
    case "filter":
      return readsPosition(expression.base);
    case "call":
      return positionalFunctions.has(expression.fn) || expression.args.some(readsPosition);
    case "negate":
      return readsPosition(expression.operand);
    case "binary":
      return readsPosition(expression.left) || readsPosition(expression.right);
  }
}

function isNumeric(expression: Expression): boolean {
  if (typeof expression !== "object") return typeof expression === "number";
  return (
    expression.kind === "negate" ||
    (expression.kind === "binary" && /^(?:[+*-]|div|mod)$/.test(expression.operator)) ||
    (expression.kind === "call" && numericFunctions.has(expression.fn))
  );
}

/** Whether a predicate keeps a node wherever it stands; a number selects by position. */
function ignoresPosition(predicate: Expression): boolean {
  return !isNumeric(predicate) && !readsPosition(predicate);
}

// ---- Parser: https://www.w3.org/TR/xpath-10/#exprlex

// Scan whole names before testing for operators like `div`. Keep every other
// non-whitespace character as a token, even if invalid. A later lexical error
// must not prevent namespace resolution in an earlier step.
const lexicalName = /[A-Za-z_\u0080-\u{10FFFF}][\w.\u0080-\u{10FFFF}-]*/u.source;
const tokenPattern = new RegExp(
  [
    /"[^"]*"|'[^']*'/.source,
    /\d+(?:\.\d*)?|\.\d+/.source,
    `${lexicalName}(?::(?:${lexicalName}|\\*))?`,
    /\$/.source + lexicalName,
    /\/\/|\.\.|::|!=|<=|>=|[^ \t\r\n]/.source,
  ].join("|"),
  "gu",
);
// XML Namespaces NCName: the XML NameStartChar and NameChar ranges without the colon.
const nameStart = "A-Z_a-zÀ-ÖØ-öø-˿Ͱ-ͽͿ-῿‌-‍⁰-↏Ⰰ-⿯、-퟿豈-﷏ﷰ-�\u{10000}-\u{EFFFF}";
const ncName = `[${nameStart}][${nameStart}\\-.0-9·̀-ͯ‿-⁀]*`;
const qnamePattern = new RegExp(`^${ncName}(?::${ncName})?$`, "u");

function qname(token: string | undefined): boolean {
  return token !== undefined && qnamePattern.test(token);
}

const axes = new Set<string>([
  "ancestor",
  "ancestor-or-self",
  "attribute",
  "child",
  "descendant",
  "descendant-or-self",
  "following",
  "following-sibling",
  "namespace",
  "parent",
  "preceding",
  "preceding-sibling",
  "self",
]);
function isAxis(token: string | undefined): token is Axis {
  return token !== undefined && axes.has(token);
}
const nodeTests = new Set<string | undefined>([
  "comment",
  "text",
  "processing-instruction",
  "node",
]);

// https://www.w3.org/TR/xpath-10/#NT-Expr
const precedence = new Map<string | undefined, number>([
  ["or", 1],
  ["and", 2],
  ["=", 3],
  ["!=", 3],
  ["<", 4],
  ["<=", 4],
  [">", 4],
  [">=", 4],
  ["+", 5],
  ["-", 5],
  ["*", 6],
  ["div", 6],
  ["mod", 6],
  ["|", 8],
]);
const unaryPrecedence = 7;

function isNameTest(token: string | undefined): token is string {
  return (
    token === "*" ||
    (token !== undefined && qname(token.endsWith(":*") ? token.slice(0, -2) : token))
  );
}

function isLiteral(token: string | undefined): token is `'${string}` | `"${string}` {
  return token !== undefined && token.length > 1 && (token[0] === "'" || token[0] === '"');
}

class Parser {
  readonly tokens: string[];
  index = 0;
  readonly resolvePrefix: (prefix: string) => string | null;

  constructor(source: string, resolvePrefix: (prefix: string) => string | null) {
    this.tokens = source.match(tokenPattern) ?? [];
    this.resolvePrefix = resolvePrefix;
  }

  get token(): string | undefined {
    return this.tokens[this.index];
  }

  take(): string {
    const token = this.token;
    if (token === undefined) throw new XPathError("Unexpected end of expression");
    this.index++;
    return token;
  }

  consume(token: string): boolean {
    if (this.token !== token) return false;
    this.index++;
    return true;
  }

  expect(token: string): void {
    if (!this.consume(token)) throw new XPathError(`Expected "${token}"`);
  }

  expression(minPrecedence = 1): Expression {
    let left: Expression;
    if (minPrecedence <= unaryPrecedence && this.consume("-"))
      left = { kind: "negate", operand: this.expression(unaryPrecedence) };
    else left = this.path();
    for (let rank = precedence.get(this.token); rank !== undefined && rank >= minPrecedence;) {
      const operator = this.take();
      const right = this.expression(rank + 1);
      left = { kind: "binary", operator, left, right };
      rank = precedence.get(this.token);
    }
    return left;
  }

  startsStep(): boolean {
    const token = this.token;
    return token === "." || token === ".." || token === "@" || isNameTest(token);
  }

  startsCall(): boolean {
    return this.tokens[this.index + 1] === "(" && qname(this.token);
  }

  // https://www.w3.org/TR/xpath-10/#NT-PathExpr
  path(): Expression {
    let base: Expression;
    const steps: Step[] = [];
    if (this.token === "/" || this.token === "//") {
      base = { kind: "root" };
      if (this.consume("/")) {
        // After `/`, a name cannot be a binary operator, even in `/div(2)`.
        if (!this.startsStep()) return base;
        steps.push(this.step());
      }
    } else if (this.startsStep() && (!this.startsCall() || nodeTests.has(this.token))) {
      base = { kind: "context" };
      steps.push(this.step());
    } else {
      base = this.primary();
      const predicates = this.predicates();
      if (predicates.length > 0) base = { kind: "filter", base, predicates };
    }
    while (this.token === "/" || this.token === "//") {
      const separator = this.take();
      const step = this.step();
      if (separator === "//") {
        // `//x[1]` filters children separately for each parent. Only fold
        // `descendant-or-self::node()/child::x` when no predicate depends on that position.
        if (step.axis === "child" && step.predicates.every(ignoresPosition))
          step.axis = "descendant";
        else steps.push({ axis: "descendant-or-self", test: { kind: "node" }, predicates: [] });
      }
      steps.push(step);
    }
    return steps.length === 0 ? base : { kind: "path", base, steps };
  }

  step(): Step {
    if (this.token === "." || this.token === "..") {
      const axis = this.take() === "." ? "self" : "parent";
      return { axis, test: { kind: "node" }, predicates: [] };
    }
    let axis: Axis = "child";
    const named = this.token;
    if (this.consume("@")) {
      axis = "attribute";
    } else if (this.tokens[this.index + 1] === "::" && isAxis(named)) {
      this.index++;
      axis = named;
      this.expect("::");
    }

    if (this.startsCall()) {
      const token = this.take();
      if (!nodeTests.has(token)) throw new XPathError(`Invalid node test "${token}"`);
      this.expect("(");
      let target: string | null = null;
      if (token === "processing-instruction" && isLiteral(this.token))
        target = this.take().slice(1, -1);
      this.expect(")");
      const predicates = this.predicates();
      if (token === "processing-instruction")
        return { axis, test: { kind: token, target }, predicates };
      invariant(token === "node" || token === "text" || token === "comment", "node test kind");
      return { axis, test: { kind: token }, predicates };
    }

    const token = this.take();
    if (!isNameTest(token)) throw new XPathError(`Expected a node test, found "${token}"`);
    // Blink and WebKit resolve a name when its step is complete, including
    // any predicates, before parsing the next step.
    const predicates = this.predicates();
    const colon = token.indexOf(":");
    const localName = token.slice(colon + 1);
    let namespace: string | undefined;
    if (colon !== -1) {
      const prefix = token.slice(0, colon);
      const resolved = this.resolvePrefix(prefix);
      if (resolved === null)
        throw new XPathError(`Unresolved namespace prefix "${prefix}"`, "NamespaceError");
      namespace = resolved;
    }
    return {
      axis,
      test: { kind: "name", localName, foldedName: asciiLowercase(localName), namespace },
      predicates,
    };
  }

  predicates(): Expression[] {
    const predicates: Expression[] = [];
    while (this.consume("[")) {
      predicates.push(this.expression());
      this.expect("]");
    }
    return predicates;
  }

  primary(): Expression {
    if (this.consume("(")) {
      const value = this.expression();
      this.expect(")");
      return value;
    }
    const token = this.take();
    if (isLiteral(token)) return token.slice(1, -1);
    // DOM XPath has no variable bindings. Like Blink, use the empty string.
    if (token[0] === "$" && qname(token.slice(1))) return "";
    if (/^[\d.]/.test(token)) return Number(token);
    if (!qname(token)) throw new XPathError(`Unexpected token "${token}"`);
    this.expect("(");
    const args: Expression[] = [];
    if (!this.consume(")")) {
      do args.push(this.expression());
      while (this.consume(","));
      this.expect(")");
    }
    const fn = Object.hasOwn(functions, token) ? functions[token] : undefined;
    if (fn === undefined) throw new XPathError(`Unknown function "${token}"`);
    if (args.length < fn.min || args.length > fn.max)
      throw new XPathError(`Incorrect number of arguments to ${token}()`);
    return { kind: "call", fn, args };
  }
}

/**
 * Parses `source`, resolving each namespace prefix through `resolvePrefix` as its step completes.
 *
 * @throws {XPathError} SyntaxError for invalid expressions, NamespaceError for a prefix that
 * resolves to null.
 */
export function compile(
  source: string,
  resolvePrefix: (prefix: string) => string | null = () => null,
): Expression {
  const parser = new Parser(source, resolvePrefix);
  const expression = parser.expression();
  if (parser.token !== undefined) throw new XPathError(`Unexpected token "${parser.token}"`);
  return expression;
}

// ---- Evaluation

function binary<N>(
  expression: Extract<Expression, { kind: "binary" }>,
  context: Context<N>,
): XPathValue<N> {
  const { tree } = context;
  const { operator } = expression;
  const left = evaluateExpression(expression.left, context);
  if (operator === "and")
    return asBoolean(left) && asBoolean(evaluateExpression(expression.right, context));
  if (operator === "or")
    return asBoolean(left) || asBoolean(evaluateExpression(expression.right, context));
  const right = evaluateExpression(expression.right, context);
  switch (operator) {
    case "|":
      return documentOrder(tree, asNodeSet(left).concat(asNodeSet(right)));
    case "+":
      return asNumber(tree, left) + asNumber(tree, right);
    case "-":
      return asNumber(tree, left) - asNumber(tree, right);
    case "*":
      return asNumber(tree, left) * asNumber(tree, right);
    case "div":
      return asNumber(tree, left) / asNumber(tree, right);
    case "mod":
      return asNumber(tree, left) % asNumber(tree, right);
    default:
      return compare(tree, operator, left, right);
  }
}

// https://www.w3.org/TR/xpath-10/#predicates
function filter<N>(tree: XPathTree<N>, nodes: N[], predicates: Expression[]): N[] {
  for (const predicate of predicates) {
    const size = nodes.length;
    nodes = nodes.filter((node, index) => {
      const position = index + 1;
      const value = evaluateExpression(predicate, { tree, node, position, size });
      return typeof value === "number" ? value === position : asBoolean(value);
    });
  }
  return nodes;
}

function stepFrom<N>(tree: XPathTree<N>, node: N, { axis, test, predicates }: Step): N[] {
  const matched: N[] = [];
  for (const candidate of axisNodes(tree, node, axis, test))
    if (matches(tree, candidate, axis, test)) matched.push(candidate);
  return filter(tree, matched, predicates);
}

const reverseAxes = new Set<Axis>([
  "ancestor",
  "ancestor-or-self",
  "preceding",
  "preceding-sibling",
]);

function path<N>(
  expression: Extract<Expression, { kind: "path" }>,
  context: Context<N>,
): XPathValue<N> {
  const { tree } = context;
  let nodes = asNodeSet(evaluateExpression(expression.base, context));
  for (const step of expression.steps) {
    const [only] = nodes;
    if (only === undefined) break;
    if (nodes.length === 1) {
      nodes = stepFrom(tree, only, step);
      if (reverseAxes.has(step.axis)) nodes.reverse();
    } else {
      // Predicates on a step run per context node, before merging the results.
      const results: N[] = [];
      for (const node of nodes) for (const found of stepFrom(tree, node, step)) results.push(found);
      nodes = documentOrder(tree, results);
    }
  }
  return nodes;
}

function evaluateExpression<N>(expression: Expression, context: Context<N>): XPathValue<N> {
  if (typeof expression !== "object") return expression; // A number or string literal.
  switch (expression.kind) {
    case "context":
      return [context.node];
    case "root": {
      const node = root(context.tree, context.node);
      return node === null ? [] : [node];
    }
    case "path":
      return path(expression, context);
    case "filter":
      return filter(
        context.tree,
        asNodeSet(evaluateExpression(expression.base, context)),
        expression.predicates,
      );
    case "call":
      return expression.fn.evaluate(
        context,
        expression.args.map((arg) => evaluateExpression(arg, context)),
      );
    case "negate":
      return -asNumber(context.tree, evaluateExpression(expression.operand, context));
    case "binary":
      return binary(expression, context);
  }
}

/**
 * Evaluates a compiled expression with `node` as the context node, converting the result to
 * `conversion` when one is given.
 *
 * @throws {XPathError} SyntaxError when a node-set operation meets another value type.
 */
export function evaluate<N>(
  expression: Expression,
  node: N,
  tree: XPathTree<N>,
  conversion: "any" | "number" | "string" | "boolean",
): XPathValue<N> {
  const value = evaluateExpression(expression, { tree, node, position: 1, size: 1 });
  switch (conversion) {
    case "number":
      return asNumber(tree, value);
    case "string":
      return asString(tree, value);
    case "boolean":
      return asBoolean(value);
    case "any":
      return value;
  }
}
