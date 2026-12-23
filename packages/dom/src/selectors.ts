// Compiles directly parsed selectors, and the commonest whole selectors, to predicates over raw nodes.
import { defaultTreeAdapter as tree, html, type DefaultTreeAdapterTypes as Raw } from "parse5";
import {
  parseDirectSelector,
  type DirectComplex,
  type DirectSelector,
  type DirectSimple,
} from "./selector-parser.js";
import { withSignatureFilter } from "./selector-signature.js";
import { checkedness, inputType, isInput } from "./input-state.js";
import { elementLocalName, xmlSpecial } from "./xml.js";
import { positionOf } from "./child-position.js";
import type { ChangeDependency } from "./change-epochs.js";

type Predicate = (element: Raw.Element) => boolean;
/** Live element states by pseudo-class name; `:local-link()` also passes its depth. */
export type StatePseudos = Record<string, (element: Raw.Element, level?: number) => boolean>;

function attribute(node: Raw.Element, name: string): string | undefined {
  for (const attr of node.attrs) if (!attr.namespace && attr.name === name) return attr.value;
  return undefined;
}

function isClassSeparator(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

/** Matches a decoded CSS class against the current no-namespace class attribute. */
export function hasClass(node: Raw.Element, name: string): boolean {
  const text = attribute(node, "class");
  return text !== undefined && hasClassToken(text, name);
}

/** Tests one decoded class name against a raw class attribute using HTML whitespace. */
export function hasClassToken(text: string, name: string): boolean {
  if (text === name) return true;
  // Each failed match advances through the finite attribute value.
  for (let index = text.indexOf(name); index >= 0; index = text.indexOf(name, index + 1)) {
    const end = index + name.length;
    if (
      (index === 0 || isClassSeparator(text.charCodeAt(index - 1))) &&
      (end === text.length || isClassSeparator(text.charCodeAt(end)))
    )
      return true;
  }
  return false;
}

type SimpleBranch = { tag: string } | { role: string };
const simpleLists = new Map<string, readonly SimpleBranch[] | null>();

/** Recognizes selector lists of ASCII type selectors and case-sensitive attribute word tests. */
export function simpleSelectorList(selector: string): readonly SimpleBranch[] | undefined {
  if (selector.length > 4096 || !selector.includes(",")) return;
  const previous = simpleLists.get(selector);
  if (previous !== undefined) return previous ?? undefined;
  const branches: SimpleBranch[] = [];
  const sources = selector.split(",");
  for (const source of sources) {
    const text = source.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "");
    if (/^[a-zA-Z][\w-]*(?![\s\S])/.test(text)) branches.push({ tag: text });
    else {
      // role values are case-sensitive in both HTML and XML.
      const word = /^\*?\[role~=(?:"([\w-]+)"|'([\w-]+)')\]$/.exec(text);
      const value = word?.[1] ?? word?.[2];
      if (value === undefined || word?.[0] !== text) break;
      branches.push({ role: value });
    }
  }
  const parsed = branches.length === sources.length ? branches : null;
  if (simpleLists.size >= 128) simpleLists.clear();
  simpleLists.set(selector, parsed);
  return parsed ?? undefined;
}

function compileSimpleList(branches: readonly SimpleBranch[], isXML: boolean) {
  const matchers = branches.map((branch) => {
    if ("tag" in branch) return simpleTypeMatcher(branch.tag, isXML);
    return (element: Raw.Element) => hasClassToken(attribute(element, "role") ?? "", branch.role);
  });
  return (element: Raw.Element) => matchers.some((matches) => matches(element));
}

/** Matches a type selector by tag name, comparing local names only for prefixed tags. */
export function simpleTypeMatcher(tag: string, isXML: boolean) {
  const lower = tag.toLowerCase();
  return (element: Raw.Element) => {
    const expected = !isXML && element.namespaceURI === html.NS.HTML ? lower : tag;
    const name = element.tagName;
    // Type selectors never contain ":", so only an exact or "prefix:"-qualified tag name can match.
    if (name.length === expected.length) return name === expected;
    return (
      name.length > expected.length &&
      name.charCodeAt(name.length - expected.length - 1) === 58 &&
      elementLocalName(element) === expected
    );
  };
}

// HTML's legacy attribute-value folding applies only to HTML elements in HTML documents.
export const htmlInsensitiveValues = new Set(
  (
    "accept accept-charset align alink axis bgcolor charset checked clear codetype color compact declare defer dir " +
    "direction disabled enctype face frame hreflang http-equiv lang language link media method multiple nohref " +
    "noresize noshade nowrap readonly rel rev rules scope scrolling selected shape target text type valign valuetype vlink"
  ).split(" "),
);
/** Lowercases ASCII letters only, as HTML and quirks-mode comparisons do. */
export function asciiFold(value: string): string {
  // Most attribute values are already lowercase; scanning avoids a replace per comparison.
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 65 && code <= 90) return value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  }
  return value;
}
/** Tests a decoded attribute value against a selector's operator and value. */
export function attributeValueTest(
  operator: string,
  expected: string,
): ((value: string) => boolean) | undefined {
  switch (operator) {
    case "=":
      return (value) => value === expected;
    case "~=":
      return expected && !/[\t\n\f\r ]/.test(expected)
        ? (value) => hasClassToken(value, expected)
        : () => false;
    case "|=":
      return (value) => value === expected || value.startsWith(expected + "-");
    case "^=":
      return expected ? (value) => value.startsWith(expected) : () => false;
    case "$=":
      return expected ? (value) => value.endsWith(expected) : () => false;
    case "*=":
      return expected ? (value) => value.includes(expected) : () => false;
    default:
      return;
  }
}
function compileAttributeTest(
  name: string,
  operator: string | null,
  expected: string,
  flag: string | null,
  isXML: boolean,
) {
  if (!/^[a-zA-Z_][\w-]*$/.test(name) || (flag !== null && !/^[is]$/i.test(flag))) return;
  const lower = asciiFold(name);
  const read =
    isXML || name === lower
      ? (node: Raw.Element) => attribute(node, name)
      : (node: Raw.Element) => attribute(node, node.namespaceURI === html.NS.HTML ? lower : name);
  if (!operator) return flag ? undefined : (node: Raw.Element) => read(node) !== undefined;
  const exact = attributeValueTest(operator, expected);
  if (!exact) return;
  const forced = flag?.toLowerCase() === "i";
  const folded =
    forced || (!flag && !isXML && htmlInsensitiveValues.has(lower))
      ? attributeValueTest(operator, asciiFold(expected))
      : undefined;
  if (!folded)
    return (node: Raw.Element) => {
      const value = read(node);
      return value !== undefined && exact(value);
    };
  return (node: Raw.Element) => {
    const value = read(node);
    return (
      value !== undefined &&
      (forced || node.namespaceURI === html.NS.HTML ? folded(asciiFold(value)) : exact(value))
    );
  };
}
const attributeLiteral =
  /^(?:([a-zA-Z][\w-]*|\*))?\[([a-z][\w-]*)(?:([~|^$*]?=)(?:"([^"\\\n\r\f]*)"|'([^'\\\n\r\f]*)'|([a-zA-Z_][\w-]*)))?\]$/;
function compileAttributeLiteral(selector: string, isXML: boolean) {
  if (selector.length > 4096 || !selector.endsWith("]")) return;
  const m = attributeLiteral.exec(selector);
  if (!m || !m[2]) return;
  const matches = compileAttributeTest(m[2], m[3] ?? null, m[4] ?? m[5] ?? m[6] ?? "", null, isXML);
  if (!matches || !m[1] || m[1] === "*") return matches;
  const tag = simpleTypeMatcher(m[1], isXML);
  return (node: Raw.Element) => tag(node) && matches(node);
}

const simpleAttribute = /^(?:[a-z][\w-]*)(?:=(?:"([a-zA-Z0-9_-]*)"|'([a-zA-Z0-9_-]*)'))?$/;
const simpleAttributePart = /\[([^\]]+)\]|:not\(\[([^\]]+)\]\)/gy;

function compileSimpleCompound(selector: string, isXML: boolean) {
  if (!selector.includes("[") || selector.length > 4096) return;
  const head = /^[a-zA-Z][\w-]*/.exec(selector)?.[0];
  if (!head) return;
  const tests: ((element: Raw.Element) => boolean)[] = [];
  for (let cursor = head.length; cursor < selector.length;) {
    simpleAttributePart.lastIndex = cursor;
    const part = simpleAttributePart.exec(selector);
    const source = part?.[1] ?? part?.[2];
    if (source === undefined) return;
    const syntax = simpleAttribute.exec(source);
    if (!syntax || syntax[0] !== source) return;
    const value = syntax[1] ?? syntax[2];
    const name = value === undefined ? source : source.slice(0, source.indexOf("="));
    const test = compileAttributeTest(
      name,
      value === undefined ? null : "=",
      value ?? "",
      null,
      isXML,
    );
    if (!test) return;
    tests.push(part?.[2] === undefined ? test : (node) => !test(node));
    cursor = simpleAttributePart.lastIndex;
  }
  const matchesType = simpleTypeMatcher(head, isXML);
  return (element: Raw.Element) => matchesType(element) && tests.every((test) => test(element));
}

/** Decodes an unescaped ASCII class or ID for raw and packed attribute matching. */
export function simpleSubjectAttribute(
  selector: string,
): { name: string; attribute: "id" | "class" } | undefined {
  const simple = /^([.#])([a-zA-Z_][\w-]*|--[\w-]*|-[a-zA-Z_][\w-]*)$/.exec(selector);
  const name = simple?.[2];
  if (name) return { name, attribute: simple?.[1] === "#" ? "id" : "class" };
}

/** Matches a simple subject selector when no default namespace is declared. */
export function compileSimpleSubject(
  selector: string,
): ((element: Raw.Element) => boolean) | undefined {
  const subject = simpleSubjectAttribute(selector);
  if (subject)
    return subject.attribute === "class"
      ? (element) => hasClass(element, subject.name)
      : (element) => attribute(element, "id") === subject.name;
}

/** Joins compounds, listed in source order, by their child and descendant combinators. */
function matchTreePath(
  compounds: readonly (readonly Predicate[])[],
  combinators: readonly string[],
): Predicate {
  // A run of child relations fixes each parent's position. Between runs a
  // descendant relation can try ancestors until the entire next run matches.
  type ChildChain = (readonly Predicate[])[];
  const runs: ChildChain[] = [[]];
  for (let index = compounds.length - 1; index >= 0; index--) {
    runs.at(-1)?.push(compounds[index] ?? []);
    if (combinators[index - 1] === " ") runs.push([]);
  }
  function matchRun(node: Raw.Element, run: ChildChain): Raw.Element | undefined {
    let current = node;
    let first = true;
    for (const tests of run) {
      if (!first) {
        const parent = current.parentNode;
        if (!parent || !tree.isElementNode(parent)) return;
        current = parent;
      }
      first = false;
      for (const matches of tests) if (!matches(current)) return;
    }
    return current;
  }
  const [subject = [], ...ancestors] = runs;
  if (!ancestors.length) return (node) => matchRun(node, subject) !== undefined;
  return (node) => {
    let top = matchRun(node, subject);
    if (!top) return false;
    for (const run of ancestors) {
      let parent = top.parentNode;
      top = undefined;
      // The nearest complete child chain leaves the most ancestors available for previous runs.
      while (parent && tree.isElementNode(parent)) {
        top = matchRun(parent, run);
        if (top) break;
        parent = parent.parentNode;
      }
      if (!top) return false;
    }
    return true;
  };
}

const structuralPseudos = new Set([
  "first-child",
  "last-child",
  "only-child",
  "first-of-type",
  "last-of-type",
  "only-of-type",
  "empty",
  "nth-child",
  "nth-last-child",
  "nth-of-type",
  "nth-last-of-type",
]);

/** Matches `:empty`: no element children and no text. */
export function matchesEmpty(node: Raw.Element): boolean {
  // jsdom and deployed browsers count nonempty Text/CDATA, including whitespace.
  return node.childNodes.every(
    (child) =>
      !tree.isElementNode(child) &&
      (!tree.isTextNode(child) || child.value.length === 0) &&
      (!tree.isCommentNode(child) ||
        xmlSpecial(child)?.kind !== "cdata" ||
        child.data.length === 0),
  );
}

function defaultChecked(node: Raw.Element): boolean {
  if (isInput(node)) {
    const type = inputType(node);
    return (type === "checkbox" || type === "radio") && checkedness(node);
  }
  return (
    node.namespaceURI === "http://www.w3.org/1999/xhtml" &&
    node.tagName === "option" &&
    attribute(node, "selected") !== undefined
  );
}

/** Element ordinals (1-based) among a parent's element children, overall and per namespace and local name. */
interface SiblingOrdinals {
  readonly ordinals: Map<Raw.Element, number>;
  readonly total: number;
  typed?: { readonly ordinals: Map<Raw.Element, number>; readonly totals: Map<string, number> };
}
// Valid while the owning Window's structure stamp is unchanged: a stamp change replaces every
// parent's entry at once, so removed children are kept only until that Window's next stepped query.
// `null` marks a parent asked once since the change; only a second question builds the table, so
// one match after each edit still costs a walk rather than a whole-list build.
const siblingOrdinals = new WeakMap<
  ChangeDependency,
  { stamp: number; parents: WeakMap<Raw.ParentNode, SiblingOrdinals | null> }
>();

function typeKey(node: Raw.Element): string {
  return `${node.namespaceURI}\0${elementLocalName(node)}`;
}

function ordinalsOf(
  parent: Raw.ParentNode,
  structure: ChangeDependency,
  typed: boolean,
): SiblingOrdinals | undefined {
  const stamp = structure.stamp();
  let cache = siblingOrdinals.get(structure);
  if (cache?.stamp !== stamp) {
    cache = { stamp, parents: new WeakMap() };
    siblingOrdinals.set(structure, cache);
  }
  let known = cache.parents.get(parent);
  if (known === undefined) {
    cache.parents.set(parent, null);
    return undefined;
  }
  if (!known) {
    const ordinals = new Map<Raw.Element, number>();
    // Child lists are finite arrays.
    for (const child of parent.childNodes)
      if (tree.isElementNode(child)) ordinals.set(child, ordinals.size + 1);
    known = { ordinals, total: ordinals.size };
    cache.parents.set(parent, known);
  }
  if (typed && !known.typed) {
    const ordinals = new Map<Raw.Element, number>();
    const totals = new Map<string, number>();
    for (const child of known.ordinals.keys()) {
      const key = typeKey(child);
      const ordinal = (totals.get(key) ?? 0) + 1;
      totals.set(key, ordinal);
      ordinals.set(child, ordinal);
    }
    known.typed = { ordinals, totals };
  }
  return known;
}

/** Positional tests over live sibling lists; `structure` finds the counter that dates cached ordinals. */
export function siblingTests(
  structure: ((node: Raw.Node) => ChangeDependency | undefined) | undefined,
) {
  // Counts matching element siblings before (or after, when `last`) node, stopping at `limit`.
  // Walking outward from the node lets first/last/only and bounded An+B (A <= 0) stop early.
  function before(node: Raw.Element, last: boolean, typed: boolean, limit: number): number {
    const siblings = node.parentNode ? node.parentNode.childNodes : [node];
    const at = positionOf(siblings, node);
    const step = last ? 1 : -1;
    const local = typed ? elementLocalName(node) : "";
    let count = 0;
    // A missing node counts every sibling, as the former full scan did.
    let index = at < 0 ? (last ? -1 : siblings.length) : at;
    for (index += step; count < limit && index >= 0 && index < siblings.length; index += step) {
      const sibling = siblings[index];
      if (
        sibling &&
        tree.isElementNode(sibling) &&
        (!typed ||
          (sibling.namespaceURI === node.namespaceURI && elementLocalName(sibling) === local))
      )
        count++;
    }
    return count;
  }
  // An+B with A > 0 reads cached ordinals for lists longer than a direct scan's cutoff, since
  // no bounded walk can decide it; without a structure stamp it walks to the list end.
  function counted(node: Raw.Element, last: boolean, typed: boolean): number {
    const parent = node.parentNode;
    const dependency = parent && parent.childNodes.length > 16 ? structure?.(parent) : undefined;
    if (!parent || !dependency) return before(node, last, typed, Infinity);
    const known = ordinalsOf(parent, dependency, typed);
    const table = typed ? known?.typed : known;
    const ordinal = table?.ordinals.get(node);
    if (!table || ordinal === undefined) return before(node, last, typed, Infinity);
    const total = "total" in table ? table.total : (table.totals.get(typeKey(node)) ?? 0);
    return last ? total - ordinal : ordinal - 1;
  }
  function nth(a: number, b: number, last: boolean, typed: boolean): Predicate {
    // With A <= 0 only positions up to B can match, so B earlier siblings already decide.
    const limit = Math.max(b, 0);
    return (node) => {
      const offset =
        (a > 0 ? counted(node, last, typed) : before(node, last, typed, limit)) + 1 - b;
      return a === 0 ? offset === 0 : offset / a >= 0 && offset % a === 0;
    };
  }
  return { before, nth };
}

/** Tests an element's id; quirks mode folds its ASCII case. */
export function idTest(value: string, quirks: boolean): Predicate {
  if (!quirks) return (element) => attribute(element, "id") === value;
  const folded = asciiFold(value);
  return (element) => {
    const id = attribute(element, "id");
    return id !== undefined && asciiFold(id) === folded;
  };
}

// A cascade tests many rules against one element in a row.
let lastClass = "";
let lastFoldedClass = "";
function foldedClass(value: string): string {
  if (value !== lastClass) {
    lastClass = value;
    lastFoldedClass = asciiFold(value);
  }
  return lastFoldedClass;
}

/** Tests an element's class tokens; quirks mode folds their ASCII case. */
export function classTest(value: string, quirks: boolean): Predicate {
  if (!quirks) return (element) => hasClass(element, value);
  const folded = asciiFold(value);
  return (element) => hasClassToken(foldedClass(attribute(element, "class") ?? ""), folded);
}

/** What a directly parsed selector reads besides the tree. */
export type DirectEnvironment = {
  isXML: boolean;
  statePseudos: StatePseudos;
  quirks?: boolean | undefined;
  /**
   * The structure counter of the Window owning a parent node. With it, `:nth-*(An+B)` with A > 0
   * caches sibling ordinals per parent; without it every such match walks the sibling list.
   */
  structure?: ((node: Raw.Node) => ChangeDependency | undefined) | undefined;
};

/** Compiles one directly parsed complex selector, or returns undefined for an unknown pseudo-class. */
export function compileDirectBranch(
  selector: DirectComplex,
  { isXML, statePseudos, quirks = false, structure }: DirectEnvironment,
): Predicate | undefined {
  let supported = true;
  const { before, nth } = siblingTests(structure);
  function simple(part: DirectSimple): Predicate {
    switch (part.kind) {
      case "type":
        return part.name === "*" ? () => true : simpleTypeMatcher(part.name, isXML);
      case "id":
        return idTest(part.name, quirks);
      case "class":
        return classTest(part.name, quirks);
      case "attr": {
        const test = compileAttributeTest(part.name, part.operator, part.value, part.flag, isXML);
        if (!test) supported = false;
        return test ?? (() => false);
      }
      case "list": {
        const branches = part.list.map(complex);
        const any = (node: Raw.Element) => branches.some((matches) => matches(node));
        return part.name === "not" ? (node) => !any(node) : any;
      }
      case "nth":
        return nth(part.a, part.b, part.name.includes("last"), part.name.endsWith("of-type"));
      case "pseudo": {
        const { name } = part;
        if (structuralPseudos.has(name)) {
          if (name === "empty") return matchesEmpty;
          const typed = name.endsWith("of-type");
          if (name.startsWith("first")) return nth(0, 1, false, typed);
          if (name.startsWith("last")) return nth(0, 1, true, typed);
          return (node) =>
            before(node, false, typed, 1) === 0 && before(node, true, typed, 1) === 0;
        }
        // No pointer is ever over or pressing an element.
        if (name === "hover" || name === "active") return () => false;
        const predicate = Object.hasOwn(statePseudos, name) ? statePseudos[name] : undefined;
        if (predicate) return (node) => predicate(node);
        if (name === "checked") return defaultChecked;
      }
    }
    supported = false;
    return () => false;
  }
  function complex(selector: DirectComplex): Predicate {
    const { combinators } = selector;
    const compounds = selector.compounds.map((parts) => parts.map(simple));
    if (!combinators.some((name) => name === "+" || name === "~"))
      return matchTreePath(compounds, combinators);
    const tests = compounds.map(
      (predicates) => (node: Raw.Element) => predicates.every((matches) => matches(node)),
    );
    // Right-to-left backtracking visits finite ancestor and sibling chains.
    function match(node: Raw.Element, at: number): boolean {
      if (!tests[at]?.(node)) return false;
      if (at === 0) return true;
      const combinator = combinators[at - 1];
      if (combinator === ">" || combinator === " ") {
        for (let parent = node.parentNode; parent && tree.isElementNode(parent);) {
          if (match(parent, at - 1)) return true;
          if (combinator === ">") return false;
          parent = parent.parentNode;
        }
        return false;
      }
      const siblings = node.parentNode?.childNodes ?? [];
      for (let index = positionOf(siblings, node) - 1; index >= 0; index--) {
        const sibling = siblings[index];
        if (!sibling || !tree.isElementNode(sibling)) continue;
        if (match(sibling, at - 1)) return true;
        if (combinator === "+") return false;
      }
      return false;
    }
    const last = tests.length - 1;
    return (node) => match(node, last);
  }
  const matches = complex(selector);
  return supported ? matches : undefined;
}

/**
 * Compiles a whole selector without the reference engine: the commonest single shapes and lists,
 * then the direct grammar. Returns undefined for any other syntax.
 */
export function compileFastSelector(
  input: DirectEnvironment & {
    selector: string;
    namespaces?: ReadonlyMap<string, string> | undefined;
  },
): Predicate | undefined {
  const { selector, isXML } = input;
  // A default namespace still constrains these selectors in author stylesheets.
  if (input.namespaces?.size) return undefined;
  const direct = parseDirectSelector(selector);
  const compiled =
    (!(input.quirks && /[#.]/.test(selector)) && compileSingleShape(selector, isXML)) ||
    (direct && compileDirect(direct, input));
  return compiled ? withSignatureFilter(direct, compiled) : undefined;
}

function compileSingleShape(selector: string, isXML: boolean): Predicate | undefined {
  const list = simpleSelectorList(selector);
  return (
    (list && compileSimpleList(list, isXML)) ||
    compileAttributeLiteral(selector, isXML) ||
    compileSimpleCompound(selector, isXML) ||
    compileSimpleSubject(selector)
  );
}

function compileDirect(
  { list }: DirectSelector,
  environment: DirectEnvironment,
): Predicate | undefined {
  const branches: Predicate[] = [];
  for (const branch of list) {
    const matches = compileDirectBranch(branch, environment);
    if (!matches) return undefined;
    branches.push(matches);
  }
  if (branches.length === 1) return branches[0];
  return (node) => branches.some((matches) => matches(node));
}
