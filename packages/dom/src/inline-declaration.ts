// Recognizes common inline declarations whose serialized spelling is known without the CSS parser.
import type { DeclarationImplementation } from "./css-declaration-view.js";

type InlineBlock = {
  readonly text: string;
  readonly entries: readonly (readonly [name: string, value: string])[];
  /** Whether an entry stands for several longhands, which only the full CSSOM can enumerate. */
  readonly hasShorthand: boolean;
};

const empty: InlineBlock = { text: "", entries: [], hasShorthand: false };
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
  ...["width", "height", "block-size", "inline-size"].flatMap((name) => [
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
  /[\t\n\f\r ]*([A-Za-z0-9_-]+)[\t\n\f\r ]*:[\t\n\f\r ]*([A-Za-z0-9.%#(), -]*[A-Za-z0-9%)-])[\t\n\f\r ]*(?:;[\t\n\f\r ]*|$)/y;
const limit = 8;

const isKnown = (name: string) =>
  longhands.has(name) || shorthands.has(name) || customName.test(name);

const hexColor = /#(?:[0-9a-f]{6}|[0-9a-f]{3})(?![0-9A-Za-z])/gi;
const unitlessZero = /(?<![^ ])0(?![^ ])/g;
function decimalColor(hex: string): string {
  const digits = hex.length === 4 ? hex.replace(/[0-9a-f]/gi, "$&$&") : hex;
  const channels = [1, 3, 5].map((start) => Number.parseInt(digits.slice(start, start + 2), 16));
  return `rgb(${channels.join(", ")})`;
}

/** The stored spelling of a supported value, or undefined when only the CSS parser can tell. */
function storedValue(name: string, value: string): string | undefined {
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
  return longhands.has(name) ? storedValue(name, value) : undefined;
}

/** Whether `name` can join the entries without overlapping them or completing a shorthand. */
function isIndependent(entries: InlineBlock["entries"], name: string): boolean {
  const family = families.get(name);
  if (!family) return true;
  let related = 0;
  for (const [other] of entries) {
    if (families.get(other) !== family) continue;
    if (shorthands.has(other) || shorthands.has(name) || ++related === 3) return false;
  }
  return true;
}

function blockOf(entries: InlineBlock["entries"]): InlineBlock {
  let text = "";
  let hasShorthand = false;
  for (const [name, value] of entries) {
    text += (text ? " " : "") + name + ": " + value + ";";
    hasShorthand ||= shorthands.has(name);
  }
  return { text, entries, hasShorthand };
}

// Script usually reads or writes one declaration several times in a row.
let recentSource = "";
let recentBlock: InlineBlock | undefined = empty;

/** Parses a bounded list of independent declarations. Other inputs retain the full CSSOM parser. */
export function parseInlineBlock(source: string): InlineBlock | undefined {
  if (source === recentSource) return recentBlock;
  if (source.length > 384) return;
  recentSource = source;
  return (recentBlock = readBlock(source));
}

function readBlock(source: string): InlineBlock | undefined {
  const entries: [string, string][] = [];
  let cursor = 0;
  while (cursor < source.length && entries.length < limit) {
    entry.lastIndex = cursor;
    const match = entry.exec(source);
    if (!match) return;
    const [, name, value] = match;
    const stored = name && value && storedValue(name, value);
    if (!name || !stored) return;
    if (entries.some(([key]) => key === name) || !isIndependent(entries, name)) return;
    entries.push([name, stored]);
    cursor = entry.lastIndex;
  }
  return cursor === source.length ? blockOf(entries) : undefined;
}

/** Resolves a specified declaration, including its empty value when absent. */
function inlineValue(block: InlineBlock, name: string): string | undefined {
  if (!isKnown(name)) return;
  const own = block.entries.find(([key]) => key === name);
  if (own) return own[1];
  const family = families.get(name);
  // A related declaration may supply a part of this one.
  if (family && block.entries.some(([key]) => families.get(key) === family)) return;
  return "";
}

/** Applies a supported update in declaration order. Undefined delegates the whole write to CSSOM. */
function updateInlineBlock(
  block: InlineBlock,
  name: string,
  value: unknown,
): InlineBlock | undefined {
  if (typeof value !== "string" || !isKnown(name)) return;
  const stored = value && storedValue(name, value);
  if (stored === undefined) return;
  const index = block.entries.findIndex(([key]) => key === name);
  if (index >= 0) {
    if (block.entries[index]?.[1] === stored) return block;
    const entries = stored
      ? block.entries.with(index, [name, stored])
      : block.entries.toSpliced(index, 1);
    return blockOf(entries);
  }
  if (!stored) return inlineValue(block, name) === undefined ? undefined : block;
  if (block.entries.length === limit || !isIndependent(block.entries, name)) return;
  return blockOf([...block.entries, [name, stored]]);
}

type InlineAccess<Node> = {
  source(node: Node): string | undefined;
  update(node: Node, text: string): void;
  materialize(node: Node): DeclarationImplementation;
};

/** A live inline declaration backed by its element's attribute until an operation needs full CSSOM. */
export class InlineDeclaration<Node> implements DeclarationImplementation {
  readonly [index: number]: string | undefined;
  constructor(
    private readonly node: Node,
    private readonly access: InlineAccess<Node>,
  ) {}
  private block(): InlineBlock | undefined {
    const source = this.access.source(this.node);
    return source === undefined ? undefined : parseInlineBlock(source);
  }
  materialize(): DeclarationImplementation {
    return this.access.materialize(this.node);
  }
  get _length(): number {
    const block = this.block();
    if (block && !block.hasShorthand) return block.entries.length;
    const style = this.materialize();
    return style.publicNames?.()?.length ?? style._length;
  }
  item(index: number): string | undefined {
    const block = this.block();
    if (block && !block.hasShorthand) return block.entries[index]?.[0];
    const style = this.materialize();
    const names = style.publicNames?.();
    return names ? names[index] : style[index];
  }
  get cssText(): string {
    return this.block()?.text ?? this.materialize().cssText;
  }
  set cssText(value: string) {
    const block = this.access.source(this.node) !== undefined && parseInlineBlock(value);
    if (block) this.access.update(this.node, block.text);
    else this.materialize().cssText = value;
  }
  get parentRule(): null {
    return null;
  }
  read(name: string): string | undefined {
    const source = this.access.source(this.node);
    if (source === undefined) return;
    if (
      /^(?:display|color|position|visibility)$/.test(name) &&
      (!source ||
        (!source.includes("\\") && !/all/i.test(source) && !source.toLowerCase().includes(name)))
    )
      return "";
    const block = parseInlineBlock(source);
    return block && inlineValue(block, name);
  }
  write(name: string, value: unknown): boolean {
    const block = this.block();
    if (!block) return false;
    const next = updateInlineBlock(block, name, value);
    if (next === undefined) return false;
    if (next !== block) {
      this.access.update(this.node, next.text);
      recentSource = next.text;
      recentBlock = next;
    }
    return true;
  }
  getPropertyValue(name: string): string {
    return this.read(name) ?? this.materialize().getPropertyValue(name);
  }
  getPropertyPriority(name: string): string {
    return this.block() ? "" : this.materialize().getPropertyPriority(name);
  }
  setProperty(name: string, value: string, priority = ""): void {
    if (priority || !this.write(name, value)) this.materialize().setProperty(name, value, priority);
  }
  removeProperty(name: string): string {
    const previous = this.read(name);
    return previous !== undefined && this.write(name, "")
      ? previous
      : this.materialize().removeProperty(name);
  }
}
