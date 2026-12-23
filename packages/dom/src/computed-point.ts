// Answers one computed property without building the element's whole computed declaration.
import { defaultTreeAdapter as tree, type DefaultTreeAdapterTypes as Raw } from "parse5";
import { logicalCounterparts } from "./css-logical.js";
import type { UserAgentMatches } from "./css-user-agent.js";
import type { SelectorEntry } from "./selector-matcher.js";
import { asciiFold } from "./selectors.js";
import { elementLocalName } from "./xml.js";

type PointEntry = { name: string; value: string; important: boolean; literal?: string };
/** A style rule outside every at-rule but `@media` and `@supports`, whose conditions it lists. */
export type PointRule = {
  selectors: readonly SelectorEntry[];
  conditions: readonly (() => boolean)[];
  /** Parses the rule's declarations, so it is read only once the rule matches an element. */
  entries: () => readonly PointEntry[];
  /** The entries that can affect each property read so far. */
  related: Map<string, readonly PointEntry[]>;
};
export type PointSheet = {
  /** The sheet's source, or undefined when script may have edited its rules. */
  text: string | undefined;
  rules: readonly PointRule[];
};
type Candidate = { selector: SelectorEntry; rule: PointRule; order: number };
/** The rules that may affect one property, by the id, class or type their subject must have. */
type PropertyIndex = { keyed: Map<string, Candidate[]>; rest: Candidate[] };
type Plan = { sheets: readonly PointSheet[]; properties: Map<string, PropertyIndex | null> };

// What libraries read across whole ancestor chains: floating-ui's clipping and containing-block
// checks, testing-library's visibility checks and user-event's pointer checks. Each property maps
// to its computed value when nothing declares it.
const initialValues = new Map([
  ["animation-name", "none"],
  ["backdrop-filter", "none"],
  ["clear", "none"],
  ["clip-path", "none"],
  ["contain", "none"],
  ["container-type", "normal"],
  ["content-visibility", "visible"],
  ["direction", "ltr"],
  ["display", "inline"],
  ["filter", "none"],
  ["float", "none"],
  ["height", "auto"],
  ["isolation", "auto"],
  ["margin-bottom", "0px"],
  ["margin-left", "0px"],
  ["margin-right", "0px"],
  ["margin-top", "0px"],
  ["mix-blend-mode", "normal"],
  ["object-fit", "fill"],
  ["opacity", "1"],
  ["overflow", "visible"],
  ["overflow-x", "visible"],
  ["overflow-y", "visible"],
  ["perspective", "none"],
  ["pointer-events", "auto"],
  ["position", "static"],
  ["rotate", "none"],
  ["scale", "none"],
  ["scrollbar-gutter", "auto"],
  ["transform", "none"],
  ["transition-delay", "0s"],
  ["transition-duration", "0s"],
  ["translate", "none"],
  ["visibility", "visible"],
  ["width", "auto"],
  ["will-change", "auto"],
  ["z-index", "auto"],
]);
// A sheet whose text holds none of these declares nothing that affects the property. The default
// is the first word of the property's name, which its shorthands and flow-relative forms share.
const mentions = new Map([
  ["height", /height|size/i],
  ["width", /width|size/i],
  ["pointer-events", /pointer-events/i],
  ["z-index", /z-index/i],
]);
const mentionsEverything = /\\|\ball\b/i;
const inheritedPoints = new Set(["direction", "pointer-events", "visibility"]);
// Keywords that compute to themselves whatever else the element declares, before `display` is
// blockified. Any other winner but a plain length sends the read to the full cascade.
const literalValues = new Map(
  Object.entries({
    "animation-name": "none",
    direction: "ltr rtl",
    display:
      "none inline block inline-block flex inline-flex grid inline-grid contents flow-root list-item table",
    float: "none left right",
    opacity: "0 1",
    "overflow-x": "visible hidden clip scroll auto",
    "overflow-y": "visible hidden clip scroll auto",
    "pointer-events": "auto none",
    position: "static relative absolute fixed sticky",
    visibility: "visible hidden collapse",
  }).map(([name, values]) => [name, new Set(values.split(" "))]),
);
const lengths = new Set([
  "height",
  "margin-bottom",
  "margin-left",
  "margin-right",
  "margin-top",
  "width",
]);
// Few enough digits that serialization cannot round them.
const plainLength = /^-?(?:0|[1-9][0-9]{0,4})(?:\.[0-9]{0,2}[1-9])?px$/;
const blockified = new Map([
  ["inline", "block"],
  ["inline-block", "block"],
  ["inline-flex", "flex"],
  ["inline-grid", "grid"],
]);
const inlineWeight = 2 ** 52;
/** The property needs the full cascade. */
const declined = Symbol("declined");
type Own = string | undefined | typeof declined;

export function createPointReader(input: {
  /** The document's sheets in cascade order, or undefined when one needs the full cascade. */
  sheets: () => readonly PointSheet[] | undefined;
  /** The longhands a shorthand or alias writes. Loads the CSS runtime. */
  shorthandWrites: (source: string) => ReadonlySet<string> | undefined;
  inline: (element: Raw.Element) => readonly PointEntry[] | undefined;
  /** Every name the user-agent sheet declares, all longhands. */
  userAgentNames: () => ReadonlySet<string>;
  userAgentMatches: (element: Raw.Element) => UserAgentMatches;
  userAgentEntries: (rule: number) => readonly PointEntry[];
}): (element: Raw.Element, name: string) => string | undefined {
  /** Whether declaring `source` can change the computed value of `name`, in any writing mode. */
  function relates(name: string, source: string): boolean {
    if (source === name || source === "all") return true;
    if (source.startsWith("--")) return false;
    if (name === "overflow") return relates("overflow-x", source) || relates("overflow-y", source);
    const counterparts = logicalCounterparts.get(name);
    if (counterparts?.includes(source)) return true;
    if (logicalCounterparts.has(source) || input.userAgentNames().has(source)) return false;
    const written = input.shorthandWrites(source);
    return (
      !!written && (written.has(name) || !!counterparts?.some((longhand) => written.has(longhand)))
    );
  }
  const relations = new Map<string, Map<string, boolean>>();
  function affects(name: string, source: string): boolean {
    let known = relations.get(name);
    if (!known) relations.set(name, (known = new Map()));
    let related = known.get(source);
    if (related === undefined) known.set(source, (related = relates(name, source)));
    return related;
  }
  const userAgentDeclares = new Map<string, boolean>();
  let plan: Plan | undefined;

  function propertyIndex(current: Plan, name: string): PropertyIndex | null {
    let index = current.properties.get(name);
    if (index !== undefined) return index;
    index = null;
    let mention = mentions.get(name);
    if (!mention) mentions.set(name, (mention = new RegExp(name.split("-")[0]!, "i")));
    let order = 0;
    for (const { text, rules } of current.sheets) {
      if (text !== undefined && !mention.test(text) && !mentionsEverything.test(text)) continue;
      for (const rule of rules) {
        order++;
        index ??= { keyed: new Map(), rest: [] };
        for (const selector of rule.selectors) {
          // Outside shadow trees these never match the element itself.
          if (selector.part || selector.slot || selector.pseudo) continue;
          const key = selector.subjectKey ?? (selector.subjectType && `|${selector.subjectType}`);
          const candidate = { selector, rule, order };
          const bucket = key === undefined ? index.rest : index.keyed.get(key);
          if (bucket) bucket.push(candidate);
          else index.keyed.set(key!, [candidate]);
        }
      }
    }
    current.properties.set(name, index);
    return index;
  }

  function own(current: Plan, element: Raw.Element, name: string): Own {
    let winner: string | undefined;
    let winningContext = -Infinity;
    let winningWeight = 0;
    let winningOrder = 0;
    let declines = false;
    function consider(entry: PointEntry, context: number, weight: number, order: number): void {
      if (entry.name !== name) declines = true;
      if (
        context < winningContext ||
        (context === winningContext &&
          (weight < winningWeight || (weight === winningWeight && order < winningOrder)))
      )
        return;
      winner = entry.literal ?? entry.value;
      winningContext = context;
      winningWeight = weight;
      winningOrder = order;
    }
    for (const entry of input.inline(element) ?? [])
      if (affects(name, entry.name)) consider(entry, entry.important ? 2 : 1, inlineWeight, 0);
    if (declines) return declined;

    const index = propertyIndex(current, name);
    if (index) {
      const visit = (candidates: readonly Candidate[]): void => {
        for (const { selector, rule, order } of candidates) {
          let related = rule.related.get(name);
          if (
            related?.length === 0 ||
            !selector.match(element, undefined, false) ||
            !rule.conditions.every((condition) => condition())
          )
            continue;
          if (!related) {
            related = rule.entries().filter((entry) => affects(name, entry.name));
            rule.related.set(name, related);
          }
          for (const entry of related)
            consider(entry, entry.important ? 2 : 1, selector.specificity, order);
        }
      };
      visit(index.rest);
      if (index.keyed.size) {
        const { keyed } = index;
        const type = keyed.get(`|${elementLocalName(element).toLowerCase()}`);
        if (type) visit(type);
        for (const { name: attribute, namespace, value } of element.attrs) {
          if (namespace) continue;
          if (attribute === "id") visit(keyed.get(`#${asciiFold(value)}`) ?? []);
          else if (attribute === "class")
            for (const token of new Set(asciiFold(value).split(/[\t\n\f\r ]+/)))
              visit(keyed.get(`.${token}`) ?? []);
        }
      }
      if (declines) return declined;
    }

    let userAgent = userAgentDeclares.get(name);
    if (userAgent === undefined) {
      userAgent = Array.from(input.userAgentNames()).some((source) => affects(name, source));
      userAgentDeclares.set(name, userAgent);
    }
    if (userAgent)
      for (const { rule, specificity } of input.userAgentMatches(element).rules)
        for (const entry of input.userAgentEntries(rule))
          if (affects(name, entry.name))
            consider(entry, entry.important ? Infinity : -1, specificity, rule);
    if (declines) return declined;
    if (winner === undefined || literalValues.get(name)?.has(winner)) return winner;
    return lengths.has(name) && plainLength.test(winner) ? winner : declined;
  }

  /** `display` is blockified by the root, a flex or grid parent, `position` and `float`. */
  function display(current: Plan, element: Raw.Element): Own {
    const value = own(current, element, "display") ?? "inline";
    if (value === declined) return value;
    const parent = element.parentNode;
    const block = blockified.get(value);
    if (!block && value !== "contents") return value;
    if (!parent || !tree.isElementNode(parent)) return declined;
    if (!block) return value;
    const container = own(current, parent, "display");
    if (container === declined || container === "contents") return declined;
    if (container && /flex|grid/.test(container)) return block;
    const position = own(current, element, "position");
    if (position === declined) return position;
    if (position === "absolute" || position === "fixed") return block;
    const float = own(current, element, "float");
    if (float === declined) return float;
    return float === undefined || float === "none" ? value : block;
  }

  function overflow(current: Plan, element: Raw.Element): Own {
    const x = own(current, element, "overflow-x") ?? "visible";
    const y = own(current, element, "overflow-y") ?? "visible";
    if (x === declined || y === declined) return declined;
    return x === y ? x : `${x} ${y}`;
  }

  return (element, name) => {
    const initial = initialValues.get(name);
    if (initial === undefined) return;
    const sheets = input.sheets();
    if (!sheets) return;
    if (plan?.sheets !== sheets) plan = { sheets, properties: new Map() };
    let value =
      name === "display"
        ? display(plan, element)
        : name === "overflow"
          ? overflow(plan, element)
          : own(plan, element, name);
    if (inheritedPoints.has(name))
      for (let parent = element.parentNode; value === undefined && parent;) {
        if (!tree.isElementNode(parent)) break;
        value = own(plan, parent, name);
        parent = parent.parentNode;
      }
    return value === declined ? undefined : (value ?? initial);
  };
}
