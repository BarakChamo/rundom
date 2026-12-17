// Derives bounded tree-order candidate buckets; selector predicates still own all matching semantics.
import { createRequire } from "node:module";
import { defaultTreeAdapter as tree, type DefaultTreeAdapterTypes as Raw } from "parse5";
import { elementLocalName } from "./xml.js";
import { normalizeSelector, parseSelectorList } from "./selector-syntax.js";

import { simpleSelectorList } from "./selectors.js";
import { parseDirectSelector, type DirectComplex } from "./selector-parser.js";
import type { ChangeKind } from "./change-epochs.js";

const require = createRequire(import.meta.url);
type Hints = readonly (readonly string[])[];
const plans = new Map<string, Hints | null>();
const empty: readonly Raw.Element[] = [];
const fold = (value: string) => value.toLowerCase();

function directHints(list: readonly DirectComplex[]): Hints | undefined {
  if (list.length > 32) return undefined;
  const branches = list.map((branch) =>
    (branch.compounds.at(-1) ?? []).flatMap((part) => {
      if (part.kind === "id" || part.kind === "class") return [`${part.kind}:${fold(part.name)}`];
      if (part.kind === "attr") return [`attr:${fold(part.name)}`];
      return part.kind === "type" && part.name !== "*" ? [`tag:${fold(part.name)}`] : [];
    }),
  );
  return branches.every((branch) => branch.length > 0) ? branches : undefined;
}

/** Supplies positive subject constraints only; absence requires ordinary tree traversal. */
export function queryCandidateHints(selector: string): Hints | undefined {
  if (selector.length > 4096) return undefined;
  if (selector.trim() === "*") return undefined;
  const known = plans.get(selector);
  if (known !== undefined) return known ?? undefined;
  const simple = /^\s*([#.])?([a-zA-Z_][\w-]*|--[\w-]*|-[a-zA-Z_][\w-]*)\s*$/.exec(selector);
  const name = simple?.[2];
  let hints: Hints | undefined;
  if (name) {
    let kind = "tag";
    if (simple?.[1] === "#") kind = "id";
    else if (simple?.[1] === ".") kind = "class";
    hints = [[`${kind}:${fold(name)}`]];
  } else {
    const branches = simpleSelectorList(selector);
    if (branches)
      return branches.map((branch) => ["tag" in branch ? `tag:${fold(branch.tag)}` : "attr:role"]);
    const direct = parseDirectSelector(selector);
    if (direct) hints = directHints(direct.list);
    else
      try {
        const css: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
        const ast = parseSelectorList(normalizeSelector(selector));
        if (ast.type === "SelectorList" && ast.children.size <= 32) {
          const branches: string[][] = [];
          ast.children.forEach((branch) => {
            const anchors: string[] = [];
            if (branch.type === "Selector")
              branch.children.forEach((part) => {
                if (part.type === "Combinator") anchors.length = 0;
                else if (part.type === "IdSelector")
                  anchors.push(`id:${fold(css.ident.decode(part.name))}`);
                else if (part.type === "ClassSelector")
                  anchors.push(`class:${fold(css.ident.decode(part.name))}`);
                else if (part.type === "AttributeSelector") {
                  if (part.name.name.includes("\\")) return;
                  const local = part.name.name.split("|").at(-1);
                  if (local && local !== "*") anchors.push(`attr:${fold(css.ident.decode(local))}`);
                } else if (part.type === "TypeSelector") {
                  if (part.name.includes("\\")) return;
                  const local = part.name.split("|").at(-1);
                  if (local && local !== "*") anchors.push(`tag:${fold(css.ident.decode(local))}`);
                }
              });
            branches.push(anchors);
          });
          if (branches.length && branches.every((branch) => branch.length > 0)) hints = branches;
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
  }
  if (plans.size >= 256) plans.clear();
  plans.set(selector, hints ?? null);
  return hints;
}

/** The bucket keys of one element: its tag, each attribute's presence, its id and its class tokens. */
function keysOf(node: Raw.Element): string[] {
  const keys = [`tag:${fold(elementLocalName(node))}`];
  // A short array with an inclusion check is cheaper here than a Set. Folded names, namespaced
  // ids and class lists can repeat a key.
  for (const attr of node.attrs) {
    const key = `attr:${fold(attr.name)}`;
    if (!keys.includes(key)) keys.push(key);
    const id = attr.name === "id" ? `id:${fold(attr.value)}` : undefined;
    if (id && !keys.includes(id)) keys.push(id);
    else if (attr.name === "class")
      for (const name of attr.value.split(/[\t\n\f\r ]+/)) {
        const token = `class:${fold(name)}`;
        if (name && !keys.includes(token)) keys.push(token);
      }
  }
  return keys;
}

const maximumEntries = 32768;
// A bucket holding more than this many elements and a quarter of the tree saves little over a
// walk, and keeping it sorted makes every edit at the front of a long list shift it.
const broadBucket = 128;
// Built elements sit this far apart in tree order, leaving room for later insertions between them.
const spacing = 2 ** 20;

/**
 * Builds a derived view with a fixed entry budget; oversized trees retain linear traversal.
 * Buckets read only tags, attribute presence, ids and class tokens, so other value writes keep it.
 * Insertions and removals update the buckets in place while ordinals fit between neighbours.
 */
export function createQueryIndex(nodes: Iterable<Raw.Node>):
  | {
      /** Current entry count, for the owner's budget. */
      readonly entries: () => number;
      /** Current number of indexed elements. */
      readonly members: () => number;
      /** Candidates in tree order, or undefined when a branch names only broad keys. */
      readonly select: (hints: Hints) => readonly Raw.Element[] | undefined;
      /**
       * Adds elements, in tree order, that entered between the indexed elements `after` and
       * `before` (undefined for the start or end), placed next to `anchor` so that repeated
       * insertions at one place keep their room. False when the index must be rebuilt.
       */
      readonly insert: (
        elements: readonly Raw.Element[],
        after: Raw.Element | undefined,
        before: Raw.Element | undefined,
        anchor: "after" | "before",
      ) => boolean;
      /** Removes elements that left the indexed subtree. */
      readonly remove: (elements: readonly Raw.Element[]) => void;
    }
  | undefined {
  let buckets = new Map<string, Raw.Element[]>();
  // Tree-order ordinal and bucket keys per element. A removed element keeps its keys with a NaN
  // ordinal, so moving it back needs no recomputation: key-changing writes drop the whole index.
  const slots = new WeakMap<Raw.Element, { ordinal: number; keys: string[] }>();
  const ordinalOf = (node: Raw.Element): number => slots.get(node)?.ordinal ?? Number.NaN;
  // Buckets emptied by removals; compacted in one pass once they pile up.
  let emptied = 0;
  // Keys whose buckets were dropped for breadth; a branch naming only these walks instead.
  const broad = new Set<string>();
  let indexed = 0;
  let last = 0;
  let entries = 0;
  // One pass visits the finite ordinary subtree; template and shadow contents are separate roots.
  for (const node of nodes) {
    if (!tree.isElementNode(node)) continue;
    const keys = keysOf(node);
    slots.set(node, { ordinal: (last += spacing), keys });
    indexed++;
    entries += keys.length + 1;
    // Broad buckets are dropped after the pass, so the pass itself may hold more for a while.
    if (entries > maximumEntries * 4) return undefined;
    for (const key of keys) {
      const known = buckets.get(key);
      if (known) known.push(node);
      else buckets.set(key, [node]);
    }
  }
  for (const [key, bucket] of buckets) widen(key, bucket);
  if (entries > maximumEntries) return undefined;
  /** Drops bucket when it became broad. */
  function widen(key: string, bucket: readonly Raw.Element[]): void {
    if (bucket.length <= broadBucket || bucket.length * 4 <= indexed) return;
    broad.add(key);
    buckets.delete(key);
    entries -= bucket.length;
  }
  /** The first position in bucket whose ordinal is not below `ordinal`. */
  function lowerBound(bucket: readonly Raw.Element[], ordinal: number): number {
    // Edits at either end of a list are the common case; each probe is a WeakMap read.
    const head = bucket[0];
    if (!head || ordinalOf(head) >= ordinal) return 0;
    const tail = bucket[bucket.length - 1];
    if (tail && ordinalOf(tail) < ordinal) return bucket.length;
    if (tail && ordinalOf(tail) === ordinal) return bucket.length - 1;
    let start = 1,
      end = bucket.length - 1;
    while (start < end) {
      const middle = (start + end) >>> 1;
      const member = bucket[middle];
      if (member && ordinalOf(member) < ordinal) start = middle + 1;
      else end = middle;
    }
    return start;
  }
  return {
    entries: () => entries,
    members: () => indexed,
    select(hints) {
      const candidates: (readonly Raw.Element[])[] = [];
      for (const branch of hints) {
        let best: readonly Raw.Element[] | undefined;
        for (const key of branch) {
          if (broad.has(key)) continue;
          const next = buckets.get(key) ?? [];
          if (best === undefined || next.length < best.length) best = next;
        }
        if (best === undefined) return undefined;
        if (best.length) candidates.push(best);
      }
      if (candidates.length === 0) return empty;
      if (candidates.length === 1) return candidates[0] ?? empty;
      const members = new Set<Raw.Element>();
      for (const branch of candidates) for (const node of branch) members.add(node);
      return [...members].sort((a, b) => ordinalOf(a) - ordinalOf(b));
    },
    insert(elements, after, before, anchor) {
      const low = after ? ordinalOf(after) : 0;
      const high = before ? ordinalOf(before) : last + spacing;
      if (Number.isNaN(low) || Number.isNaN(high)) return false;
      // Unit steps from the anchor leave most of the gap for the next insertion at the same place.
      const step = Math.min((high - low) / (elements.length + 1), 1);
      // Ordinals stay distinct only while the gap is well above double precision.
      if (!(step > high * 2 ** -40)) return false;
      const start = anchor === "after" ? low : high - step * (elements.length + 1);
      for (let index = 0; index < elements.length; index++) {
        const node = elements[index];
        if (!node) continue;
        const ordinal = start + step * (index + 1);
        const slot = slots.get(node);
        const keys = slot?.keys ?? keysOf(node);
        if (slot) slot.ordinal = ordinal;
        else slots.set(node, { ordinal, keys });
        if (ordinal > last) last = ordinal;
        indexed++;
        entries += 1;
        for (const key of keys) {
          if (broad.has(key)) continue;
          entries++;
          const bucket = buckets.get(key);
          if (!bucket) buckets.set(key, [node]);
          else if (!bucket.length) {
            bucket.push(node);
            emptied--;
          } else {
            const position = lowerBound(bucket, ordinal);
            if (position === bucket.length) bucket.push(node);
            else bucket.splice(position, 0, node);
            widen(key, bucket);
          }
        }
        if (entries > maximumEntries) return false;
      }
      return true;
    },
    remove(elements) {
      for (const node of elements) {
        const slot = slots.get(node);
        if (!slot || Number.isNaN(slot.ordinal)) continue;
        const ordinal = slot.ordinal;
        indexed--;
        entries--;
        for (const key of slot.keys) {
          const bucket = buckets.get(key);
          if (!bucket) continue;
          const position = lowerBound(bucket, ordinal);
          // Emptied buckets stay: deleting and re-adding one key grows V8's Map chain for that
          // key until the next rehash, which made repeated lookups of it linear.
          if (bucket[position] !== node) continue;
          entries--;
          bucket.copyWithin(position, position + 1);
          bucket.length--;
          if (!bucket.length) emptied++;
        }
        slot.ordinal = Number.NaN;
      }
      if (emptied > 4096) {
        buckets = new Map([...buckets].filter(([, bucket]) => bucket.length));
        emptied = 0;
      }
    },
  };
}

const everything: readonly ChangeKind[] = [
  "structure",
  "id",
  "class",
  "attributePresence",
  "anyAttributeValue",
  "text",
];

/**
 * What a remembered result of `selector` reads: change kinds plus attribute names. Each name is
 * listed as written and lowercased, since writes are recorded under the stored name: HTML
 * elements in HTML documents match the lowercased name, other elements and XML the written one.
 * Selectors outside the direct grammar read everything.
 */
export function selectorReads(selector: string): {
  kinds: readonly ChangeKind[];
  names: readonly string[];
} {
  const direct = parseDirectSelector(selector);
  if (!direct) return { kinds: everything, names: [] };
  const kinds = new Set<ChangeKind>(["structure"]);
  const names = new Set<string>();
  // Nesting is bounded by the parser's 4,096-character limit.
  const visit = (list: readonly DirectComplex[]): void => {
    for (const branch of list)
      for (const compound of branch.compounds)
        for (const part of compound) {
          // id and class also read their attribute by name, which namespaced writes bump.
          if (part.kind === "id" || part.kind === "class") {
            kinds.add(part.kind);
            names.add(part.kind);
          } else if (part.kind === "attr") names.add(part.name).add(fold(part.name));
          else if (part.kind === "list") visit(part.list);
        }
  };
  visit(direct.list);
  // Positional pseudo-classes count elements only; `:empty` is the one direct reader of text.
  if (direct.pseudos.has("empty")) kinds.add("text");
  return { kinds: [...kinds], names: [...names] };
}

const treePseudos = new Set([
  "scope",
  "root",
  "empty",
  "first-child",
  "last-child",
  "only-child",
  "first-of-type",
  "last-of-type",
  "only-of-type",
  "nth-child",
  "nth-last-child",
  "nth-of-type",
  "nth-last-of-type",
  "is",
  "where",
  "not",
  "has",
]);
const staticQueries = new Map<string, boolean>();
let staticQueryCharacters = 0;
const focusPseudos = new Set(["focus", "focus-visible", "focus-within"]);

function dependsOnTree(selector: string, allowFocus: boolean): boolean {
  const direct = parseDirectSelector(selector);
  if (direct)
    return [...direct.pseudos].every(
      (name) => treePseudos.has(name) || (allowFocus && focusPseudos.has(name)),
    );
  const css: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
  try {
    const ast = parseSelectorList(normalizeSelector(selector));
    let valid = true;
    css.walk(ast, (node) => {
      if (node.type === "PseudoElementSelector" || node.type === "Raw") valid = false;
      if (node.type !== "PseudoClassSelector") return;
      const name = css.ident.decode(node.name).toLowerCase();
      if (!treePseudos.has(name) && !(allowFocus && focusPseudos.has(name))) valid = false;
    });
    return valid;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return false;
  }
}

/** Recognizes selectors whose only live dependency is the document's focus state. */
export function queryDependsOnTreeOrFocus(selector: string): boolean {
  return selector.length <= 4096 && dependsOnTree(selector, true);
}

/** Proves that matching depends on tree/attribute state alone; unknown and live state predicates bypass result reuse. */
export function queryDependsOnlyOnTree(selector: string): boolean {
  if (selector.length > 4096) return false;
  if (simpleSelectorList(selector)) return true;
  const known = staticQueries.get(selector);
  if (known !== undefined) return known;
  let result = /^(?:\*|[#.]?(?:[a-zA-Z_][\w-]*|--[\w-]*|-[a-zA-Z_][\w-]*))$/.test(selector.trim());
  if (!result) result = dependsOnTree(selector, false);
  if (staticQueries.size >= 256 || staticQueryCharacters + selector.length > 32768) {
    staticQueries.clear();
    staticQueryCharacters = 0;
  }
  staticQueries.set(selector, result);
  staticQueryCharacters += selector.length;
  return result;
}
