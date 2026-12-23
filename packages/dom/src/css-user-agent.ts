// Applies jsdom 31.3.0's default stylesheet (css-user-agent-rules.ts) as the user-agent origin:
// matches its compiled selectors without the selector engine and derives the no-author-stylesheet
// snapshot's values from the same table, so the cascade and the snapshot cannot disagree.
import { defaultTreeAdapter as tree, html, type DefaultTreeAdapterTypes as Raw } from "parse5";
import { elementLocalName } from "./xml.js";
import { inheritedProperties } from "./css-inherited.js";
import { userAgentTable } from "./css-user-agent-rules.js";

export type UserAgentAttribute = readonly [
  name: string,
  namespace: string | null,
  operator: "" | "=" | "^=",
  value: string,
  insensitive: boolean,
];
export type UserAgentPseudo =
  | readonly ["not" | "is", readonly UserAgentSelector[]]
  | readonly ["link" | "never" | "focus" | "root" | "first-of-type" | "heading"]
  | readonly ["dir", string]
  | readonly ["level", readonly number[]];
export type UserAgentCompound = {
  readonly combinator?: ">" | " ";
  readonly namespace?: "h" | "s";
  readonly name?: string;
  readonly attributes?: readonly UserAgentAttribute[];
  readonly pseudos?: readonly UserAgentPseudo[];
};
export type UserAgentSelector = {
  readonly compounds: readonly UserAgentCompound[];
  readonly specificity: number;
  readonly pseudoElement?: string;
  readonly dynamic?: "focus" | "direction";
};
export type UserAgentDeclaration = readonly [name: string, value: string, important?: true];
/**
 * A value computed from the element's context: the parent's value, a factor of the font size (the
 * parent's for font-size, the element's own otherwise) or a weight relative to the parent's.
 */
export type UserAgentRelativeValue =
  | { readonly inherit: true }
  | { readonly em: number }
  | { readonly weight: "bolder" | "lighter" };
/** A computed value; null means the rule's declaration computes as if nothing declared the name. */
export type UserAgentValue = readonly [
  name: string,
  value: string | null | UserAgentRelativeValue,
  important?: true,
];
export type UserAgentRule = {
  readonly selectors: readonly UserAgentSelector[];
  /** jsdom's specified longhands for the rule, in its order. */
  readonly declarations: readonly UserAgentDeclaration[];
  readonly values: readonly UserAgentValue[];
  readonly unsafe?: readonly string[];
  readonly inheritedUnsafe?: true;
  /** Some values hold only at the initial 16px font size. */
  readonly initialFontSize?: true;
};
export type UserAgentTable = {
  readonly rules: readonly UserAgentRule[];
  readonly index: Readonly<Record<string, readonly number[]>>;
};
export type UserAgentContext = {
  readonly statePseudos: Readonly<
    Record<string, ((element: Raw.Element, level?: number) => boolean) | undefined>
  >;
  readonly directionality: (element: Raw.Element) => "ltr" | "rtl";
};
/** The rules matching an element, in user-agent cascade order (specificity, then sheet order). */
export type UserAgentMatches = {
  readonly rules: readonly { readonly rule: number; readonly specificity: number }[];
  /** A matched selector reads focus or directionality, which no style revision tracks. */
  readonly focus: boolean;
  readonly direction: boolean;
  /** A candidate selector reads the element's position among its siblings. */
  readonly positional: boolean;
};

const xlink = "http://www.w3.org/1999/xlink";
const noMatches: UserAgentMatches = {
  rules: [],
  focus: false,
  direction: false,
  positional: false,
};

function readsPosition(selector: UserAgentSelector): boolean {
  return selector.compounds.some((compound) =>
    (compound.pseudos ?? []).some(
      (pseudo) =>
        pseudo[0] === "first-of-type" ||
        ((pseudo[0] === "is" || pseudo[0] === "not") && pseudo[1].some(readsPosition)),
    ),
  );
}

function parentElement(element: Raw.Element): Raw.Element | undefined {
  const parent = element.parentNode;
  return parent && tree.isElementNode(parent) ? parent : undefined;
}

function hasAttribute(element: Raw.Element, name: string, namespace: string | null): boolean {
  return element.attrs.some(
    (attr) => attr.name === name && (attr.namespace ?? null) === (namespace ?? null),
  );
}

// jsdom's isAnyLink: an HTML a or area, or an SVG a, with an href.
function isLink(element: Raw.Element): boolean {
  if (element.namespaceURI === html.NS.HTML)
    return (
      (element.tagName === "a" || element.tagName === "area") && hasAttribute(element, "href", null)
    );
  return (
    element.namespaceURI === html.NS.SVG &&
    elementLocalName(element) === "a" &&
    (hasAttribute(element, "href", null) || hasAttribute(element, "href", xlink))
  );
}

function isFirstOfType(element: Raw.Element): boolean {
  const siblings = element.parentNode?.childNodes ?? [];
  const name = elementLocalName(element);
  for (const sibling of siblings) {
    if (sibling === element) return true;
    if (
      tree.isElementNode(sibling) &&
      sibling.namespaceURI === element.namespaceURI &&
      elementLocalName(sibling) === name
    )
      return false;
  }
  return true;
}

function matchesAttribute(element: Raw.Element, attribute: UserAgentAttribute): boolean {
  const [name, namespace, operator, value, insensitive] = attribute;
  for (const attr of element.attrs) {
    if (attr.name !== name || (attr.namespace ?? null) !== namespace) continue;
    if (!operator) return true;
    const actual = insensitive ? attr.value.toLowerCase() : attr.value;
    return operator === "=" ? actual === value : !!value && actual.startsWith(value);
  }
  return false;
}

function matchesCompound(
  element: Raw.Element,
  compound: UserAgentCompound,
  context: UserAgentContext,
): boolean {
  const { namespace, name, attributes, pseudos } = compound;
  if (namespace && element.namespaceURI !== (namespace === "h" ? html.NS.HTML : html.NS.SVG))
    return false;
  if (name !== undefined && elementLocalName(element) !== name) return false;
  if (attributes)
    for (const attribute of attributes) if (!matchesAttribute(element, attribute)) return false;
  if (pseudos)
    for (const pseudo of pseudos) {
      let matched: boolean;
      switch (pseudo[0]) {
        case "not":
        case "is":
          matched =
            pseudo[1].some((selector) => matchesSelector(element, selector, context)) ===
            (pseudo[0] === "is");
          break;
        case "link":
          matched = isLink(element);
          break;
        case "focus":
          matched = context.statePseudos["focus-visible"]?.(element) === true;
          break;
        case "root":
          matched = element.parentNode?.nodeName === "#document";
          break;
        case "first-of-type":
          matched = isFirstOfType(element);
          break;
        case "heading":
          matched = element.namespaceURI === html.NS.HTML && /^h[1-6]$/.test(element.tagName);
          break;
        case "level": {
          const levels = pseudo[1];
          matched = levels.some(
            (level) => context.statePseudos[`run-dom-heading-${level}`]?.(element) === true,
          );
          break;
        }
        case "dir":
          matched = context.directionality(element) === pseudo[1];
          break;
        default:
          matched = false;
      }
      if (!matched) return false;
    }
  return true;
}

/** Matches compounds right to left; each combinator step climbs to a parent, so the walk is bounded by depth times compounds. */
function matchesFrom(
  element: Raw.Element,
  compounds: readonly UserAgentCompound[],
  index: number,
  context: UserAgentContext,
): boolean {
  const compound = compounds[index];
  if (!compound || !matchesCompound(element, compound, context)) return false;
  if (index === 0) return true;
  if (compound.combinator === ">") {
    const parent = parentElement(element);
    return !!parent && matchesFrom(parent, compounds, index - 1, context);
  }
  for (let ancestor = parentElement(element); ancestor; ancestor = parentElement(ancestor))
    if (matchesFrom(ancestor, compounds, index - 1, context)) return true;
  return false;
}

function matchesSelector(
  element: Raw.Element,
  selector: UserAgentSelector,
  context: UserAgentContext,
): boolean {
  return matchesFrom(element, selector.compounds, selector.compounds.length - 1, context);
}

type Candidate = {
  readonly rule: number;
  readonly selector: UserAgentSelector;
  /** A lone type compound, which its index key has already matched. */
  readonly bare: boolean;
  readonly positional: boolean;
};
let candidateLists: Map<string, readonly Candidate[]> | undefined;

/** The selectors indexed under `key` for `pseudoElement`, decoded once. */
const noCandidates: readonly Candidate[] = [];

function candidates(key: string, pseudoElement: string | undefined): readonly Candidate[] {
  // Only indexed keys are remembered, so arbitrary attribute names add nothing.
  if (!Object.hasOwn(userAgentTable().index, key)) return noCandidates;
  const lists = (candidateLists ??= new Map());
  const cacheKey = `${pseudoElement ?? ""} ${key}`;
  let list = lists.get(cacheKey);
  if (list) return list;
  const { rules, index } = userAgentTable();
  list = (index[key] ?? []).flatMap((reference): Candidate[] => {
    const rule = Math.floor(reference / 256);
    const selector = rules[rule]?.selectors[reference % 256];
    if (!selector || selector.pseudoElement !== pseudoElement) return [];
    const [only, extra] = selector.compounds;
    const bare =
      !extra &&
      !!only &&
      only.name !== undefined &&
      !only.attributes &&
      !only.pseudos &&
      key.includes(":");
    return [{ rule, selector, bare, positional: readsPosition(selector) }];
  });
  lists.set(cacheKey, list);
  return list;
}

let nameCandidates: Map<string, readonly Candidate[]> | undefined;

/** The candidates an element's namespace and local name select, before its attributes. */
function namedCandidates(
  element: Raw.Element,
  pseudoElement: string | undefined,
): readonly Candidate[] {
  const prefix =
    element.namespaceURI === html.NS.HTML ? "h" : element.namespaceURI === html.NS.SVG ? "s" : "";
  const cacheKey = `${pseudoElement ?? ""} ${prefix}:${elementLocalName(element)}`;
  const lists = (nameCandidates ??= new Map());
  let list = lists.get(cacheKey);
  if (!list) {
    const keys = prefix ? [`${prefix}:${elementLocalName(element)}`, `${prefix}:*`, "*"] : ["*"];
    list = keys.flatMap((key) => candidates(key, pseudoElement));
    // Bounded by the distinct element names a process meets.
    if (lists.size < 4096) lists.set(cacheKey, list);
  }
  return list;
}

/** The user-agent rules matching `element`, or its `pseudoElement` (`::marker`, …), in cascade order. */
export function matchUserAgentRules(
  element: Raw.Element,
  context: UserAgentContext,
  pseudoElement?: string,
): UserAgentMatches {
  const lists = [namedCandidates(element, pseudoElement)];
  if (element.namespaceURI === html.NS.HTML)
    for (const attr of element.attrs)
      if (!attr.namespace) lists.push(candidates(`@${attr.name}`, pseudoElement));
  let found: Map<number, number> | undefined;
  let focus = false;
  let direction = false;
  let positional = false;
  // Only a selector whose match reads directionality depends on it.
  let tracked: UserAgentContext | undefined;
  for (const list of lists)
    for (const { rule, selector, bare, positional: sibling } of list) {
      if (sibling) positional = true;
      const selectorContext =
        selector.dynamic === "direction"
          ? (tracked ??= {
              statePseudos: context.statePseudos,
              directionality: (subject) => {
                direction = true;
                return context.directionality(subject);
              },
            })
          : context;
      if (!bare && !matchesSelector(element, selector, selectorContext)) continue;
      if (selector.dynamic === "focus") focus = true;
      const previous = (found ??= new Map()).get(rule);
      if (previous === undefined || selector.specificity > previous)
        found.set(rule, selector.specificity);
    }
  if (!found) return direction || positional ? { ...noMatches, direction, positional } : noMatches;
  const matched = [...found]
    .map(([rule, specificity]) => ({ rule, specificity }))
    .toSorted((left, right) => left.specificity - right.specificity || left.rule - right.rule);
  return { rules: matched, focus, direction, positional };
}

/** A rule's specified longhand, with its table value when that value cannot depend on the element's own style. */
export type UserAgentEntry = {
  readonly name: string;
  readonly value: string;
  readonly important: boolean;
  readonly literal?: string;
  /** A length in em of the element's own font size. */
  readonly em?: number;
};

// Values reading the element's font size, colour, colour scheme, border or outline style, parent
// or functions; every other value computes the same under any author style.
const contextualValue =
  /[\d.](?:r?em|ex|ch|r?lh|cap|ic)\b|%|\(|inherit|unset|revert|currentcolor|match-parent|larger|smaller|bolder|lighter/i;
const contextualName = /color|-width$|^(?:fill|stroke)|^font-size$/;

let declaredNames: ReadonlySet<string> | undefined;

/** Whether jsdom's sheet declares `name`, so it is a longhand with an initial value. */
export function isUserAgentLonghand(name: string): boolean {
  return userAgentNames().has(name);
}

/** Every longhand jsdom's sheet declares. */
export function userAgentNames(): ReadonlySet<string> {
  return (declaredNames ??= new Set(
    userAgentTable().rules.flatMap((rule) => rule.declarations.map(([declared]) => declared)),
  ));
}

/** A rule's specified longhands, in jsdom's order. */
export function userAgentEntries(ruleIndex: number): readonly UserAgentEntry[] {
  const rule = userAgentTable().rules[ruleIndex];
  if (!rule) return [];
  return rule.declarations.map(([name, value, important]): UserAgentEntry => {
    const tableValue = rule.values.findLast(
      ([valueName, , priority]) => valueName === name && !!priority === !!important,
    )?.[1];
    const computed =
      contextualName.test(name) || contextualValue.test(value) || rule.unsafe?.includes(name)
        ? undefined
        : tableValue;
    return {
      name,
      // A value the table found computing as the unset value is declared as initial, which
      // resolves without the grammar.
      value: tableValue === null && !inheritedProperties.has(name) ? "initial" : value,
      important: !!important,
      ...(typeof computed === "string" && { literal: computed }),
      ...(name !== "font-size" &&
        /^[\d.]+em$/.test(value) &&
        tableValue &&
        typeof tableValue === "object" &&
        "em" in tableValue && { em: tableValue.em }),
    };
  });
}

/** Computed user-agent values of an element in a document without author styles, or undefined when the table cannot answer for it. */
export type UserAgentSnapshot = {
  /** Every value the element's own rules and inherited user-agent values give it. */
  readonly values: ReadonlyMap<string, string>;
  /** Inherited values its children receive. */
  readonly inherited: ReadonlyMap<string, string>;
  /** This element's values are unsafe, but its children's inherited values are not. */
  readonly declines: boolean;
  /** The computed font size at full precision, which em values and children's font sizes scale. */
  readonly fontSize: number;
};

const noValues: ReadonlyMap<string, string> = new Map();

let attributesRead: ReadonlySet<string> | undefined;
/**
 * The attribute names the user-agent rules read: those their selectors name, `href` for `:link`,
 * `dir`, and the heading-level attributes.
 */
export function userAgentAttributes(): ReadonlySet<string> {
  if (attributesRead) return attributesRead;
  const names = new Set(["href", "dir", "headingoffset", "headingreset"]);
  // The table's :is()/:not() nesting is finite.
  const visit = (selectors: readonly UserAgentSelector[]): void => {
    for (const { compounds } of selectors)
      for (const { attributes, pseudos } of compounds) {
        for (const [name] of attributes ?? []) names.add(name);
        for (const pseudo of pseudos ?? [])
          if (pseudo[0] === "is" || pseudo[0] === "not") visit(pseudo[1]);
      }
  };
  for (const rule of userAgentTable().rules) visit(rule.selectors);
  return (attributesRead = names);
}

/**
 * A key under which an element's matches equal those of its siblings with the same key, when the
 * matches read neither sibling position nor directionality; undefined for a focused element.
 */
export function userAgentSiblingKey(
  element: Raw.Element,
  context: UserAgentContext,
): string | undefined {
  if (context.statePseudos["focus-visible"]?.(element) === true) return;
  // The tag name alone is a string whose hash the engine already knows.
  let key =
    element.namespaceURI === html.NS.HTML
      ? element.tagName
      : `${element.namespaceURI}\0${element.tagName}`;
  const read = userAgentAttributes();
  for (const attr of element.attrs)
    if (attr.namespace || read.has(attr.name))
      key += `\0${attr.namespace ?? ""}\0${attr.name}\0${attr.value}`;
  return key;
}

/**
 * The snapshot of `element`: its own matched rules' values over the inherited values of its parent's
 * snapshot. Undefined when its chain reads directionality or carries an unsafe inherited value;
 * `declines` when only its own values are unsafe or read focus.
 */
export function userAgentSnapshot(
  element: Raw.Element,
  context: UserAgentContext,
  parent: UserAgentSnapshot | undefined,
  siblings?: Map<string, UserAgentSnapshot | null>,
): UserAgentSnapshot | undefined {
  // Unfocused siblings with the same name and attributes match the same rules unless a candidate
  // reads sibling position or directionality; `siblings` holds one parent's results for one revision.
  const key = siblings && userAgentSiblingKey(element, context);
  if (key !== undefined) {
    const known = siblings?.get(key);
    if (known !== undefined) return known ?? undefined;
  }
  const snapshot = matchedSnapshot(matchUserAgentRules(element, context), parent);
  if (key !== undefined && snapshot.shareable) siblings?.set(key, snapshot.result ?? null);
  return snapshot.result;
}

function matchedSnapshot(
  matches: UserAgentMatches,
  parent: UserAgentSnapshot | undefined,
): { result: UserAgentSnapshot | undefined; shareable: boolean } {
  const shareable = !matches.direction && !matches.positional;
  if (matches.direction) return { result: undefined, shareable };
  // Siblings matching the same rules under the same parent snapshot share one snapshot.
  const byParent = (mergedSnapshots ??= new WeakMap()).get(parent ?? rootSnapshot);
  const signature = `${matches.focus ? "f" : ""}${matches.rules.map(({ rule }) => rule).join(",")}`;
  const shared = byParent?.get(signature);
  if (shared !== undefined) return { result: shared ?? undefined, shareable };
  const merged = mergeSnapshot(matches, parent);
  if (byParent) byParent.set(signature, merged ?? null);
  else mergedSnapshots.set(parent ?? rootSnapshot, new Map([[signature, merged ?? null]]));
  return { result: merged, shareable };
}

const rootSnapshot: UserAgentSnapshot = {
  values: noValues,
  inherited: noValues,
  declines: false,
  fontSize: 16,
};
let mergedSnapshots: WeakMap<UserAgentSnapshot, Map<string, UserAgentSnapshot | null>> | undefined;

/** jsdom's serialization of a computed length: six significant digits. */
function pixels(value: number): string {
  return `${Number(value.toPrecision(6))}px`;
}

// jsdom's relative font weights (resolve.js, font-weight).
function relativeWeight(keyword: "bolder" | "lighter", inherited: number): number {
  if (keyword === "bolder")
    return inherited > 900 ? inherited : inherited < 350 ? 400 : inherited < 550 ? 700 : 900;
  return inherited < 100 ? inherited : inherited < 550 ? 100 : inherited < 750 ? 400 : 700;
}

function mergeSnapshot(
  matches: UserAgentMatches,
  parent: UserAgentSnapshot | undefined,
): UserAgentSnapshot | undefined {
  const { rules } = userAgentTable();
  let own: Map<string, UserAgentValue[1]> | undefined;
  // The focus ring is this element's own, uninherited value.
  let declines = matches.focus;
  let initialFontSize = false;
  for (const important of [false, true])
    for (const { rule: ruleIndex } of matches.rules) {
      const rule = rules[ruleIndex];
      if (!rule) continue;
      if (!important) {
        if (rule.inheritedUnsafe) return;
        if (rule.unsafe) declines = true;
        if (rule.initialFontSize) initialFontSize = true;
      }
      for (const [name, value, priority] of rule.values)
        if (!!priority === important) (own ??= new Map()).set(name, value);
    }
  const inheritedValues = parent?.inherited ?? noValues;
  const parentSize = parent?.fontSize ?? 16;
  if (!own)
    return { values: inheritedValues, inherited: inheritedValues, declines, fontSize: parentSize };
  const size = own.get("font-size");
  const fontSize =
    typeof size === "string"
      ? Number.parseFloat(size)
      : size && "em" in size
        ? size.em * parentSize
        : parentSize;
  if (initialFontSize && fontSize !== 16) declines = true;
  const values = new Map(inheritedValues);
  let inherited: Map<string, string> | undefined;
  for (const [name, entry] of own) {
    let value: string | null | undefined;
    if (entry === null || typeof entry === "string") value = entry;
    else if ("em" in entry)
      value = pixels(entry.em * (name === "font-size" ? parentSize : fontSize));
    else if ("weight" in entry)
      value = String(
        relativeWeight(entry.weight, Number(inheritedValues.get("font-weight") ?? 400)),
      );
    else {
      value = parent?.values.get(name);
      if (value === undefined) {
        // The parent's unset value is this element's own unless its colour differs.
        if (own.has("color")) return;
        if (inheritedProperties.has(name)) continue;
        value = null;
      }
    }
    if (value === null) values.delete(name);
    else values.set(name, value);
    if (value !== null && inheritedProperties.has(name))
      (inherited ??= new Map(inheritedValues)).set(name, value);
  }
  return { values, inherited: inherited ?? inheritedValues, declines, fontSize };
}
