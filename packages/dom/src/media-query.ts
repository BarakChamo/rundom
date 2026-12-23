// Parses media query lists and evaluates them against one Window's environment. Ordinary responsive queries are read
// directly; every other query uses the pinned grammar and matcher of the CSS reference.
import { createRequire } from "node:module";
import { remembered } from "./bounded-cache.js";
import type { ColorScheme } from "./color-scheme.js";

const require = createRequire(import.meta.url);

/** What media queries and viewport units read about one Window. */
export type MediaEnvironment = {
  readonly width: number;
  readonly height: number;
  readonly resolution: number;
  /** True once the Window closed, which empties its screen. */
  readonly closed: boolean;
  /** The answer to `prefers-color-scheme`. */
  readonly pageScheme: () => ColorScheme;
};

/** One immutable parse, shared by every list, rule and MediaQueryList with the same text. */
export type MediaQueryListSyntax = {
  /** The canonical serialization of the whole list. */
  readonly media: string;
  /** The canonical serialization of each query. */
  readonly queries: readonly string[];
  /** True when the answer can change with the color scheme of the page. */
  readonly observesColorScheme: boolean;
  /** True when any feature, not only a media type, is tested. */
  readonly hasFeature: boolean;
  readonly matches: (environment: MediaEnvironment) => boolean;
};
type Test = (environment: MediaEnvironment) => boolean;
type DirectQuery = { media: string; tests: readonly Test[] };

const maximumCachedLength = 1024;
const parsed = new Map<string, MediaQueryListSyntax>();

/** Parses a media query list; an invalid query becomes `not all`, as CSSOM requires. */
export function parseMediaQuery(text: string): MediaQueryListSyntax {
  const read = () => directMediaQuery(text) ?? referenceMediaQuery(text);
  return text.length > maximumCachedLength ? read() : remembered(parsed, text, 256, read);
}

// Discrete features the reference answers the same way for every Window: [valid values, answer].
const discreteFeatures = new Map<string, readonly [ReadonlySet<string>, string]>(
  Object.entries({
    hover: ["hover none", "hover"],
    "any-hover": ["hover none", "hover"],
    pointer: ["none coarse fine", "fine"],
    "any-pointer": ["none coarse fine", "fine"],
    "prefers-reduced-motion": ["no-preference reduce", "no-preference"],
    "forced-colors": ["none active", "none"],
  } as const).map(([name, [words, answer]]) => [name, [new Set(words.split(" ")), answer]]),
);
// The answers a boolean context treats as false.
const falseAnswers = new Set(["none", "no-preference"]);
const length = String.raw`(\d{1,6}(?:\.\d{1,4})?)(px|em|rem)`;
const directBound = new RegExp(String.raw`^\(\s*(min-|max-)?(width|height)\s*:\s*${length}\s*\)`);
const directRange = new RegExp(String.raw`^\(\s*(width|height)\s*(<=|>=|<|>)\s*${length}\s*\)`);
const directDiscrete = /^\(\s*([a-z-]+)\s*(?::\s*([a-z-]+)\s*)?\)/;
const directType = /^(?:(only)\s+)?(screen|print|all)(?=\s|$)/;
const conjunction = /^\s+and\s+/;
// Media queries resolve font-relative units against the initial font size.
const pixelsPerUnit = { px: 1, em: 16, rem: 16 } as const;

function sizeTest(axis: "width" | "height", operator: string, pixels: number): Test {
  switch (operator) {
    case "min-":
    case ">=":
      return (environment) => environment[axis] >= pixels;
    case "max-":
    case "<=":
      return (environment) => environment[axis] <= pixels;
    case "<":
      return (environment) => environment[axis] < pixels;
    case ">":
      return (environment) => environment[axis] > pixels;
    default:
      return (environment) => environment[axis] === pixels;
  }
}

/** Reads one feature at the start of `text`, with the length it consumed. */
function directFeature(text: string): { media: string; test: Test; size: number } | undefined {
  const bound = directBound.exec(text);
  const size = bound ?? directRange.exec(text);
  if (size) {
    const [prefix = "", axis] = bound ? [size[1], size[2]] : [size[2], size[1]];
    if (axis !== "width" && axis !== "height") return;
    const amount = Number(size[3]);
    const unit = size[4] as keyof typeof pixelsPerUnit;
    return {
      media: bound
        ? `(${prefix}${axis}: ${amount}${unit})`
        : `(${axis} ${prefix} ${amount}${unit})`,
      test: sizeTest(axis, prefix, amount * pixelsPerUnit[unit]),
      size: size[0].length,
    };
  }
  const discrete = directDiscrete.exec(text);
  const feature = discrete && discreteFeatures.get(discrete[1] ?? "");
  if (!feature) return;
  const [values, answer] = feature;
  const [{ length: consumed }, name, value] = discrete;
  if (value !== undefined && !values.has(value)) return;
  const matches = value === undefined ? !falseAnswers.has(answer) : value === answer;
  return {
    media: value === undefined ? `(${name})` : `(${name}: ${value})`,
    test: () => matches,
    size: consumed,
  };
}

function directQuery(text: string): DirectQuery | undefined {
  const tests: Test[] = [];
  const parts: string[] = [];
  let rest = text.trim();
  const type = directType.exec(rest);
  if (type) {
    const [prelude, only, name] = type;
    rest = rest.slice(prelude.length);
    if (name === "print") tests.push(() => false);
    // The grammar drops a bare `all` in front of a condition.
    if (only || name !== "all" || !rest) parts.push(only ? `only ${name}` : `${name}`);
  }
  // Each step consumes at least one parenthesized feature of the finite text.
  for (let first = !type; rest; first = false) {
    const joined = first ? undefined : conjunction.exec(rest);
    if (!first && !joined) return;
    const feature = directFeature(joined ? rest.slice(joined[0].length) : rest);
    if (!feature) return;
    parts.push(feature.media);
    tests.push(feature.test);
    rest = rest.slice((joined?.[0].length ?? 0) + feature.size);
  }
  return parts.length ? { media: parts.join(" and "), tests } : undefined;
}

/** Reads a list of lowercase types, size ranges and fixed discrete features, or returns undefined. */
export function directMediaQuery(text: string): MediaQueryListSyntax | undefined {
  if (!text.trim())
    return {
      media: "",
      queries: [],
      observesColorScheme: false,
      hasFeature: false,
      matches: () => true,
    };
  const list: DirectQuery[] = [];
  for (const member of text.split(",")) {
    const query = directQuery(member);
    if (!query) return;
    list.push(query);
  }
  const queries = list.map(({ media }) => media);
  return {
    media: queries.join(", "),
    queries,
    observesColorScheme: false,
    hasFeature: text.includes("("),
    matches: (environment) => list.some(({ tests }) => tests.every((test) => test(environment))),
  };
}

type ReferenceQuery = {
  kind: string;
  name?: string;
  value?: ReferenceQuery;
  values?: ReferenceQuery[];
  condition?: ReferenceQuery | null;
};

function hasFeature(query: ReferenceQuery, name?: string): boolean {
  switch (query.kind) {
    case "media-feature":
      return name === undefined || query.name === name;
    case "media-group":
    case "media-not":
      return query.value !== undefined && hasFeature(query.value, name);
    case "media-condition":
      return query.values?.some((value) => hasFeature(value, name)) ?? false;
    case "media-query":
      return query.condition ? hasFeature(query.condition, name) : false;
    default:
      return false;
  }
}

/** True when both environments answer alike, except for the color scheme. */
export function sameMediaEnvironment(left: MediaEnvironment, right: MediaEnvironment): boolean {
  return (
    left === right ||
    (left.width === right.width &&
      left.height === right.height &&
      left.resolution === right.resolution)
  );
}

/** The pinned grammar's parse, serialization and matcher of one media query list. */
export function referenceMediaQuery(text: string): MediaQueryListSyntax {
  const {
    parseGrammar,
  }: {
    parseGrammar(text: string, grammar: string): ReferenceQuery[];
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/parser.js");
  const {
    serializeComponentValue,
  }: {
    serializeComponentValue(value: object): string;
  } = require("rundom-css-reference/lib/jsdom/living/css/serialize.js");
  const list = parseGrammar(text, "<media-query-list>");
  const queries = list.map(serializeComponentValue);
  return {
    media: queries.join(", "),
    queries,
    observesColorScheme: list.some((query) => hasFeature(query, "prefers-color-scheme")),
    hasFeature: list.some((query) => hasFeature(query)),
    matches: (environment) => matchReference(list, environment),
  };
}

type ReferenceMatcher = (list: object, environment: MediaEnvironment) => boolean;
let referenceMatcher: ReferenceMatcher | undefined;

function matchReference(list: object, environment: MediaEnvironment): boolean {
  return (referenceMatcher ??= createReferenceMatcher())(list, environment);
}

// The matcher reads its viewport and color scheme through a jsdom Window. This stands in for one: a
// document inside an iframe whose cached style state already holds the answers.
function createReferenceMatcher(): ReferenceMatcher {
  const match: (
    list: object,
    globalObject: object,
  ) => boolean = require("rundom-css-reference/lib/jsdom/living/css/match/media.js");
  const device: {
    devicePixelRatio: number;
  } = require("rundom-css-reference/lib/jsdom/living/window/environment.js");
  const frameState: { eligibility: true; viewport?: MediaEnvironment } = { eligibility: true };
  const container = { _parentDocument: null, _styleCache: {} };
  const frame = {
    nodeType: 1,
    _namespaceURI: "http://www.w3.org/1999/xhtml",
    _localName: "iframe",
    _ownerDocument: container,
  };
  container._styleCache = { parentGeneration: null, elements: new WeakMap([[frame, frameState]]) };
  let current: MediaEnvironment;
  const document = {
    _parentDocument: null,
    _scriptingDisabled: false,
    get _isDestroyed() {
      return current.closed;
    },
    _styleCache: {
      parentGeneration: null,
      get pageColorSchemes() {
        return [[{ value: current.pageScheme() }]];
      },
    },
  };
  const view = { _frameElement: frame, _document: document };
  return (list, environment) => {
    current = environment;
    frameState.viewport = environment;
    device.devicePixelRatio = environment.resolution;
    return match(list, view);
  };
}
