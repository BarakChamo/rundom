// Loads the pinned upstream CSS grammar on demand for declarations outside cssstyle's coverage.
import { remembered } from "./bounded-cache.js";
import { createRequire } from "node:module";

import {
  directExpansion,
  directlyInvalid,
  directShorthand,
  directSpecifiedValue,
} from "./css-direct-values.js";
import type { ComplexSelector } from "./selector-matcher.js";

const require = createRequire(import.meta.url);
type Property = { initial?: string | null; inherited?: boolean };
let properties: Record<string, Property> | undefined;
let context: object | undefined;

export function longhandDefinition(name: string): Property | undefined {
  const definitions = (properties ??=
    require("rundom-css-reference/lib/generated/css-property-definitions.js") as Record<
      string,
      Property
    >);
  return Object.hasOwn(definitions, name) ? definitions[name] : undefined;
}

type DeclarationParser = {
  createContext(owner: object): object;
  parseDestructuredDeclaration(
    name: string,
    value: string,
    important: boolean,
    context: object,
  ): unknown;
  isFailure(result: unknown): boolean;
  serializeDeclarationValue(declaration: unknown): string;
};
let parser: DeclarationParser | undefined;

// Resolved once: a module lookup on every inline write costs more than the parse cache hit.
function declarationParser(): DeclarationParser {
  return (parser ??= {
    ...(require("rundom-css-reference/lib/jsdom/living/css/parse/context.js") as Pick<
      DeclarationParser,
      "createContext"
    >),
    ...(require("rundom-css-reference/lib/jsdom/living/css/parse/parser.js") as Pick<
      DeclarationParser,
      "parseDestructuredDeclaration"
    >),
    ...(require("rundom-css-reference/lib/jsdom/living/css/values/value.js") as Pick<
      DeclarationParser,
      "isFailure"
    >),
    ...(require("rundom-css-reference/lib/jsdom/living/css/serialize.js") as Pick<
      DeclarationParser,
      "serializeDeclarationValue"
    >),
  });
}

/** Returns the specified serialization of a valid CSS declaration in an ordinary style rule. */
function parseDeclaration(name: string, value: string, important = false): unknown {
  if (!name.startsWith("--") && !longhandDefinition(name)) return;
  const { createContext, parseDestructuredDeclaration, isFailure } = declarationParser();
  context ??= createContext({ _globalObject: globalThis });
  const result = parseDestructuredDeclaration(name, value, important, context);
  if (!isFailure(result)) return result;
}

// The same bound as cssstyle's parse LRU: a two-property animation cycle fits.
const maximumSpecifiedEntries = 4096;
const maximumSpecifiedValueLength = 256;
const specifiedValues = new Map<string, string | undefined>();

/**
 * Returns the specified serialization of `value` for `name`, or undefined when it is invalid.
 * The parse context is process-global, so the result depends only on its inputs; values that
 * draw random numbers are never remembered.
 */
export function specifiedDeclaration(name: string, value: string): string | undefined {
  if (directlyInvalid(name, value)) return undefined;
  const direct = directSpecifiedValue(name, value);
  if (direct !== undefined) return direct;
  return referenceSpecifiedDeclaration(name, value);
}

/** The pinned grammar's specified serialization; specifiedDeclaration without the direct values. */
export function referenceSpecifiedDeclaration(name: string, value: string): string | undefined {
  const cacheable = value.length <= maximumSpecifiedValueLength && !/random/i.test(value);
  const key = `${name.length}:${name}${value}`;
  if (cacheable && specifiedValues.has(key)) return specifiedValues.get(key);
  const parsed = parseDeclaration(name, value);
  const serialized = parsed ? declarationParser().serializeDeclarationValue(parsed) : undefined;
  if (!cacheable) return serialized;
  // Oldest entries leave first; repeated animation and React style values stay resident.
  if (specifiedValues.size >= maximumSpecifiedEntries)
    for (const oldest of specifiedValues.keys()) {
      specifiedValues.delete(oldest);
      break;
    }
  specifiedValues.set(key, serialized);
  return serialized;
}

type ReferenceDeclaration = {
  cssText: string;
  _inlineParseContext: object;
  _declarations: readonly Readonly<{
    name: string;
    important: boolean;
    value: unknown;
    /** The property whose `var()` text awaits substitution: this one, or a shorthand setting it. */
    pending?: string;
    source?: string;
  }>[];
  _baseURL: string;
  _declarationBaseURLs: Map<string, string> | null;
  _currentBaseURL(): string;
  _getBaseURL(name: string): string;
  _update(names?: readonly string[]): void;
  setProperty(name: string, value: string, priority?: string): void;
  removeProperty(name: string): string;
  getPropertyValue(property: string): string;
  getPropertyPriority(property: string): string;
  readonly length: number;
  item(index: number): string;
};

function detachedDeclaration(declarations: readonly unknown[], baseURL = "about:blank") {
  const {
    implementation: Declaration,
  }: {
    implementation: new (global: object, args: never[], options: object) => ReferenceDeclaration;
  } = require("rundom-css-reference/lib/jsdom/living/css/CSSStyleDeclaration-impl.js");
  return new Declaration(globalThis, [], { baseURL, declarations });
}

export type InlineBlockSource = {
  text: string;
  /** The base URL `text` was set under. */
  base: string;
  /** The base URL of a later write. */
  currentBase(): string;
  /** Receives the block's text after every write that changed a declaration. */
  publish(text: string): void;
};

/** jsdom's declaration block for a style attribute, publishing the writes jsdom would reflect. */
export function inlineBlock({ text, base, currentBase, publish }: InlineBlockSource) {
  const { declarations, context } = parseBlock(text);
  const block = detachedDeclaration(declarations, base);
  block._inlineParseContext = context;
  block._currentBaseURL = currentBase;
  const update = block._update;
  let replacement: string | undefined;
  block._update = (names) => {
    // Only a replacement names no properties.
    if (names) replacement = undefined;
    update.call(block, names);
    publish(block.cssText);
  };
  return {
    block,
    /** The text that replaced the block, while nothing was written after it. */
    replacement: () => replacement,
    /** The text each longhand was last set to, which serialization may round or shorten. */
    authored: new WeakMap<object, string>(),
    /** Replaces the block as assigning `cssText` does, which jsdom parses through the owner node. */
    replace(next: string): void {
      replacement = next;
      block._declarations = parseBlock(next).declarations;
      block._baseURL = currentBase();
      block._declarationBaseURLs = null;
      block._update();
    },
  };
}
export type InlineBlock = ReturnType<typeof inlineBlock>;

// Values whose serialization computes differently: it keeps six digits of a number, converts these
// colors to 8-bit channels, and drops parts of these images, shapes, boxes and display types.
const lossyValue =
  /\d(?:\.?\d){5}|\d(?:e[-+]?\d)|(?:hsla?|hwb|(?:ok)?(?:lab|lch)|color(?:-mix)?|gradient|circle|ellipse)\(|-box|\bdisplay: [^; ]+ [^;]/i;

/** The text `write` leaves on `text`, or undefined when that text would not parse back to the block. */
export function settledText(
  text: string,
  write: { name: string; value: string; priority: string },
): string | undefined {
  let settled = text;
  const { block } = inlineBlock({
    text,
    base: "about:blank",
    currentBase: () => "about:blank",
    publish: (next) => (settled = next),
  });
  block.setProperty(write.name, write.value, write.priority);
  if (lossyValue.test(`${write.name}: ${write.value};${settled}`)) return;
  const records = (declaration: ReferenceDeclaration) =>
    JSON.stringify(
      declaration._declarations.map(({ name, important, pending, source }) => [
        name,
        important,
        declaration.getPropertyValue(name),
        ...(pending ? [pending, source] : []),
      ]),
    );
  return records(detachedDeclaration(parseBlock(settled).declarations)) === records(block)
    ? settled
    : undefined;
}

/** Preserves CSSOM ordering when physical and logical declarations overlap. */
export function orderedDeclaration(text: string) {
  const { declarations, context } = parseBlock(text);
  const block = detachedDeclaration(declarations);
  block._inlineParseContext = context;
  return block;
}

function parseBlock(text: string) {
  const {
    parseDeclarations,
  }: {
    parseDeclarations(text: string, context: object): ReferenceDeclaration["_declarations"];
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/parser.js");
  const {
    createContext,
  }: {
    createContext(owner: object): object;
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/context.js");
  context ??= createContext({ _globalObject: globalThis });
  return { declarations: parseDeclarations(text, context), context };
}
/** Serializes CSS blocks containing overlapping shorthands or pending substitutions. */
export type ShorthandSource = {
  shorthand: string;
  text: string;
  declaration: object;
  pending: boolean;
};
export function serializeDeclarationBlock(
  text: string,
  pending?: ReadonlyMap<string, ShorthandSource>,
): string {
  if (pending?.size) {
    return detachedDeclaration(
      parseBlock(text).declarations.map(
        (declaration) => pending.get(declaration.name)?.declaration ?? declaration,
      ),
    ).cssText;
  }
  const direct = directDeclarationBlock(text);
  if (direct !== undefined) return direct;
  return remembered(
    serializedBlocks,
    text,
    2048,
    () => detachedDeclaration(parseBlock(text).declarations).cssText,
  );
}
// Every write to an inline style serializes its whole block, and a framework writes the same blocks
// again on each render; the result depends on the text alone.
const serializedBlocks = new Map<string, string>();

// One `name: value[ !important];` entry of a block RunDOM wrote itself; values hold at most one
// level of parentheses and no strings, escapes or semicolons.
const blockEntry =
  /(?:^| )(--[\w-]+|[a-z][a-z-]*): ((?:[^;"'\\()]|\([^;"'\\()]*\))*?)( !important)?;/y;
type ShorthandEntry = { name: string; longhands: readonly string[] };
let shorthandsByLonghand: Map<string, ShorthandEntry[]> | undefined;
const shorthandNames = new Set<string>();

/** jsdom's shorthands per longhand, in its table order (getShorthandMetadata's byLonghand). */
function shorthandIndex(): ReadonlyMap<string, readonly ShorthandEntry[]> {
  if (shorthandsByLonghand) return shorthandsByLonghand;
  const shorthands: ReadonlyMap<
    string,
    readonly (readonly string[])[]
  > = require("rundom-css-reference/lib/jsdom/living/css/properties/shorthands.js");
  shorthandsByLonghand = new Map();
  for (const [name, groups] of shorthands) {
    shorthandNames.add(name);
    const longhands = groups.flat();
    for (const longhand of longhands) {
      let list = shorthandsByLonghand.get(longhand);
      if (!list) shorthandsByLonghand.set(longhand, (list = []));
      list.push({ name, longhands });
    }
  }
  return shorthandsByLonghand;
}

/**
 * jsdom's declaration block serialization (serialize.js serializeDeclarationBlock) for blocks of
 * stored longhands whose completed shorthands the direct tier serializes, or undefined to decline.
 * It declines wherever jsdom would consult logical groups or a shorthand serializer it lacks.
 */
function directDeclarationBlock(text: string): string | undefined {
  const byLonghand = shorthandIndex();
  const declarations: { name: string; value: string; important: boolean }[] = [];
  blockEntry.lastIndex = 0;
  // Each match consumes at least one character, so the loop ends with the text.
  while (blockEntry.lastIndex < text.length) {
    const entry = blockEntry.exec(text);
    const name = entry?.[1];
    // jsdom's parse would drop a name it does not define and expand a shorthand.
    if (
      !entry?.[2] ||
      !name ||
      (!name.startsWith("--") && (!longhandDefinition(name) || shorthandNames.has(name)))
    )
      return undefined;
    declarations.push({ name, value: entry[2], important: !!entry[3] });
  }
  const byName = new Map(declarations.map(({ name }, index) => [name, index]));
  if (byName.size !== declarations.length) return undefined;
  const serialized = new Set<string>();
  const attempted = new Set<ShorthandEntry>();
  const list: string[] = [];
  declarations: for (const [index, { name, value, important }] of declarations.entries()) {
    if (serialized.has(name)) continue;
    const suffix = important ? " !important;" : ";";
    shorthands: for (const shorthand of byLonghand.get(name) ?? []) {
      const { longhands } = shorthand;
      if (
        shorthand.name === "size" ||
        longhands.length < 2 ||
        longhands.length > declarations.length ||
        attempted.has(shorthand)
      )
        continue;
      attempted.add(shorthand);
      let last = index;
      for (const longhand of longhands) {
        const at = byName.get(longhand);
        if (
          at === undefined ||
          serialized.has(longhand) ||
          declarations[at]!.important !== important
        )
          continue shorthands;
        last = Math.max(last, at);
      }
      // jsdom checks logical groups for declarations the shorthand would move past.
      for (let i = index + 1; i < last; i++)
        if (!longhands.includes(declarations[i]!.name)) return undefined;
      const read = (longhand: string) => declarations[byName.get(longhand)!]!.value;
      // An all-initial outline prints its first declared component.
      const shorthandValue =
        shorthand.name === "outline" && name !== "outline-width"
          ? undefined
          : directShorthand(shorthand.name, read);
      if (shorthandValue === undefined) return undefined;
      list.push(`${shorthand.name}: ${shorthandValue}${suffix}`);
      for (const longhand of longhands) serialized.add(longhand);
      continue declarations;
    }
    list.push(`${name}: ${value}${suffix}`);
    serialized.add(name);
  }
  return list.join(" ");
}

/** Expands a shorthand and serializes it from all of its longhands in declaration order. */
export function expandedDeclaration(
  name: string,
  value: string,
  important = false,
):
  | {
      text: string;
      entries: [string, string][];
      background?: { position: string; repeat: string };
      declarations: { name: string; pending?: unknown }[];
    }
  | undefined {
  const direct = directExpansion(name, value);
  if (direct) return { ...direct, declarations: direct.entries.map(([name]) => ({ name })) };
  return referenceExpandedDeclaration(name, value, important);
}

/** The pinned grammar's shorthand expansion; expandedDeclaration without the direct values. */
export function referenceExpandedDeclaration(
  name: string,
  value: string,
  important = false,
):
  | {
      text: string;
      entries: [string, string][];
      background?: { position: string; repeat: string };
      declarations: { name: string; pending?: unknown }[];
    }
  | undefined {
  const parsed = parseDeclaration(name, value, important);
  if (!parsed) return;
  const expand: (declaration: unknown) => {
    name: string;
    pending?: unknown;
  }[] = require("rundom-css-reference/lib/jsdom/living/css/parse/shorthand.js");
  const declarations = expand(parsed);
  const style = detachedDeclaration(declarations);
  return {
    declarations,
    text: style.getPropertyValue(name),
    entries: declarations.map(({ name }) => [name, style.getPropertyValue(name)]),
    ...(name === "background" && {
      background: {
        position: style.getPropertyValue("background-position"),
        repeat: style.getPropertyValue("background-repeat"),
      },
    }),
  };
}

export type RegisteredProperty = {
  name: string;
  syntax: string;
  inherits: boolean;
  initialValue?: string;
};

/** Validates the registration grammar and the independence of its initial value. */
export function registeredProperty(
  value: unknown,
  existing: ReadonlyMap<string, RegisteredProperty> | undefined,
  Exception: typeof globalThis.DOMException,
): RegisteredProperty {
  const {
    convert,
  }: {
    convert(globals: object, input: unknown): RegisteredProperty;
  } = require("rundom-css-reference/lib/generated/idl/PropertyDefinition.js");
  const definition = convert(globalThis, value);
  const { name, syntax, initialValue } = definition;
  if (!name.startsWith("--") || name.length === 2)
    throw new Exception("Invalid custom property name", "SyntaxError");
  if (existing?.has(name))
    throw new Exception("Custom property is already registered", "InvalidModificationError");
  const {
    createVirtualContext,
  }: {
    createVirtualContext(global: object, rule: string): object;
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/context.js");
  const ctx = createVirtualContext(globalThis, "@property");
  const {
    parseDeclarationValue,
    parseGrammar,
  }: {
    parseDeclarationValue(value: string, descriptor: string, context: object): unknown;
    parseGrammar(value: string, grammar: unknown, context: object): unknown;
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/parser.js");
  const {
    serializeStringFromPrimitive,
    serializeComponentValue,
  }: {
    serializeStringFromPrimitive(value: string): string;
    serializeComponentValue(value: unknown): string;
  } = require("rundom-css-reference/lib/jsdom/living/css/serialize.js");
  const {
    isFailure,
    isComputationallyIndependent,
  }: {
    isFailure(value: unknown): boolean;
    isComputationallyIndependent(value: unknown): boolean;
  } = require("rundom-css-reference/lib/jsdom/living/css/values/value.js");
  const {
    compileRegistrationSyntax,
    isValidUniversalInitialValue,
  }: {
    compileRegistrationSyntax(value: unknown): unknown;
    isValidUniversalInitialValue(value: unknown): boolean;
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/registration.js");
  const descriptor = parseDeclarationValue(serializeStringFromPrimitive(syntax), "syntax", ctx);
  if (isFailure(descriptor)) throw new Exception("Invalid syntax descriptor", "SyntaxError");
  if (initialValue === undefined) return definition;
  const universal = serializeComponentValue(descriptor) === "*";
  const initial = universal
    ? parseDeclarationValue(initialValue, "initial-value", ctx)
    : parseGrammar(initialValue, compileRegistrationSyntax(descriptor), ctx);
  if (
    isFailure(initial) ||
    !(universal ? isValidUniversalInitialValue(initial) : isComputationallyIndependent(initial))
  )
    throw new Exception("Invalid initial value", "SyntaxError");
  return { ...definition, initialValue: serializeComponentValue(initial) };
}

/** Preserves valid general-enclosed syntax when the media evaluator cannot match a feature. */
export function specifiedMediaQuery(value: string): string {
  const {
    parseGrammar,
  }: {
    parseGrammar(text: string, grammar: string): unknown;
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/parser.js");
  const {
    isFailure,
  }: {
    isFailure(value: unknown): boolean;
  } = require("rundom-css-reference/lib/jsdom/living/css/values/value.js");
  const {
    serializeComponentValue,
  }: {
    serializeComponentValue(value: unknown): string;
  } = require("rundom-css-reference/lib/jsdom/living/css/serialize.js");
  const result = parseGrammar(value, "<media-query-list>");
  return isFailure(result) ? "not all" : serializeComponentValue(result);
}

/** Reads an import URL with request modifiers, preserving its canonical CSS spelling. */
export function importResource(
  source: string,
): { href: string; cssText: string; end: number } | undefined {
  const {
    value,
  }: {
    value: { rules: { name: string; prelude?: string }[] };
  } = require("rundom-css-reference/lib/jsdom/living/css/rules/definitions.js");
  const grammar = value.rules.find((rule) => rule.name === "@import")?.prelude;
  if (!grammar) throw new Error("Missing CSS import grammar");
  const {
    parseGrammar,
  }: {
    parseGrammar(text: string, grammar: string): unknown;
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/parser.js");
  const prelude = parseGrammar(source, grammar);
  if (!Array.isArray(prelude)) return;
  const resource = prelude[0];
  if (!Array.isArray(resource?.value) || typeof resource.value[0]?.value !== "string") return;
  const {
    serializeComponentValue,
  }: {
    serializeComponentValue(node: unknown): string;
  } = require("rundom-css-reference/lib/jsdom/living/css/serialize.js");
  return {
    href: resource.value[0].value,
    cssText: serializeComponentValue(resource),
    end: resource.end,
  };
}

interface ConditionSyntax {
  name: string;
  query: string;
}
const ruleContexts = new Map<string, object>();
/** The parse context of a top-level rule such as `@container` in a detached stylesheet. */
export function ruleContext(name: string): object {
  const {
    createVirtualContext,
  }: {
    createVirtualContext(global: object, rule: string): object;
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/context.js");
  return remembered(ruleContexts, name, 16, () => createVirtualContext(globalThis, name));
}

export function parseContainerConditions(
  text: string,
): { text: string; conditions: readonly ConditionSyntax[] } | undefined {
  const {
    parseGrammar,
  }: {
    parseGrammar(text: string, grammar: string, context: object): unknown;
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/parser.js");
  // Without its rule, the grammar takes every feature for unknown syntax and keeps its spelling.
  const ast = parseGrammar(text, "<container-condition>#", ruleContext("@container"));
  if (!Array.isArray(ast)) return;
  const {
    serializeComponentValue,
  }: {
    serializeComponentValue(node: unknown): string;
  } = require("rundom-css-reference/lib/jsdom/living/css/serialize.js");
  const conditions = ast.map(([name, query]) =>
    Object.freeze({ name: serializeComponentValue(name), query: serializeComponentValue(query) }),
  );
  return { text: serializeComponentValue(ast), conditions: Object.freeze(conditions) };
}

/**
 * Whether a selector list is invalid for a -moz-, -ms- or -o- pseudo, which the reference grammar
 * never defines. False when a forgiving list, escape, string or comment needs the full grammar.
 */
export function hasUndefinedVendorPseudo(text: string): boolean {
  return /:(?:-moz-|-ms-|-o-)/i.test(text) && !/[(\\"'/]/.test(text);
}

const parsedSelectors = new Map<string, readonly ComplexSelector[] | null>();
/** Parses selectors with the reference grammar into its syntax tree; undefined when invalid. */
export function parseReferenceSelectors(
  text: string,
  namespaces?: ReadonlyMap<string, string>,
  relative = false,
): readonly ComplexSelector[] | undefined {
  // A query asks for its candidates, its dependencies and its predicate in turn.
  const shared = !relative && !namespaces?.size && text.length <= 1024;
  const known = shared ? parsedSelectors.get(text) : undefined;
  if (known !== undefined) return known ?? undefined;
  const parsed = parseSelectorGrammar(
    text,
    relative ? "<relative-selector-list>" : "<selector-list>",
    ["@style"],
    namespaces,
  );
  const selectors = Array.isArray(parsed) ? (parsed as readonly ComplexSelector[]) : undefined;
  if (shared) {
    if (parsedSelectors.size >= 128) parsedSelectors.clear();
    parsedSelectors.set(text, selectors ?? null);
  }
  return selectors;
}

/** The parsed selectors of `@scope (start) to (end)` or of `@import`'s `scope()`. */
export type ScopeSelectors = {
  readonly start?: readonly ComplexSelector[];
  readonly end?: readonly ComplexSelector[];
};

/**
 * Parses the prelude of an `@scope` rule, or returns undefined when it is invalid. Inside a style
 * or scope rule, `nesting`, its start is relative to that rule.
 */
export function parseScopeBoundaries(
  text: string,
  namespaces?: ReadonlyMap<string, string>,
  nesting?: "style" | "scope",
): ScopeSelectors | undefined {
  type Block = { readonly value: readonly ComplexSelector[] };
  const rules = nesting ? [`@${nesting}`, "@scope"] : ["@scope"];
  const parsed = parseSelectorGrammar(text, "<scope-boundaries>?", rules, namespaces);
  const {
    isFailure,
    isOmitted,
  }: {
    isFailure(value: unknown): boolean;
    isOmitted(value: unknown): boolean;
  } = require("rundom-css-reference/lib/jsdom/living/css/values/value.js");
  if (isFailure(parsed)) return undefined;
  if (isOmitted(parsed)) return {};
  const [start, end] = parsed as readonly [Block, readonly [unknown, Block]];
  return {
    ...(!isOmitted(start) && { start: start.value }),
    ...(!isOmitted(end) && { end: end[1].value }),
  };
}

function parseSelectorGrammar(
  text: string,
  grammar: string,
  rules: readonly string[],
  namespaces: ReadonlyMap<string, string> | undefined,
): unknown {
  const {
    parseGrammar,
  }: {
    parseGrammar(text: string, grammar: string, context: object): unknown;
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/parser.js");
  const {
    createVirtualContext,
  }: {
    createVirtualContext(
      global: object,
      names: readonly string[],
    ): { namespaces: Map<string, string> };
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/context.js");
  const context = createVirtualContext(globalThis, rules);
  if (namespaces) for (const [prefix, uri] of namespaces) context.namespaces.set(prefix, uri);
  return parseGrammar(text, grammar, context);
}

/** Serializes parsed selectors as CSSOM does. */
export function serializeReferenceSelectors(
  selectors: readonly ComplexSelector[],
  namespaces?: ReadonlyMap<string, string>,
): string {
  const {
    serializeNativeSelector,
  }: {
    serializeNativeSelector(value: ComplexSelector, context: object): string;
  } = require("rundom-css-reference/lib/jsdom/living/css/utils/serialize-selectors.js");
  const context = { selectorNamespaces: namespaces ?? new Map<string, string>() };
  return selectors.map((selector) => serializeNativeSelector(selector, context)).join(", ");
}

/** Position-area resolves axes without element or layout inputs. */
export function computedPositionArea(value: string): string {
  const specified = parseDeclaration("position-area", value) as { value: unknown } | undefined;
  if (!specified) return value;
  const {
    getComputedValue,
  }: {
    getComputedValue(name: string, element: undefined, value: unknown): unknown;
  } = require("rundom-css-reference/lib/jsdom/living/css/resolve.js");
  const {
    serializeDeclarationValue,
  }: {
    serializeDeclarationValue(declaration: object): string;
  } = require("rundom-css-reference/lib/jsdom/living/css/serialize.js");
  return serializeDeclarationValue({
    name: "position-area",
    computed: true,
    value: getComputedValue("position-area", undefined, specified.value),
  });
}

/** The grammar supplies the component list for overlapping CSS shorthands. */
export function grammarLonghands(name: string): readonly string[] | undefined {
  if (
    name !== "all" &&
    name !== "font" &&
    !/^(?:(?:(?:row|column)-)?rule|grid|corner|animation|font-variant|white-space|text-wrap|text-spacing|font-synthesis|size|border-(?:block|inline)(?:-(?:start|end))?|scroll-timeline|view-timeline|text-align|border-radius|border-image|contain-intrinsic-size|flex|text-emphasis|text-decoration-inset|container|flex-flow|caret|margin-block|margin-inline|padding-block|padding-inline|vertical-align|transition|gap|grid-gap|inset|scroll-padding|scroll-margin|place|list-style|text-box|overflow-clip-margin|mask|columns|column-rule|position-try|offset|timeline-trigger|line-clamp|-webkit-line-clamp|marker|interest-delay|max-size|min-size|overscroll-behavior|-webkit-text-stroke|border-(?:top|right|bottom|left)-radius|border-clip|text-decoration-skip|color-adjust|glyph-orientation-vertical|page-break|outline)(?:-|$)/.test(
      name,
    )
  )
    return;
  const shorthands: ReadonlyMap<
    string,
    readonly [readonly string[]]
  > = require("rundom-css-reference/lib/jsdom/living/css/properties/shorthands.js");
  const groups = shorthands.get(name);
  return groups && (groups.length === 1 ? groups[0] : groups.flat());
}

export function serializeShorthand(
  name: string,
  children: readonly string[],
  read: (name: string) => string,
  priority: (name: string) => string,
  computed = false,
): string {
  const importance = priority(children[0]!);
  const texts = new Map<string, string>();
  for (const child of children) {
    const text = read(child);
    if (!text || priority(child) !== importance) return "";
    texts.set(child, text);
  }
  return (
    directShorthand(name, (child) => texts.get(child) ?? "") ??
    referenceShorthand(name, texts, computed)
  );
}

/** The pinned grammar's shorthand serialization from longhand texts. */
export function referenceShorthand(
  name: string,
  texts: ReadonlyMap<string, string>,
  computed = false,
): string {
  const declarations = [];
  for (const [child, text] of texts) {
    const parsed = parseDeclaration(child, text);
    if (!parsed) return "";
    declarations.push(parsed);
  }
  const {
    serializeDeclarationValue,
  }: {
    serializeDeclarationValue(declaration: object): string;
  } = require("rundom-css-reference/lib/jsdom/living/css/serialize.js");
  return serializeDeclarationValue({ name, computed, shorthand: true, value: declarations });
}

/** Keeps the nested, ordered OpenType feature maps local to their CSS rule. */
export function fontFeatureValues(
  text: string,
): { cssText: string; fontFamily: string } | undefined {
  const {
    parseStyleSheetSyntax,
  }: {
    parseStyleSheetSyntax(text: string): { name: string }[];
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/parser.js");
  const rules = parseStyleSheetSyntax(text);
  if (rules.length !== 1 || rules[0]?.name !== "font-feature-values") return;
  const {
    implementation: FontFeatures,
  }: {
    implementation: new (
      global: object,
      args: never[],
      syntax: object,
    ) => { cssText: string; fontFamily: string };
  } = require("rundom-css-reference/lib/jsdom/living/css/CSSFontFeatureValuesRule-impl.js");
  return new FontFeatures(globalThis, [], rules[0]);
}

export type PositionTryStyle = {
  readonly length: number;
  cssText: string;
  item(index: number): string;
  setProperty(name: string, value: string, priority?: string): void;
  getPropertyValue(name: string): string;
  getPropertyPriority(name: string): string;
  removeProperty(name: string): string;
};
export type PositionTry = {
  readonly name: string;
  readonly cssText: string;
  readonly style: PositionTryStyle;
};

export type FontFaceData = {
  cssText: string;
  style: PositionTryStyle & { readonly parentRule: object | null };
};
export type BoundRule<T> = { data: T; bind(owner: object): void };

function bindRule<T>(impl: object): BoundRule<T> {
  const utils: {
    wrapperForImpl(impl: object): T;
    wrapperSymbol: symbol;
  } = require("rundom-css-reference/lib/generated/idl/webidl2js-internals.js");
  return {
    data: utils.wrapperForImpl(impl),
    bind(owner) {
      Reflect.set(impl, utils.wrapperSymbol, owner);
    },
  };
}

/** Redirects generated CSSOM parent references to their public RunDOM wrapper. */
export function bindCSSWrapper(wrapper: object, owner: object): void {
  const utils: {
    implForWrapper(wrapper: object): object;
    wrapperSymbol: symbol;
  } = require("rundom-css-reference/lib/generated/idl/webidl2js-internals.js");
  Reflect.set(utils.implForWrapper(wrapper), utils.wrapperSymbol, owner);
}

export type PropertyDescriptors = {
  readonly names: readonly string[];
  readonly syntax: string;
  readonly inherits: boolean;
  readonly initialValue: string | null;
};

export type FunctionRuleData<List> = {
  readonly name: string;
  readonly cssText: string;
  readonly cssRules: List;
  readonly returnType: string;
  getParameters(): { name: string; type: string; defaultValue?: string }[];
  insertRule(rule: string, index?: number): number;
  deleteRule(index: number): void;
};

type ParentedRule = {
  readonly parentRule: { readonly parentStyleSheet: object | null } | null;
};

// The rules inside an @function body are the reference's own; scripts see them as this Window's.
const referenceChildInterfaces = [
  "CSSRuleList",
  "MediaList",
  "CSSSupportsRule",
  "CSSMediaRule",
  "CSSContainerRule",
] as const;
type ReferenceChildInterface = (typeof referenceChildInterfaces)[number] | "CSSRule";

/** Copies every inherited member onto a prototype, so it can inherit from another interface. */
function ownInheritedMembers(prototype: object): void {
  let ancestor: object | null = Object.getPrototypeOf(prototype);
  for (; ancestor && ancestor !== Object.prototype; ancestor = Object.getPrototypeOf(ancestor))
    for (const key of Reflect.ownKeys(ancestor))
      if (!Object.hasOwn(prototype, key))
        Object.defineProperty(prototype, key, Object.getOwnPropertyDescriptor(ancestor, key)!);
}

/** Binds the descriptor grammar to the owning stylesheet's URL and invalidation callbacks. */
export function createDescriptorRuleParser(
  baseURL: () => string,
  changed: () => void,
  declarationPrototype: () => object,
  exposeInterface: <T extends Function>(name: string, real: T) => T,
  rulePrototype: (name: ReferenceChildInterface) => object,
) {
  // Interface reads must not initialize the grammar, so the parser loads with the first rule.
  function parseRule(text: string, global: object) {
    const parser: {
      parseRule(
        text: string,
        global: object,
      ):
        | PositionTry
        | PropertyDescriptors
        | { cssText: string; fontFamily: string }
        | { message: string };
    } = require("rundom-css-reference/lib/jsdom/living/css/parse/parser.js");
    return parser.parseRule(text, global);
  }
  const globals = {
    Object,
    Array,
    TypeError,
    Error,
    Number,
    String,
    _document: { baseURLSerialized: baseURL, _clearStyleSheetCache: changed },
  };
  for (const name of [
    "DOMException",
    "CSSRule",
    "CSSPositionTryRule",
    "CSSFontFeatureValuesRule",
    "CSSStyleDeclaration",
    "CSSPositionTryDescriptors",
  ]) {
    const idl: { install(global: object, names: string[]): void } = require(
      "rundom-css-reference/lib/generated/idl/" + name + ".js",
    );
    idl.install(globals, ["Window"]);
  }
  function pageInterfaces() {
    if (!Object.hasOwn(globals, "CSSPageDescriptors")) {
      for (const name of [
        "CSSGroupingRule",
        "CSSRuleList",
        "CSSMarginRule",
        "CSSMarginDescriptors",
        "CSSPageDescriptors",
      ]) {
        if (Object.hasOwn(globals, name)) continue;
        const idl: { install(global: object, names: string[]): void } = require(
          "rundom-css-reference/lib/generated/idl/" + name + ".js",
        );
        idl.install(globals, ["Window"]);
      }
      Object.setPrototypeOf(
        Reflect.get(globals, "CSSStyleDeclaration").prototype,
        declarationPrototype(),
      );
      exposeInterface("CSSMarginDescriptors", Reflect.get(globals, "CSSMarginDescriptors"));
      exposeInterface("CSSPageDescriptors", Reflect.get(globals, "CSSPageDescriptors"));
    }
    return {
      CSSPageDescriptors: Reflect.get(globals, "CSSPageDescriptors"),
      CSSMarginDescriptors: Reflect.get(globals, "CSSMarginDescriptors"),
    };
  }
  return {
    pageInterfaces,
    descriptor<T extends object>(
      binding:
        | "CSSCounterStyleRule"
        | "CSSFontPaletteValuesRule"
        | "CSSViewTransitionRule"
        | "CSSPageRule",
      text: string,
    ): BoundRule<T> | undefined {
      if (binding === "CSSPageRule") pageInterfaces();
      if (!Object.hasOwn(globals, binding)) {
        const idl: { install(global: object, names: string[]): void } = require(
          "rundom-css-reference/lib/generated/idl/" + binding + ".js",
        );
        idl.install(globals, ["Window"]);
      }
      const impl = parseRule(text, globals);
      return "message" in impl ? undefined : bindRule<T>(impl);
    },
    fontFaceDescriptors() {
      if (!Object.hasOwn(globals, "CSSFontFaceRule")) {
        for (const name of ["CSSFontFaceDescriptors", "CSSFontFaceRule"]) {
          const idl: { install(global: object, names: string[]): void } = require(
            "rundom-css-reference/lib/generated/idl/" + name + ".js",
          );
          idl.install(globals, ["Window"]);
        }
        exposeInterface("CSSFontFaceDescriptors", Reflect.get(globals, "CSSFontFaceDescriptors"));
      }
      return (globals as typeof globals & { CSSFontFaceDescriptors: Function })
        .CSSFontFaceDescriptors;
    },
    fontFace(text: string) {
      this.fontFaceDescriptors();
      const impl = parseRule(text, globals);
      if (!("style" in impl)) return;
      return bindRule<FontFaceData>(impl);
    },
    functionInterfaces() {
      if (!Object.hasOwn(globals, "CSSFunctionRule")) {
        for (const name of [
          "CSSRuleList",
          "CSSGroupingRule",
          "CSSConditionRule",
          "CSSSupportsRule",
          "MediaList",
          "CSSMediaRule",
          "CSSContainerRule",
          "CSSFunctionRule",
          "CSSFunctionDeclarations",
          "CSSFunctionDescriptors",
        ]) {
          const idl: { install(global: object, names: string[]): void } = require(
            "rundom-css-reference/lib/generated/idl/" + name + ".js",
          );
          idl.install(globals, ["Window"]);
        }
        const child = (name: string): object => Reflect.get(globals, name).prototype;
        // The reference parses these rules without a sheet; the @function rule knows the real one.
        Object.defineProperty(child("CSSRule"), "parentStyleSheet", {
          configurable: true,
          enumerable: true,
          get(this: ParentedRule) {
            return this.parentRule?.parentStyleSheet ?? null;
          },
        });
        for (const name of referenceChildInterfaces) ownInheritedMembers(child(name));
        ownInheritedMembers(child("CSSFunctionDeclarations"));
        for (const name of referenceChildInterfaces) {
          Reflect.deleteProperty(child(name), "constructor");
          Object.setPrototypeOf(child(name), rulePrototype(name));
        }
        Object.setPrototypeOf(child("CSSFunctionDeclarations"), rulePrototype("CSSRule"));
        exposeInterface("CSSFunctionDeclarations", Reflect.get(globals, "CSSFunctionDeclarations"));
        exposeInterface("CSSFunctionDescriptors", Reflect.get(globals, "CSSFunctionDescriptors"));
      }
      return globals as typeof globals & {
        CSSFunctionDescriptors: Function;
        CSSFunctionDeclarations: Function;
      };
    },
    functionRule<List>(text: string) {
      this.functionInterfaces();
      const impl = parseRule(text, globals);
      if (!("getParameters" in impl)) return;
      return bindRule<FunctionRuleData<List>>(impl);
    },
    property(text: string) {
      if (!Object.hasOwn(globals, "CSSPropertyRule")) {
        const idl: {
          install(global: object, names: string[]): void;
        } = require("rundom-css-reference/lib/generated/idl/CSSPropertyRule.js");
        idl.install(globals, ["Window"]);
      }
      const rule = parseRule(text, globals);
      if ("initialValue" in rule) return rule;
    },
    position(text: string) {
      const rule = parseRule(text, globals);
      if (!("style" in rule)) return;
      const {
        wrapperForImpl,
      }: {
        wrapperForImpl(implementation: object): PositionTry;
      } = require("rundom-css-reference/lib/generated/idl/webidl2js-internals.js");
      return wrapperForImpl(rule);
    },
    font(text: string) {
      const rule = parseRule(text, globals);
      return "fontFamily" in rule ? rule : undefined;
    },
  };
}

/** Returns the canonical selector for a supported computed-style pseudo target. */
export function computedPseudoTarget(text: string): string | null {
  const {
    parsePseudoElementSelectors,
  }: {
    parsePseudoElementSelectors(input: string, global: object): unknown;
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/parser.js");
  const {
    serializeComponentValue,
  }: {
    serializeComponentValue(value: unknown): string;
  } = require("rundom-css-reference/lib/jsdom/living/css/serialize.js");
  const {
    elements,
  }: {
    elements: Record<string, unknown>;
  } = require("rundom-css-reference/lib/jsdom/living/css/values/pseudos.js");
  const selectors = parsePseudoElementSelectors(text, globalThis);
  if (!Array.isArray(selectors)) return null;
  let result = "";
  for (const token of selectors) {
    const name = token.name ?? token.value;
    const argument = token.name ? token.value : null;
    if (
      name === "part" ||
      name === "slotted" ||
      (argument?.types.includes("<pt-name-and-class-selector>") &&
        !argument[0].types.includes("<custom-ident>")) ||
      !Object.hasOwn(elements, token.name ? name + "()" : name)
    )
      return null;
    result += serializeComponentValue(token);
  }
  return result || null;
}
