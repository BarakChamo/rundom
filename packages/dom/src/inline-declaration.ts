// Recognizes common inline declarations whose serialized spelling is known without the CSS parser.
import { createRequire } from "node:module";
import { remembered } from "./bounded-cache.js";
import type { DeclarationImplementation } from "./css-declaration-view.js";
import { logicalGroups } from "./css-logical.js";

const require = createRequire(import.meta.url);

type InlineBlock = {
  readonly text: string;
  readonly entries: readonly (readonly [name: string, value: string])[];
  /** Whether an entry stands for several longhands, which only the full CSSOM can enumerate. */
  readonly hasShorthand: boolean;
  /** Whether every value is one this module spells itself, which cssstyle can store as is. */
  readonly isSpelled: boolean;
};

const empty: InlineBlock = { text: "", entries: [], hasShorthand: false, isSpelled: true };
// Bound magnitude and precision so CSS number serialization cannot round or switch notation.
const number = String.raw`(?:0|[1-9][0-9]{0,4})(?:\.[0-9]{0,3}[1-9])?`;
const positive = `${number}(?:px|em|rem|vw|vh|%)`;
const signed = `(?:-(?!0[a-z%]))?${positive}`;
const channel = "(?:0|[1-9][0-9]?|1[0-9]{2}|2[0-4][0-9]|25[0-5])";
const opaque = `(?:black|white|red|green|blue|yellow|orange|purple|rgb\\(${channel}, ${channel}, ${channel}\\))`;
const color = `transparent|${opaque}`;
const exactly = (pattern: string) => new RegExp(`^(?:${pattern})$`);
const sides = ["top", "right", "bottom", "left"];
const longhands = new Map<string, RegExp>([
  ["color", exactly(color)],
  ["background-color", exactly(color)],
  ["display", /^(?:none|block|inline|flex|grid)$/],
  ["position", /^(?:static|relative|absolute|fixed|sticky)$/],
  ["visibility", /^(?:visible|hidden|collapse)$/],
  ["opacity", /^(?:0|1|0\.[0-9]{0,3}[1-9])$/],
  ["z-index", /^(?:auto|0|-?[1-9][0-9]{0,6})$/],
  ["font-size", exactly(positive)],
  ["font-weight", /^(?:normal|bold|[1-9]00)$/],
  ["cursor", /^(?:auto|default|pointer|move|not-allowed)$/],
  ["pointer-events", /^(?:auto|none)$/],
  ["box-sizing", /^(?:content-box|border-box)$/],
  [
    "transform",
    exactly(
      `none|translate[XY]?\\(${signed}\\)|translate\\(${signed}, ${signed}\\)|scale\\(${number}\\)|rotate\\(-?[1-9][0-9]{0,3}deg\\)`,
    ),
  ],
  ...["width", "height"].flatMap((name) => [
    [name, exactly(`auto|${positive}`)] as const,
    [`min-${name}`, exactly(positive)] as const,
    [`max-${name}`, exactly(positive)] as const,
  ]),
  ...sides.flatMap((side) => [
    [side, exactly(`auto|${signed}`)] as const,
    [`margin-${side}`, exactly(`auto|${signed}`)] as const,
    [`padding-${side}`, exactly(positive)] as const,
  ]),
]);
/** One to four sides, without a side that serialization would drop. */
const boxSides = (side: string) =>
  exactly(
    `(${side})(?: (?!\\1$)(${side})|(?: (${side})) (?!\\1$)(${side})|(?: (${side})) (${side}) (?!\\5$)(${side}))?`,
  );
const transition = `(?:opacity|transform|color|background-color|width|height) (?!0m?s)${number}m?s(?: (?:linear|ease-in|ease-out|ease-in-out))?`;
const shorthands = new Map<string, RegExp>([
  ["margin", boxSides(`auto|${signed}`)],
  ["padding", boxSides(positive)],
  ["border", exactly(`${number}px (?:solid|dashed|dotted|double) (?:${color})`)],
  ["background", exactly(opaque)],
  [
    "font",
    exactly(`(?:bold )?${positive} (?:serif|sans-serif|monospace|Arial|Helvetica|Georgia|Verdana)`),
  ],
  ["text-align", /^(?:left|right|center|justify)$/],
  ["transition", exactly(`${transition}(?:, ${transition}){0,3}`)],
]);
const customName = /^--[A-Za-z0-9_-]+$/;
const customValue = /^[A-Za-z0-9.%#-]+$/;
// Declarations of one family overlap, or combine when serialized.
const families = new Map<string, string>([
  ...[...shorthands.keys()].map((name) => [name, name] as const),
  ["background-color", "background"],
  ["font-size", "font"],
  ["font-weight", "font"],
  ...sides.flatMap((side) => [
    [side, "inset"] as const,
    [`margin-${side}`, "margin"] as const,
    [`padding-${side}`, "padding"] as const,
  ]),
]);
const entry =
  /[\t\n\f\r ]*([A-Za-z0-9_-]+)[\t\n\f\r ]*:[\t\n\f\r ]*([^\t\n\f\r;:!*{}[\]\\]+?)[\t\n\f\r ]*(?:;[\t\n\f\r ]*|$)/y;
const limit = 16;
const textLimit = 1024;

const isKnown = (name: string) =>
  longhands.has(name) || shorthands.has(name) || customName.test(name);

const hexColor = /#(?:[0-9a-f]{6}|[0-9a-f]{3})(?![0-9A-Za-z])/gi;
const unitlessZero = /(?<![^ ])0(?![^ ])/g;
function decimalColor(hex: string): string {
  const digits = hex.length === 4 ? hex.replace(/[0-9a-f]/gi, "$&$&") : hex;
  const channels = [1, 3, 5].map((start) => Number.parseInt(digits.slice(start, start + 2), 16));
  return `rgb(${channels.join(", ")})`;
}

/** The stored spelling of a value this module recognizes. */
function spelledValue(name: string, value: string): string | undefined {
  const pattern = longhands.get(name) ?? shorthands.get(name);
  if (!pattern) return customName.test(name) && customValue.test(value) ? value : undefined;
  if (pattern.test(value)) return value;
  const stored = value.includes("#")
    ? value.replace(hexColor, decimalColor)
    : value.replace(unitlessZero, "0px");
  return stored !== value && pattern.test(stored) ? stored : undefined;
}

/** The value a lone longhand stores, when it is known without the CSS parser. */
export function independentLonghand(name: string, value: string): string | undefined {
  return longhands.has(name) ? spelledValue(name, value) : undefined;
}

/**
 * The attribute text that a write leaves on a block parsed from `source`; undefined when the block
 * keeps more than that text says.
 */
type Settle = (source: string, write: InlineWrite) => string | undefined;
// What the CSS parser stored for other values: their text, "" when invalid, or null when a lone
// declaration does not tell. The result depends on nothing but the name and value.
const learnedValues = new Map<string, string | null>();
// Flow-relative names pair with physical ones, and a leading hyphen may mark an alias.
const unlearnable = /^-|^all$|(?:^|-)(?:block|inline)(?:-|$)/;
// These values keep a base URL, a pending substitution or more precision than their text.
const contextual =
  /(?:url|image-set|var|env|attr|if|calc|min|max|clamp|round|mod|rem|sin|cos|tan|asin|acos|atan2?|pow|sqrt|hypot|log|exp|abs|sign|random|progress|sibling-[a-z]+)\(|\.[0-9]{5}|[0-9]e[-+]?[0-9]/i;

export function isBalanced(value: string): boolean {
  let rest = value.replace(/"[^"]*"|'[^']*'/g, "");
  // Each pass removes the innermost groups, so nesting depth bounds the passes.
  for (let previous = ""; rest !== previous;) {
    previous = rest;
    rest = rest.replace(/\([^()]*\)/g, "");
  }
  return !/["'()]/.test(rest);
}

function learnedValue(name: string, value: string, settle: Settle): string | undefined {
  if (value.length > 128 || unlearnable.test(name) || contextual.test(value)) return;
  if (!/[^\t\n\f\r ]/.test(value)) return;
  const learned = remembered(learnedValues, `${name}\0${value}`, 1024, () => {
    if (!isBalanced(value)) return null;
    const text = settle("", { name, value, priority: "" });
    if (!text) return text ?? null;
    const prefix = `${name}: `;
    const stored = text.slice(prefix.length, -1);
    return text.startsWith(prefix) && text.endsWith(";") && !stored.includes(";") ? stored : null;
  });
  return learned ?? undefined;
}

let containing: ReadonlyMap<string, ReadonlySet<string>> | undefined;
/** For each property, the shorthands and flow-relative groups it is, belongs to, or shares a longhand with. */
function overlappingShorthands(name: string): ReadonlySet<string> | undefined {
  if (!containing) {
    const table: ReadonlyMap<
      string,
      readonly (readonly string[])[]
    > = require("rundom-css-reference/lib/jsdom/living/css/properties/shorthands.js");
    const result = new Map<string, Set<string>>();
    const add = (key: string, shorthand: string) => {
      const known = result.get(key);
      if (known) known.add(shorthand);
      else result.set(key, new Set([shorthand]));
    };
    for (const [shorthand, groups] of table) {
      if (shorthand === "all") continue;
      add(shorthand, shorthand);
      for (const member of groups.flat()) add(member, shorthand);
    }
    // A flow-relative longhand and its physical counterpart compete by position.
    for (const [group, members] of logicalGroups)
      for (const member of members.flat()) add(member, `flow-relative ${group}`);
    for (const [shorthand, groups] of table)
      if (shorthand !== "all")
        for (const member of groups.flat())
          for (const other of result.get(member) ?? []) add(shorthand, other);
    containing = result;
  }
  return containing.get(name);
}

function overlaps(name: string, other: string): boolean {
  const own = overlappingShorthands(name);
  const others = overlappingShorthands(other);
  if (own && others) for (const shorthand of own) if (others.has(shorthand)) return true;
  return false;
}

const isShorthand = (name: string) =>
  shorthands.has(name) || (!isKnown(name) && !!overlappingShorthands(name)?.has(name));

/** Whether `name` can join the entries without overlapping them or completing a shorthand. */
function isIndependent(entries: InlineBlock["entries"], name: string): boolean {
  const family = families.get(name);
  const known = isKnown(name);
  let related = 0;
  for (const [other] of entries) {
    if (!known || !isKnown(other)) {
      if (overlaps(name, other)) return false;
      continue;
    }
    if (!family || families.get(other) !== family) continue;
    if (shorthands.has(other) || shorthands.has(name) || ++related === 3) return false;
  }
  return true;
}

function blockOf(entries: InlineBlock["entries"]): InlineBlock {
  let text = "";
  let hasShorthand = false;
  let isSpelled = true;
  for (const [name, value] of entries) {
    text += (text ? " " : "") + name + ": " + value + ";";
    hasShorthand ||= isShorthand(name);
    isSpelled &&= spelledValue(name, value) === value;
  }
  return { text, entries, hasShorthand, isSpelled };
}

// Script usually reads or writes one declaration several times in a row.
let recentSource = "";
let recentBlock: InlineBlock | undefined = empty;

/**
 * Parses a bounded list of independent declarations. Other inputs retain the full CSSOM parser.
 * Without `settle`, only values this module spells itself are recognized.
 */
export function parseInlineBlock(source: string, settle?: Settle): InlineBlock | undefined {
  if (source === recentSource && (recentBlock || !settle)) return recentBlock;
  if (source.length > textLimit) return;
  recentSource = source;
  return (recentBlock = readBlock(source, settle));
}

function readBlock(source: string, settle: Settle | undefined): InlineBlock | undefined {
  const entries: [string, string][] = [];
  let cursor = 0;
  while (cursor < source.length && entries.length < limit) {
    entry.lastIndex = cursor;
    const match = entry.exec(source);
    if (!match) return;
    const [, name, value] = match;
    if (!name || !value) return;
    const stored = spelledValue(name, value) ?? (settle && learnedValue(name, value, settle));
    if (!stored) return;
    if (entries.some(([key]) => key === name) || !isIndependent(entries, name)) return;
    entries.push([name, stored]);
    cursor = entry.lastIndex;
  }
  return cursor === source.length ? blockOf(entries) : undefined;
}

/** Resolves a specified declaration, including its empty value when absent. */
function inlineValue(block: InlineBlock, name: string): string | undefined {
  const own = block.entries.find(([key]) => key === name);
  if (own) return own[1];
  if (!isKnown(name)) return block.entries.length ? undefined : "";
  const family = families.get(name);
  // A related declaration may supply a part of this one.
  const isRelated = ([other]: readonly [string, string]) =>
    isKnown(other) ? !!family && families.get(other) === family : overlaps(name, other);
  return block.entries.some(isRelated) ? undefined : "";
}

/** Applies a supported update in declaration order. Undefined delegates the whole write to CSSOM. */
function updateInlineBlock(input: {
  block: InlineBlock;
  name: string;
  value: unknown;
  settle: Settle;
}): InlineBlock | undefined {
  const { block, name, value, settle } = input;
  if (typeof value !== "string") return;
  const index = block.entries.findIndex(([key]) => key === name);
  if (!value) {
    if (index >= 0) return blockOf(block.entries.toSpliced(index, 1));
    return inlineValue(block, name) === undefined ? undefined : block;
  }
  const stored = spelledValue(name, value) ?? learnedValue(name, value, settle);
  if (stored === undefined) return;
  // An invalid value leaves the block as it is.
  if (!stored || (index >= 0 && block.entries[index]?.[1] === stored)) return block;
  if (index >= 0) return blockOf(block.entries.with(index, [name, stored]));
  if (block.entries.length === limit || !isIndependent(block.entries, name)) return;
  return blockOf([...block.entries, [name, stored]]);
}

export type InlineWrite = { name: string; value: string; priority: string };

type InlineAccess<Node> = {
  /** The style attribute's text; undefined while the full declaration holds more than it. */
  source(node: Node): string | undefined;
  /** The style attribute's text, whatever the full declaration holds. */
  attribute(node: Node): string;
  update(node: Node, text: string): void;
  settle: Settle;
  /** jsdom's own declaration block, which answers everything this module does not. */
  block(node: Node): ReferenceBlock;
  /** Applies one write to that block. */
  assign(node: Node, write: InlineWrite): void;
  /** Replaces that block as assigning `cssText` does. */
  replace(node: Node, text: string): void;
};
type ReferenceBlock = {
  readonly cssText: string;
  readonly length: number;
  item(index: number): string;
  getPropertyValue(name: string): string;
  getPropertyPriority(name: string): string;
  removeProperty(name: string): string;
};

// Components write the same declarations onto the same blocks for every instance they render, so
// the outcome of a write is remembered by the text it starts from. A write is worked out on its
// second appearance, which keeps values that never recur (animated lengths) on the full declaration.
const seenOnce = 0;
const keepsMore = 1;
type Outcome = string | typeof seenOnce | typeof keepsMore;
const outcomes = new Map<string, Outcome>();
const outcomeLimit = 2048;
// These resolve against the document's base URL at the time of the write, also through a variable.
const baseDependent =
  /(?:url|image-set|src)\(|(?:background|image|mask|cursor|content|filter|list-style|clip-path|shape|offset|marker|fill|stroke)[a-z-]*: [^;]*var\(/i;

/** A live inline declaration backed by its element's attribute until an operation needs jsdom's block. */
export class InlineDeclaration<Node> implements DeclarationImplementation {
  readonly [index: number]: string | undefined;
  constructor(
    private readonly node: Node,
    private readonly access: InlineAccess<Node>,
  ) {}
  private block(): InlineBlock | undefined {
    const source = this.access.source(this.node);
    return source === undefined ? undefined : parseInlineBlock(source, this.access.settle);
  }
  private full(): ReferenceBlock {
    return this.access.block(this.node);
  }
  materialize(): DeclarationImplementation {
    return this;
  }
  get _length(): number {
    const block = this.block();
    return block && !block.hasShorthand ? block.entries.length : this.full().length;
  }
  item(index: number): string | undefined {
    const block = this.block();
    if (block && !block.hasShorthand) return block.entries[index]?.[0];
    return this.full().item(index) || undefined;
  }
  get cssText(): string {
    return this.block()?.text ?? this.full().cssText;
  }
  set cssText(value: string) {
    const block = parseInlineBlock(value, this.access.settle);
    if (block) this.access.update(this.node, block.text);
    else this.access.replace(this.node, value);
  }
  get parentRule(): null {
    return null;
  }
  read(name: string): string {
    return this.known(name) ?? this.full().getPropertyValue(name);
  }
  private known(name: string): string | undefined {
    const source = this.access.source(this.node);
    if (source === undefined) return;
    if (
      /^(?:display|color|position|visibility)$/.test(name) &&
      (!source ||
        (!source.includes("\\") && !/all/i.test(source) && !source.toLowerCase().includes(name)))
    )
      return "";
    const block = parseInlineBlock(source, this.access.settle);
    return block && inlineValue(block, name);
  }
  /** Assigns a property as `style.name = value` does; false when `value` is not converted yet. */
  write(name: string, value: unknown): boolean {
    if (typeof value !== "string") return false;
    this.setProperty(name, value);
    return true;
  }
  private edit(name: string, value: string): boolean {
    const block = this.block();
    if (!block) return false;
    const next = updateInlineBlock({ block, name, value, settle: this.access.settle });
    if (next === undefined) return false;
    if (next !== block) {
      this.access.update(this.node, next.text);
      recentSource = next.text;
      recentBlock = next;
    }
    return true;
  }
  /** Repeats a write whose outcome is known from another element or an earlier render. */
  private replay(write: InlineWrite): boolean {
    const { name, value, priority } = write;
    const { attribute, settle, source, update } = this.access;
    const before = attribute(this.node);
    if (before.length + value.length > textLimit) return false;
    if (baseDependent.test(before) || baseDependent.test(`${name}: ${value}`)) return false;
    const key = `${name}\0${priority}\0${value}\0${before}`;
    let outcome = outcomes.get(key);
    if (outcome === undefined) {
      remembered<Outcome>(outcomes, key, outcomeLimit, () => seenOnce);
      return false;
    }
    if (outcome === keepsMore || source(this.node) === undefined) return false;
    if (outcome === seenOnce) {
      outcome = settle(before, write) ?? keepsMore;
      outcomes.set(key, outcome);
      if (outcome === keepsMore) return false;
    }
    if (outcome !== before) update(this.node, outcome);
    return true;
  }
  getPropertyValue(name: string): string {
    return this.read(name);
  }
  getPropertyPriority(name: string): string {
    return this.block() ? "" : this.full().getPropertyPriority(name);
  }
  setProperty(name: string, value: string, priority = ""): void {
    if (!priority && this.edit(name, value)) return;
    const write = { name, value, priority };
    if (!this.replay(write)) this.access.assign(this.node, write);
  }
  removeProperty(name: string): string {
    const previous = this.known(name);
    return previous !== undefined && this.edit(name, "")
      ? previous
      : this.full().removeProperty(name);
  }
}
