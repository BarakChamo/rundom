// Serializes the declaration values common stylesheets use exactly as the pinned reference grammar does, so they never load the reference engine.
// Every function returns undefined to decline; callers then use the reference grammar. Admitted
// shapes and every table here are compared with the reference engine by css-direct-values.test.ts.

/** The reference serializes numbers to six significant digits. */
function serializeNumber(value: number): string {
  return `${Number(value.toPrecision(6))}`;
}

const number = String.raw`[+-]?(?:\d{0,9}\.\d{1,9}|\d{1,9})(?:e[+-]?\d{1,2})?`;
const dimension = new RegExp(`^(${number})(px|em|rem|%|vh|vw)?$`, "i");
const time = new RegExp(`^(${number})(s|ms)$`);

type Accepts = {
  readonly negative: boolean;
  readonly percent: boolean;
  readonly unitless: boolean;
};
const length: Accepts = { negative: true, percent: true, unitless: false };
const nonNegative: Accepts = { negative: false, percent: true, unitless: false };
const negativeLength: Accepts = { negative: true, percent: false, unitless: false };
const nonNegativeLength: Accepts = { negative: false, percent: false, unitless: false };
const dimensionProperties = new Map<string, Accepts>([
  ["font-size", nonNegative],
  ["letter-spacing", { negative: true, percent: false, unitless: false }],
  ["line-height", { negative: false, percent: true, unitless: true }],
  ["width", nonNegative],
  ["height", nonNegative],
  ["min-width", nonNegative],
  ["min-height", nonNegative],
  ["margin-top", length],
  ["margin-right", length],
  ["margin-bottom", length],
  ["margin-left", length],
  ["padding-top", nonNegative],
  ["padding-right", nonNegative],
  ["padding-bottom", nonNegative],
  ["padding-left", nonNegative],
]);

/** Serializes one length or percentage (or a number where `accepts.unitless`). */
function serializeDimension(text: string, accepts: Accepts): string | undefined {
  const match = dimension.exec(text);
  if (!match) return undefined;
  const value = Number(match[1]);
  const unit = match[2]?.toLowerCase();
  if ((!accepts.negative && value < 0) || Object.is(value, -0)) return undefined;
  if (unit === "%" && !accepts.percent) return undefined;
  if (unit === undefined) {
    if (accepts.unitless) return serializeNumber(value);
    return value === 0 ? "0px" : undefined;
  }
  return serializeNumber(value) + unit;
}

const calcTerm = `(${number})(px|em|rem|%|vh|vw)`;
const calcSum = new RegExp(`^calc\\(${calcTerm} ([+-]) ${calcTerm}\\)$`);

/** A calc() sum of two different units, which the reference sorts: the percentage, then by unit name. */
function serializeSum(text: string): string | undefined {
  const match = calcSum.exec(text);
  if (!match || match[2] === match[5]) return undefined;
  const left = { value: Number(match[1]), unit: match[2]! };
  const right = { value: Number(match[3] + "1") * Number(match[4]), unit: match[5]! };
  const isSorted = left.unit === "%" || (right.unit !== "%" && left.unit < right.unit);
  const [first, second] = isSorted ? [left, right] : [right, left];
  const sign = second.value < 0 ? "-" : "+";
  return `calc(${serializeNumber(first.value)}${first.unit} ${sign} ${serializeNumber(Math.abs(second.value))}${second.unit})`;
}

/** The reference's CSS-wide keywords (the grammar of `all`); css-direct-values.test.ts compares them. */
export const cssWideKeywords: ReadonlySet<string> = new Set([
  "initial",
  "inherit",
  "unset",
  "revert",
  "revert-layer",
  "revert-rule",
]);
/** The reference's <generic-font-complete> and <generic-font-incomplete> keywords, compared likewise. */
export const genericFamilies: ReadonlySet<string> = new Set([
  "serif",
  "sans-serif",
  "system-ui",
  "cursive",
  "fantasy",
  "math",
  "monospace",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
]);
/** The CSS-wide keywords plus "default", which no family name or custom identifier can be. */
export const reservedWords: ReadonlySet<string> = new Set(["default", ...cssWideKeywords]);
const familyWord = /^-?[a-zA-Z_][\w-]*$/;
const quotedFamily = /^(?:"([\x20\x21\x23-\x5b\x5d-\x7e]*)"|'([\x20-\x26\x28-\x5b\x5d-\x7e]*)')$/;

function serializeFamily(text: string): string | undefined {
  const quoted = quotedFamily.exec(text);
  if (quoted) {
    const name = quoted[1] ?? quoted[2] ?? "";
    const words = name.split(" ");
    // A word that is not plainly an identifier may serialize either way; leave it to the grammar.
    if (words.some((word) => word !== "" && !familyWord.test(word))) return undefined;
    const bare =
      !genericFamilies.has(words[0]!.toLowerCase()) &&
      (words.length > 1 || !reservedWords.has(words[0]!.toLowerCase())) &&
      words.every((word) => word !== "");
    return bare ? name : `"${name.replaceAll('"', '\\"')}"`;
  }
  const words = text.split(/[ \t\n]+/);
  if (!words.every((word) => familyWord.test(word))) return undefined;
  const first = words[0]!.toLowerCase();
  if (words.length === 1 && genericFamilies.has(first)) return first;
  if (words.some((word) => genericFamilies.has(word.toLowerCase()))) return undefined;
  if (words.some((word) => reservedWords.has(word.toLowerCase()))) return undefined;
  return words.join(" ");
}

function serializeFamilyList(value: string): string | undefined {
  const families: string[] = [];
  for (const part of value.split(",")) {
    const family = serializeFamily(part.trim());
    if (family === undefined) return undefined;
    families.push(family);
  }
  return families.join(", ");
}

// Limit the literal path to integer channels and alpha precision with identical
// specified and computed serialization in the CSS value implementation.
const absoluteRGB =
  /^rgb(a?)\((0|[1-9]\d{0,2}), ?(0|[1-9]\d{0,2}), ?(0|[1-9]\d{0,2})(?:, ?(0(?:\.\d{1,3})?|1))?\)$/;

/** Serializes an integer-channel rgb()/rgba() literal, or returns undefined to decline. */
export function serializeRGB(value: string): string | undefined {
  if (!value.startsWith("rgb")) return;
  const match = absoluteRGB.exec(value);
  if (!match || match[0] !== value || !!match[1] !== (match[5] !== undefined)) return;
  if (Number(match[2]) > 255 || Number(match[3]) > 255 || Number(match[4]) > 255) return;
  const channels = `${match[2]}, ${match[3]}, ${match[4]}`;
  const alpha = Number(match[5] ?? 1);
  return alpha === 1 ? `rgb(${channels})` : `rgba(${channels}, ${alpha})`;
}

// A string of printable ASCII without quotes or backslashes, which the reference reprints in double quotes.
const plainString =
  /^(?:"([\x20\x21\x23-\x26\x28-\x5b\x5d-\x7e]*)"|'([\x20\x21\x23-\x26\x28-\x5b\x5d-\x7e]*)')$/;

function serializeContent(value: string): string | undefined {
  if (value === "none" || value === "normal") return value;
  const quoted = plainString.exec(value);
  return quoted ? `"${quoted[1] ?? quoted[2]}"` : undefined;
}

const plainURL = /^[\x21\x23-\x26\x2a-\x5b\x5d-\x7e]+$/;

/** One url() without escapes, which the reference reprints with a double-quoted address. */
function serializeURL(value: string): string | undefined {
  const address = /^url\((.+)\)$/.exec(value)?.[1];
  if (address === undefined) return undefined;
  if (plainURL.test(address)) return `url("${address}")`;
  const quoted = plainString.exec(address);
  return quoted ? `url("${quoted[1] ?? quoted[2]}")` : undefined;
}

// Keyword-only values the reference reprints as written.
const keywordValues = new Map<string, ReadonlySet<string>>([
  ["text-transform", new Set(["none", "uppercase", "lowercase", "capitalize"])],
  ["text-decoration-line", new Set(["none", "underline", "overline", "line-through"])],
  [
    "display",
    new Set(
      "-webkit-box -webkit-inline-box -webkit-flex -webkit-inline-flex -ms-inline-flexbox -ms-grid -ms-inline-grid".split(
        " ",
      ),
    ),
  ],
  ["background-size", new Set(["auto", "cover", "contain"])],
]);

/** A clip rectangle of lengths and `auto`, whose commas are all present or all absent. */
function serializeClip(value: string): string | undefined {
  const separator = value.includes(",") ? "," : " ";
  const sides = /^rect\(([^()]*)\)$/.exec(value)?.[1]?.split(separator);
  if (sides?.length !== 4) return undefined;
  const served: string[] = [];
  for (const side of sides) {
    const text = side.trim();
    const length = text === "auto" ? text : serializeDimension(text, negativeLength);
    if (length === undefined) return undefined;
    served.push(length);
  }
  return `rect(${served.join(separator === "," ? ", " : " ")})`;
}

const timeLists = new Map([
  ["transition-duration", false],
  ["transition-delay", true],
  ["animation-duration", false],
  ["animation-delay", true],
]);
function serializeList(
  value: string,
  serialize: (text: string) => string | undefined,
): string | undefined {
  const parts = value.split(",").map((part) => serialize(part.trim()));
  return parts.includes(undefined) ? undefined : parts.join(", ");
}

/** Returns the reference's specified serialization of a declaration value, or undefined to decline. */
export function directSpecifiedValue(name: string, value: string): string | undefined {
  if (keywordValues.get(name)?.has(value)) return value;
  if (name === "font-family") return serializeFamilyList(value);
  if (name === "content") return serializeContent(value);
  if (name === "background-image") return serializeURL(value);
  // Emotion's prefixer writes flex-grow under this legacy name too.
  if (name === "-webkit-box-flex") return serializeFactor(value);
  if (name === "transition-timing-function" || name === "animation-timing-function")
    return directEasingList(value);
  if (name === "clip") return serializeClip(value);
  const negative = timeLists.get(name);
  if (negative !== undefined) return serializeList(value, (text) => serializeTime(text, negative));
  if (name === "transition-property")
    return serializeList(value, (text) =>
      text === "all" || (transitionName.test(text) && !reservedTransitionNames.has(text))
        ? text
        : undefined,
    );
  if (name === "transition-behavior")
    return serializeList(value, (text) =>
      text === "normal" || text === "allow-discrete" ? text : undefined,
    );
  const accepts = dimensionProperties.get(name);
  return accepts && (serializeDimension(value, accepts) ?? serializeSum(value));
}

const radiusLonghands = [
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
] as const;

/** Mirrors the reference's side simplification: drop each side equal to its opposite. */
function simplifySides(sides: readonly string[]): string {
  const kept = [...sides];
  for (let index = kept.length - 1; index > 0; index--) {
    if (kept[index] !== (kept[index - 2] ?? kept[0])) break;
    kept.pop();
  }
  return kept.join(" ");
}

export type DirectExpansion = {
  text: string;
  entries: [string, string][];
  /** For background, the layer's position and repeat as the reference serializes them. */
  background?: { position: string; repeat: string };
};

function expandBorderRadius(value: string): DirectExpansion | undefined {
  const parts = value.trim().split(/[ \t\n]+/);
  if (parts.length > 4) return undefined;
  const sides: string[] = [];
  for (const part of parts) {
    const side = serializeDimension(part, nonNegative);
    if (side === undefined) return undefined;
    sides.push(side);
  }
  const [top = "", right = top, bottom = top, left = right] = sides;
  const corners = [top, right, bottom, left];
  return {
    text: simplifySides(corners),
    entries: radiusLonghands.map((name, index) => [name, corners[index]!]),
  };
}

const easingKeywords = new Set(["ease", "linear", "ease-in", "ease-out", "ease-in-out"]);
// Transition property names that the shorthand grammar or its serializer treats specially.
const reservedTransitionNames = new Set([
  ...reservedWords,
  "none",
  "all",
  "normal",
  "allow-discrete",
  "step-start",
  "step-end",
  ...easingKeywords,
]);
const transitionName = /^[a-z][a-z-]*$/;
const cubicBezier = new RegExp(
  `^cubic-bezier\\(\\s*(${number})\\s*,\\s*(${number})\\s*,\\s*(${number})\\s*,\\s*(${number})\\s*\\)$`,
);

function serializeTime(text: string | undefined, negative: boolean): string | undefined {
  const match = text === undefined ? undefined : time.exec(text);
  if (!match) return undefined;
  const value = Number(match[1]);
  if ((!negative && value < 0) || Object.is(value, -0)) return undefined;
  return serializeNumber(value) + match[2];
}

function serializeEasing(text: string): string | undefined {
  if (easingKeywords.has(text)) return text;
  const curve = cubicBezier.exec(text);
  if (!curve) return undefined;
  const points = curve.slice(1, 5).map(Number);
  if (points[0]! < 0 || points[0]! > 1 || points[2]! < 0 || points[2]! > 1) return undefined;
  return `cubic-bezier(${points.map(serializeNumber).join(", ")})`;
}

/** Serializes a list of easing keywords and cubic-bezier() curves, or returns undefined to decline. */
export function directEasingList(value: string): string | undefined {
  const easings: string[] = [];
  for (const part of value.split(/,(?![^(]*\))/)) {
    const easing = serializeEasing(part.trim());
    if (easing === undefined) return undefined;
    easings.push(easing);
  }
  return easings.join(", ");
}

/** Reads `<property>? <duration>? <easing>? <delay>?` in that order; other orders decline. */
function readTransition(layer: string): [string, string, string, string, string] | undefined {
  const tokens = layer.trim().match(/cubic-bezier\([^)]*\)|[^ \t\n]+/g) ?? [];
  let at = 0;
  let property = "all";
  const first = tokens[0];
  if (first !== undefined && transitionName.test(first) && !first.startsWith("cubic-bezier(")) {
    if (first !== "all" && first !== "none" && reservedTransitionNames.has(first)) return undefined;
    property = first;
    at++;
  }
  let duration = "0s";
  let easing = "ease";
  let delay = "0s";
  if (at < tokens.length) {
    const parsed = serializeTime(tokens[at], false);
    if (parsed === undefined) return undefined;
    duration = parsed;
    at++;
  }
  if (at < tokens.length && !time.test(tokens[at]!)) {
    const parsed = serializeEasing(tokens[at]!);
    if (parsed === undefined) return undefined;
    easing = parsed;
    at++;
  }
  if (at < tokens.length) {
    const parsed = serializeTime(tokens[at], true);
    if (parsed === undefined) return undefined;
    delay = parsed;
    at++;
  }
  if (at !== tokens.length || tokens.length === 0) return undefined;
  return [duration, easing, delay, "normal", property];
}

const transitionLonghands = [
  "transition-duration",
  "transition-timing-function",
  "transition-delay",
  "transition-behavior",
  "transition-property",
] as const;
const transitionInitials = ["0s", "ease", "0s", "normal", "all"] as const;

function expandTransition(value: string): DirectExpansion | undefined {
  const layers: [string, string, string, string, string][] = [];
  // Commas inside cubic-bezier() do not separate layers.
  for (const text of value.split(/,(?![^(]*\))/)) {
    const layer = readTransition(text);
    if (!layer) return undefined;
    layers.push(layer);
  }
  return {
    text: representTransition(layers),
    entries: transitionLonghands.map((name, index) => [
      name,
      layers.map((layer) => layer[index]).join(", "),
    ]),
  };
}

/** The reference's representTransition: the property name leads unless the delay is kept. */
function representTransition(layers: readonly (readonly string[])[]): string {
  return layers
    .map((values) => {
      const order = [4, 0, 1, 2, 3];
      const components = order
        .filter(
          (component) =>
            (component === 0 && values[2] !== "0s") ||
            values[component] !== transitionInitials[component],
        )
        .map((component) => values[component]);
      return components.length ? components.join(" ") : "all";
    })
    .join(", ");
}

/** Accepts one serialized longhand component exactly as the reference would print it. */
const transitionComponent: readonly ((text: string) => boolean)[] = [
  (text) => serializeTime(text, false) === text,
  (text) => directEasingList(text) === text,
  (text) => serializeTime(text, true) === text,
  (text) => text === "normal",
  (text) => transitionName.test(text) && !reservedTransitionNames.has(text),
];

function serializeTransition(read: (name: string) => string): string | undefined {
  const lists = transitionLonghands.map((name) => read(name).split(/,(?![^(]*\))/));
  const count = lists[0]!.length;
  if (lists.some((list) => list.length !== count)) return undefined;
  const layers: string[][] = [];
  for (let index = 0; index < count; index++) {
    const layer = lists.map((list) => list[index]!.trim());
    if (!layer.every((text, component) => transitionComponent[component]!(text))) return undefined;
    layers.push(layer);
  }
  return representTransition(layers);
}

/**
 * Serializes a shorthand from its stored longhand texts as the reference does, or returns
 * undefined to decline. `read` returns each longhand's (non-empty) text.
 */
export function directShorthand(name: string, read: (name: string) => string): string | undefined {
  if (name === "transition") return serializeTransition(read);
  if (name !== "border-radius") return roundTripShorthand(name, read);
  const corners = radiusLonghands.map(read);
  if (!corners.every((corner) => serializeDimension(corner, nonNegative) === corner))
    return undefined;
  return simplifySides(corners);
}

const textAligns = new Set(["left", "right", "center", "justify", "start", "end"]);
// white-space keyword to its white-space-collapse and text-wrap-mode longhands.
const whiteSpaces = new Map([
  ["normal", ["collapse", "wrap"]],
  ["nowrap", ["collapse", "nowrap"]],
  ["pre", ["preserve", "nowrap"]],
  ["pre-wrap", ["preserve", "wrap"]],
  ["pre-line", ["preserve-breaks", "wrap"]],
  ["break-spaces", ["break-spaces", "wrap"]],
]);
const alignmentBaselines = new Set(["baseline", "middle", "text-top", "text-bottom"]);
const baselineShifts = new Set(["top", "bottom", "sub", "super"]);
const overflows = new Set(["visible", "hidden", "clip", "scroll", "auto"]);
// Keywords both align-items and justify-items accept.
const placeKeywords = new Set([
  "normal",
  "stretch",
  "center",
  "start",
  "end",
  "flex-start",
  "flex-end",
  "baseline",
]);
// Common values the reference grammar rejects, so asking about them need not load it.
const invalidValues = new Map([
  ["display", new Set(["-ms-flexbox"])],
  ["alignment-baseline", new Set(["auto"])],
  ["zoom", new Set(["reset"])],
]);

/** Whether the reference grammar is known to reject a declaration value. */
export function directlyInvalid(name: string, value: string): boolean {
  return invalidValues.get(name)?.has(value) ?? false;
}

// One background layer's repeat keyword to its two axes.
const backgroundRepeats = new Map([
  ...["repeat", "no-repeat", "space", "round"].map((word) => [word, [word, word]] as const),
  ["repeat-x", ["repeat", "no-repeat"]],
  ["repeat-y", ["no-repeat", "repeat"]],
]);
const decorationLines = new Set(["none", "underline", "overline", "line-through"]);
const flexNumber = new RegExp(`^${number}$`);

/** A non-negative flex factor in the reference's spelling. */
function serializeFactor(text: string | undefined): string | undefined {
  if (text === undefined || !flexNumber.test(text)) return undefined;
  const value = Number(text);
  return value < 0 || Object.is(value, -0) ? undefined : serializeNumber(value);
}

/** A flex basis: auto or a non-negative length with a unit (a unitless zero declines). */
function serializeBasis(text: string | undefined): string | undefined {
  if (text === "auto") return text;
  return text === undefined || !/[a-z%]$/i.test(text)
    ? undefined
    : serializeDimension(text, nonNegative);
}

function expandFlex(parts: readonly string[]): DirectExpansion | undefined {
  const [first, second, third] = parts;
  if (parts.length === 1 && first === "none")
    return {
      text: "0 0 auto",
      entries: [
        ["flex-basis", "auto"],
        ["flex-grow", "0"],
        ["flex-shrink", "0"],
      ],
    };
  let grow: string | undefined = "1";
  let shrink: string | undefined = "1";
  let basis: string | undefined = "0%";
  if (parts.length === 1 && first === "auto") basis = "auto";
  else if (parts.length === 1) {
    grow = serializeFactor(first);
    if (grow === undefined) [grow, basis] = ["1", serializeBasis(first)];
  } else if (parts.length === 2) {
    grow = serializeFactor(first);
    shrink = serializeFactor(second);
    if (shrink === undefined) [shrink, basis] = ["1", serializeBasis(second)];
  } else if (parts.length === 3)
    [grow, shrink, basis] = [
      serializeFactor(first),
      serializeFactor(second),
      serializeBasis(third),
    ];
  else return undefined;
  if (grow === undefined || shrink === undefined || basis === undefined) return undefined;
  return {
    text: `${grow} ${shrink} ${basis}`,
    entries: [
      ["flex-grow", grow],
      ["flex-shrink", shrink],
      ["flex-basis", basis],
    ],
  };
}

/** One to `limit` space-separated components, each served by `serialize`. */
function components(
  value: string,
  limit: number,
  serialize: (text: string) => string | undefined,
): string[] | undefined {
  const parts = value.split(" ");
  if (parts.length > limit) return undefined;
  const served: string[] = [];
  for (const part of parts) {
    const text = serialize(part);
    if (text === undefined) return undefined;
    served.push(text);
  }
  return served;
}

function expandKeywordShorthand(name: string, value: string): DirectExpansion | undefined {
  if (name === "text-align" && textAligns.has(value))
    return {
      text: value,
      entries: [
        ["text-align-all", value],
        ["text-align-last", "auto"],
      ],
    };
  const whiteSpace = name === "white-space" ? whiteSpaces.get(value) : undefined;
  if (whiteSpace)
    return {
      text: value,
      entries: [
        ["white-space-collapse", whiteSpace[0]!],
        ["text-wrap-mode", whiteSpace[1]!],
        ["white-space-trim", "none"],
      ],
    };
  if (name === "vertical-align") {
    const shift = baselineShifts.has(value) ? value : serializeDimension(value, length);
    const alignment = alignmentBaselines.has(value) ? value : "baseline";
    if (shift === undefined && !alignmentBaselines.has(value)) return undefined;
    return {
      // A zero shift is the initial value, which the reference omits.
      text: shift === undefined || shift === "0px" ? alignment : shift,
      entries: [
        ["baseline-source", "auto"],
        ["alignment-baseline", alignment],
        ["baseline-shift", shift ?? "0px"],
      ],
    };
  }
  if (name === "text-decoration" && decorationLines.has(value))
    return {
      text: value,
      entries: [
        ["text-decoration-line", value],
        ["text-decoration-thickness", "auto"],
        ["text-decoration-style", "solid"],
        ["text-decoration-color", "currentcolor"],
      ],
    };
  if (name === "overflow") {
    const [x, y = x] =
      components(value, 2, (part) => (overflows.has(part) ? part : undefined)) ?? [];
    if (x === undefined || y === undefined) return undefined;
    return {
      text: x === y ? x : `${x} ${y}`,
      entries: [
        ["overflow-x", x],
        ["overflow-y", y],
      ],
    };
  }
  if (name === "place-items") {
    const [align, justify = align] =
      components(value, 2, (part) => (placeKeywords.has(part) ? part : undefined)) ?? [];
    if (align === undefined || justify === undefined) return undefined;
    return {
      text: align === justify ? align : `${align} ${justify}`,
      entries: [
        ["align-items", align],
        ["justify-items", justify],
      ],
    };
  }
  const repeat = name === "background-repeat" ? backgroundRepeats.get(value) : undefined;
  if (repeat)
    return {
      text: value,
      entries: [
        ["background-repeat-x", repeat[0]!],
        ["background-repeat-y", repeat[1]!],
      ],
    };
  if (name === "list-style" && value === "none")
    return {
      text: value,
      entries: [
        ["list-style-position", "outside"],
        ["list-style-image", "none"],
        ["list-style-type", "none"],
      ],
    };
  return undefined;
}

/** One shadow layer of 2-4 lengths, an rgb() color and maybe inset, as [color, offset, blur, spread, position, text]. */
function readShadow(layer: string): string[] | undefined {
  const parts = layer.trim().match(/rgba?\([^)]*\)|[^ \t\n]+/g) ?? [];
  // The keyword and the color may each lead or trail the lengths.
  const inset = parts[0] === "inset" || parts.at(-1) === "inset";
  if (parts[0] === "inset") parts.shift();
  else if (parts.at(-1) === "inset") parts.pop();
  const color = serializeRGB((parts[0]?.startsWith("rgb") ? parts.shift() : parts.pop()) ?? "");
  if (color === undefined || parts.length < 2 || parts.length > 4) return undefined;
  const lengths: string[] = [];
  for (const [index, part] of parts.entries()) {
    const text = serializeDimension(part, index === 2 ? nonNegativeLength : negativeLength);
    if (text === undefined) return undefined;
    lengths.push(text);
  }
  const [x = "", y = "", blur = "0px", spread = "0px"] = lengths;
  // The reference omits a zero spread, and a zero blur before it.
  const shown = spread !== "0px" ? [blur, spread] : blur !== "0px" ? [blur] : [];
  const text = [color, x, y, ...shown, ...(inset ? ["inset"] : [])].join(" ");
  return [color, `${x} ${y}`, blur, spread, inset ? "inset" : "outset", text];
}

function expandBoxShadow(value: string): DirectExpansion | undefined {
  if (value === "none")
    return {
      text: value,
      entries: [
        ["box-shadow-color", "transparent"],
        ["box-shadow-offset", "none"],
        ["box-shadow-blur", "0px"],
        ["box-shadow-spread", "0px"],
        ["box-shadow-position", "outset"],
      ],
    };
  const layers: string[][] = [];
  for (const text of value.split(/,(?![^(]*\))/)) {
    const layer = readShadow(text);
    if (!layer) return undefined;
    layers.push(layer);
  }
  const list = (index: number) => layers.map((layer) => layer[index]).join(", ");
  return {
    text: list(5),
    entries: [
      ["box-shadow-color", list(0)],
      ["box-shadow-offset", list(1)],
      ["box-shadow-blur", list(2)],
      ["box-shadow-spread", list(3)],
      ["box-shadow-position", list(4)],
    ],
  };
}

const outlineWidths = new Set(["thin", "medium", "thick"]);
const outlineStyles = new Set(["none", "auto", "solid", "dotted", "dashed", "double"]);

/** An outline of at most one width keyword or length, one style and one rgb() color. */
function expandOutline(value: string): DirectExpansion | undefined {
  let width: string | undefined;
  let style: string | undefined;
  let color: string | undefined;
  for (const part of value.match(/rgba?\([^)]*\)|[^ ]+/g) ?? []) {
    const length = outlineWidths.has(part) ? part : serializeDimension(part, nonNegativeLength);
    const rgb = part === "currentcolor" ? part : serializeRGB(part);
    if (length !== undefined && width === undefined) width = length;
    else if (outlineStyles.has(part) && style === undefined) style = part;
    else if (rgb !== undefined && color === undefined) color = rgb;
    else return undefined;
  }
  if (width === undefined && style === undefined && color === undefined) return undefined;
  width ??= "medium";
  style ??= "none";
  color ??= "auto";
  const shown = [
    width === "medium" ? "" : width,
    style === "none" ? "" : style,
    color === "auto" ? "" : color,
  ].filter(Boolean);
  return {
    text: shown.join(" ") || "medium",
    entries: [
      ["outline-width", width],
      ["outline-style", style],
      ["outline-color", color],
    ],
  };
}

/** Returns the reference's expansion of a shorthand value, or undefined to decline. */
export function directExpansion(name: string, value: string): DirectExpansion | undefined {
  if (name === "border-radius") return expandBorderRadius(value);
  if (name === "transition") return expandTransition(value);
  if (name === "box-shadow") return expandBoxShadow(value);
  if (name === "outline") return expandOutline(value);
  if (name === "flex") return expandFlex(value.split(" "));
  if (name === "gap") {
    const gaps = components(value, 2, (part) => serializeDimension(part, nonNegative));
    const [row, column = row] = gaps ?? [];
    if (row === undefined || column === undefined) return undefined;
    return {
      text: row === column ? row : `${row} ${column}`,
      entries: [
        ["row-gap", row],
        ["column-gap", column],
      ],
    };
  }
  if (name === "inset") {
    const edges = components(value, 4, (part) =>
      part === "auto" ? part : serializeDimension(part, length),
    );
    const [top, right = top, bottom = top, left = right] = edges ?? [];
    if (top === undefined || right === undefined || bottom === undefined || left === undefined)
      return undefined;
    const sides = [top, right, bottom, left];
    return {
      text: simplifySides(sides),
      entries: [
        ["top", top],
        ["right", right],
        ["bottom", bottom],
        ["left", left],
      ],
    };
  }
  if (name === "background") {
    // A color-only layer; images, positions and hex colors decline.
    const color = value === "none" || value === "transparent" ? "transparent" : serializeRGB(value);
    if (color === undefined) return undefined;
    return {
      // The reference prints a transparent-only layer as none.
      text: color === "transparent" ? "none" : color,
      entries: [
        ["background-image", "none"],
        ["background-position-x", "0%"],
        ["background-position-y", "0%"],
        ["background-size", "auto"],
        ["background-repeat-x", "repeat"],
        ["background-repeat-y", "repeat"],
        ["background-attachment", "scroll"],
        ["background-origin", "padding-box"],
        ["background-clip", "border-box"],
        ["background-color", color],
        ["background-blend-mode", "normal"],
      ],
      background: { position: "0% 0%", repeat: "repeat" },
    };
  }
  if (name === "background-position") {
    // One layer of two lengths or percentages with units; keywords and single values decline.
    const axes = components(value, 2, (part) =>
      /[a-z%]$/i.test(part) ? serializeDimension(part, length) : undefined,
    );
    const [x, y] = axes ?? [];
    if (x === undefined || y === undefined) return undefined;
    return {
      text: `${x} ${y}`,
      entries: [
        ["background-position-x", x],
        ["background-position-y", y],
      ],
    };
  }
  return expandKeywordShorthand(name, value);
}

/** The one text each shorthand would print for its longhands, before the round-trip check. */
function shorthandCandidate(name: string, read: (name: string) => string): string | undefined {
  switch (name) {
    case "text-decoration":
      return read("text-decoration-line");
    case "text-align":
      return read("text-align-all");
    case "list-style":
      return read("list-style-type");
    case "white-space": {
      const pair = `${read("white-space-collapse")} ${read("text-wrap-mode")}`;
      for (const [keyword, longhands] of whiteSpaces)
        if (longhands.join(" ") === pair) return keyword;
      return undefined;
    }
    case "vertical-align": {
      const shift = read("baseline-shift");
      return shift === "0px" ? read("alignment-baseline") : shift;
    }
    case "gap":
      return read("row-gap") === read("column-gap")
        ? read("row-gap")
        : `${read("row-gap")} ${read("column-gap")}`;
    case "inset":
      return simplifySides(["top", "right", "bottom", "left"].map(read));
    case "outline": {
      const values = ["outline-width", "outline-style", "outline-color"].map(read);
      const text = values.filter((part) => !/^(?:medium|none|currentcolor|auto)$/.test(part));
      if (values[1] === "auto") text.splice(values[0] === "medium" ? 0 : 1, 0, "auto");
      return text.join(" ") || "medium";
    }
    case "flex":
      return `${read("flex-grow")} ${read("flex-shrink")} ${read("flex-basis")}`;
    case "overflow":
      return read("overflow-x") === read("overflow-y")
        ? read("overflow-x")
        : `${read("overflow-x")} ${read("overflow-y")}`;
    case "place-items":
      return read("align-items") === read("justify-items")
        ? read("align-items")
        : `${read("align-items")} ${read("justify-items")}`;
    case "background-position":
      return `${read("background-position-x")} ${read("background-position-y")}`;
    case "background-repeat":
      for (const [keyword, [x, y]] of backgroundRepeats)
        if (x === read("background-repeat-x") && y === read("background-repeat-y")) return keyword;
      return undefined;
    default:
      return undefined;
  }
}

/** A shorthand rebuilt from its longhands, kept only when expanding it reproduces every longhand. */
function roundTripShorthand(name: string, read: (name: string) => string): string | undefined {
  const candidate = shorthandCandidate(name, read);
  const expansion = candidate ? directExpansion(name, candidate) : undefined;
  return expansion !== undefined &&
    expansion.text === candidate &&
    expansion.entries.every(([child, text]) => read(child) === text)
    ? candidate
    : undefined;
}
