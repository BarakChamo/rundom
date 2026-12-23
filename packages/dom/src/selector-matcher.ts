// Compiles selectors to predicates over raw nodes: the direct grammar in-house, other syntax from the reference parser's tree.
import { createRequire } from "node:module";
import { defaultTreeAdapter as tree, html, type DefaultTreeAdapterTypes as Raw } from "parse5";
import { positionOf } from "./child-position.js";
import { parseReferenceSelectors } from "./css-reference.js";
import { hasCustomState } from "./custom-state.js";
import {
  asciiFold,
  attributeValueTest,
  classTest,
  compileDirectBranch,
  compileFastSelector,
  type DirectEnvironment,
  htmlInsensitiveValues,
  idTest,
  matchesEmpty,
  siblingTests,
} from "./selectors.js";
import type { DirectComplex } from "./selector-parser.js";
import { shadowHosts, shadowRoots } from "./shadow-trees.js";
import { elementLocalName } from "./xml.js";

const require = createRequire(import.meta.url);

type AnPlusB = { readonly value: { readonly a: number; readonly b: number } };
type Word = { readonly value: string };
type Level = { readonly value: number };
type NestingSelector = { readonly kind: "nesting" };
type TypeSelector = {
  readonly kind: "type";
  /** `undefined` uses the default namespace, `null` is the wildcard, "" is no namespace. */
  readonly prefix?: string | null;
  readonly value: string;
  readonly lowercaseValue: string;
  readonly universal: boolean;
};
type AttributeWords = readonly [
  prefix: readonly { readonly value?: string; readonly types?: readonly string[] }[] | object,
  name: Word,
] & { readonly types: readonly string[] };
type AttributeComparison = readonly [
  words: AttributeWords,
  matcher: unknown,
  value: Word,
  modifier: Partial<Word>,
] & { readonly types: readonly string[] };
type AttributeSelector = {
  readonly kind: "attribute";
  readonly value: AttributeWords | AttributeComparison;
};
type PseudoClass = { readonly kind: "pseudo-class" } & (
  | { readonly name?: undefined; readonly value: string }
  | { readonly name: "is" | "not" | "where"; readonly value: readonly ForgivenSelector[] }
  | { readonly name: "has"; readonly value: readonly ComplexSelector[] }
  | { readonly name: "host" | "host-context"; readonly value: CompoundSelector }
  | {
      readonly name: "nth-child" | "nth-last-child";
      readonly value: readonly [AnPlusB, readonly [unknown, readonly ComplexSelector[]]];
    }
  | { readonly name: "nth-of-type" | "nth-last-of-type"; readonly value: AnPlusB }
  | { readonly name: "lang"; readonly value: readonly Word[] }
  | { readonly name: "dir" | "state"; readonly value: Word }
  | { readonly name: "heading"; readonly value: readonly Level[] }
  | { readonly name: "local-link"; readonly value: Level }
);
type PseudoElement = {
  readonly kind: "pseudo-element";
  readonly classes: readonly PseudoClass[] | null;
} & (
  | { readonly name: "part"; readonly value: readonly Word[] }
  | { readonly name: "slotted"; readonly value: CompoundSelector }
  | { readonly name?: undefined; readonly value: string }
);
type Subclass =
  | NestingSelector
  | { readonly kind: "id" | "class"; readonly value: string }
  | AttributeSelector
  | PseudoClass;
type CompoundSelector = {
  readonly kind: "compound";
  /** Joins this compound to the one before it; `null` is the descendant combinator. */
  readonly combinator: string | null | object;
  readonly type: NestingSelector | TypeSelector | null;
  readonly subclasses: readonly Subclass[];
  readonly pseudos?: readonly PseudoElement[] | null;
};
/** One complex selector of the reference parser's syntax tree. */
export type ComplexSelector = {
  readonly kind: "selector";
  readonly relative: boolean;
  readonly units: readonly CompoundSelector[];
};
type ForgivenSelector = ComplexSelector | { readonly kind: "invalid-selector" };

/**
 * Tests an element. `scope` is the scoping root (`:scope`), by default the document element.
 * `hosted` marks an element matched as the featureless host of the selector's own shadow tree.
 */
export type SelectorTest = (element: Raw.Element, scope?: Raw.Node, hosted?: boolean) => boolean;

/** One complex selector of a rule, split by what its subject is. */
export type SelectorEntry = {
  /** Set for `::part()`: `origin` tests the exposing host, and `match` the part element itself. */
  part?: { names: readonly string[]; origin: SelectorTest };
  /** Set for `::slotted()`: tests the slot, while `match` tests the slotted element. */
  slot?: SelectorTest;
  /** Set when the subject is another pseudo-element; `match` then never holds. */
  pseudo?: { text: string; match: SelectorTest };
  match: SelectorTest;
  specificity: number;
  /** Whether the subject can be the host of the shadow tree the selector is used in. */
  host: boolean;
  /** An id or class of the subject with its ASCII case folded, so it serves quirks mode as well. */
  subjectKey?: string;
  subjectType?: string;
};

/** What a compiled selector reads; quirks mode folds the case of ids and classes. */
export type SelectorEnvironment = DirectEnvironment & {
  namespaces?: ReadonlyMap<string, string> | undefined;
};

export const neverMatchesElement: SelectorTest = () => false;

const specificityBase = 131_072;
type Specificity = readonly [ids: number, classes: number, types: number];

/** Packs a specificity into one comparable number: three clamped 17-bit components. */
export function specificityScore([ids, classes, types]: Specificity): number {
  const clamp = (value: number) => Math.min(value, specificityBase - 1);
  return (clamp(ids) * specificityBase + clamp(classes)) * specificityBase + clamp(types);
}

function highestSpecificity(entries: readonly SelectorEntry[]): Specificity {
  let score = 0;
  for (const entry of entries) score = Math.max(score, entry.specificity);
  return [
    Math.floor(score / specificityBase / specificityBase),
    Math.floor(score / specificityBase) % specificityBase,
    score % specificityBase,
  ];
}

const isBareAttribute = (value: AttributeSelector["value"]): value is AttributeWords =>
  value.types.at(-1) === "<wq-name>";
const attributeWords = ({ value }: AttributeSelector): AttributeWords =>
  isBareAttribute(value) ? value : value[0];
/** The local name an attribute selector tests, as written. */
export const attributeName = (part: AttributeSelector): string => attributeWords(part)[1].value;

const documentElement = (element: Raw.Element): boolean =>
  element.parentNode?.nodeName === "#document";

/** Whether `:scope` matches; a document scopes to its document element. */
const scopes: SelectorTest = (element, scope) =>
  scope === undefined
    ? documentElement(element)
    : scope === element || (scope.nodeName === "#document" && element.parentNode === scope);

/** Matches declarations written directly in an `@scope` block: the scoping root, at zero specificity. */
export const scopeRootEntries: readonly SelectorEntry[] = [
  { match: scopes, specificity: 0, host: false },
];

const xmlNamespace = "http://www.w3.org/XML/1998/namespace";
function attributeIn(element: Raw.Element, name: string, namespace = ""): string | undefined {
  for (const attr of element.attrs)
    if (attr.name === name && (attr.namespace ?? "") === namespace) return attr.value;
  return undefined;
}

const parentElement = (element: Raw.Element): Raw.Element | undefined => {
  const parent = element.parentNode;
  if (!parent) return undefined;
  return tree.isElementNode(parent) ? parent : shadowHosts.get(parent);
};

// The last `<meta http-equiv="content-language">` naming one language sets the page's language.
function pageLanguage(element: Raw.Element): string | undefined {
  let root: Raw.Node = element;
  for (;;) {
    const parent: Raw.Node | null | undefined =
      ("parentNode" in root ? root.parentNode : undefined) ?? shadowHosts.get(root);
    if (!parent) break;
    root = parent;
  }
  let language: string | undefined;
  if (root.nodeName === "#document")
    someDescendant(root as Raw.Document, (node) => {
      if (
        node.tagName === "meta" &&
        node.namespaceURI === html.NS.HTML &&
        asciiFold(attributeIn(node, "http-equiv") ?? "") === "content-language"
      ) {
        const content = attributeIn(node, "content");
        if (content && !content.includes(",")) language = content;
      }
      return false;
    });
  return language;
}

function elementLanguage(element: Raw.Element): string | undefined {
  // A finite parent chain, crossing shadow roots through their host.
  for (let node: Raw.Element | undefined = element; node; node = parentElement(node)) {
    const language =
      attributeIn(node, "lang", xmlNamespace) ??
      (node.namespaceURI === html.NS.HTML || node.namespaceURI === html.NS.SVG
        ? attributeIn(node, "lang")
        : undefined);
    if (language !== undefined) return language;
  }
  return pageLanguage(element);
}

function languageTest(ranges: readonly Word[]): SelectorTest {
  const {
    parseLanguageTag,
    matchesLanguageRange,
  }: {
    parseLanguageTag(text: string, allowWildcard?: boolean): string | null;
    matchesLanguageRange(tag: string, range: string): boolean;
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/language.js");
  const parsed = ranges.map(({ value }) => value && parseLanguageTag(value, true));
  return (element) => {
    const language = elementLanguage(element);
    if (language === undefined) return false;
    if (!language) return parsed.includes("");
    const tag = parseLanguageTag(language);
    return !!tag && parsed.some((range) => !!range && matchesLanguageRange(tag, range));
  };
}

/** Visits element descendants in tree order until one satisfies `matches`. */
function someDescendant(root: Raw.ParentNode, matches: (element: Raw.Element) => boolean): boolean {
  const lists = [root.childNodes];
  const positions = [0];
  // Each node of the finite subtree is visited once.
  for (let depth = 0; depth >= 0;) {
    const node = lists[depth]?.[positions[depth]!++];
    if (!node) depth--;
    else if (tree.isElementNode(node)) {
      if (matches(node)) return true;
      if (node.childNodes.length) {
        lists[++depth] = node.childNodes;
        positions[depth] = 0;
      }
    }
  }
  return false;
}

/** Finds the nearest matching element sibling after (or before) `element`; `adjacent` tries one. */
function someSibling(
  element: Raw.Element,
  step: 1 | -1,
  adjacent: boolean,
  matches: (element: Raw.Element) => boolean,
): boolean {
  const siblings = element.parentNode?.childNodes ?? [];
  const last = step > 0 ? siblings.length : -1;
  for (let index = positionOf(siblings, element) + step; index !== last; index += step) {
    const sibling = siblings[index];
    if (!sibling || !tree.isElementNode(sibling)) continue;
    if (matches(sibling)) return true;
    if (adjacent) return false;
  }
  return false;
}

const subject = (selector: ComplexSelector): CompoundSelector => selector.units.at(-1)!;
/** `:not()` does not forgive: the reference parser marks its invalid branch, not the one around it. */
const isValid = (selector: ForgivenSelector): selector is ComplexSelector =>
  selector.kind === "selector" &&
  selector.units.every(({ subclasses }) =>
    subclasses.every(
      (part) => part.kind !== "pseudo-class" || part.name !== "not" || part.value.every(isValid),
    ),
  );

/** The key of a pseudo-class in the reference tables: functional names end in `()`. */
const pseudoKey = (part: PseudoClass): string =>
  part.name === undefined ? part.value : `${part.name}()`;

/** Compiles the selectors of one rule or query against the rule's parent entries, if nested. */
function selectorCompiler(
  environment: SelectorEnvironment,
  nesting: readonly SelectorEntry[] | undefined,
  // Part elements hide their tree position from the selectors that reach them.
  elementBacked = false,
) {
  const { isXML, quirks = false, namespaces, statePseudos: states, structure } = environment;
  const { nth } = siblingTests(structure);
  const defaultNamespace = namespaces?.has("") ? namespaces.get("") || null : undefined;
  const inDefaultNamespace = (element: Raw.Element): boolean =>
    defaultNamespace === undefined || defaultNamespace === (element.namespaceURI || null);
  const nestingHost = !!nesting?.some((entry) => entry.host);

  /** https://drafts.csswg.org/css-shadow-1/#host-element-in-tree: the host has no other features. */
  function canMatchHost(compound: CompoundSelector): boolean {
    if (compound.pseudos?.length) return false;
    let allowed = false;
    if (compound.type) {
      if (compound.type.kind !== "nesting" || !nestingHost) return false;
      allowed = true;
    }
    for (const part of compound.subclasses) {
      if (part.kind !== "pseudo-class") return false;
      if (part.name === "has") continue;
      const logical = part.name === "is" || part.name === "not" || part.name === "where";
      const names = part.name === "host" || part.name === "host-context";
      if (
        !names &&
        !(part.name === undefined && part.value === "host") &&
        !(logical && part.value.some((branch) => isValid(branch) && canMatchHost(subject(branch))))
      )
        return false;
      allowed = true;
    }
    return allowed;
  }

  const anchors: SelectorTest = nesting
    ? (element, scope, hosted) =>
        nesting.some(
          (entry) =>
            !entry.part &&
            !entry.slot &&
            (!hosted || entry.host) &&
            entry.match(element, scope, hosted),
        )
    : scopes;

  function attributeTest(part: AttributeSelector): SelectorTest {
    const { value: selector } = part;
    const [prefixes] = attributeWords(part);
    // An omitted prefix, like the empty one of `[|name]`, names no namespace.
    const [prefix] = Array.isArray(prefixes) ? prefixes : [];
    const wildcard = prefix?.types?.includes("<delimiter-token>") && prefix.value === "*";
    const namespace = prefix?.value ? (namespaces?.get(prefix.value) ?? "") : "";
    const name = attributeName(part);
    const lowerName = asciiFold(name);
    const holds = (
      element: Raw.Element,
      matches: (attr: Raw.Element["attrs"][number]) => boolean,
    ) => {
      const expected = !isXML && element.namespaceURI === html.NS.HTML ? lowerName : name;
      return element.attrs.some(
        (attr) =>
          attr.name === expected &&
          (wildcard || (attr.namespace ?? "") === namespace) &&
          matches(attr),
      );
    };
    if (isBareAttribute(selector)) return (element) => holds(element, () => true);
    const [, matcher, { value: expected }, { value: modifier }] = selector;
    const {
      serializeComponentValue,
    }: {
      serializeComponentValue(value: unknown): string;
    } = require("rundom-css-reference/lib/jsdom/living/css/serialize.js");
    const operator = serializeComponentValue(matcher);
    const exact = attributeValueTest(operator, expected) ?? (() => false);
    const folded = attributeValueTest(operator, asciiFold(expected)) ?? (() => false);
    const forced = modifier === "i";
    const legacy = modifier === undefined && !isXML;
    return (element) =>
      holds(element, (attr) =>
        forced ||
        (legacy &&
          !attr.namespace &&
          element.namespaceURI === html.NS.HTML &&
          htmlInsensitiveValues.has(attr.name))
          ? folded(asciiFold(attr.value))
          : exact(attr.value),
      );
  }

  function stateTest(name: string): SelectorTest {
    const predicate = Object.hasOwn(states, name) ? states[name] : undefined;
    return predicate ? (element) => predicate(element) : neverMatchesElement;
  }

  function pseudoTest(part: PseudoClass): SelectorTest {
    if (elementBacked) {
      const {
        structural,
      }: {
        structural: Record<string, unknown>;
      } = require("rundom-css-reference/lib/jsdom/living/css/values/pseudos.js");
      if (Object.hasOwn(structural, pseudoKey(part))) return neverMatchesElement;
    }
    switch (part.name) {
      case undefined:
        break;
      case "is":
      case "where":
      case "not": {
        const branches = part.value.filter(isValid).map((branch) => complexTest(branch, true));
        const any: SelectorTest = (element, scope, hosted) =>
          branches.some((matches) => matches(element, scope, hosted));
        return part.name === "not" ? (element, scope, hosted) => !any(element, scope, hosted) : any;
      }
      case "has": {
        const branches = part.value.map(relativeTest);
        return (element, scope, hosted) =>
          branches.some((matches) => matches(element, scope, hosted));
      }
      case "host": {
        const matches = compoundTest(part.value);
        return (element, scope, hosted) => !!hosted && matches(element, scope);
      }
      case "host-context": {
        const matches = compoundTest(part.value);
        return (element, scope, hosted) => {
          if (!hosted) return false;
          for (let node: Raw.Element | undefined = element; node; node = parentElement(node))
            if (matches(node, scope)) return true;
          return false;
        };
      }
      case "nth-child":
      case "nth-last-child": {
        const [{ value: step }, filter] = part.value;
        const last = part.name === "nth-last-child";
        if (!Array.isArray(filter)) return nth(step.a, step.b, last, false);
        const branches = (filter[1] as readonly ComplexSelector[]).map((branch) =>
          complexTest(branch),
        );
        return (element, scope) => {
          const matches = (node: Raw.Element) => branches.some((branch) => branch(node, scope));
          if (!matches(element)) return false;
          let offset = 1 - step.b;
          someSibling(element, last ? 1 : -1, false, (sibling) => {
            if (matches(sibling)) offset++;
            return false;
          });
          return step.a === 0 ? offset === 0 : offset / step.a >= 0 && offset % step.a === 0;
        };
      }
      case "nth-of-type":
      case "nth-last-of-type":
        return nth(part.value.value.a, part.value.value.b, part.name === "nth-last-of-type", true);
      case "lang":
        return languageTest(part.value);
      case "dir":
        return stateTest(`run-dom-direction-${asciiFold(part.value.value)}`);
      case "state": {
        const { value } = part.value;
        return (element) => hasCustomState(element, value);
      }
      case "heading": {
        const levels = part.value.map(({ value }) => stateTest(`run-dom-heading-${value}`));
        return (element) => levels.some((matches) => matches(element));
      }
      case "local-link": {
        const predicate = states["local-link"];
        const { value } = part.value;
        return predicate ? (element) => predicate(element, value) : neverMatchesElement;
      }
      default:
        return neverMatchesElement;
    }
    switch (part.value) {
      case "host":
        return (_element, _scope, hosted) => !!hosted;
      case "scope":
        return scopes;
      case "root":
        return documentElement;
      case "empty":
        return matchesEmpty;
      case "first-child":
      case "first-of-type":
        return nth(0, 1, false, part.value === "first-of-type");
      case "last-child":
      case "last-of-type":
        return nth(0, 1, true, part.value === "last-of-type");
      case "only-child":
      case "only-of-type": {
        const typed = part.value === "only-of-type";
        const first = nth(0, 1, false, typed);
        const last = nth(0, 1, true, typed);
        return (element) => first(element) && last(element);
      }
      case "heading":
        return stateTest("run-dom-heading");
      default:
        return stateTest(part.value);
    }
  }

  function subclassTest(part: Subclass): SelectorTest {
    switch (part.kind) {
      case "nesting":
        return anchors;
      case "id":
        return idTest(part.value, quirks);
      case "class":
        return /[\t\n\f\r ]/.test(part.value) ? neverMatchesElement : classTest(part.value, quirks);
      case "attribute":
        return attributeTest(part);
      case "pseudo-class":
        return pseudoTest(part);
    }
  }

  function typeTest(type: TypeSelector): SelectorTest {
    const { prefix, value, lowercaseValue, universal } = type;
    const namespace = prefix ? namespaces?.get(prefix) || null : null;
    return (element, _scope, hosted) =>
      !hosted &&
      (prefix === undefined
        ? inDefaultNamespace(element)
        : prefix === null || (element.namespaceURI || null) === namespace) &&
      (universal ||
        elementLocalName(element) ===
          (!isXML && element.namespaceURI === html.NS.HTML ? lowercaseValue : value));
  }

  // The subject of a logical pseudo-class's argument ignores an implied default namespace.
  function compoundTest(compound: CompoundSelector, ignoreNamespace = false): SelectorTest {
    const { type, subclasses } = compound;
    if (compound.pseudos?.length) return neverMatchesElement;
    if (!type && !subclasses.length)
      return (element, _scope, hosted) => !hosted && inDefaultNamespace(element);
    const tests = subclasses.map(subclassTest);
    if (type) tests.unshift(type.kind === "nesting" ? anchors : typeTest(type));
    else if (!ignoreNamespace && defaultNamespace !== undefined)
      tests.unshift((element, _scope, hosted) => !!hosted || inDefaultNamespace(element));
    const host = canMatchHost(compound);
    const [only] = tests;
    if (tests.length === 1 && only)
      return (element, scope, hosted) => (!hosted || host) && only(element, scope, hosted);
    return (element, scope, hosted) => {
      if (hosted && !host) return false;
      for (const matches of tests) if (!matches(element, scope, hosted)) return false;
      return true;
    };
  }

  function complexTest({ units }: ComplexSelector, ignoreNamespace = false): SelectorTest {
    const last = units.length - 1;
    const tests = units.map((unit, index) => compoundTest(unit, ignoreNamespace && index === last));
    const [only] = tests;
    if (last === 0 && only) return only;
    // Right-to-left backtracking visits finite ancestor and sibling chains.
    function match(
      element: Raw.Element,
      scope: Raw.Node | undefined,
      hosted: boolean | undefined,
      index: number,
    ): boolean {
      if (!tests[index]?.(element, scope, hosted)) return false;
      if (index === 0) return true;
      if (hosted) return false;
      const combinator = units[index]?.combinator;
      if (combinator === "+" || combinator === "~")
        return someSibling(element, -1, combinator === "+", (sibling) =>
          match(sibling, scope, false, index - 1),
        );
      if (combinator !== null && combinator !== ">") return false;
      for (let parent = element.parentNode; parent;) {
        if (!tree.isElementNode(parent)) {
          const host = shadowHosts.get(parent);
          return !!host && match(host, scope, true, index - 1);
        }
        if (match(parent, scope, false, index - 1)) return true;
        if (combinator === ">") return false;
        parent = parent.parentNode;
      }
      return false;
    }
    return (element, scope, hosted) => match(element, scope, hosted, last);
  }

  /** Tests a `:has()` branch left to right from its anchor. */
  function relativeTest({ units }: ComplexSelector): SelectorTest {
    return units.reduceRight<SelectorTest | undefined>((rest, unit) => {
      const test = compoundTest(unit);
      const matches: SelectorTest = rest
        ? (element, scope) => test(element, scope) && rest(element, scope)
        : test;
      const { combinator } = unit;
      if (combinator === "+" || combinator === "~")
        return (anchor, scope, hosted) =>
          !hosted &&
          someSibling(anchor, 1, combinator === "+", (element) => matches(element, scope));
      if (combinator !== null && combinator !== ">") return neverMatchesElement;
      return (anchor, scope, hosted) => {
        const parent = hosted ? shadowRoots.get(anchor) : anchor;
        if (!parent) return false;
        if (combinator === null)
          return someDescendant(parent, (element) => matches(element, scope));
        for (const child of parent.childNodes)
          if (tree.isElementNode(child) && matches(child, scope)) return true;
        return false;
      };
    }, undefined)!;
  }

  return { canMatchHost, complexTest, compoundTest, pseudoTest };
}

// Pseudo-elements have no interaction or tree state, so only logical combinations can hold.
function holdsOnPseudoElement(part: PseudoClass): boolean {
  if (part.name !== "is" && part.name !== "not" && part.name !== "where") return false;
  const any = part.value.some(
    (branch) =>
      isValid(branch) &&
      branch.units.length === 1 &&
      branch.units[0]?.pseudos === undefined &&
      !branch.units[0]?.type &&
      branch.units[0]!.subclasses.every(
        (inner) => inner.kind === "pseudo-class" && holdsOnPseudoElement(inner),
      ),
  );
  return part.name === "not" ? !any : any;
}

/** Compiles a parsed selector list; `nesting` holds the entries `&` stands for, else the scope. */
export function compileReferenceSelectors(
  selectors: readonly ComplexSelector[],
  environment: SelectorEnvironment,
  nesting?: readonly SelectorEntry[],
): SelectorEntry[] {
  const {
    getSelectorSpecificity,
  }: {
    getSelectorSpecificity(selector: ComplexSelector, nesting: Specificity): Specificity;
  } = require("rundom-css-reference/lib/jsdom/living/css/utils/selector-specificity.js");
  const nestingSpecificity = highestSpecificity(nesting ?? []);
  const { canMatchHost, complexTest, compoundTest, pseudoTest } = selectorCompiler(
    environment,
    nesting,
  );
  return selectors.map((selector): SelectorEntry => {
    const compound = subject(selector);
    const specificity = specificityScore(getSelectorSpecificity(selector, nestingSpecificity));
    const { pseudos } = compound;
    if (!pseudos?.length)
      return {
        match: complexTest(selector),
        specificity,
        host: canMatchHost(compound),
        ...subjectKeys(compound),
      };
    const origin = complexTest({
      ...selector,
      units: [...selector.units.slice(0, -1), { ...compound, pseudos: null }],
    });
    const [backing] = pseudos;
    const isPart = backing?.name === "part";
    const isSlotted = backing?.name === "slotted";
    let match = origin;
    if (isPart || isSlotted) {
      const test = isPart ? selectorCompiler(environment, nesting, true).pseudoTest : pseudoTest;
      const tests = (backing.classes ?? []).map(test);
      if (isSlotted) tests.unshift(compoundTest(backing.value));
      match = (element, scope) => tests.every((matches) => matches(element, scope));
    }
    const rest = isPart || isSlotted ? pseudos.slice(1) : pseudos;
    let pseudo: SelectorEntry["pseudo"];
    if (rest.length) {
      const {
        serializeComponentValue,
      }: {
        serializeComponentValue(value: unknown): string;
      } = require("rundom-css-reference/lib/jsdom/living/css/serialize.js");
      pseudo = {
        text: rest.map((part) => serializeComponentValue({ ...part, classes: null })).join(""),
        match: rest.every((part) => part.classes?.every(holdsOnPseudoElement) ?? true)
          ? match
          : neverMatchesElement,
      };
    }
    return {
      match: pseudo ? neverMatchesElement : match,
      ...(pseudo && { pseudo }),
      ...(isPart && { part: { names: backing.value.map(({ value }) => value), origin } }),
      ...(isSlotted && { slot: origin }),
      specificity,
      host: !isPart && !isSlotted && canMatchHost({ ...compound, pseudos: null }),
    };
  });
}

/** Positive tests in the subject compound, which every matching element has to satisfy. */
function subjectKeys(
  compound: CompoundSelector,
): Pick<SelectorEntry, "subjectKey" | "subjectType"> {
  const { type, subclasses } = compound;
  const named = (kind: "id" | "class") =>
    subclasses.flatMap((part) => (part.kind === kind ? [part.value] : []));
  const id = named("id").at(-1);
  const [className] = named("class");
  return {
    ...(id !== undefined
      ? { subjectKey: `#${asciiFold(id)}` }
      : className !== undefined && { subjectKey: `.${asciiFold(className)}` }),
    ...(type?.kind === "type" && !type.universal && { subjectType: type.value.toLowerCase() }),
  };
}

const directPseudo = (part: DirectComplex["compounds"][number][number] | undefined) =>
  part?.kind === "pseudo" && part.name.startsWith(":") ? part.name.slice(1) : undefined;

/**
 * Compiles a rule's directly parsed selectors, which may end in a pseudo-element. Returns
 * undefined when one names a pseudo-class that only the reference syntax tree can match.
 */
export function compileDirectSelectors(
  list: readonly DirectComplex[],
  environment: DirectEnvironment,
): SelectorEntry[] | undefined {
  const entries: SelectorEntry[] = [];
  for (const branch of list) {
    const parts = branch.compounds.at(-1) ?? [];
    const pseudo = directPseudo(parts.at(-1));
    const origin = pseudo
      ? { ...branch, compounds: [...branch.compounds.slice(0, -1), parts.slice(0, -1)] }
      : branch;
    const match = compileDirectBranch(origin, environment);
    if (!match) return undefined;
    const specificity = specificityScore(directSpecificity(branch));
    if (pseudo) {
      entries.push({
        match: neverMatchesElement,
        pseudo: { text: `::${pseudo}`, match },
        specificity,
        host: false,
      });
      continue;
    }
    const id = parts.findLast((part) => part.kind === "id");
    const className = parts.find((part) => part.kind === "class");
    const type = parts.find((part) => part.kind === "type" && part.name !== "*");
    entries.push({
      match,
      specificity,
      host: false,
      ...(id
        ? { subjectKey: `#${asciiFold(id.name)}` }
        : className && { subjectKey: `.${asciiFold(className.name)}` }),
      ...(type && { subjectType: type.name.toLowerCase() }),
    });
  }
  return entries;
}

function directSpecificity(branch: DirectComplex): Specificity {
  let ids = 0,
    classes = 0,
    types = 0;
  // Nesting is bounded by the parser's 4,096-character limit.
  for (const compound of branch.compounds)
    for (const part of compound) {
      if (part.kind === "id") ids++;
      else if (part.kind === "type") types += part.name === "*" ? 0 : 1;
      else if (part.kind === "list") {
        if (part.name === "where") continue;
        const inner = part.list
          .map(directSpecificity)
          .reduce((a, b) => (specificityScore(b) > specificityScore(a) ? b : a), [0, 0, 0]);
        ids += inner[0];
        classes += inner[1];
        types += inner[2];
      } else if (directPseudo(part)) types++;
      else classes++;
    }
  return [ids, classes, types];
}

/** Names every pseudo-class and pseudo-element a parsed selector list reads, at any depth. */
export function referencePseudos(selectors: readonly ForgivenSelector[]): Set<string> {
  const names = new Set<string>();
  function visitCompound(compound: CompoundSelector): void {
    for (const part of compound.subclasses) if (part.kind === "pseudo-class") visit(part);
    for (const part of compound.pseudos ?? []) {
      names.add(`:${part.name ?? part.value}`);
      if (part.name === "slotted") visitCompound(part.value);
      part.classes?.forEach(visit);
    }
  }
  function visit(part: PseudoClass): void {
    names.add(part.name ?? part.value);
    switch (part.name) {
      case "is":
      case "where":
      case "not":
      case "has":
        visitList(part.value);
        break;
      case "host":
      case "host-context":
        visitCompound(part.value);
        break;
      case "nth-child":
      case "nth-last-child":
        if (Array.isArray(part.value[1])) visitList(part.value[1][1] as ComplexSelector[]);
    }
  }
  // Recursion follows the finite syntax tree.
  function visitList(list: readonly ForgivenSelector[]): void {
    for (const selector of list) if (isValid(selector)) selector.units.forEach(visitCompound);
  }
  visitList(selectors);
  return names;
}

/** Whether `&` (or, with `scope`, `:scope`) appears anywhere in a selector. */
function namesAnchor(selector: ComplexSelector, scope: boolean): boolean {
  const {
    containsNestingSelector,
  }: {
    containsNestingSelector(value: unknown, includeScope: boolean): boolean;
  } = require("rundom-css-reference/lib/jsdom/living/css/utils/selector-syntax.js");
  return containsNestingSelector(selector, scope);
}

/** Whether a relative selector gains an implied `&` before it; in `@scope`, `:scope` prevents it. */
export function impliesAnchor(selector: ComplexSelector, scoped: boolean): boolean {
  return selector.units[0]?.combinator !== null || !namesAnchor(selector, scoped);
}

/** Prefixes relative selectors with the `&` they imply, joined as a descendant by default. */
export function absoluteSelectors(
  selectors: readonly ComplexSelector[],
  scoped: boolean,
): readonly ComplexSelector[] {
  return selectors.map((selector) =>
    impliesAnchor(selector, scoped)
      ? {
          kind: "selector",
          relative: false,
          units: [
            { kind: "compound", combinator: null, type: { kind: "nesting" }, subclasses: [] },
            ...selector.units,
          ],
        }
      : { ...selector, relative: false },
  );
}

/** Compiles a DOM query; `scope` is what `:scope` and `&` match. Throws a SyntaxError DOMException. */
export function compileSelector(
  input: SelectorEnvironment & {
    selector: string;
    scope?: Raw.Node;
    DOMException?: typeof globalThis.DOMException;
  },
): (element: Raw.Element) => boolean {
  const fast = compileFastSelector(input);
  if (fast) return fast;
  const parsed = parseReferenceSelectors(input.selector, input.namespaces);
  if (!parsed) throw new (input.DOMException ?? DOMException)("Invalid selector", "SyntaxError");
  const { scope } = input;
  const matchers = compileReferenceSelectors(parsed, input)
    .filter((entry) => !entry.part && !entry.slot && !entry.pseudo)
    .map((entry) => entry.match);
  return (element) => matchers.some((matches) => matches(element, scope));
}
