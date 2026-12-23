// Parses author stylesheets and resolves declarations against private DOM state.
import {
  expandedDeclaration,
  fontFeatureValues,
  createDescriptorRuleParser,
  type PositionTry,
  bindCSSWrapper,
  canonicalSelectorList,
  grammarLonghands,
  importResource,
  parseContainerConditions,
  validPseudoSelectorList,
  type FunctionRuleData,
  type BoundRule,
  type FontFaceData,
  serializeShorthand,
  serializeDeclarationBlock,
  type ShorthandSource,
  defaultMediaQuery,
  computedPositionArea,
  computedPseudoTarget,
  longhandDefinition,
  registeredProperty,
  specifiedDeclaration,
  orderedDeclaration,
  specifiedMediaQuery,
  type RegisteredProperty,
} from "./css-reference.js";
import {
  dependsOnWinnersOnly,
  keepsOwnText,
  substitutionFunction,
  substitutionFrame,
  type SubstitutionFrame,
} from "./css-substitution.js";
import { ownedString } from "./owned-string.js";
import { createRequire } from "node:module";
import { serializePhysicalBorder, isPhysicalBorder } from "./css-border-serialization.js";
import { InlineDeclaration, parseInlineBlock } from "./inline-declaration.js";
import { parseSizeDeclaration } from "./css-sizing.js";
import { inheritedProperties as inherited } from "./css-inherited.js";
import {
  matchUserAgentRules,
  userAgentEntries,
  userAgentSiblingKey,
  type UserAgentMatches,
  isUserAgentLonghand,
  userAgentSnapshot,
  type UserAgentSelector,
  type UserAgentSnapshot,
} from "./css-user-agent.js";
import { userAgentTable } from "./css-user-agent-rules.js";
import { logicalCounterparts, logicalGroups, logicalPairs } from "./css-logical.js";
import { acceptsAnchors, anchorComponents } from "./css-anchor.js";
import { hasContextlessPercentage, serializeCSSMath } from "./css-numeric.js";
import {
  directExpansion,
  directShorthand,
  directSpecifiedValue,
  reservedWords,
  serializeRGB,
} from "./css-direct-values.js";
import {
  createDeclarationViews,
  type DeclarationImplementation,
  type ProjectedIndexGroup,
  type StyleProperty,
} from "./css-declaration-view.js";
type PublicDeclaration = ReturnType<ReturnType<typeof createDeclarationViews>["expose"]>;
import {
  hasOnlyDeclarations,
  parseNestingStyleSheet,
  normalizeNestingSelector,
} from "./css-nesting.js";
import { defaultTreeAdapter as tree, html, type DefaultTreeAdapterTypes as Raw } from "parse5";
import type { CssNode, Selector, Value, WalkOptionsNoVisit } from "css-tree";
import { createCSSNamespace, readSupportsCondition } from "./css-supports.js";
import {
  functionalColorValue,
  replaceSystemColors,
  specifiedColorFunction,
  systemColor,
} from "./css-colors.js";
import {
  parseSelectorList,
  customStateIdentifier,
  validSelectorCompounds,
  purePseudoSelector,
} from "./selector-syntax.js";
import { compileSelector, compileSimpleSubject, compileTreeSelector } from "./selectors.js";
import { queryDependsOnTreeOrFocus, queryDependsOnlyOnTree } from "./query-index.js";
import { elementLocalName, xmlSpecial } from "./xml.js";
import { createSlotTable } from "./slot-table.js";
import { missingAliases } from "./css-aliases.js";
import { remembered } from "./bounded-cache.js";
import { iterateAsArray } from "./interface-members.js";

const require = createRequire(import.meta.url);
// State pseudo-classes whose answer changes only when a revision does, so frames may certify past
// them: pointer and history states never match, and these read only attributes (any write to
// `disabled`, `href`, `lang`, `readonly`, `required`, `type` or `contenteditable` advances the
// style revision), the tree, and `designMode`, which advances it too. Checkedness, values,
// validity, `:defined`, `:target`, `:dir()`, `:open` and `:state()` change without one.
const revisionedPseudos =
  /:(?:hover|active|visited|link|any-link|enabled|disabled|required|optional|read-only|read-write|lang\([^()]*\))(?![\w-])/gi;
const arrayValues = Array.prototype.values;
const setParsedDeclaration = Symbol();
const storedPropertyValue = Symbol();
const referenceShorthandValue = Symbol();
type Declaration = DeclarationFields &
  Iterable<string> & {
    readonly _length: number;
    [index: number]: string;
    [setParsedDeclaration](name: string, value: string, important: boolean): void;
  };
type DeclarationFields = {
  readonly parentRule: object | null;
  readonly length: number;
  get cssText(): string;
  set cssText(value: string);
  color: string;
  contentVisibility: string;
  display: string;
  item(index: number): string;
  getPropertyValue(name: string): string;
  getPropertyPriority(name: string): string;
  setProperty(name: string, value: string, priority?: string): void;
  removeProperty(name: string): string;
};

const stylesheetInstances = new WeakSet<object>();

type SelectorEntry = {
  part?: { names: string[]; local: boolean; origin: (node: Raw.Element) => boolean };
  slot?: (node: Raw.Element, root?: Raw.ParentNode) => boolean;
  pseudo?: { text: string; match: (node: Raw.Element, root?: Raw.ParentNode) => boolean };
  match: (node: Raw.Element, root?: Raw.ParentNode) => boolean;
  specificity: number;
  hostOnly: boolean;
  subjectKey?: string;
  subjectType?: string;
};
type RuleSelection = {
  text: string;
  entries: SelectorEntry[];
  containsNesting?: boolean;
  treeDependent?: boolean;
  focusDependent?: boolean;
};
type ParsedRuleSelection = { selection: RuleSelection; allMatchable: boolean };
type DeclarationRule = {
  type: 1 | 5;
  selectorText?: string;
  style: PublicDeclaration;
  readonly cssText: string;
};
type ImportRule = {
  readonly type: 3;
  readonly href: string;
  readonly styleSheet: Sheet | null;
  readonly layerName: string | null;
  readonly supportsText: string | null;
  get media(): SheetMedia;
  set media(value: string | null);
  readonly cssText: string;
};
type ImportCondition = {
  resourceText?: string;
  layerName: string | null;
  supportsText: string | null;
  media: string;
};
type GroupingRuleView = {
  readonly type: 0 | 1 | 4 | 6 | 12;
  insertRule(rule: string, index?: number): number;
  deleteRule(index: number): void;
  readonly cssRules: RuleList;
  readonly cssText: string;
};
type ConditionRuleView = GroupingRuleView & {
  readonly conditionText: string;
  readonly matches: boolean;
};
type MarginData = {
  readonly type: 9;
  readonly name: string;
  readonly cssText: string;
  readonly style: PublicDeclaration;
};
type PageData = {
  selectorText: string;
  readonly cssText: string;
  readonly style: PublicDeclaration;
  readonly cssRules: ArrayLike<MarginData>;
  insertRule(text: string, index?: number): number;
  deleteRule(index: number): void;
};
type PageRule = GroupingRuleView & {
  readonly type: 6;
  selectorText: string;
  readonly style: PublicDeclaration;
};
type ScopeRule = GroupingRuleView & {
  readonly type: 0;
  readonly start: string | null;
  readonly end: string | null;
};
type StartingStyleRule = GroupingRuleView & { readonly type: 0 };
type LayerBlockRule = GroupingRuleView & { readonly type: 0; readonly name: string };
type MediaRule = ConditionRuleView & {
  readonly type: 4;
  get media(): SheetMedia;
  set media(value: string | null);
};
type ContainerRule = ConditionRuleView & {
  readonly type: 0;
  readonly containerName: string;
  readonly containerQuery: string;
};
type SupportsRule = ConditionRuleView & { readonly type: 12 };
type KeyframeRule = {
  readonly type: 8;
  keyText: string;
  readonly style: PublicDeclaration;
  readonly cssText: string;
};
type KeyframesRule = {
  readonly type: 7;
  name: string;
  readonly length: number;
  readonly cssRules: RuleList;
  readonly cssText: string;
  readonly [index: number]: (KeyframeRule & RuleParents) | undefined;
  appendRule(rule: string): void;
  deleteRule(select: string): void;
  findRule(select: string): (KeyframeRule & RuleParents) | null;
};
type RuleParents = {
  readonly parentRule: ((GroupingRuleView | KeyframesRule) & RuleParents) | null;
  readonly parentStyleSheet: Sheet | null;
};
const counterDescriptors = [
  ["system", "system"],
  ["symbols", "symbols"],
  ["additiveSymbols", "additive-symbols"],
  ["negative", "negative"],
  ["prefix", "prefix"],
  ["suffix", "suffix"],
  ["range", "range"],
  ["pad", "pad"],
  ["speakAs", "speak-as"],
  ["fallback", "fallback"],
] as const;
type CounterDescriptor = (typeof counterDescriptors)[number][0];
type ViewTransitionData = {
  readonly navigation: string;
  readonly types: readonly string[];
  readonly cssText: string;
};
type FontPaletteValuesData = {
  readonly name: string;
  readonly fontFamily: string;
  readonly basePalette: string;
  readonly overrideColors: string;
  readonly cssText: string;
};
type CounterStyleRule = Record<CounterDescriptor, string> & {
  readonly type: 11;
  name: string;
  readonly cssText: string;
};
type NamespaceRule = {
  readonly type: 10;
  readonly prefix: string;
  readonly namespaceURI: string;
  readonly cssText: string;
};
type LayerStatementRule = {
  readonly type: 0;
  readonly nameList: readonly string[];
  readonly cssText: string;
};
type NestedDeclarationsRule = {
  readonly type: 0;
  readonly style: PublicDeclaration;
  readonly cssText: string;
};
type PositionTryRule = {
  readonly type: 0;
  readonly name: string;
  readonly cssText: string;
  readonly style: ReturnType<ReturnType<typeof createDeclarationViews>["positionDescriptors"]>;
};
type FontFeatureValuesRule = { readonly type: 14; fontFamily: string; readonly cssText: string };
type PropertyRule = {
  readonly type: 0;
  readonly names: readonly string[];
  readonly name: string;
  readonly syntax: string;
  readonly inherits: boolean;
  readonly initialValue: string | null;
  readonly cssText: string;
};
// Inheritance keeps unitless line heights as multipliers. Public snapshots expose their used length.
// Public CSSOM rounds converted dimensions. Keep their original calculation for
// the later computed-value stage so intermediate rounding cannot alter its result.
let calculationSources: WeakMap<object, Map<string, string>> | undefined;
const inlineBaseReaders = new WeakMap<object, () => string>();
let declarationBases: WeakMap<object, Map<string, string>> | undefined;
const urlDependentValue = /(?:url|image-set|var)\(/i;
const orderedStyles = new WeakMap<object, ReturnType<typeof orderedDeclaration>>();
const logicalBoxName =
  /^(?:(?:margin|padding|inset|border)-(?:block|inline)(?:-|$)|border-(?:start|end)-(?:start|end)-radius$)/;
const computedGapRules = new WeakMap<object, SubstitutionFrame>();
let shorthandSources: WeakMap<object, Map<string, ShorthandSource>> | undefined;
function setShorthandSource(owner: object, child: string, value: ShorthandSource): void {
  shorthandSources ??= new WeakMap();
  let entries = shorthandSources.get(owner);
  if (!entries) shorthandSources.set(owner, (entries = new Map()));
  entries.set(child, value);
}
const unitlessLineHeights = new WeakMap<object, string>();
const publicLineHeights = new WeakMap<object, string>();
type QualifiedRule = DeclarationRule &
  GroupingRuleView & { readonly type: 1; selectorText: string };
type NestingMode = "style" | "scope";
type StyleRule = (
  | MarginData
  | StartingStyleRule
  | DeclarationRule
  | NestedDeclarationsRule
  | QualifiedRule
  | PropertyRule
  | FontFeatureValuesRule
  | (ViewTransitionData & { readonly type: 0 })
  | (FontPaletteValuesData & { readonly type: 0 })
  | (FontFaceData & { readonly type: 5 })
  | (FunctionRuleData<RuleList> & { readonly type: 0 })
  | PositionTryRule
  | ImportRule
  | MediaRule
  | SupportsRule
  | ContainerRule
  | ScopeRule
  | LayerStatementRule
  | LayerBlockRule
  | NamespaceRule
  | CounterStyleRule
  | PageRule
  | KeyframeRule
  | KeyframesRule
) &
  RuleParents;
type RuleList = Iterable<StyleRule> & {
  readonly [index: number]: StyleRule | undefined;
  readonly length: number;
  item(index: number): StyleRule | null;
};

type Viewport = { width: number; height: number; resolution: number };
type MediaPredicate = (viewport: Viewport) => boolean | null;
type Rule =
  | {
      kind: "style";
      view: QualifiedRule & RuleParents;
      selection: { current: RuleSelection };
      rules: Rule[];
    }
  | { kind: "nested-declarations"; view: NestedDeclarationsRule & RuleParents }
  | { kind: "declaration"; view: DeclarationRule & RuleParents; selectors: SelectorEntry[] }
  | { kind: "import"; view: ImportRule & RuleParents; imported?: SheetRecord }
  | { kind: "namespace"; view: NamespaceRule & RuleParents }
  | { kind: "keyframe"; view: KeyframeRule & RuleParents }
  | { kind: "keyframes"; view: KeyframesRule & RuleParents; rules: KeyframeEntry[] }
  | { kind: "margin"; view: MarginData & RuleParents }
  | { kind: "page"; view: PageRule & RuleParents; rules: Rule[] }
  | { kind: "property"; view: PropertyRule & RuleParents }
  | { kind: "function"; view: FunctionRuleData<RuleList> & { readonly type: 0 } & RuleParents }
  | { kind: "font-face"; view: FontFaceData & { readonly type: 5 } & RuleParents }
  | { kind: "position-try"; view: PositionTryRule & RuleParents }
  | { kind: "view-transition"; view: ViewTransitionData & { readonly type: 0 } & RuleParents }
  | {
      kind: "font-palette-values";
      view: FontPaletteValuesData & { readonly type: 0 } & RuleParents;
    }
  | { kind: "counter-style"; view: CounterStyleRule & RuleParents }
  | {
      kind: "font-feature-values";
      view: FontFeatureValuesRule & RuleParents;
    }
  | { kind: "layer-statement"; view: LayerStatementRule & RuleParents }
  | {
      kind: "starting-style";
      view: StartingStyleRule & RuleParents;
      rules: Rule[];
    }
  | { kind: "layer-block"; view: LayerBlockRule & RuleParents; rules: Rule[] }
  | { kind: "media"; view: MediaRule & RuleParents; rules: Rule[] }
  | {
      kind: "scope";
      view: ScopeRule & RuleParents;
      rules: Rule[];
      boundaries?: { parent: RuleSelection | undefined; value: ScopeBoundaries | null };
    }
  | { kind: "container"; view: ContainerRule & RuleParents; rules: Rule[] }
  | { kind: "supports"; view: SupportsRule & RuleParents; rules: Rule[] };

type OrderedSubject<T> = { index: number; value: T };
type SubjectIndex<T> = {
  fallback: OrderedSubject<T>[];
  fallbackValues: T[];
  buckets: Map<string, OrderedSubject<T>[]>;
};
const cascadeRuleIndexes = new WeakMap<Rule[], SubjectIndex<Rule> | null>();

function sheetSubjects(record: SheetRecord): Rule | Rule[] | null | undefined {
  if (!record.rules.length) return null;
  if (record.rules.length === 1) return record.rules[0];
  return record.rules.length <= 64 ? record.rules : undefined;
}
function identityRule(rule: Rule): Rule {
  return rule;
}

// Every selector branch must prove a subject before an entire rule or sheet can be skipped.
function addRuleSubjects(rule: Rule | null | undefined, keys: Set<string>): boolean {
  while (rule?.kind === "media" && rule.rules.length <= 1) rule = rule.rules[0] ?? null;
  if (rule === null || rule?.kind === "keyframes" || rule?.kind === "keyframe") return true;
  if (rule?.kind !== "style" || rule.rules.length) return false;
  const selection = rule.selection.current;
  if (selection.containsNesting || selection.entries.length > 32) return false;
  for (const entry of selection.entries) {
    if (entry.match === neverMatchesElement) continue;
    if (entry.subjectKey) keys.add(entry.subjectKey);
    else if (entry.subjectType) keys.add(`|${entry.subjectType}`);
    else return false;
  }
  return true;
}

type IndexBuild<T> = {
  values: T[];
  buckets: Map<string, OrderedSubject<T>[]>;
  fallback: OrderedSubject<T>[];
  entries: number;
};
// Per cache, the last list indexed. A longer list starting with the same values (sheets appended one
// at a time) takes over its buckets, so each append indexes only the new values.
const lastIndexBuilds = new WeakMap<object, IndexBuild<unknown>>();

function cascadeSubjectIndex<T>(
  values: T[],
  cache: WeakMap<T[], SubjectIndex<T> | null>,
  ruleOf: (value: T) => Rule | Rule[] | null | undefined,
): SubjectIndex<T> | undefined {
  if (values.length < 8 || values.length > 4096) return;
  const cached = cache.get(values);
  if (cached !== undefined) return cached ?? undefined;
  const last = lastIndexBuilds.get(cache) as IndexBuild<T> | undefined;
  const extending =
    !!last &&
    last.values.length < values.length &&
    last.values.every((value, index) => values[index] === value);
  // The prefix's own index no longer matches buckets that gain later entries.
  if (extending) cache.delete(last.values);
  const build: IndexBuild<T> = extending
    ? { ...last, values }
    : { values, buckets: new Map(), fallback: [], entries: 0 };
  const { buckets, fallback } = build;
  for (let index = extending ? last.values.length : 0; index < values.length; index++) {
    const value = values[index] as T;
    const ordered = { index, value };
    const rules = ruleOf(value);
    const keys = new Set<string>();
    if (
      Array.isArray(rules)
        ? !rules.every((rule) => addRuleSubjects(rule, keys))
        : !addRuleSubjects(rules, keys)
    ) {
      fallback.push(ordered);
      continue;
    }
    build.entries += keys.size;
    if (build.entries > 8192) {
      lastIndexBuilds.delete(cache);
      cache.set(values, null);
      return;
    }
    for (const key of keys) {
      const bucket = buckets.get(key);
      if (bucket) bucket.push(ordered);
      else buckets.set(key, [ordered]);
    }
  }
  lastIndexBuilds.set(cache, build);
  const index =
    fallback.length <= values.length / 2
      ? { buckets, fallback, fallbackValues: fallback.map(({ value }) => value) }
      : null;
  cache.set(values, index);
  return index ?? undefined;
}

function indexedSubjects<T>(index: SubjectIndex<T>, keys: ReadonlySet<string>): T[] {
  let matching: Set<OrderedSubject<T>> | undefined;
  for (const key of keys) {
    const bucket = index.buckets.get(key);
    if (bucket) {
      matching ??= new Set(index.fallback);
      for (const entry of bucket) matching.add(entry);
    }
  }
  if (!matching) return index.fallbackValues;
  return Array.from(matching)
    .sort((a, b) => a.index - b.index)
    .map(({ value }) => value);
}
type ScopeBoundaries = { root: RuleSelection | undefined; limit: RuleSelection | undefined };
type GroupOwner = {
  parse: (
    text: string,
    namespaces?: Map<string, string>,
    nesting?: NestingMode,
  ) => Omit<SheetRecord, "sheet">;
  namespaces: (sheet: Sheet | null) => Map<string, string> | undefined;
  nesting: (rule: object) => NestingMode | undefined;
  list: (rules: readonly Rule[]) => RuleList;
  selector: (
    text: string,
    namespaces?: ReadonlyMap<string, string>,
    nesting?: NestingMode,
  ) => RuleSelection | undefined;
};
type GroupState = { rules: Rule[]; owner: GroupOwner; list?: RuleList };
// Weak graph records permit borrowed CSSOM operations without sharing Window-local constructors.
type RuleRecord = {
  kind: number;
  parentRule: RuleParents["parentRule"];
  parentStyleSheet: Sheet | null;
  group?: GroupState;
  selection?: { current: RuleSelection };
  declaration?: Declaration | (() => Declaration);
};
const cssRuleRecords = new WeakMap<object, RuleRecord>();
const cssMediaLists = new WeakMap<SheetMedia, ReturnType<typeof parseMediaQuery>>();
function ruleRecord(rule: object): RuleRecord {
  const record = cssRuleRecords.get(rule);
  if (!record) throw new TypeError("Illegal invocation");
  return record;
}
function ruleDeclaration(rule: object): Declaration {
  const record = ruleRecord(rule);
  const style = record.declaration;
  if (!style) throw new TypeError("Illegal invocation");
  if (typeof style !== "function") return style;
  const declaration = style();
  Reflect.set(declaration, "_parentRule", rule);
  record.declaration = declaration;
  return declaration;
}

type KeyframeEntry = Extract<Rule, { kind: "keyframe" }>;
type SheetMedia = {
  readonly [index: number]: string | undefined;
  readonly length: number;
  mediaText: string;
  item(index: number): string | null;
  appendMedium(medium: string): void;
  deleteMedium(medium: string): void;
};
export type Sheet = {
  readonly type: string;
  get media(): SheetMedia;
  set media(value: string);
  readonly cssRules: RuleList;
  readonly rules: RuleList;
  readonly ownerNode: object | null;
  readonly ownerRule: (ImportRule & RuleParents) | null;
  readonly parentStyleSheet: Sheet | null;
  readonly title: string | null;
  readonly href: string | null;
  disabled: boolean;
  insertRule(rule: string, index?: number): number;
  deleteRule(index: number): void;
  addRule(selector?: string, style?: string, index?: number): number;
  removeRule(index?: number): void;
  replaceSync(text: string): void;
  replace(text: string): Promise<Sheet>;
};
const adopted = new WeakMap<Raw.ParentNode, { values: Sheet[]; view: Sheet[] }>();
const constructedSheetDocuments = new WeakMap<Sheet, Raw.Document>();
// Set once any Window adopts a stylesheet; node adoption between documents checks it.
let anyAdoptedStylesheets = false;

/** Indicates whether node adoption needs to look for adopted stylesheets. */
export function hasAdoptedStylesheets(): boolean {
  return anyAdoptedStylesheets;
}

/** Clears a shadow root's existing observable list without replacing it. */
export function clearAdoptedStylesheets(root: Raw.ParentNode): void {
  const state = adopted.get(root);
  if (state) state.values.length = 0;
}

type SheetRecord = { text: string; sheet: Sheet; rules: Rule[]; errors: string[] };

const dimensionProperties = new Set([
  "width",
  "height",
  "min-width",
  "min-height",
  "max-width",
  "max-height",
]);

const borderSides = ["top", "right", "bottom", "left"] as const;
const borderSideColors = new Set(borderSides.map((side) => `border-${side}-color`));
const logicalBorderColors = [
  "border-block-start-color",
  "border-block-end-color",
  "border-inline-start-color",
  "border-inline-end-color",
] as const;
const logicalBorderColorNames = new Set<string>(logicalBorderColors);
// Colours whose resolved value jsdom 31.3.0 takes from the used value, resolving `currentcolor`
// against the element's own colour (computeResolvedValue in lib/jsdom/living/css/resolve.js).
// Borders and color have their own read rules.
const usedColorProperties = new Set([
  "outline-color",
  "-webkit-text-fill-color",
  "-webkit-text-stroke-color",
  "background-color",
  "caret-color",
  "column-rule-color",
  "row-rule-color",
  "text-decoration-color",
  "text-emphasis-color",
  "flood-color",
  "lighting-color",
  "stop-color",
]);
const logicalBorderColorShorthands = new Map<string, readonly [string, string]>([
  ["border-block-color", ["border-block-start-color", "border-block-end-color"]],
  ["border-inline-color", ["border-inline-start-color", "border-inline-end-color"]],
]);

function splitLogicalBorderColors(
  name: string,
  value: string,
): readonly [string, string] | undefined {
  const {
    parsePropertyValue,
  }: {
    parsePropertyValue: (name: string, value: string) => unknown;
  } = require("./css-runtime.cjs").cssStyle;
  if (!Array.isArray(parsePropertyValue(name, value))) return undefined;
  const { parse }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
  try {
    const syntax = parse(value, { context: "value", positions: true });
    if (syntax.type !== "Value") return undefined;
    const [first, second] = syntax.children.toArray();
    if (!first?.loc) return undefined;
    const start = value.slice(first.loc.start.offset, first.loc.end.offset);
    const end = second?.loc ? value.slice(second.loc.start.offset, second.loc.end.offset) : start;
    return [start, end];
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

const borderColorSourceOrder = new WeakMap<object, Map<string, number>>();

type CascadePriority = {
  context: number;
  layer?: number;
  layerIndex?: number;
  weight: number;
  proximity?: number;
  block?: number;
  order?: number;
};

function outranks(candidate: CascadePriority, incumbent: CascadePriority): boolean {
  if (candidate.context !== incumbent.context) return candidate.context > incumbent.context;
  if (candidate.layer !== incumbent.layer) {
    const unlayered = candidate.context >= 2 ? -Infinity : Infinity;
    const candidateLayer = candidate.layer ?? unlayered;
    const incumbentLayer = incumbent.layer ?? unlayered;
    if (candidateLayer !== incumbentLayer) return candidateLayer > incumbentLayer;
  }
  if (candidate.weight !== incumbent.weight) return candidate.weight > incumbent.weight;
  const candidateDistance = candidate.proximity ?? Infinity;
  const incumbentDistance = incumbent.proximity ?? Infinity;
  if (candidateDistance !== incumbentDistance) return candidateDistance < incumbentDistance;
  if (candidate.block !== incumbent.block) return (candidate.block ?? 0) > (incumbent.block ?? 0);
  return (candidate.order ?? 0) > (incumbent.order ?? 0);
}

function physicalBorderSides(writingMode: string, rtl: boolean): readonly string[] {
  if (!writingMode || writingMode === "horizontal-tb") {
    return rtl ? ["top", "bottom", "right", "left"] : ["top", "bottom", "left", "right"];
  }
  const leftward = writingMode.endsWith("-rl");
  const startsAtBottom = rtl !== (writingMode === "sideways-lr");
  return [
    leftward ? "right" : "left",
    leftward ? "left" : "right",
    startsAtBottom ? "bottom" : "top",
    startsAtBottom ? "top" : "bottom",
  ];
}

// Flow-relative widths read their own side's style, as in jsdom.
const borderWidthStyles = new Map(
  [...borderSides, "block-start", "block-end", "inline-start", "inline-end"].map((side) => [
    `border-${side}-width`,
    `border-${side}-style`,
  ]),
);

const borderSideStyles = new Set(borderWidthStyles.values());
const borderSideShorthands = new Set(borderSides.map((side) => `border-${side}`));
const borderShorthands = new Set([
  "border",
  "border-width",
  "border-style",
  "border-color",
  ...borderSideShorthands,
]);

function serializeBox(top: string, right: string, bottom: string, left: string): string {
  if (left !== right) return `${top} ${right} ${bottom} ${left}`;
  if (bottom !== top) return `${top} ${right} ${bottom}`;
  return right === top ? top : `${top} ${right}`;
}

const backgroundPositionAxes = ["background-position-x", "background-position-y"] as const;

const boxShorthands = new Set(["margin", "padding"]);
const boxLonghands = new Set(
  [...boxShorthands].flatMap((property) => borderSides.map((side) => `${property}-${side}`)),
);
const flexLonghands = ["flex-grow", "flex-shrink", "flex-basis"];
const outlineLonghands = ["outline-width", "outline-style", "outline-color"] as const;
const outlineProperties = new Set<string>(["outline", ...outlineLonghands]);
let publicDeclarationProperties: readonly StyleProperty[] | undefined;
function declarationProperties(): readonly StyleProperty[] {
  if (publicDeclarationProperties) return publicDeclarationProperties;
  const vendorNames: readonly string[] = require("./css-property-names.cjs");
  const aliases = (name: string) => [
    name,
    name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()),
  ];
  const overrides = [
    "font",
    "background",
    ...[...outlineProperties, ...dimensionProperties].flatMap(aliases),
  ].filter((name) => vendorNames.includes(name));
  const names = new Set([...overrides, "size", ...vendorNames]);
  return (publicDeclarationProperties = Array.from(names, (name) => ({
    name,
    property:
      name === "cssFloat"
        ? "float"
        : name
            .replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase())
            .replace(/^webkit-/, "-webkit-"),
  })));
}
const textDecorationLonghands = ["line", "thickness", "style", "color"].map(
  (part) => `text-decoration-${part}`,
);
const deferredShorthandLonghands = new Map<string, readonly string[]>([
  ["margin", borderSides.map((side) => `margin-${side}`)],
  ["padding", borderSides.map((side) => `padding-${side}`)],
  ["flex", flexLonghands],
  [
    "background",
    [
      "background-image",
      "background-position-x",
      "background-position-y",
      "background-size",
      "background-repeat-x",
      "background-repeat-y",
      "background-attachment",
      "background-origin",
      "background-clip",
      "background-color",
      "background-blend-mode",
    ],
  ],
  ["background-position", backgroundPositionAxes],
  ["outline", outlineLonghands],
  [
    "border",
    borderSides.flatMap((side) =>
      ["width", "style", "color"].map((part) => `border-${side}-${part}`),
    ),
  ],
  ...borderSides.map((side): [string, string[]] => [
    `border-${side}`,
    ["width", "style", "color"].map((part) => `border-${side}-${part}`),
  ]),
  ...["width", "style", "color"].map((part): [string, string[]] => [
    `border-${part}`,
    borderSides.map((side) => `border-${side}-${part}`),
  ]),
]);

function cssLayers(value: string): string[][] {
  if (!value) return [];
  const { parse, generate }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
  try {
    const ast = parse(value, { context: "value" });
    if (ast.type !== "Value") return [];
    const layers: string[][] = [];
    let layer: string[] = [];
    ast.children.forEach((part) => {
      if (part.type === "Operator" && part.value === ",") {
        layers.push(layer);
        layer = [];
      } else layer.push(generate(part));
    });
    layers.push(layer);
    return layers;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return [];
  }
}

// Serializing a block with a background splits each background longhand into layers on every read.
const layerValues = new Map<string, readonly string[]>();
function cssLayerValues(value: string): readonly string[] {
  return remembered(layerValues, value, 1024, () => splitLayerValues(value));
}
function splitLayerValues(value: string): string[] {
  const { parse }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
  const ast = parse(value, { context: "value", positions: true });
  if (ast.type !== "Value") return [];
  const layers: string[] = [];
  let start = 0;
  for (const node of ast.children) {
    if (node.type !== "Operator" || node.value !== "," || !node.loc) continue;
    layers.push(value.slice(start, node.loc.start.offset).trim());
    start = node.loc.end.offset;
  }
  layers.push(value.slice(start).trim());
  return layers;
}

function splitBackgroundPosition(value: string): [string, string] | undefined {
  if (/^(?:inherit|initial|unset|revert(?:-layer)?)$/i.test(value)) return [value, value];
  const layers = cssLayers(value);
  if (!layers.length) return;
  const horizontal: string[] = [];
  const vertical: string[] = [];
  for (const [first, second, third, fourth] of layers) {
    if (!first || !second) return;
    if (fourth || (third && /^(?:top|bottom|center)$/.test(third))) {
      horizontal.push(`${first} ${second}`);
      vertical.push(fourth ? `${third} ${fourth}` : (third ?? "center"));
    } else {
      horizontal.push(first);
      vertical.push(third ? `${second} ${third}` : second);
    }
  }
  return [horizontal.join(", "), vertical.join(", ")];
}

function computePositionAxis(value: string): string {
  return cssLayers(value)
    .map(([edge, offset]) => {
      if (edge === "center") return "50%";
      if (edge === "left" || edge === "top") return offset ?? "0%";
      if (edge === "right" || edge === "bottom")
        return offset ? simplifyCSSCalculation(`calc(100% - ${offset})`) : "100%";
      return edge ?? "0%";
    })
    .join(", ");
}

/** Computes a flow-relative position axis; `reversed` when its start is the right or bottom edge. */
function computeFlowPositionAxis(value: string, reversed: boolean): string {
  return cssLayers(value)
    .map(([edge = "0%", offset]) => {
      if (edge === "center") return "50%";
      const fromEnd = edge === "end";
      const distance = offset ?? (fromEnd || edge === "start" ? "0%" : edge);
      return fromEnd === reversed ? distance : simplifyCSSCalculation(`calc(100% - ${distance})`);
    })
    .join(", ");
}

const computedInitialValues = new Map([
  ["background-color", "rgba(0, 0, 0, 0)"],
  ["display", "inline"],
  ["continue", "normal"],
  ["content-visibility", "visible"],
  ["border-image", "none"],
  ["background-image", "none"],
  ["background-position-x", "0%"],
  ["background-position-y", "0%"],
  ["box-shadow", "currentcolor none"],
  ["color-scheme", "normal"],
  ["fill", "rgb(0, 0, 0)"],
  ["flex-basis", "auto"],
  ["flex-grow", "0"],
  ["flex-shrink", "1"],
  ["font-family", "monospace"],
  ["font-size", "16px"],
  ["font-style", "normal"],
  ["font-variant", "normal"],
  ["font-weight", "400"],
  ["font-stretch", "100%"],
  ["font-width", "100%"],
  ["line-height", "normal"],
  ["grid-row", "auto"],
  ["opacity", "1"],
  ["z-index", "auto"],
  ["overflow", "visible"],
  ["overflow-x", "visible"],
  ["overflow-y", "visible"],
  ["outline-style", "none"],
  ["outline-width", "3px"],
  ["outline-offset", "0px"],
  ["outline-color", "currentcolor"],
  ["stroke", "none"],
  ["visibility", "visible"],
  ...[...boxLonghands].map((name): [string, string] => [name, "0px"]),
]);

/**
 * The computed value of a longhand that no declaration stores, or undefined when it reads
 * the foreground color or, for a border width, the border style.
 */
function unsetComputedValue(property: string): string | undefined {
  const initial =
    computedInitialValues.get(property) ?? longhandDefinition(property)?.initial ?? "";
  if (
    (initial === "currentcolor" && property !== "box-shadow-color") ||
    (initial === "auto" && property === "caret-color")
  )
    return undefined;
  if (property === "animation-duration" && initial === "auto") return "0s";
  if (property.endsWith("-width") && initial === "medium")
    return property.startsWith("border-") ? undefined : "3px";
  if (property.endsWith("-color") && (initial === "white" || initial === "black"))
    return initial === "white" ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)";
  return initial;
}

/** A CSS-wide keyword is one identifier token, including escaped spellings. */
function canonicalWideKeyword(value: string): string {
  if (!value.includes("/*") && !value.includes("\\")) return value;
  const css: typeof import("css-tree") & CSSTokenizer = require("./css-runtime.cjs").cssTree;
  let identifier: string | undefined;
  let other = false;
  css.tokenize(value, (type, start, end) => {
    if (type === css.tokenTypes.WhiteSpace || type === css.tokenTypes.Comment) return;
    if (type !== css.tokenTypes.Ident || identifier !== undefined) other = true;
    else identifier = css.ident.decode(value.slice(start, end)).toLowerCase();
  });
  return !other &&
    identifier &&
    /^(?:inherit|initial|unset|revert(?:-layer|-rule)?)$/.test(identifier)
    ? identifier
    : value;
}

function normalizeFontLineHeight(value: string): string {
  if (!/\b\d{1,4}\s/.test(value)) return value;
  const {
    parse,
    lexer,
  }: Pick<typeof import("css-tree"), "parse"> & {
    lexer: {
      matchProperty(
        name: string,
        value: CssNode,
      ): {
        error: unknown;
        getTrace(node: CssNode): { type: string; name: string }[] | null;
      };
    };
  } = require("./css-runtime.cjs").cssTree;
  try {
    const ast = parse(value, { context: "value", positions: true });
    if (
      ast.type !== "Value" ||
      ast.children.some((node) => node.type === "Operator" && node.value === "/")
    )
      return value;
    if (!ast.children.some((node) => node.type === "Number")) return value;
    const match = lexer.matchProperty("font", ast);
    if (match.error !== null) return value;
    const size = ast.children
      .toArray()
      .find((node) =>
        match.getTrace(node)?.some((term) => term.type === "Property" && term.name === "font-size"),
      );
    const end = size?.loc?.end.offset;
    return end === undefined ? value : `${value.slice(0, end)} / normal${value.slice(end)}`;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return value;
  }
}

// The color parser validates each whole gradient and resolves its color stops.
// CSSOM orders the interpolation method after the shape or direction.
function serializeGradientImages(
  value: string,
  context?: { currentColor: string; colorScheme: string },
): string {
  const { resolveGradient, utils }: typeof import("@asamuzakjp/css-color") =
    require("./css-runtime.cjs").cssColor;
  return utils
    .splitValue(value, { delimiter: "," })
    .map((layer) => {
      const match = /^(?:repeating-)?(?:linear|radial|conic)-gradient\(/i.exec(layer);
      if (!match) return layer;
      const options = { format: context ? "computedValue" : "specifiedValue", ...context };
      const args = utils.splitValue(layer.slice(match[0].length, -1), { delimiter: "," });
      let source = layer;
      if (args[0]?.startsWith("in ")) {
        const header = utils.splitValue(args[0]);
        const method = header.splice(0, header[3] === "hue" ? 4 : 2);
        if (header.length) {
          const { lexer }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
          if (lexer.matchProperty("background-image", layer).error) return layer;
          args[0] = [...header, ...method].join(" ");
          source = match[0] + args.join(", ") + ")";
        }
      }
      const gradient = resolveGradient(source, options);
      if (!gradient || gradient === "none") return layer;
      const open = gradient.indexOf("(");
      const parts = utils.splitValue(gradient.slice(open + 1, -1), { delimiter: "," });
      const first = parts[0];
      if (!first) return gradient;
      const words = utils.splitValue(first);
      const index = words.indexOf("in");
      if (index >= 0 && words[index + 1]) {
        const hasHue = words[index + 3] === "hue";
        const [, space, hue] = words.splice(index, hasHue ? 4 : 2);
        const sourceStops = args.slice(1);
        const modern = sourceStops.some((stop) => /^(?:color|lab|lch|oklab|oklch)\(/i.test(stop));
        const legacy = sourceStops.every((stop) => {
          const token = utils.splitValue(stop)[0] ?? "";
          return (
            /^#|^[+.\-\d]|^(?:rgb|hsl)a?\([^)]*,/i.test(token) ||
            (/^[a-z]+$/i.test(token) &&
              token.toLowerCase() !== "currentcolor" &&
              !systemColor(token, "normal"))
          );
        });
        if (
          (hue && hue !== "shorter") ||
          !((space === "srgb" && legacy) || (space === "oklab" && modern))
        ) {
          words.push("in", space === "xyz" ? "xyz-d65" : space!);
          if (hue && hue !== "shorter") words.push(hue, "hue");
        }
      }
      if (context) {
        const at = words.indexOf("at");
        if (at >= 0) {
          const end = words.indexOf("in", at);
          const position = words.slice(at + 1, end < 0 ? words.length : end);
          const axes = splitBackgroundPosition(canonicalBackgroundPosition(position.join(" ")));
          if (axes) words.splice(at + 1, position.length, ...axes.map(computePositionAxis));
        }
      }
      parts[0] = words.join(" ");
      return gradient.slice(0, open + 1) + parts.filter(Boolean).join(", ") + ")";
    })
    .join(", ");
}

function canonicalBackgroundPosition(value: string): string {
  if (
    variableSyntax.test(value) ||
    /^(?:inherit|initial|unset|revert(?:-layer)?)$/i.test(value.trim())
  )
    return value;
  return cssLayers(value)
    .map((parts) => {
      const first = parts[0];
      if (parts.length !== 1 || !first) return parts.join(" ");
      return first === "top" || first === "bottom" ? `center ${first}` : `${first} center`;
    })
    .join(", ");
}

// The grammar owns validation and token classification; this adapter only groups
// already-matched background components for the pinned declaration provider.
function splitBackground(value: string): ReadonlyMap<string, string>[] | undefined {
  const {
    parse,
    generate,
    lexer,
  }: Pick<typeof import("css-tree"), "parse" | "generate"> & {
    lexer: {
      matchProperty(
        name: string,
        ast: CssNode,
      ): {
        error: unknown;
        getTrace(node: CssNode): { name: string }[] | null;
      };
    };
  } = require("./css-runtime.cjs").cssTree;
  try {
    const ast = parse(value, { context: "value" });
    if (ast.type !== "Value") return;
    const match = lexer.matchProperty("background", ast);
    if (match.error !== null) return;
    const layers: Map<string, string>[] = [new Map()];
    let layer = layers[0];
    for (const node of ast.children) {
      if (node.type === "Operator" && node.value === ",") {
        layer = new Map();
        layers.push(layer);
        continue;
      }
      if (!layer || (node.type === "Operator" && node.value === "/")) continue;
      const names = new Set(match.getTrace(node)?.map((term) => term.name));
      let property = "";
      if (names.has("bg-image")) property = "background-image";
      else if (names.has("bg-position")) property = "background-position";
      else if (names.has("bg-size")) property = "background-size";
      else if (names.has("repeat-style")) property = "background-repeat";
      else if (names.has("attachment")) property = "background-attachment";
      else if (names.has("background-color")) property = "background-color";
      else if (names.has("visual-box"))
        property = layer.has("background-origin") ? "background-clip" : "background-origin";
      if (!property) continue;
      const previous = layer.get(property);
      const part = generate(node);
      layer.set(property, previous ? `${previous} ${part}` : part);
    }
    for (const entry of layers) {
      const origin = entry.get("background-origin");
      if (origin && !entry.has("background-clip")) entry.set("background-clip", origin);
    }
    return layers;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return;
  }
}

type StyleMutationOperations = {
  setProperty: DeclarationFields["setProperty"];
  removeProperty: DeclarationFields["removeProperty"];
  setText: ((value: string) => void) | undefined;
};
const styleMutationOwners = new WeakMap<object, StyleMutationOperations>();

function writeStyleProperty(
  receiver: DeclarationImplementation,
  name: string,
  value: string,
): void {
  const owner = styleMutationOwners.get(receiver);
  if (!owner) throw new TypeError("Illegal invocation");
  owner.setProperty.call(receiver, name, value, requestedStyleWrites.get(receiver)?.priority ?? "");
}

function writePublicStyleProperty(
  style: DeclarationImplementation,
  name: string,
  property: string,
  value: unknown,
): void {
  if (name === "font") {
    writeStyleProperty(style, property, normalizeFontLineHeight(value === null ? "" : `${value}`));
  } else if (
    name === "background" ||
    outlineProperties.has(property) ||
    dimensionProperties.has(property)
  ) {
    writeStyleProperty(style, property, value === null ? "" : `${value}`);
  } else {
    writeStyleProperty(style, property, cssInput(value, false));
  }
}

const requestedStyleWrites = new WeakMap<object, { property: string; priority: string }>();

function cssInput(value: unknown, replaceEscapedEOF = true): string {
  if (value === null) return "";
  if (typeof value === "symbol") throw new TypeError("Cannot convert a Symbol to a string");
  const text = String(value).toWellFormed();
  const normalized = /[\0\r\f]/.test(text)
    ? text.replace(/\r\n?|\f/g, "\n").replace(/\0/g, "\uFFFD")
    : text;
  return replaceEscapedEOF && normalized.endsWith("\\")
    ? normalized.slice(0, -1) + "\uFFFD"
    : normalized;
}

/** Trims CSS whitespace only: an identifier may end in any other space character. */
function trimCSS(value: string): string {
  return value.trim().length === value.length
    ? value
    : value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "");
}

/** Whether a custom property's validity or stored text depends on its tokens. */
function needsCustomGrammar(value: string): boolean {
  if (!/[()[\]{}'"!;\\]|\/\*/.test(value)) return false;
  if (/['"!;\\]|\/\*/.test(value) || substitutionFunction.test(value)) return true;
  const open: string[] = [];
  for (const [bracket] of value.matchAll(/[()[\]{}]/g)) {
    if (bracket === "(") open.push(")");
    else if (bracket === "[") open.push("]");
    else if (bracket === "{") open.push("}");
    else if (open.pop() !== bracket) return true;
  }
  return open.length !== 0;
}

/** The declared name behind its escapes, as CSSOM exposes it. */
function declaredName(source: string): string {
  if (!source.includes("\\")) return source;
  const { ident }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
  return ident.decode(source);
}

/** The identifier that parses back to a declared name. */
function serializedName(name: string): string {
  if (!name.startsWith("--") || /^[-\w\u0080-\uffff]+$/.test(name)) return name;
  const { ident }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
  return ident.encode(name);
}

/** Whether a declaration's source has a string or URL that a newline or stray quote ended. */
function hasBadToken(source: string): boolean {
  const {
    tokenize,
    tokenTypes,
  }: typeof import("css-tree") & {
    tokenTypes: { BadString: number; BadUrl: number };
    tokenize(source: string, visit: (type: number) => void): void;
  } = require("./css-runtime.cjs").cssTree;
  let bad = false;
  tokenize(source, (type) => {
    bad ||= type === tokenTypes.BadString || type === tokenTypes.BadUrl;
  });
  return bad;
}

const cssNumericToken = /^[+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?$/i;
const alphaValueProperty = /^(?:(?:fill-|stroke-|flood-|stop-)?opacity|shape-image-threshold)$/;

function normalizePropertyInput(property: string, value: string): string {
  if (property.startsWith("--") || /var\(/i.test(value)) return value;
  const name = property.toLowerCase();
  const text = value.trim();
  if (name === "background-image" && /-gradient\(/i.test(text))
    return serializeGradientImages(text);
  if (name === "aspect-ratio" && cssNumericToken.test(text) && Number(text) >= 0)
    return `${Number(text)} / 1`;
  if (cssNumericToken.test(text) && Number(text) === 0) return "0";
  if (name !== "flex" && !borderShorthands.has(name)) return value;
  const { parse, generate }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
  try {
    const ast = parse(value, { context: "value" });
    if (ast.type !== "Value") return value;
    const parts = ast.children.toArray();
    const [grow, shrink, basis] = parts;
    if (
      name === "flex" &&
      parts.length === 3 &&
      grow?.type === "Number" &&
      shrink?.type === "Number" &&
      basis?.type === "Number" &&
      Number(basis.value) === 0
    )
      return `${grow.value} ${shrink.value} 0px`;
    if (name === "flex") return value;
    return parts
      .map((part) => {
        if (part.type === "Number" && Number(part.value) === 0) return "0";
        if (part.type === "Url") {
          const { string }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
          return `url(${string.encode(part.value)})`;
        }
        const text = generate(part);
        if (part.type === "Function" && /calc\(/i.test(text) && !/currentcolor/i.test(text)) {
          const { resolve }: typeof import("@asamuzakjp/css-color") =
            require("./css-runtime.cjs").cssColor;
          return resolve(text, { nullable: true }) ?? text;
        }
        return text;
      })
      .join(" ");
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return value;
  }
}

let shorthandNames: ReadonlyMap<string, readonly (readonly string[])[]> | undefined;
let shorthandMembers: ReadonlySet<string> | undefined;
/** Every longhand that some jsdom shorthand other than `all` covers. */
function coveredLonghands(): ReadonlySet<string> {
  return (shorthandMembers ??= new Set(
    [...referenceShorthands()].flatMap(([name, groups]) => (name === "all" ? [] : groups.flat())),
  ));
}
let shorthandsByLonghand: ReadonlyMap<string, readonly (readonly string[])[]> | undefined;
/** For each longhand, the flattened members of every jsdom shorthand other than `all` covering it. */
function containingShorthands(): ReadonlyMap<string, readonly (readonly string[])[]> {
  if (shorthandsByLonghand) return shorthandsByLonghand;
  const result = new Map<string, (readonly string[])[]>();
  for (const [name, groups] of referenceShorthands()) {
    if (name === "all") continue;
    const members = groups.flat();
    for (const member of members) {
      const lists = result.get(member);
      if (lists) lists.push(members);
      else result.set(member, [members]);
    }
  }
  return (shorthandsByLonghand = result);
}
/** jsdom's shorthand table: each shorthand's longhand groups. */
function referenceShorthands(): ReadonlyMap<string, readonly (readonly string[])[]> {
  return (shorthandNames ??= require("rundom-css-reference/lib/jsdom/living/css/properties/shorthands.js"));
}
// jsdom's block serializer rewrites these declarations; a block without them is serialized as is.
const blockSerializedDeclaration =
  /(?:^|; )(?:(?:column|row)-rule-(?:width|style|color|inset)|grid-(?:template|auto)|corner-|border-(?:top|bottom)-(?:left|right)-radius|animation-range-)/;
// Name classes for direct block serialization: not plain at all, read through
// getPropertyValue's general path, or needing the block serializer.
const plainShorthand = 4;
const plainGeneral = 1;
const plainRescan = 2;
// Longhands whose shorthand cssstyle stores without separate longhand entries.
const unstoredLonghand = /^(?:overflow-[xy]|border-image-|background-(?:position|repeat)-[xy]$)/;

// Physical border components keep cssstyle's setters, which recombine the border shorthands.
const borderComponent = /^border-(?:top|right|bottom|left)-(?:width|style|color)$/;
// An animation cannot animate itself; only its easing applies between keyframes.
const keyframeExcluded = /^(?:-webkit-)?animation(?!-timing-function$)/;
// Longhands whose lone keywords and numbers jsdom rewrites or judges differently from cssstyle.
const grammarOwnedLonghand =
  /^(?:counter-reset$|counter-increment$|counter-set$|(?:animation|transition)-timing-function$|grid-auto-flow$|grid-(?:column|row)-(?:start|end)$|paint-order$|color-scheme$|container-name$|grid-template-areas$|box-shadow$|vertical-align$|transform$|shape-outside$|scale$|object-position$|perspective-origin$|transform-origin$|list-style-image$|text-box-edge$|font-palette$|clip-path$|text-autospace$|text-spacing-|text-transform$|font-variation-settings$|font-synthesis-|font-family$|will-change$|content$|offset-path$|mask-|border-image-|white-space-|text-decoration-line$|position-area|row-rule-|column-rule-|view-transition-|corner-|text-box-|animation-range-|animation-delay-(?:start|end)|alignment-baseline$|zoom$|background-size$|box-shadow-offset$|break-(?:after|before)$|offset-(?:anchor|position)$|stroke-width$)/;
const plainKeyword = /^[a-z][a-z-]*$/;
const plainDimension = /^(?:0|(?:0|[1-9]\d{0,5})(?:\.\d{0,4}[1-9])?(?:[a-z]+|%)?)$/;
const plainReference = /^var\(--[\w-]+\)$/i;
/** Whether cssstyle's verdict and spelling of a lone keyword, number or reference match jsdom's. */
function selfSerialized(name: string, value: string): boolean {
  return (
    (plainKeyword.test(value) && !(name === "display" && value === "flow")) ||
    plainDimension.test(value) ||
    plainReference.test(value) ||
    ((name === "z-index" || name === "order") && /^-[1-9]\d{0,5}$/.test(value))
  );
}

const flattenedCSSLonghands = new Map<string, readonly string[]>();
function shorthandLonghands(
  name: string,
  definitions: ReadonlyMap<string, { longhands?: readonly string[] }>,
): readonly string[] {
  const children = definitions.get(name)?.longhands;
  if (!children) return [];
  const cached = flattenedCSSLonghands.get(name);
  if (cached) return cached;
  const pending = [...children];
  const visited = new Set<string>();
  // Every visited property belongs to the finite, acyclic CSS definition table.
  while (pending.length) {
    const child = pending.pop();
    if (!child || visited.has(child)) continue;
    visited.add(child);
    const nested = definitions.get(child)?.longhands;
    if (nested) pending.push(...nested);
  }
  if (name === "background") visited.add("background-blend-mode");
  const result = [...visited];
  flattenedCSSLonghands.set(name, result);
  return result;
}

// How far cssstyle's store can answer for a block: completely, except for the parts of a shorthand
// awaiting substitution, or not once declarations overlap in a family it cannot recombine.
const exactBlock = 0;
const pendingBlock = 1;
const overlappingBlock = 2;
type OverlapState = typeof exactBlock | typeof pendingBlock | typeof overlappingBlock;
const recombinedFamily =
  /^(?:border(?!-(?:collapse|spacing)$|.*radius$)|background|font|line-height$|flex|all$)/;

const borderLonghands = ["width", "style", "color"].flatMap((part) =>
  borderSides.map((side) => `border-${side}-${part}`),
);
const borderAxis =
  /^border(?:-(?<side>top|right|bottom|left)(?<part>-\w+)?|-(?<component>width|style|color)|-(?<image>image).*)?$/;
/** Whether two border names differ in grouping or importance, so their order decides the text. */
function mixesBorderAxes(name: string, other: string, samePriority: boolean): boolean {
  const left = borderAxis.exec(name)?.groups;
  const right = borderAxis.exec(other)?.groups;
  return (
    !!left &&
    !!right &&
    (!samePriority ||
      !left["side"] !== !right["side"] ||
      !left["part"] !== !right["part"] ||
      (left["side"] !== right["side"] && left["part"] !== right["part"]) ||
      !left["component"] !== !right["component"] ||
      !left["image"] !== !right["image"])
  );
}

type DeclarationBlock = {
  values: ReadonlyMap<string, string>;
  priorities: ReadonlyMap<string, string>;
  properties: readonly string[];
  borderOrder: ReadonlyMap<string, number> | undefined;
  lastBorderOrder: number;
  overlap: OverlapState;
};

type DeclarationViews = ReturnType<typeof createDeclarationViews>;
// The private declaration classes hold no Window state and never escape, so one set per process
// serves every Window; the Window's own views are passed where a public view is published.
const declarationKey = Symbol();
let sharedDeclarationInterface: ReturnType<typeof createDeclarationInterface> | undefined;
function createDeclarationInterface(key: symbol) {
  type BaseDeclaration = DeclarationFields & {
    [index: number]: string;
    _length: number;
    _propertyIndices: Map<string, number>;
    _computed: boolean;
    _priorities: Map<string, string>;
    _values: Map<string, string>;
    _global: Pick<typeof globalThis, "DOMException" | "TypeError">;
    _ownerNode: object | null;
    _parentRule: object | null;
    _readonly: boolean;
    _updating: boolean;
    _onChange: ((text: string) => void) | undefined;
    _setProperty(property: string, value: string, priority: string): void;
    _removeIndexedProperty(index: number): void;
    _clearIndexedProperties(): void;
    _borderSetter(property: string, value: unknown, priority: string | undefined): void;
    _positionLonghandSetter(
      property: string,
      value: string,
      priority: string | undefined,
      shorthand: string,
    ): void;
    _flexBoxSetter(
      property: string,
      value: string,
      priority: string | undefined,
      shorthand: string,
    ): void;
  };
  const {
    CSSStyleDeclaration: Base,
    parsePropertyValue,
    propertyDefinitions,
  }: {
    CSSStyleDeclaration: new (changed?: (text: string) => void) => BaseDeclaration;
    parsePropertyValue: (property: string, value: string) => unknown;
    propertyDefinitions: ReadonlyMap<
      string,
      {
        longhands?: readonly string[];
        initial?: string;
        inherited?: string;
        legacyAliasOf?: string;
      }
    >;
  } = require("./css-runtime.cjs").cssStyle;
  // Preserve the vendor class name when the dependency bundler renames its binding.
  Object.defineProperty(Base, "name", { value: "CSSStyleDeclaration", configurable: true });
  initializeDeclarationMetadata(propertyDefinitions);

  // Classifies a stored declaration name once for direct block serialization (plain* bits).
  const plainNames = new Map<string, number>();
  function plainNameKind(name: string): number {
    let kind = plainNames.get(name);
    if (kind !== undefined) return kind;
    if (name.startsWith("border") || propertyDefinitions.get(name)?.longhands)
      kind = plainShorthand;
    else
      kind =
        (canonicalProperty(name) !== name || name === "size" || grammarLonghands(name)
          ? plainGeneral
          : 0) | (blockSerializedDeclaration.test(name) ? plainRescan : 0);
    plainNames.set(name, kind);
    return kind;
  }

  // cssstyle's verdict depends only on the property and value text; its own LRU key and
  // lookup cost more than this bounded map. Throwing parses are not remembered.
  const acceptedValues = new Map<string, boolean>();
  function acceptsPropertyValue(name: string, value: string): boolean {
    const key = `${name.length}:${name}${value}`;
    let accepted = acceptedValues.get(key);
    if (accepted !== undefined) return accepted;
    accepted = parsePropertyValue(name, value) !== undefined;
    if (acceptedValues.size >= 4096)
      for (const oldest of acceptedValues.keys()) {
        acceptedValues.delete(oldest);
        break;
      }
    acceptedValues.set(key, accepted);
    return accepted;
  }

  function canonicalProperty(name: string): string {
    return propertyDefinitions.get(name)?.legacyAliasOf ?? missingAliases.get(name) ?? name;
  }
  // Every longhand a stored shorthand or alias can write while a declaration materializes.
  const writtenLonghands = new Map<string, ReadonlySet<string>>();
  function writes(source: string): ReadonlySet<string> {
    const known = writtenLonghands.get(source);
    if (known) return known;
    const found = new Set([canonicalProperty(source)]);
    const pending = [source];
    // Both tables are finite and acyclic.
    while (pending.length) {
      const next = pending.pop() ?? "";
      for (const child of [
        ...shorthandLonghands(next, propertyDefinitions),
        ...(grammarLonghands(next) ?? []),
      ]) {
        if (found.has(child)) continue;
        found.add(child);
        pending.push(child);
      }
    }
    writtenLonghands.set(source, found);
    return found;
  }
  // The flow-relative or physical longhands each declared name writes, for logical pairing.
  const logicalWrites = new Map<string, readonly string[]>();
  function writtenLogicalLonghands(source: string): readonly string[] {
    let known = logicalWrites.get(source);
    if (known) return known;
    // A group's own shorthand writes its physical side even where cssstyle lists no longhands.
    known = logicalCounterparts.has(source)
      ? [source]
      : source.startsWith("--")
        ? []
        : [
            ...new Set([
              ...[...writes(source)].filter((name) => logicalCounterparts.has(name)),
              ...(logicalGroups.get(source)?.[1] ?? []),
            ]),
          ];
    if (!source.startsWith("--")) logicalWrites.set(source, known);
    return known;
  }
  /** Whether a declared name writes a longhand `name` can pair with in some writing mode. */
  function writesCounterpart(name: string, declared: Iterable<string>): boolean {
    const counterparts = logicalCounterparts.get(name);
    if (!counterparts) return false;
    for (const source of declared)
      if (writtenLogicalLonghands(source).some((member) => counterparts.includes(member)))
        return true;
    return false;
  }
  /**
   * The computed value of `name` when none of the `declared` winners can write it and it reads
   * no other property; undefined sends the read to the materialized declaration. Margins and
   * every longhand whose flow-relative or physical pair is declared pair with it, and border
   * longhands read each other or the foreground.
   */
  function unsetValue(name: string, declared: Iterable<string>): string | undefined {
    if (
      inherited.has(name) ||
      name === "color" ||
      name.startsWith("margin-") ||
      !propertyDefinitions.has(name) ||
      plainNameKind(name) & (plainShorthand | plainGeneral)
    )
      return undefined;
    const counterparts = logicalCounterparts.get(name);
    for (const source of declared) {
      if (source === name || source === "all") return undefined;
      if (counterparts && writtenLogicalLonghands(source).some((n) => counterparts.includes(n)))
        return undefined;
      if (
        !source.startsWith("--") &&
        plainNameKind(source) & (plainShorthand | plainGeneral) &&
        writes(source).has(name)
      )
        return undefined;
    }
    return unsetComputedValue(name);
  }
  // jsdom shorthands whose cssstyle metadata lists no longhands.
  const metadataLonghandless = new Set(
    "rule-inset-cap rule-inset-junction animation-delay background-repeat column-rule-inset-cap column-rule-inset-junction max-size min-size row-rule-inset-cap row-rule-inset-junction size text-box timeline-trigger-activation-range timeline-trigger-active-range glyph-orientation-vertical page-break-after page-break-before page-break-inside".split(
      " ",
    ),
  );
  /** Cheap filter before consulting jsdom's shorthand table, which loads lazily. */
  function mayBeReferenceShorthand(name: string): boolean {
    return !!propertyDefinitions.get(name)?.longhands || metadataLonghandless.has(name);
  }

  function unresolvedMathValue(property: string, value: string): string | undefined {
    if (!/\b(?:calc|min|max|clamp)\(/i.test(value) || /var\(/i.test(value)) return undefined;
    const { parse, walk, generate, lexer }: typeof import("css-tree") =
      require("./css-runtime.cjs").cssTree;
    try {
      const ast = parse(value, { context: "value" });
      if (lexer.matchProperty(property, ast).error !== null) return undefined;
      const percentageHint = parsePropertyValue(property, "1%") !== undefined;
      // Validate arithmetic with compatible representative lengths; retain the
      // original units and complete track list for computed-value context.
      walk(ast, (node, item) => {
        if (node.type === "Dimension" && lexer.matchType("length", node).error === null)
          node.unit = "px";
        else if (node.type === "Percentage" && percentageHint)
          item.data = { type: "Dimension", value: node.value, unit: "px" };
      });
      const { utils }: typeof import("@asamuzakjp/css-color") =
        require("./css-runtime.cjs").cssColor;
      walk(ast, {
        visit: "Function",
        leave(node, item) {
          if (!/^(?:calc|min|max|clamp)$/i.test(node.name)) return;
          const source = generate(node);
          const resolved = utils.cssCalc(source);
          if (resolved === source) return;
          const parsed = parse(resolved, { context: "value" });
          if (parsed.type === "Value" && parsed.children.size === 1 && parsed.children.first)
            item.data = parsed.children.first;
        },
      });
      const validation = new Base();
      validation.setProperty(property, generate(ast));
      return validation.getPropertyValue(property) ? serializeCSSMath(value) : undefined;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return undefined;
    }
  }

  // A block's text is re-serialized after every write and repeats across renders; splicing a shorthand
  // into it depends only on these strings.
  const splicedBlocks = new Map<string, string>();
  /** Replaces the block's physical border declarations with `declared` at the first one; "" when it has none. */
  function spliceBorder(text: string, declared: string): string {
    const { parse }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
    const ast = parse(text, { context: "declarationList", parseValue: false, positions: true });
    if (ast.type !== "DeclarationList") return "";
    const output: string[] = [];
    let emitted = false;
    for (const node of ast.children) {
      if (node.type !== "Declaration" || !node.loc) continue;
      if (isPhysicalBorder(node.property)) {
        if (!emitted) output.push(declared);
        emitted = true;
      } else output.push(text.slice(node.loc.start.offset, node.loc.end.offset) + ";");
    }
    return emitted ? output.join(" ") : "";
  }
  class CSSStyleDeclaration extends Base {
    constructor(token: symbol, onChange?: (text: string) => void) {
      if (token !== key) throw new TypeError("Illegal constructor");
      super(onChange);
      styleMutationOwners.set(this, mutationOperations);
    }
    #writeRevision = 0;
    #precisionRevision = 0;
    // The block's serialization after the last published write; every mutation clears it.
    #serialized: string | undefined;

    override _setProperty(property: string, value: string, priority?: string): void {
      this.#serialized = undefined;
      this.#indexRevision++;
      if (calculationSources?.get(this)?.delete(property)) this.#precisionRevision++;
      shorthandSources?.get(this)?.delete(property);
      if (value && urlDependentValue.test(value)) {
        const reader = inlineBaseReaders.get(this);
        if (reader && !(property.startsWith("--") && this._values.get(property) === value)) {
          declarationBases ??= new WeakMap();
          let bases = declarationBases.get(this);
          if (!bases) declarationBases.set(this, (bases = new Map()));
          const base = reader();
          if (bases.get(property) !== base) this.#precisionRevision++;
          bases.set(property, base);
        }
      } else declarationBases?.get(this)?.delete(property);
      const requested = requestedStyleWrites.get(this);
      if (requested?.property === property) priority = requested.priority;
      else priority ??= requested?.priority ?? "";
      if (
        !this._readonly &&
        this._values.has("font") &&
        (property.startsWith("font-") || property === "line-height")
      )
        super.removeProperty("font");
      if (
        !this._readonly &&
        property.startsWith("text-decoration-") &&
        this._values.has("text-decoration")
      )
        super.removeProperty("text-decoration");
      if (typeof value === "string" && value !== "") this.#writeRevision++;
      if (
        value &&
        (borderSideColors.has(property) ||
          logicalBorderColorNames.has(property) ||
          logicalBorderColorShorthands.has(property))
      ) {
        let order = borderColorSourceOrder.get(this);
        if (!order) borderColorSourceOrder.set(this, (order = new Map()));
        order.set(property, (this.#borderColorOrder += 1));
      }
      if (logicalBorderColorShorthands.has(property) && !variableSyntax.test(value)) {
        const colors = splitLogicalBorderColors(property, value);
        if (colors && colors[0] === colors[1]) value = colors[0];
      }
      super._setProperty(property, value, priority);
    }
    override _borderSetter(property: string, value: unknown, priority: string | undefined): void {
      const requested = requestedStyleWrites.get(this);
      super._borderSetter(
        property,
        value,
        requested?.property === property ? requested.priority : priority,
      );
    }
    override _positionLonghandSetter(
      property: string,
      value: string,
      priority: string | undefined,
      shorthand: string,
    ): void {
      const requested = requestedStyleWrites.get(this);
      super._positionLonghandSetter(
        property,
        value,
        requested?.property === property ? requested.priority : priority,
        shorthand,
      );
    }
    override _flexBoxSetter(
      property: string,
      value: string,
      priority: string | undefined,
      shorthand: string,
    ): void {
      const requested = requestedStyleWrites.get(this);
      super._flexBoxSetter(
        property,
        value,
        requested?.property === property ? requested.priority : priority,
        shorthand,
      );
    }
    #borderColorOrder = 0;
    snapshotBlock(limit = 96, characterLimit = 8192): DeclarationBlock | undefined {
      if (shorthandSources?.get(this)?.size || calculationSources?.get(this)?.size) return;
      if (this._values.size > limit || this._length > limit || this._priorities.size > limit)
        return;
      let characters = 0;
      for (const [name, value] of this._values) characters += name.length + value.length;
      if (characters > characterLimit) return;
      return {
        values: new Map(this._values),
        priorities: new Map(this._priorities),
        properties: Array.from({ length: this._length }, (_, index) => this[index] ?? ""),
        borderOrder: borderColorSourceOrder.get(this) && new Map(borderColorSourceOrder.get(this)),
        lastBorderOrder: this.#borderColorOrder,
        overlap: this.#overlap,
      };
    }

    restoreBlock(block: DeclarationBlock): void {
      this.#serialized = undefined;
      this.#indexRevision++;
      this._values = new Map(block.values);
      this._priorities = new Map(block.priorities);
      this._length = block.properties.length;
      for (const [index, name] of block.properties.entries()) {
        this[index] = name;
        this._propertyIndices.set(name, index);
      }
      this.#borderColorOrder = block.lastBorderOrder;
      this.#overlap = block.overlap;
      if (block.borderOrder) borderColorSourceOrder.set(this, new Map(block.borderOrder));
    }
    override get cssText(): string {
      // Only a published write fills this, after the mutation and with change reporting
      // restored; every mutation path (`_setProperty`, `removeProperty`, the setters)
      // clears it first, so cssstyle's own before/after comparison never sees it.
      // Computed declarations serialize empty, as in jsdom; their contexts inherit from a
      // declaration and carry no private fields of their own.
      if (this._computed) return "";
      if (this.#serialized !== undefined) return this.#serialized;
      const ordered =
        this.#overlap === overlappingBlock ? this.reference() : orderedStyles.get(this);
      if (ordered) return ordered.cssText;
      const plain = this.#plainBlockText();
      let text = plain ?? this.#dependencyText();
      const pending = shorthandSources?.get(this)?.size;
      if (pending || this.#completesShorthand()) {
        // CSSOM deliberately hides the value of a longhand with a pending shorthand.
        // Feed its specified source into the serializer while preserving original order.
        const declarations: string[] = [];
        for (let i = 0; i < this._length; i++) {
          const name = this[i];
          if (!name) continue;
          // cssstyle appends the shorthands it stores; CSSOM declares only their longhands.
          if (
            !pending &&
            referenceShorthands()
              .get(name)
              ?.every((group) => group.every((member) => this._values.has(member)))
          )
            continue;
          const value = shorthandSources?.get(this)?.has(name)
            ? "initial"
            : super.getPropertyValue(name);
          declarations.push(
            serializedName(name) +
              ": " +
              (value === " " ? "" : value) +
              (super.getPropertyPriority(name) ? " !important;" : ";"),
          );
        }
        text = serializeDeclarationBlock(declarations.join(" "), shorthandSources?.get(this));
      } else if (plain === undefined ? blockSerializedDeclaration.test(text) : this.#plainRescan)
        text = serializeDeclarationBlock(text);
      if (
        this._values.has("background") &&
        this._values.get("background-blend-mode") === "normal" &&
        super.getPropertyPriority("background") ===
          super.getPropertyPriority("background-blend-mode")
      )
        text = text
          .replace(/(?:^|; )background-blend-mode: normal(?: !important)?;(?= |$)/, (match) =>
            match.startsWith(";") ? ";" : "",
          )
          .trim();
      if (!text) return text;
      // Only a serialized physical border can be replaced in the declaration list below.
      const border = text.includes("border")
        ? serializePhysicalBorder((name) => ({
            value: super.getPropertyValue(name),
            priority: super.getPropertyPriority(name),
          }))
        : undefined;
      if (border?.length) {
        const mixedParts =
          border.some((entry) =>
            /^border-(?:top|right|bottom|left)-(?:width|style|color)$/.test(entry.property),
          ) && border.some((entry) => borderShorthands.has(entry.property));
        const uniformPriority = border.every((entry) => entry.priority === border[0]?.priority);
        const position = (property: string): number =>
          this._propertyIndices.get(property) ??
          Math.min(
            ...shorthandLonghands(property, propertyDefinitions).map(
              (name) => this._propertyIndices.get(name) ?? Infinity,
            ),
          );
        const ordered =
          mixedParts && uniformPriority
            ? border.toSorted((left, right) => position(left.property) - position(right.property))
            : border;
        const declared = ordered
          .map(
            (entry) => `${entry.property}: ${entry.value}${entry.priority ? " !important" : ""};`,
          )
          .join(" ");
        const spliced = remembered(splicedBlocks, `b${declared}\0${text}`, 2048, () =>
          spliceBorder(text, declared),
        );
        if (spliced) {
          text = spliced;
          if (this._values.has("border-image") && /(?:^|; )border-image-source:/.test(text))
            text = serializeDeclarationBlock(text);
        }
      }
      return text;
    }
    #overlap: OverlapState = exactBlock;
    // The block's authored text, for blocks parsed whole.
    #source: (() => string) | undefined;
    // While parsed declarations are stored, overlaps are only recorded.
    #parsing = false;
    #keyframe = false;
    /** Limits the block to the declarations a keyframe accepts. */
    restrictToKeyframe(): void {
      this.#keyframe = true;
    }
    #rejects(name: string, important: boolean): boolean {
      return this.#keyframe && (important || keyframeExcluded.test(name));
    }
    retainSource(read: () => string): void {
      this.#source = read;
    }
    /** jsdom's declaration for a block cssstyle's store cannot answer for, built on first need. */
    reference(): ReturnType<typeof orderedDeclaration> | undefined {
      if (this._computed || this.#parsing) return undefined;
      let ordered = orderedStyles.get(this);
      if (ordered || this.#overlap === exactBlock) return ordered;
      const source = this.#source;
      if (!source) this.#overlap = exactBlock;
      ordered = orderedDeclaration(source ? source() : this.cssText);
      orderedStyles.set(this, ordered);
      return ordered;
    }
    /** The state a write of `name` leaves this block in. */
    #overlapAfter(name: string, value: string, important: boolean): OverlapState {
      if (this.#overlap === overlappingBlock) return overlappingBlock;
      if (this._values.has("all") || (name === "all" && this._values.size)) return overlappingBlock;
      if (!recombinedFamily.test(name)) return this.#overlap;
      const written = writes(name);
      let covered = false;
      for (const other of this._values.keys()) {
        if (other === name || !recombinedFamily.test(other)) continue;
        const members = writes(other);
        let shared = false;
        let contained = true;
        for (const member of members)
          if (written.has(member)) shared = true;
          else contained = false;
        if (
          !contained &&
          (shared || mixesBorderAxes(name, other, important === this._priorities.has(other)))
        )
          return overlappingBlock;
        covered ||= shared;
      }
      if (covered && !this._values.has(name)) return overlappingBlock;
      return written.size > 1 && variableSyntax.test(value) ? pendingBlock : this.#overlap;
    }
    // Advances whenever the stored index list changes.
    #indexRevision = 0;
    #publicNames: { revision: number; names: readonly string[] | undefined } | undefined;
    override _removeIndexedProperty(index: number): void {
      this.#indexRevision++;
      super._removeIndexedProperty(index);
    }
    override _clearIndexedProperties(): void {
      this.#indexRevision++;
      super._clearIndexedProperties();
    }
    /**
     * CSSOM indexes only longhands; cssstyle also indexes the shorthands it stores. A stored
     * shorthand whose longhands are all stored is hidden, and any other expands in place into
     * jsdom's longhand order. Undefined when the stored list is already public.
     */
    publicNames(): readonly string[] | undefined {
      if (this._computed) return;
      const reference = this.reference();
      if (reference)
        return Array.from({ length: reference.length }, (_, index) => reference.item(index));
      if (this.#publicNames?.revision === this.#indexRevision) return this.#publicNames.names;
      let names: string[] | undefined;
      for (let i = 0; i < this._length && !names; i++)
        if (mayBeReferenceShorthand(this[i] ?? "") && referenceShorthands().has(this[i] ?? ""))
          names = [];
      if (names) {
        const shorthands = referenceShorthands();
        const listed = new Set<string>();
        for (let i = 0; i < this._length; i++) {
          const name = this[i] ?? "";
          const members = shorthands.get(name)?.flat();
          if (members?.every((member) => this._values.has(member))) continue;
          for (const member of members ?? [name]) listed.add(member);
        }
        names = [...listed];
      }
      this.#publicNames = { revision: this.#indexRevision, names };
      return names;
    }
    // CSSOM serializes a shorthand in place of its longhands once all of them are declared.
    #completesShorthand(): boolean {
      if (this._computed) return false;
      const containing = containingShorthands();
      for (let i = 0; i < this._length; i++) {
        const lists = containing.get(this[i] ?? "");
        if (lists?.some((members) => members.every((member) => this._values.has(member))))
          return true;
      }
      return false;
    }
    /** cssstyle's block text, with the custom properties it writes unescaped respelled. */
    #dependencyText(): string {
      let text = super.cssText;
      for (let i = 0; i < this._length; i++) {
        const name = this[i] ?? "";
        if (!name.startsWith("--")) continue;
        const value = this._values.get(name) ?? "";
        const declared = serializedName(name);
        if (declared !== name || value === " ")
          text = text.replace(`${name}: ${value}`, () => `${declared}: ${value.trimStart()}`);
      }
      return text;
    }
    // cssstyle's block serializer only rewrites shorthands and border declarations; a block
    // without them is its declarations in order, which skips its per-call normalization.
    // It also records in #plainRescan whether the text needs jsdom's block serializer, which
    // matches blockSerializedDeclaration at a declaration start: at a listed name, or inside a
    // value containing "; ".
    #plainBlockText(): string | undefined {
      if (this._computed) return;
      const direct = !shorthandSources?.get(this)?.size;
      let rescan = false;
      let text = "";
      for (let i = 0; i < this._length; i++) {
        const name = this[i];
        if (name === undefined) return;
        const kind = plainNameKind(name);
        if (kind & plainShorthand) return;
        // A stored, canonical, grammar-free longhand of a specified block reads as its stored
        // value; getPropertyValue reaches the same value through its general checks.
        const value =
          (direct && !(kind & plainGeneral) && super.getPropertyValue(name)) ||
          this.getPropertyValue(name);
        rescan ||= !!(kind & plainRescan) || value.includes("; ");
        const priority = this._priorities.get(name);
        text += `${text ? " " : ""}${serializedName(name)}: ${value === " " ? "" : value}${priority ? ` !${priority}` : ""};`;
      }
      if (rescan) rescan = blockSerializedDeclaration.test(text);
      this.#plainRescan = rescan;
      return text;
    }
    #plainRescan = false;
    #updateStyle<T>(write: () => T, publish: "changed" | "always" = "changed"): T {
      const changed = this._onChange;
      if (!changed || this._updating) return write();
      const before = this.#serialized ?? this.cssText;
      const precisionRevision = this.#precisionRevision;
      this.#serialized = undefined;
      this._onChange = undefined;
      let result: T;
      try {
        result = write();
      } finally {
        this._onChange = changed;
      }
      const after = this.cssText;
      this.#serialized = after;
      if (publish === "always" || after !== before || precisionRevision !== this.#precisionRevision)
        changed(after);
      return result;
    }
    /** Hands the block to jsdom's declaration before a write cssstyle's store cannot represent. */
    #trackWrite(name: string, value: string, important: boolean): void {
      if (this.#parsing || orderedStyles.has(this)) return;
      const overlap = this.#overlapAfter(name, value, important);
      if (overlap === overlappingBlock || (this._onChange && logicalBoxName.test(name))) {
        if (this.#overlap !== overlappingBlock) this.#source = undefined;
        this.#serialized = undefined;
        this.#overlap = overlappingBlock;
        this.reference();
      } else if (overlap !== this.#overlap || this.#source) {
        this.#source = undefined;
        this.#overlap = overlap;
      }
    }
    override removeProperty(property: string): string {
      const owner = styleMutationOwners.get(this);
      if (owner !== mutationOperations) {
        if (!owner) throw new TypeError("Illegal invocation");
        return owner.removeProperty.call(this, property);
      }
      const name = canonicalProperty(cssInput(property, false));
      if (this._readonly)
        throw new this._global.DOMException(
          `Cannot remove property "${property}" from a read-only style declaration.`,
          "NoModificationAllowedError",
        );
      this.#serialized = undefined;
      // Native shorthand setters remove their serialized entry while rebuilding
      // longhands. Only a public removal expands to the complete declaration.
      if (requestedStyleWrites.has(this)) return super.removeProperty(name);
      this.#trackWrite(name, "", false);
      return this.#updateStyle(() => {
        orderedStyles.get(this)?.removeProperty(name);
        return this.#removeProperty(name);
      });
    }
    override set cssText(text: string) {
      const owner = styleMutationOwners.get(this);
      if (owner !== mutationOperations) {
        if (!owner?.setText) throw new TypeError("Illegal invocation");
        owner.setText.call(this, text);
        return;
      }
      let value = String(text ?? "")
        .toWellFormed()
        .replace(/\0/g, "\uFFFD");
      if (value.endsWith("\\")) value = value.slice(0, -1) + "\uFFFD";
      if (this._readonly) {
        throw new this._global.DOMException(
          "Cannot set cssText on a read-only style declaration.",
          "NoModificationAllowedError",
        );
      }
      this.#serialized = undefined;
      const trackOrder =
        this._onChange &&
        /(?:margin|inset|border|padding)-(?:block|inline|start|end)-?/i.test(value);
      this.#updateStyle(() => {
        orderedStyles.delete(this);
        declarationBases?.delete(this);
        calculationSources?.delete(this);
        this.#overlap = exactBlock;
        this.#source = undefined;
        this.#setCSSText(value);
        if (trackOrder) this.#overlap = overlappingBlock;
        if (this.#overlap !== exactBlock && !this.#keyframe) this.#source = () => value;
        // Priorities must refer to entries in the finite parsed declaration block.
        for (const name of this._priorities.keys())
          if (!this._values.has(name)) this._priorities.delete(name);
      }, "always");
    }
    #setCSSText(text: string): void {
      if (this._readonly) {
        super.cssText = text;
        return;
      }
      // Clear through the dependency, then own declaration ordering and importance.
      shorthandSources?.get(this)?.clear();
      super.cssText = "";
      const { parse, generate, ident }: typeof import("css-tree") =
        require("./css-runtime.cjs").cssTree;
      let list: CssNode;
      const mayBreakString = /["'(][^]*[\n\r\f]/.test(text);
      try {
        list = parse(text, {
          context: "declarationList",
          parseValue: false,
          positions: mayBreakString,
        });
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return;
      }
      if (list.type !== "DeclarationList") return;
      let skipAfterRule = false;
      list.children.forEach((node) => {
        if (node.type === "Atrule") return;
        if (node.type === "Rule") {
          skipAfterRule = true;
          return;
        }
        // Declaration-list recovery consumes the next item after a qualified rule.
        if (skipAfterRule) {
          skipAfterRule = false;
          return;
        }
        if (node.type !== "Declaration") return;
        if (
          typeof node.important === "string" &&
          ident.decode(node.important).toLowerCase() !== "important"
        )
          return;
        if (node.loc && hasBadToken(text.slice(node.loc.start.offset, node.loc.end.offset + 1)))
          return;
        const property = declaredName(node.property);
        const custom = property.startsWith("--");
        const name = custom ? property : canonicalProperty(property.toLowerCase());
        const source = trimCSS(generate(node.value));
        const value = custom ? source : cssInput(source, false);
        if (name === "--") return;
        if (!value && custom) {
          if (node.important || this._priorities.get(name) !== "important")
            this._setProperty(name, " ", node.important ? "important" : "");
          return;
        }
        this[setParsedDeclaration](name, value, Boolean(node.important));
      });
    }
    // One parsed declaration of a block, as jsdom's specified order: a later normal declaration
    // never replaces an earlier important one, including the longhands a later shorthand covers.
    [setParsedDeclaration](name: string, value: string, important: boolean): void {
      if (!name.startsWith("--")) name = canonicalProperty(name);
      if (this.#rejects(name, important)) return;
      this.#overlap = this.#overlapAfter(name, value, important);
      this.#parsing = true;
      try {
        this.#storeParsed(name, value, important);
      } finally {
        this.#parsing = false;
      }
    }
    #storeParsed(name: string, value: string, important: boolean): void {
      if (unstoredLonghand.test(name)) this.#releaseStoredShorthands(name, true);
      if (!value || (!important && this._priorities.get(name) === "important")) return;
      const covered = grammarLonghands(name) ?? shorthandLonghands(name, propertyDefinitions);
      const held = important
        ? []
        : covered.filter(
            (child) => this._values.has(child) && this._priorities.get(child) === "important",
          );
      // A redeclared name moves to the end. Longhands of a stored background stay, since its
      // serialization reads that entry.
      const background = this._values.has("background") && !/var\(/i.test(value);
      const moved = [name, ...covered].flatMap((child) => {
        const previous = this._values.get(child);
        return previous === undefined ||
          held.includes(child) ||
          (background && child.startsWith("background-"))
          ? []
          : [child];
      });
      if (moved.length) {
        // A rejected value must leave the block as it was, so it is tried on an empty block first.
        const trial = new CSSStyleProperties(key);
        mutationOperations.setProperty.call(trial, name, value, "");
        if (!trial._length) return;
      }
      for (const child of moved)
        if (child === name && covered.length) super.removeProperty(child);
        else this.#removeProperty(child);
      const entries =
        held.length && !variableSyntax.test(value) && expandedDeclaration(name, value);
      if (entries) {
        // The held longhands keep their place; the shorthand's other longhands follow in order.
        for (const [child, component] of entries.entries)
          if (component && !held.includes(child))
            mutationOperations.setProperty.call(this, child, component, "");
        return;
      }
      const kept = held.map((child) => [child, this._values.get(child) ?? ""] as const);
      mutationOperations.setProperty.call(this, name, value, important ? "important" : "");
      if (!kept.length) return;
      for (const [child, previous] of kept) this._setProperty(child, previous, "important");
      super.removeProperty(name);
    }
    declare [Symbol.iterator]: () => ArrayIterator<string>;
    #removeProperty(property: string): string {
      this.#serialized = undefined;
      const name = property.toLowerCase();
      declarationBases?.get(this)?.delete(name);
      if (calculationSources?.get(this)?.delete(name)) this.#precisionRevision++;
      const longhands =
        name === "background-repeat"
          ? ["background-repeat-x", "background-repeat-y"]
          : name === "border"
            ? // The border shorthand also resets border-image, which its setter stores.
              [
                ...shorthandLonghands(name, propertyDefinitions),
                "border-image",
                ...(grammarLonghands("border-image") ?? []),
              ]
            : (grammarLonghands(name) ?? shorthandLonghands(name, propertyDefinitions));
      if (this._readonly) return super.removeProperty(property);
      if (name.startsWith("background-") && super.getPropertyValue(name))
        super.removeProperty("background");
      if (!longhands.length && !isPhysicalBorder(name)) {
        shorthandSources?.get(this)?.delete(name);
        this.#releaseStoredShorthands(name);
        return super.removeProperty(property);
      }
      const previous = this.getPropertyValue(name);
      const changed = this._onChange;
      const original = changed && !this._updating ? this.cssText : undefined;
      this._onChange = undefined;
      try {
        super.removeProperty(name);
        for (const child of longhands) {
          calculationSources?.get(this)?.delete(child);
          shorthandSources?.get(this)?.delete(child);
          super.removeProperty(child);
        }
        // Longhands listed only in jsdom's table (background-repeat-x) are removed with it too.
        if (name !== "all" && mayBeReferenceShorthand(name))
          for (const child of referenceShorthands().get(name)?.flat() ?? [])
            if (this._values.has(child)) super.removeProperty(child);
        if (isPhysicalBorder(name)) {
          const removed = new Set([name, ...longhands]);
          for (const parent of borderShorthands) {
            if (shorthandLonghands(parent, propertyDefinitions).some((child) => removed.has(child)))
              super.removeProperty(parent);
          }
        }
      } finally {
        this._onChange = changed;
      }
      if (original !== undefined && original !== this.cssText) changed?.(this.cssText);
      return previous;
    }
    /** A longhand cssstyle keeps only inside its stored shorthand's value. */
    #expandedLonghand(longhand: string): string | undefined {
      for (let i = 0; i < this._length; i++) {
        const shorthand = this[i];
        if (!shorthand || !referenceShorthands().get(shorthand)?.flat().includes(longhand))
          continue;
        const entries = expandedDeclaration(shorthand, super.getPropertyValue(shorthand))?.entries;
        const value = entries?.find(([name]) => name === longhand)?.[1];
        if (value) return value;
      }
      return;
    }
    // cssstyle serializes a stored shorthand entry over its longhands. CSSOM stores only
    // longhands, so removing one drops that entry and keeps the shorthand's other longhands.
    #releaseStoredShorthands(longhand: string, keep = false): void {
      let stored = false;
      for (let i = 0; i < this._length && !stored; i++)
        stored = mayBeReferenceShorthand(this[i] ?? "");
      if (!stored || !coveredLonghands().has(longhand)) return;
      for (let i = this._length - 1; i >= 0; i--) {
        const shorthand = this[i];
        const groups = shorthand && referenceShorthands().get(shorthand);
        const members = groups && groups.flat();
        if (!shorthand || shorthand === "all" || !members?.includes(longhand)) continue;
        const priority = super.getPropertyPriority(shorthand);
        let expanded: Map<string, string> | undefined;
        for (const member of members) {
          if ((member === longhand && !keep) || this._values.has(member)) continue;
          const value =
            this.getPropertyValue(member) ||
            (expanded ??= new Map(
              expandedDeclaration(shorthand, super.getPropertyValue(shorthand))?.entries,
            )).get(member);
          if (value) this._setProperty(member, value, priority);
        }
        super.removeProperty(shorthand);
      }
    }
    override getPropertyPriority(property: string): string {
      property = canonicalProperty(property);
      const own = super.getPropertyPriority(property);
      if (own || this._computed || !this._priorities.size) return own;
      if (unstoredLonghand.test(property) && !this._values.has(property)) {
        for (let i = 0; i < this._length; i++) {
          const shorthand = this[i] ?? "";
          if (this._priorities.get(shorthand) && writes(shorthand).has(property))
            return "important";
        }
        return "";
      }
      if (this._values.has(property) || isUserAgentLonghand(property)) return "";
      const children = mayBeReferenceShorthand(property)
        ? (referenceShorthands().get(property)?.flat() ?? [])
        : (grammarLonghands(property) ?? []);
      return children.length &&
        children.every((child) => this.getPropertyPriority(child) === "important")
        ? "important"
        : "";
    }
    #specifiedBackground(): string | undefined {
      const blend = super.getPropertyValue("background-blend-mode");
      if (
        blend &&
        blend !== "normal" &&
        !/^(?:inherit|initial|unset|revert(?:-layer|-rule)?)$/.test(blend)
      )
        return "";
      const names = propertyDefinitions.get("background")?.longhands ?? [];
      const values = names.map((name) => super.getPropertyValue(name));
      const first = values[0];
      if (!first || values.some((value) => !value)) return undefined;
      const priority = super.getPropertyPriority(names[0] ?? "");
      if (names.some((name) => super.getPropertyPriority(name) !== priority)) return "";
      const wide = /^(?:inherit|initial|unset|revert(?:-layer|-rule)?)$/;
      if (values.some((value) => wide.test(value)))
        return values.every((value) => value === first) ? first : "";
      if (values.some((value) => variableSyntax.test(value))) return "";
      const layers = new Map(
        names.map((name, index) => [name, cssLayerValues(values[index] ?? "")]),
      );
      const count = layers.get("background-image")?.length ?? 0;
      if (
        !count ||
        [...layers].some(([name, list]) => name !== "background-color" && list.length !== count)
      )
        return "";
      return Array.from({ length: count }, (_, index) => {
        const read = (name: string) =>
          layers.get(name)?.[name === "background-color" ? 0 : index] ?? "";
        const output: string[] = [];
        for (const name of [
          "background-image",
          "background-position",
          "background-size",
          "background-repeat",
          "background-attachment",
        ]) {
          const value = read(name),
            initial = propertyDefinitions.get(name)?.initial;
          if (name === "background-position") {
            if (
              value !== initial ||
              read("background-size") !== propertyDefinitions.get("background-size")?.initial
            )
              output.push(value);
          } else if (value !== initial)
            output.push(name === "background-size" ? `/ ${value}` : value);
        }
        const origin = read("background-origin"),
          clip = read("background-clip");
        if (origin === clip) {
          output.push(origin);
        } else if (origin === "border-box" && clip.startsWith("border-area")) {
          output.push(clip);
        } else if (origin !== "padding-box" || clip !== "border-box") output.push(origin, clip);
        const color = read("background-color");
        if (index === count - 1 && color !== "transparent") output.push(color);
        return output.join(" ") || "none";
      }).join(", ");
    }
    #invalidatePendingBorder(property: string): void {
      if (!isPhysicalBorder(property)) return;
      const affected = new Set([property, ...shorthandLonghands(property, propertyDefinitions)]);
      for (const shorthand of borderShorthands) {
        if (shorthand === property || !variableSyntax.test(super.getPropertyValue(shorthand)))
          continue;
        if (shorthandLonghands(shorthand, propertyDefinitions).some((child) => affected.has(child)))
          super.removeProperty(shorthand);
      }
    }
    override getPropertyValue(property: string): string {
      return this[storedPropertyValue](property) || this[referenceShorthandValue](property);
    }
    /**
     * Serializes a jsdom shorthand or legacy alias from the longhands public indices list
     * (for example background-position from its -x and -y longhands), which cssstyle cannot
     * recombine. Empty unless every longhand is stored.
     */
    [referenceShorthandValue](property: string): string {
      if (this._computed || !this._length) return "";
      const canonical = canonicalProperty(property);
      if (!mayBeReferenceShorthand(property) && !mayBeReferenceShorthand(canonical)) return "";
      if (!referenceShorthands().has(property)) property = canonical;
      const members = referenceShorthands().get(property)?.flat();
      if (!members || property === "all") return "";
      const pending = shorthandSources?.get(this);
      if (pending?.size && members.some((member) => pending.get(member)?.pending)) {
        // A shorthand awaiting substitution serializes only as its own authored text.
        const source = pending.get(members[0] ?? "");
        return source?.shorthand === property &&
          members.every((member) => pending.get(member)?.text === source.text)
          ? source.text
          : "";
      }
      let text = "";
      let important = false;
      for (const member of members) {
        const value = this._values.get(member);
        if (value === undefined) return "";
        important ||= !!this._priorities.get(member);
        text += `${member}: ${value}${this._priorities.get(member) ? " !important" : ""}; `;
      }
      const direct = important
        ? undefined
        : directShorthand(property, (member) => this._values.get(member) ?? "");
      return direct ?? orderedDeclaration(text).getPropertyValue(property);
    }
    // Symbol-keyed: computed contexts inherit this class through Object.create, without private slots.
    [storedPropertyValue](property: string): string {
      if (this._computed && /^(?:(?:column|row)-)?rule$/.test(property)) {
        const frame = computedGapRules.get(this);
        if (frame) return frame.read(property);
      }
      if (property === "line-height") {
        const resolved = publicLineHeights.get(this);
        if (resolved !== undefined) return resolved;
      }
      if (property === "color") {
        const foreground = completedForegrounds.get(this);
        if (foreground !== undefined) return foreground;
      }
      if (property.startsWith("--")) {
        const inherited = computedCustomValues.get(this);
        if (inherited) return inherited.get(property) ?? this._values.get(property) ?? "";
      }
      property = canonicalProperty(property);
      if (shorthandSources?.get(this)?.get(property)?.pending) return "";
      if (property === "font" && !this._computed && this._values.has("font"))
        return this._values.get("font")!;
      if (property === "border-image" && this._values.has(property))
        return super.getPropertyValue(property);
      const children =
        ((property === "font" || property === "text-decoration") && this._computed) ||
        (property === "size" && !(this instanceof CSSStyleProperties)) ||
        // A longhand of jsdom's sheet has no components; this skips loading the grammar's shorthand map.
        isUserAgentLonghand(property)
          ? undefined
          : grammarLonghands(property);
      if (children && shorthandSources?.get(this)?.size) {
        const source = shorthandSources?.get(this)?.get(children[0]!);
        if (
          source?.shorthand === property &&
          children.every((child) => {
            const entry = shorthandSources?.get(this)?.get(child);
            return entry?.shorthand === property && entry.text === source.text;
          })
        )
          return source.text;
      }
      if (children)
        return serializeShorthand(
          property,
          children,
          (child) => this.getPropertyValue(child),
          (child) => super.getPropertyPriority(child),
          this._computed && (property === "outline" || property === "animation"),
        );
      const value = super.getPropertyValue(property);
      if (!value && !this._computed && unstoredLonghand.test(property)) {
        const expanded = this.#expandedLonghand(property);
        if (expanded) return expanded;
      }
      if (!this._computed && property === "background") {
        const background = this.#specifiedBackground();
        if (background !== undefined) return background;
      }
      if (
        !this._computed &&
        !value &&
        (property === "border" || borderSideShorthands.has(property))
      ) {
        const leaves = shorthandLonghands(property, propertyDefinitions).filter(
          (name) => !propertyDefinitions.get(name)?.longhands,
        );
        const first = leaves[0];
        const keyword = first && super.getPropertyValue(first);
        if (
          keyword &&
          /^(?:inherit|initial|unset|revert(?:-layer)?)$/.test(keyword) &&
          leaves.every(
            (name) =>
              super.getPropertyValue(name) === keyword &&
              super.getPropertyPriority(name) === super.getPropertyPriority(first),
          )
        )
          return keyword;
      }
      if (
        property === "background" &&
        /^(inherit|initial|unset|revert(?:-layer)?)(?:\s+\1)+$/.test(value)
      )
        return value.split(" ")[0] ?? "";
      if (
        !this._computed &&
        !requestedStyleWrites.has(this) &&
        property === "background-position" &&
        value
      )
        return usesTypedValueGrammar(property, value) ? value : canonicalBackgroundPosition(value);
      if (
        this._computed &&
        (property === "background-position" ||
          property === "background-position-x" ||
          property === "background-position-y")
      ) {
        if (
          property === "background-position" &&
          value &&
          backgroundPositionAxes.every((name) => !super.getPropertyValue(name))
        )
          return value;
        const axis = (name: string) => cssLayerValues(super.getPropertyValue(name) || "0%");
        if (property !== "background-position") return axis(property).join(", ");
        const x = axis("background-position-x");
        const y = axis("background-position-y");
        return x.length === y.length ? x.map((v, index) => v + " " + y[index]).join(", ") : "";
      }
      if (property === "background" && this._computed) {
        const layers = [
          cssLayerValues(this.getPropertyValue("background-image")),
          cssLayerValues(this.getPropertyValue("background-position")),
          cssLayerValues(super.getPropertyValue("background-size") || "auto"),
          cssLayerValues(super.getPropertyValue("background-repeat") || "repeat"),
          cssLayerValues(super.getPropertyValue("background-attachment") || "scroll"),
          cssLayerValues(super.getPropertyValue("background-origin") || "padding-box"),
          cssLayerValues(super.getPropertyValue("background-clip") || "border-box"),
        ];
        const count = layers[0]?.length ?? 0;
        if (layers.some((layer) => layer.length !== count)) return "";
        return Array.from({ length: count }, (_, index) => {
          const [image, position, size, repeat, attachment, origin, clip] = layers.map(
            (layer) => layer[index],
          );
          const parts = [];
          if (image !== "none") parts.push(image);
          if (position !== "0% 0%" || size !== "auto") parts.push(position);
          if (size !== "auto") parts.push("/", size);
          if (repeat !== "repeat") parts.push(repeat);
          if (attachment !== "scroll") parts.push(attachment);
          if (
            (origin !== "padding-box" || clip !== "border-box") &&
            !(origin === "border-box" && clip?.startsWith("border-area"))
          )
            parts.push(origin);
          if (clip !== "border-box") parts.push(clip);
          if (index === count - 1) parts.push(this.getPropertyValue("background-color"));
          return parts.join(" ") || "none";
        }).join(", ");
      }
      if (this._computed && boxShorthands.has(property)) {
        const read = (side: string) => this.getPropertyValue(`${property}-${side}`);
        return serializeBox(read("top"), read("right"), read("bottom"), read("left"));
      }
      if ((property === "font" || property === "text-decoration") && this._computed) {
        return serializeShorthand(
          property,
          property === "font" ? grammarLonghands(property)! : textDecorationLonghands,
          (child) =>
            // The shorthand omits a color that computes to currentcolor, whatever its used value.
            child === "text-decoration-color"
              ? super.getPropertyValue(child) || "currentcolor"
              : this.getPropertyValue(child),
          () => "",
          true,
        );
      }
      if (property === "overflow" && this._computed) {
        const x = this.getPropertyValue("overflow-x");
        const y = this.getPropertyValue("overflow-y");
        return x === y ? x : `${x} ${y}`;
      }
      if (property === "flex" && this._computed)
        return `${this.getPropertyValue("flex-grow")} ${this.getPropertyValue("flex-shrink")} ${this.getPropertyValue("flex-basis")}`;
      if (property === "border" && this._computed) {
        const top = this.getPropertyValue("border-top");
        return borderSides.every((side) => this.getPropertyValue(`border-${side}`) === top)
          ? top
          : "";
      }
      if (borderSideShorthands.has(property) && this._computed) {
        return ["width", "style", "color"]
          .map((suffix) => this.getPropertyValue(`${property}-${suffix}`))
          .filter((value) => value !== "none")
          .join(" ");
      }
      if (
        property === "border-width" ||
        property === "border-color" ||
        property === "border-style"
      ) {
        if (!this._computed && value) return value;
        const suffix = property.slice("border-".length);
        const names = borderSides.map((side) => `border-${side}-${suffix}`);
        const [top, right, bottom, left] = names.map((name) => this.getPropertyValue(name));
        if (!top || !right || !bottom || !left) return "";
        if (!this._computed) {
          const priority = this.getPropertyPriority(names[0] ?? "");
          if (names.some((name) => this.getPropertyPriority(name) !== priority)) return "";
          if (
            [top, right, bottom, left].some((side) =>
              /^(?:inherit|initial|unset|revert(?:-layer)?)$/i.test(side),
            )
          )
            return top === right && top === bottom && top === left ? top : "";
        }
        return serializeBox(top, right, bottom, left);
      }
      if (!this._computed) return value;
      if (
        (property === "animation-range-start" || property === "animation-range-end") &&
        value.includes("calc(")
      ) {
        const simplified = value.replace(/calc\(([+-]?(?:\d*\.)?\d+(?:%|[a-z]+))\)/gi, "$1");
        if (simplified !== value) return specifiedDeclaration(property, simplified) ?? value;
      }
      if (property === "animation-duration" && (!value || value.includes("auto")))
        return (super.getPropertyValue("animation-timeline") || "auto") === "auto"
          ? (value || "auto").replaceAll("auto", "0s")
          : value || "auto";
      if (property === "position-area" && value)
        return value === "initial" || value === "unset" ? "none" : computedPositionArea(value);
      const colorPair = logicalBorderColorShorthands.get(property);
      if (colorPair) {
        const start = this.getPropertyValue(colorPair[0]);
        const end = this.getPropertyValue(colorPair[1]);
        return start === end ? start : `${start} ${end}`;
      }
      const pairedStyle = borderWidthStyles.get(property);
      if (pairedStyle) {
        const style = super.getPropertyValue(pairedStyle);
        if (!style || style === "none" || style === "hidden") return "0px";
        if (value === "thin") return "1px";
        if (value === "thick") return "5px";
        return !value || value === "medium" ? "3px" : value;
      }
      if (property === "outline-width") {
        if (value === "thin") return "1px";
        if (value === "thick") return "5px";
        return !value || value === "medium" ? "3px" : value;
      }
      if (property === "outline-color") {
        if (value === "auto" && super.getPropertyValue("outline-style") === "auto") return value;
        if (!value || value === "auto")
          return completedForegrounds.get(this) ?? super.getPropertyValue("color");
      }
      if (borderSideStyles.has(property)) return value || "none";
      if (borderSideColors.has(property) || logicalBorderColorNames.has(property)) {
        const currentColor = completedForegrounds.get(this) ?? super.getPropertyValue("color");
        return value
          ? resolveColor(value, {
              currentColor,
              colorScheme: super.getPropertyValue("color-scheme") || "normal",
            })
          : currentColor;
      }
      if (property === "caret-color" && value) {
        // A computed auto inherits as auto, and each element uses its own color for it.
        const currentColor = completedForegrounds.get(this) ?? super.getPropertyValue("color");
        const colorScheme = super.getPropertyValue("color-scheme") || "normal";
        const [caret = "", text = "auto"] = value.split(/ (?![^(]*\))/);
        const used = (part: string) =>
          part === "auto" ? currentColor : resolveColor(part, { currentColor, colorScheme });
        return text === "auto" ? used(caret) : `${used(caret)} ${used(text)}`;
      }
      if (value && usedColorProperties.has(property) && /currentcolor/i.test(value))
        return resolveColor(value, {
          currentColor: completedForegrounds.get(this) ?? super.getPropertyValue("color"),
          colorScheme: super.getPropertyValue("color-scheme") || "normal",
        });
      if (value) return value;
      const unset = unsetComputedValue(property);
      if (unset !== undefined) return unset;
      // unsetComputedValue declines only border widths and foreground-colored longhands.
      if (property.endsWith("-width")) {
        const style = super.getPropertyValue(property.slice(0, -5) + "style");
        return !style || style === "none" || style === "hidden" ? "0px" : "3px";
      }
      return completedForegrounds.get(this) ?? super.getPropertyValue("color");
    }
    override setProperty(property: string, value: string, priority = ""): void {
      const owner = styleMutationOwners.get(this);
      if (owner !== mutationOperations) {
        if (!owner) throw new TypeError("Illegal invocation");
        owner.setProperty.call(this, property, value, priority);
        return;
      }
      const inputName = cssInput(property, false);
      const name = inputName.startsWith("--")
        ? inputName
        : canonicalProperty(inputName.toLowerCase());
      if (inputName === "--") return;
      // A custom property keeps its source text, line endings included.
      const text =
        inputName.startsWith("--") && typeof value === "string"
          ? value.toWellFormed().replace(/\0/g, "\uFFFD")
          : cssInput(value, false);
      const importance = cssInput(priority).toLowerCase();
      if (this._readonly)
        throw new this._global.DOMException(
          `Cannot set property "${inputName}" on a read-only style declaration.`,
          "NoModificationAllowedError",
        );
      if (text && importance && importance !== "important") return;
      if (this.#rejects(name, importance !== "")) return;
      const tracked = orderedStyles.has(this);
      // Frameworks rewrite whole style objects: a plain longhand already holding this exact value and
      // priority would serialize to the same block, so nothing is written or published.
      if (
        text &&
        this._onChange &&
        !tracked &&
        this._values.get(name) === text &&
        (this._priorities.get(name) ?? "") === importance &&
        !(plainNameKind(name) & (plainShorthand | plainGeneral)) &&
        !/[("'\\]/.test(text) &&
        !shorthandSources?.get(this)?.size &&
        !calculationSources?.get(this)?.size
      )
        return;
      if (!tracked) this.#trackWrite(name, text, importance !== "");
      const ordered = orderedStyles.get(this);
      this.#updateStyle(() => {
        const previous = requestedStyleWrites.get(this);
        requestedStyleWrites.set(this, { property: name.toLowerCase(), priority: importance });
        try {
          this.#setPropertyValue(name, text, importance);
          ordered?.setProperty(name, text, importance);
          if (ordered && writtenLogicalLonghands(name).length)
            this.#followOrder(ordered, writes(name));
        } finally {
          if (previous) requestedStyleWrites.set(this, previous);
          else requestedStyleWrites.delete(this);
        }
      });
    }
    /** Moves declarations jsdom re-appended, because a later logical counterpart was declared. */
    #followOrder(
      ordered: NonNullable<ReturnType<typeof this.reference>>,
      written: ReadonlySet<string>,
    ) {
      const appended = new Set<string>();
      for (let i = ordered.length; i-- && written.has(ordered.item(i));)
        appended.add(ordered.item(i));
      let tail = this._length;
      while (tail && written.has(this[tail - 1] ?? "")) tail--;
      const moved = Array.from({ length: tail }, (_, index) => this[index] ?? "").filter((name) =>
        appended.has(name),
      );
      for (const name of moved) {
        const value = this._values.get(name) ?? "";
        const priority = this._priorities.get(name) ?? "";
        super.removeProperty(name);
        this._setProperty(name, value, priority);
      }
    }
    #setPropertyValue(property: string, value: string, priority: string): void {
      const custom = property.startsWith("--");
      if (value.endsWith("\\") || (custom && needsCustomGrammar(value))) {
        const serialized = specifiedDeclaration(property, value);
        if (serialized !== undefined) this._setProperty(property, serialized, priority);
        return;
      }
      if (custom && value) {
        this._setProperty(property, trimCSS(value) || value, priority);
        return;
      }
      value = canonicalWideKeyword(value);
      if (property.toLowerCase() === "page" && value.toLowerCase() === "auto") value = "auto";
      const name = property.toLowerCase();
      // A pending shorthand leaves none of its longhands' earlier values, and moves to the end.
      if (
        (name === "background" || borderShorthands.has(name)) &&
        this._values.has(name) &&
        /var\(/i.test(value)
      )
        if (name === "background") this.#removeProperty(name);
        else super.removeProperty(name);
      // jsdom stores overflow as its two axes, so a later axis write updates the shorthand.
      if (name === "overflow" && value && !variableSyntax.test(value)) {
        const parsed = expandedDeclaration(name, value);
        if (!parsed) return;
        super.removeProperty(name);
        for (const [child, component] of parsed.entries)
          this._setProperty(child, component, priority);
        return;
      }
      if (
        value &&
        (/^-webkit-box-(?:flex|ordinal-group)$/.test(name) ||
          (!name.startsWith("--") &&
            /^[-+]?(?:[0-9]*\.[0-9]+|[0-9]+)(?:e[+-]?[0-9]+)?(?:[a-z]+|%)?$/i.test(value) &&
            (value.length >= 8 ||
              value === "-0" ||
              // <alpha-value> percentages specify as numbers.
              (value.endsWith("%") && alphaValueProperty.test(name)))))
      ) {
        const serialized = specifiedDeclaration(name, value);
        if (serialized !== undefined) value = serialized;
        if (name.startsWith("-webkit-box-") && serialized !== undefined) {
          this._setProperty(name, serialized, priority);
          return;
        }
      }
      if (
        /^(?:margin|padding|box-shadow)$/.test(name) &&
        (substitutionFunction.test(value) || /var\(/i.test(value))
      ) {
        const parsed = expandedDeclaration(name, value, priority === "important");
        if (!parsed) return;
        for (const [index, [child, component]] of parsed.entries.entries()) {
          const declaration = parsed.declarations[index]!;
          this._setProperty(child, component || parsed.text, priority);
          setShorthandSource(this, child, {
            shorthand: name,
            text: parsed.text,
            pending: !!declaration.pending,
            declaration,
          });
        }
        this._setProperty(name, parsed.text, priority);
        return;
      }
      if (
        value.includes("(") &&
        (substitutionFunction.test(value) ||
          usesTypedValueGrammar(name, value) ||
          (!name.startsWith("--") && /\{|var\(\s*[,)]/i.test(value))) &&
        !propertyDefinitions.get(name)?.longhands &&
        !grammarLonghands(name)
      ) {
        const serialized = specifiedDeclaration(property.startsWith("--") ? property : name, value);
        if (serialized !== undefined) {
          this._setProperty(property, serialized, priority);
          if (
            value !== serialized &&
            ((/[0-9](?:dpi|dpcm|rad|cm|mm|q|pt)\b/i.test(value) && /\d\.\d+/.test(serialized)) ||
              // The grammar serializes a surplus mix share as a negative one it cannot read.
              (/color-mix\(/i.test(value) && / -[\d.]+%/.test(serialized)))
          ) {
            this.#retainCalculation(name, value);
          }
        }
        return;
      }
      if (
        (usesTypedValueGrammar(name, value) ||
          (name === "background" &&
            /(?:border-area|\/|,)/i.test(value) &&
            !variableSyntax.test(value))) &&
        (name === "background" || name === "background-position" || name === "border")
      ) {
        const parsed = expandedDeclaration(name, value, priority === "important");
        if (!parsed) return;
        for (const [child, component] of parsed.entries) {
          this._setProperty(child, component, priority);
        }
        if (parsed.background) {
          this._setProperty("background-position", parsed.background.position, priority);
          this._setProperty("background-repeat", parsed.background.repeat, priority);
        }
        this._setProperty(name, parsed.text, priority);
        return;
      }
      if (
        (name === "background-position" || name === "background-repeat" || name === "box-shadow") &&
        value &&
        !variableSyntax.test(value)
      ) {
        const expanded = expandedDeclaration(name, value, priority === "important");
        if (expanded) {
          for (const [child, component] of expanded.entries)
            this._setProperty(child, component, priority);
          this._setProperty(name, expanded.text, priority);
          return;
        }
      }
      value = normalizePropertyInput(name, value);
      if (!name.startsWith("--") && hasContextlessPercentage(name, value)) return;
      if (!name.startsWith("--") && value.trim() === "") {
        if (name.startsWith("background-")) super.removeProperty("background");
        if (
          name === "background-repeat" ||
          grammarLonghands(name) ||
          isPhysicalBorder(name) ||
          propertyDefinitions.get(name)?.longhands?.length
        )
          this.#removeProperty(name);
        else
          // Native longhand setters also invalidate their reconstructed shorthands.
          super.setProperty(name, "", priority);
        return;
      }
      if (
        /\banchor(?:-size)?\(/i.test(value) &&
        acceptsAnchors(name) &&
        !variableSyntax.test(value)
      ) {
        const components = anchorComponents(name, value);
        if (!components) return;
        const [first, second = first, third = first, fourth = second] = components;
        if (!first) return;
        const longhands = propertyDefinitions.get(name)?.longhands;
        if (longhands?.length === 2 || longhands?.length === 4) {
          this.#removeProperty(name);
          const expanded = [first, second, third, fourth];
          for (const [index, child] of longhands.entries())
            this._setProperty(child, expanded[index]!, priority);
        } else this._setProperty(name, components.join(" "), priority);
        return;
      }
      if (
        name !== "font" &&
        !(name === "border-image" && value.toLowerCase() === "none") &&
        (name !== "size" || this instanceof CSSStyleProperties) &&
        !isUserAgentLonghand(name) &&
        grammarLonghands(name)
      ) {
        const shorthand = expandedDeclaration(name, value, priority === "important");
        if (!shorthand) return;
        for (const [i, [child, component]] of shorthand.entries.entries()) {
          const declaration = shorthand.declarations[i]!;
          this._setProperty(child, component || shorthand.text, priority);
          if (declaration.pending || /repeat\(/i.test(shorthand.text))
            setShorthandSource(this, child, {
              shorthand: name,
              text: shorthand.text,
              pending: !!declaration.pending,
              declaration,
            });
        }
        return;
      }
      if ((name === "font" || name === "text-decoration") && !/var\(/i.test(value)) {
        const declaration = expandedDeclaration(name, value);
        if (!declaration) return;
        this.#removeProperty(name);
        for (const [child, component] of declaration.entries) {
          if (component) this._setProperty(child, component, priority);
        }
        this._setProperty(name, declaration.text, priority);
        return;
      }
      if (name === "size") {
        const parsed = parseSizeDeclaration(value);
        if (parsed !== undefined) this._setProperty(name, parsed, priority);
        return;
      }
      if (
        name === "background" &&
        /^(?:inherit|initial|unset|revert(?:-layer|-rule)?)$/i.test(value)
      ) {
        this.#removeProperty(name);
        // CSSOM lists the position axes directly after background-image.
        for (const child of propertyDefinitions.get(name)?.longhands ?? []) {
          this._setProperty(child, value.toLowerCase(), priority);
          if (child === "background-image")
            for (const axis of backgroundPositionAxes)
              this._setProperty(axis, value.toLowerCase(), priority);
        }
        this._setProperty("background-blend-mode", value.toLowerCase(), priority);
        this._setProperty(name, value.toLowerCase(), priority);
        return;
      }
      // The pinned parser predates this CSS-wide keyword. Its property metadata
      // still owns validity and shorthand expansion; custom properties stay literal.
      if (value.toLowerCase() === "revert-rule" && propertyDefinitions.has(name)) {
        const leaves = shorthandLonghands(name, propertyDefinitions).filter(
          (child) => !propertyDefinitions.get(child)?.longhands,
        );
        this.#removeProperty(name);
        if (leaves.length) {
          for (const child of leaves) this._setProperty(child, "revert-rule", priority);
        } else this._setProperty(name, "revert-rule", priority);
        return;
      }
      if (
        !this._readonly &&
        borderShorthands.has(name) &&
        /^(?:inherit|initial|unset|revert(?:-layer)?)$/i.test(value)
      ) {
        this.#invalidatePendingBorder(name);
        const written = new Set(shorthandLonghands(name, propertyDefinitions));
        const leaves = new Set(borderLonghands.filter((child) => written.has(child)));
        if (name === "border") {
          leaves.add("border-image");
          for (const child of grammarLonghands("border-image") ?? []) leaves.add(child);
        }
        for (const shorthand of borderShorthands)
          if (shorthandLonghands(shorthand, propertyDefinitions).some((child) => leaves.has(child)))
            super.removeProperty(shorthand);
        for (const child of leaves) this._setProperty(child, value.toLowerCase(), priority);
        return;
      }
      if (
        !this._readonly &&
        (name === "color" ||
          (name.endsWith("-color") && name !== "scrollbar-color") ||
          name === "fill" ||
          name === "stroke") &&
        propertyDefinitions.has(name) &&
        !propertyDefinitions.get(name)?.longhands
      ) {
        const serialized = value.startsWith("#")
          ? serializeHexColor(value)
          : (serializeRGB(value) ?? specifiedColorFunction(value));
        if (serialized !== undefined) {
          this._setProperty(name, serialized, priority);
          return;
        }
      }
      if (
        !this._readonly &&
        typeof value === "string" &&
        deferredShorthandLonghands.has(name) &&
        /var\(/i.test(value)
      ) {
        const normalized = priority.toLowerCase();
        if (!normalized || normalized === "important") this._setProperty(name, value, normalized);
        return;
      }
      if (!this._readonly && typeof value === "string" && /^\s*(?:min|max|clamp)\(/i.test(value)) {
        const unresolved = unresolvedMathValue(name, value);
        if (unresolved !== undefined) {
          const probe = new Base();
          probe.setProperty(name, value);
          // Retain valid longhands whose mixed units need computed-value context.
          // Ordinary reducible values keep the native specified-value serializer.
          if (
            dimensionProperties.has(name) ||
            (!propertyDefinitions.get(name)?.longhands && !probe.getPropertyValue(name))
          ) {
            const normalized = priority.toLowerCase();
            if (!normalized || normalized === "important")
              this._setProperty(name, unresolved, normalized);
            return;
          }
          value = serializeCSSMath(value);
        }
      }
      if (
        !this._readonly &&
        name === "background" &&
        !/^(?:inherit|initial|unset|revert(?:-layer)?)$/i.test(value)
      ) {
        const layers = splitBackground(value);
        if (!layers) {
          try {
            if (parsePropertyValue(name, value) !== undefined)
              super.setProperty(property, value, priority);
          } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
          }
          return;
        }
        const names = propertyDefinitions.get("background")?.longhands ?? [];
        const components = new Map<string, string>();
        for (const child of names) {
          const initial = propertyDefinitions.get(child)?.initial ?? "";
          const parts = layers.map((layer) => layer.get(child) ?? initial);
          const raw = child === "background-color" ? (parts.at(-1) ?? initial) : parts.join(", ");
          const probe = new Base();
          probe.setProperty(child, raw);
          // Native longhand setters also validate contextual math inside images.
          if (child !== "background-position" && raw && !probe.getPropertyValue(child)) return;
          components.set(
            child,
            child === "background-position"
              ? canonicalBackgroundPosition(raw)
              : probe.getPropertyValue(child) || raw,
          );
        }
        this.#removeProperty("background");
        for (const [child, component] of components) this._setProperty(child, component, priority);
        this._setProperty("background-blend-mode", "normal", priority);
        // The existing provider serializer reads the complete, canonical longhand block.
        const probe = new Base();
        for (const [child, component] of components) probe._setProperty(child, component, priority);
        probe._setProperty("background", value, priority);
        const serialized = Reflect.get(probe, "background");
        this._setProperty(
          "background",
          typeof serialized === "string" && serialized ? serialized : value,
          priority,
        );
        return;
      }
      if (
        value &&
        !property.startsWith("--") &&
        !propertyDefinitions.get(name)?.longhands &&
        !borderComponent.test(name) &&
        (grammarOwnedLonghand.test(name) || !selfSerialized(name, value))
      ) {
        this.#setSpecified(name, value, priority);
        return;
      }
      if (value && !property.startsWith("--")) {
        try {
          if (!acceptsPropertyValue(name, value)) {
            const unresolved =
              propertyDefinitions.has(name) && !propertyDefinitions.get(name)?.longhands
                ? unresolvedMathValue(name, value)
                : undefined;
            if (unresolved !== undefined) this._setProperty(name, unresolved, priority);
            else this.#setSpecified(name, value, priority);
            return;
          }
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          return;
        }
      }
      if (
        value &&
        !property.startsWith("--") &&
        propertyDefinitions.has(name) &&
        !propertyDefinitions.get(name)?.longhands &&
        !borderComponent.test(name)
      ) {
        // Only a bare zero is ambiguous: a length prints it with its unit, a number without.
        const text = value === "0" ? directSpecifiedValue(name, value) : value;
        if (text !== undefined) {
          this.#releaseStoredShorthands(name, true);
          this._setProperty(name, text, priority);
          return;
        }
      }
      this.#invalidatePendingBorder(name);
      const previousPriority = this._priorities.get(name);
      const revision = this.#writeRevision;
      let replacedPriorities: Map<string, string> | undefined;
      if (!this._updating) {
        const longhands = shorthandLonghands(name, propertyDefinitions);
        if (longhands.length) {
          replacedPriorities = new Map();
          for (const child of longhands) {
            const previous = this._priorities.get(child);
            if (previous !== undefined) replacedPriorities.set(child, previous);
            this._priorities.delete(child);
          }
        }
      }
      super.setProperty(
        property,
        name === "font" && typeof value === "string" ? normalizeFontLineHeight(value) : value,
        priority,
      );
      // cssstyle resets border-image along with border, but without its importance.
      if (name === "border" && priority && this._values.has("border-image"))
        this._priorities.set("border-image", priority);
      if (this.#writeRevision === revision) {
        if (replacedPriorities)
          for (const [child, importance] of replacedPriorities)
            this._priorities.set(child, importance);
        if (previousPriority === undefined) this._priorities.delete(name);
        else this._priorities.set(name, previousPriority);
        if (value && !name.startsWith("--")) this.#setSpecified(name, value, priority);
      }
    }
    #retainCalculation(name: string, value: string): void {
      calculationSources ??= new WeakMap();
      let source = calculationSources.get(this);
      if (!source) calculationSources.set(this, (source = new Map()));
      source.set(name, value);
      this.#precisionRevision++;
    }
    /** Stores jsdom's parse of a value cssstyle would reject or keep in the author's spelling. */
    #setSpecified(name: string, value: string, priority: string): void {
      if (propertyDefinitions.get(name)?.longhands) {
        const expanded = expandedDeclaration(name, value, priority === "important");
        if (!expanded) return;
        this.#removeProperty(name);
        for (const [child, component] of expanded.entries)
          this._setProperty(child, component, priority);
        this._setProperty(name, expanded.text, priority);
        return;
      }
      const serialized = specifiedDeclaration(name, value);
      if (serialized === undefined) return;
      this.#releaseStoredShorthands(name, true);
      this._setProperty(name, serialized, priority);
      // `block math` prints as `math` but computes to block outside MathML.
      if (name === "display" && serialized === "math" && value !== serialized)
        this.#retainCalculation(name, value.toLowerCase());
    }
  }

  const mutationOperations: StyleMutationOperations = {
    setProperty: CSSStyleDeclaration.prototype.setProperty,
    removeProperty: CSSStyleDeclaration.prototype.removeProperty,
    setText: Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, "cssText")?.set,
  };

  const font = Object.getOwnPropertyDescriptor(Base.prototype, "font");
  if (font?.get) {
    Object.defineProperty(CSSStyleDeclaration.prototype, "font", {
      get(this: BaseDeclaration) {
        return this.getPropertyValue("font");
      },
    });
  }

  for (const property of ["background", ...outlineProperties, "size"]) {
    const camel = property.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
    for (const name of new Set([property, camel])) {
      Object.defineProperty(CSSStyleDeclaration.prototype, name, {
        get(this: BaseDeclaration) {
          return this.getPropertyValue(property);
        },
      });
    }
  }
  Object.defineProperty(CSSStyleDeclaration.prototype, Symbol.iterator, {
    value: arrayValues,
    writable: true,
    configurable: true,
  });
  class CSSStyleProperties extends CSSStyleDeclaration {
    get [Symbol.toStringTag](): string {
      return "CSSStyleProperties";
    }
  }
  const computedContexts = new WeakMap<CSSStyleProperties, () => PublicDeclaration>();
  const computedCustomValues = new WeakMap<CSSStyleDeclaration, ReadonlyMap<string, string>>();
  const completedForegrounds = new WeakMap<CSSStyleDeclaration, string>();
  type CustomSnapshot = {
    groups: readonly ProjectedIndexGroup[];
    block: { names: readonly string[]; values: ReadonlyMap<string, string> };
  };
  function computedContext(
    views: DeclarationViews,
    source: CSSStyleProperties,
    inherited?: CustomSnapshot,
    foreground?: string,
    context: CSSStyleProperties = Object.create(source) as CSSStyleProperties,
  ) {
    // Completed frames are immutable; bind context ownership once, never cache a public view.
    const gapRules = computedGapRules.get(source);
    if (gapRules) computedGapRules.set(context, gapRules);
    const lineHeight = unitlessLineHeights.get(source);
    if (lineHeight !== undefined) publicLineHeights.set(context, lineHeight);
    context._global = source._global;
    context._computed = true;
    context._readonly = true;
    styleMutationOwners.set(context, mutationOperations);
    const order = borderColorSourceOrder.get(source);
    if (order) borderColorSourceOrder.set(context, order);
    views.register(context, true);
    if (inherited) computedCustomValues.set(context, inherited.block.values);
    if (foreground !== undefined) completedForegrounds.set(context, foreground);
    const indices =
      inherited || foreground !== undefined
        ? {
            names: inherited?.block.names ?? [],
            groups: inherited?.groups ?? [],
            ...(foreground !== undefined && { last: "color" }),
          }
        : undefined;
    return { style: context, ...(indices && { indices }) };
  }
  function createComputedPublisher(
    views: DeclarationViews,
    source: CSSStyleProperties,
    inherited?: CustomSnapshot,
    foreground?: string,
  ): () => PublicDeclaration {
    const { style, indices } = computedContext(views, source, inherited, foreground);
    const publish = views.freshPublisher(style, indices);
    computedContexts.set(source, publish);
    return publish;
  }
  function computedView(
    views: DeclarationViews,
    source: CSSStyleProperties,
    inherited?: CustomSnapshot,
    foreground?: string,
  ): PublicDeclaration {
    const publish =
      computedContexts.get(source) ?? createComputedPublisher(views, source, inherited, foreground);
    return publish();
  }
  return {
    CSSStyleDeclaration,
    CSSStyleProperties,
    computedContext,
    computedView,
    unsetValue,
    writesCounterpart,
    writtenLogicalLonghands,
  };
}

function sheetIndex(key: PropertyKey): number | undefined {
  return typeof key === "string" && /^(0|[1-9]\d*)$/.test(key) ? Number(key) : undefined;
}

const reservedKeyframesName = /^(?:none|default|initial|inherit|unset|revert(?:-layer)?)$/i;

function parseKeyframesName(text: string): string | undefined {
  const { parse, ident }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
  let ast: CssNode;
  try {
    ast = parse(text, { context: "atrulePrelude", atrule: "keyframes" });
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return;
  }
  if (ast.type !== "AtrulePrelude" || ast.children.size !== 1) return;
  const name = ast.children.first;
  if (name?.type === "String") return name.value || undefined;
  if (name?.type !== "Identifier") return;
  const decoded = ident.decode(name.name);
  return reservedKeyframesName.test(decoded) ? undefined : decoded;
}

function normalizedKeyframes(text: string): string | undefined {
  const css: { lexer: { matchType(name: string, value: string): { error: unknown } } } =
    require("./css-runtime.cjs").cssTree;
  const layers = cssLayers(text);
  if (!layers.length) return;
  const offsets: string[] = [];
  for (const parts of layers) {
    const key = parts.join(" ").toLowerCase();
    if (css.lexer.matchType("keyframe-selector", key).error !== null) return;
    if (key === "from" || key === "to") offsets.push(key === "from" ? "0%" : "100%");
    else
      offsets.push(
        parts
          .map((part) => {
            if (part.endsWith("%")) return `${Number(part.slice(0, -1))}%`;
            return /^(?:calc|min|max|clamp)\(/i.test(part)
              ? serializeCSSMath(part)
              : part.toLowerCase();
          })
          .join(" "),
      );
  }
  return offsets.join(", ");
}

function createRuleInterfaces(
  parseRules: (
    text: string,
    namespaces?: Map<string, string>,
    nesting?: NestingMode,
  ) => Omit<SheetRecord, "sheet">,
  Exception: typeof DOMException,
  mediaList: (text: string) => SheetMedia,
  matchesMedia: (media: SheetMedia) => boolean,
  parseSelectorChange: (
    text: string,
    namespaces?: ReadonlyMap<string, string>,
    nesting?: NestingMode,
  ) => RuleSelection | undefined,
  namespacesForSheet: (sheet: Sheet | null) => Map<string, string> | undefined,
  /** `cascades` marks a style rule's declaration, whose edits change only the elements it applies to. */
  exposeDeclaration: (style: Declaration, cascades?: true) => PublicDeclaration,
  descriptor: ReturnType<typeof createDescriptorRuleParser>["descriptor"],
  parseFontFace: (text: string) => BoundRule<FontFaceData> | undefined,
  parseFunction: (
    text: string,
  ) => { data: FunctionRuleData<RuleList>; bind(owner: object): void } | undefined,
  parseProperty: ReturnType<typeof createDescriptorRuleParser>["property"],
  parsePosition: (text: string) => PositionTry | undefined,
  positionDescriptors: ReturnType<typeof createDeclarationViews>["positionDescriptors"],
  /** Reports each CSSOM edit: of the given rule declaration, or anything else without one. */
  edited: (declaration?: Declaration) => void,
) {
  const key = Symbol();
  const listMembers = new WeakMap<CSSRuleList, readonly Rule[]>();

  /** Rethrows the reference's own DOMException as this Window's. */
  function editReference<Result>(edit: () => Result): Result {
    try {
      return edit();
    } catch (error) {
      // Its wrapper has no Error prototype in the reference's bare global.
      if (error && typeof error === "object" && !(error instanceof Error)) {
        const { message, name } = error as DOMException;
        throw new Exception(message, name);
      }
      throw error;
    }
  }

  function members(list: CSSRuleList): readonly Rule[] {
    const entries = listMembers.get(list);
    if (!entries) throw new TypeError("Illegal invocation");
    return entries;
  }

  class CSSRuleList implements RuleList {
    readonly [index: number]: StyleRule | undefined;

    constructor(token: symbol, rules: readonly Rule[]) {
      if (token !== key) throw new TypeError("Illegal constructor");
      const list = new Proxy(this, {
        get(target, property, receiver) {
          const index = sheetIndex(property);
          return index === undefined ? Reflect.get(target, property, receiver) : rules[index]?.view;
        },
        has(target, property) {
          const index = sheetIndex(property);
          return index === undefined ? Reflect.has(target, property) : index < rules.length;
        },
        ownKeys(target) {
          return [...rules.map((_, index) => String(index)), ...Reflect.ownKeys(target)];
        },
        getOwnPropertyDescriptor(target, property) {
          const index = sheetIndex(property);
          if (index === undefined) return Reflect.getOwnPropertyDescriptor(target, property);
          const value = rules[index]?.view;
          return value === undefined
            ? undefined
            : { value, writable: false, enumerable: true, configurable: true };
        },
        defineProperty(target, property, descriptor) {
          return (
            sheetIndex(property) === undefined &&
            Reflect.defineProperty(target, property, descriptor)
          );
        },
        deleteProperty(target, property) {
          const index = sheetIndex(property);
          return index === undefined
            ? Reflect.deleteProperty(target, property)
            : index >= rules.length;
        },
        preventExtensions: () => false,
      });
      listMembers.set(list, rules);
      return list;
    }

    get length(): number {
      return members(this).length;
    }
    item(index: number): StyleRule | null {
      const rules = members(this);
      if (arguments.length === 0) throw new TypeError("A CSS rule index is required");
      return rules[+index >>> 0]?.view ?? null;
    }
    declare [Symbol.iterator]: () => ArrayIterator<StyleRule>;
    get [Symbol.toStringTag](): string {
      return "CSSRuleList";
    }
  }
  iterateAsArray(CSSRuleList);

  class CSSRule<Kind extends number = number> {
    static readonly STYLE_RULE = 1;
    static readonly CHARSET_RULE = 2;
    static readonly IMPORT_RULE = 3;
    static readonly MEDIA_RULE = 4;
    static readonly FONT_FACE_RULE = 5;
    static readonly PAGE_RULE = 6;
    static readonly KEYFRAMES_RULE = 7;
    static readonly KEYFRAME_RULE = 8;
    static readonly MARGIN_RULE = 9;
    static readonly NAMESPACE_RULE = 10;
    static readonly COUNTER_STYLE_RULE = 11;
    static readonly SUPPORTS_RULE = 12;
    static readonly FONT_FEATURE_VALUES_RULE = 14;
    constructor(token: symbol, kind: Kind) {
      if (token !== key) throw new TypeError("Illegal constructor");
      cssRuleRecords.set(this, { kind, parentRule: null, parentStyleSheet: null });
    }
    get type(): Kind {
      // Only the intrinsic constructor stores a value, preserving its literal kind.
      return ruleRecord(this).kind as Kind;
    }
    get parentRule(): RuleParents["parentRule"] {
      return ruleRecord(this).parentRule;
    }
    get parentStyleSheet(): Sheet | null {
      return ruleRecord(this).parentStyleSheet;
    }
  }
  for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(CSSRule))) {
    if (typeof descriptor.value !== "number") continue;
    const constant = {
      value: descriptor.value,
      writable: false,
      enumerable: true,
      configurable: false,
    };
    Object.defineProperty(CSSRule, name, constant);
    Object.defineProperty(CSSRule.prototype, name, constant);
  }
  for (const name of ["type", "parentRule", "parentStyleSheet"]) {
    Object.defineProperty(CSSRule.prototype, name, { enumerable: true });
  }
  class CSSPositionTryRule extends CSSRule<0> {
    #rule: PositionTry;
    #style: PositionTryRule["style"];
    constructor(token: symbol, rule: PositionTry) {
      super(token, 0);
      this.#rule = rule;
      this.#style = positionDescriptors(rule.style, this);
    }
    get name(): string {
      return this.#rule.name;
    }
    get style() {
      return this.#style;
    }
    get cssText(): string {
      return this.#rule.cssText;
    }
    get [Symbol.toStringTag](): string {
      return "CSSPositionTryRule";
    }
  }
  class CSSFontFeatureValuesRule extends CSSRule<14> {
    #features: NonNullable<ReturnType<typeof fontFeatureValues>>;
    constructor(token: symbol, features: NonNullable<ReturnType<typeof fontFeatureValues>>) {
      super(token, 14);
      this.#features = features;
    }
    get fontFamily(): string {
      return this.#features.fontFamily;
    }
    set fontFamily(value: string) {
      this.#features.fontFamily = cssInput(value);
      edited();
    }
    get cssText(): string {
      return this.#features.cssText;
    }
    get [Symbol.toStringTag](): string {
      return "CSSFontFeatureValuesRule";
    }
  }
  class CSSFontFaceRule extends CSSRule<5> {
    #data: FontFaceData;
    constructor(token: symbol, parsed: BoundRule<FontFaceData>) {
      super(token, 5);
      this.#data = parsed.data;
      parsed.bind(this);
    }
    get style() {
      return this.#data.style;
    }
    get cssText() {
      return this.#data.cssText;
    }
    get [Symbol.toStringTag]() {
      return "CSSFontFaceRule";
    }
  }
  class CSSPropertyRule extends CSSRule<0> implements PropertyRule {
    #registration: Omit<PropertyRule, "type" | "cssText" | "name">;
    constructor(token: symbol, registration: Omit<PropertyRule, "type" | "cssText" | "name">) {
      super(token, 0);
      this.#registration = registration;
    }
    get names() {
      return this.#registration.names;
    }
    get name() {
      return this.names.length === 1 ? this.names[0]! : "";
    }
    get inherits() {
      return this.#registration.inherits;
    }
    get syntax() {
      return this.#registration.syntax;
    }
    get initialValue() {
      return this.#registration.initialValue;
    }
    get cssText() {
      const { ident, string }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
      const names = this.names.map((name) => ident.encode(name)).join(", ");
      const initial = this.initialValue === null ? "" : `initial-value: ${this.initialValue}; `;
      return `@property ${names} { syntax: ${string.encode(this.syntax)}; inherits: ${this.inherits}; ${initial}}`;
    }
    get [Symbol.toStringTag]() {
      return "CSSPropertyRule";
    }
  }
  interface CSSCounterStyleRule extends Record<CounterDescriptor, string> {}
  class CSSKeyframeRule extends CSSRule<8> implements KeyframeRule {
    #keyText: string;
    constructor(token: symbol, offsets: string, declaration: Declaration | (() => Declaration)) {
      super(token, 8);
      ruleRecord(this).declaration = declaration;
      this.#keyText = offsets;
    }
    get style(): PublicDeclaration {
      return exposeDeclaration(ruleDeclaration(this));
    }
    set style(value: string) {
      const style = ruleDeclaration(this);
      style.cssText = `${value}`;
      edited(style);
    }
    get keyText(): string {
      return this.#keyText;
    }
    set keyText(value: string) {
      const offsets = normalizedKeyframes(`${value}`);
      if (offsets === undefined) throw new Exception("Invalid keyframe selector.", "SyntaxError");
      this.#keyText = offsets;
      edited();
    }
    get cssText(): string {
      const text = this.style.cssText;
      return `${this.#keyText} { ${text}${text ? " " : ""}}`;
    }
    get [Symbol.toStringTag](): string {
      return "CSSKeyframeRule";
    }
  }

  const animationStates = new WeakMap<
    CSSKeyframesRule,
    {
      name: string;
      rules: KeyframeEntry[];
      list?: CSSRuleList;
    }
  >();
  function animationState(rule: CSSKeyframesRule) {
    const state = animationStates.get(rule);
    if (!state) throw new TypeError("Expected a CSSKeyframesRule");
    return state;
  }

  class CSSKeyframesRule extends CSSRule<7> implements KeyframesRule {
    readonly [index: number]: (KeyframeRule & RuleParents) | undefined;
    constructor(token: symbol, name: string, rules: KeyframeEntry[]) {
      super(token, 7);
      const list: CSSKeyframesRule = new Proxy(this, {
        get(target, property, receiver) {
          const index = sheetIndex(property);
          return index === undefined ? Reflect.get(target, property, receiver) : rules[index]?.view;
        },
        has(target, property) {
          const index = sheetIndex(property);
          return index === undefined ? Reflect.has(target, property) : index < rules.length;
        },
      });
      cssRuleRecords.set(list, ruleRecord(this));
      animationStates.set(list, { name, rules });
      return list;
    }
    get name(): string {
      return animationState(this).name;
    }
    set name(value: string) {
      animationState(this).name = `${value}`;
      edited();
    }
    get length(): number {
      return animationState(this).rules.length;
    }
    get cssRules(): CSSRuleList {
      const state = animationState(this);
      return (state.list ??= new CSSRuleList(key, state.rules));
    }
    appendRule(rule: string): void {
      if (!arguments.length) throw new TypeError("A keyframe rule is required");
      const text = `@keyframes run-dom { ${rule} }`;
      const { ast, errors: syntaxErrors } = parseStyleSheetSyntax(text);
      const block =
        ast.type === "StyleSheet" && ast.children.size === 1 ? ast.children.first : null;
      if (syntaxErrors.length || block?.type !== "Atrule" || block.block?.children.size !== 1)
        return;
      const { rules, errors } = parseRules(text);
      const animation = rules[0];
      if (
        errors.length ||
        rules.length !== 1 ||
        animation?.kind !== "keyframes" ||
        animation.rules.length !== 1
      )
        return;
      const entry = animation.rules[0];
      if (!entry) return;
      const state = animationState(this);
      attach(entry, ruleRecord(this).parentStyleSheet ?? null, this);
      state.rules.push(entry);
      edited();
    }
    deleteRule(select: string): void {
      if (!arguments.length) throw new TypeError("A keyframe selector is required");
      const offsets = normalizedKeyframes(`${select}`);
      const state = animationState(this);
      const index = state.rules.findIndex((entry) => entry.view.keyText === offsets);
      if (index < 0) return;
      const [removed] = state.rules.splice(index, 1);
      if (removed) detach(removed);
      edited();
    }
    findRule(select: string): (KeyframeRule & RuleParents) | null {
      if (!arguments.length) throw new TypeError("A keyframe selector is required");
      const offsets = normalizedKeyframes(`${select}`);
      return (
        animationState(this).rules.findLast((entry) => entry.view.keyText === offsets)?.view ?? null
      );
    }
    get cssText(): string {
      const { ident, string }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
      const state = animationState(this);
      const name = reservedKeyframesName.test(state.name)
        ? string.encode(state.name)
        : ident.encode(state.name);
      const body = state.rules.map((rule) => `${rule.view.cssText}\n`).join("");
      return `@keyframes ${name} {\n${body}}`;
    }
    get [Symbol.toStringTag](): string {
      return "CSSKeyframesRule";
    }
  }
  iterateAsArray(CSSKeyframesRule);

  class CSSCounterStyleRule extends CSSRule<11> implements CounterStyleRule {
    #rule: CounterStyleRule;
    static {
      for (const [name] of counterDescriptors) {
        Object.defineProperty(this.prototype, name, {
          configurable: true,
          enumerable: true,
          get(this: CSSCounterStyleRule) {
            return this.#rule[name];
          },
          set(this: CSSCounterStyleRule, value: string) {
            this.#rule[name] = value;
            edited();
          },
        });
      }
    }
    constructor(token: symbol, parsed: BoundRule<CounterStyleRule>) {
      super(token, 11);
      this.#rule = parsed.data;
      parsed.bind(this);
    }
    get name() {
      return this.#rule.name;
    }
    set name(value: string) {
      this.#rule.name = value;
      edited();
    }
    get cssText() {
      return this.#rule.cssText;
    }

    get [Symbol.toStringTag](): string {
      return "CSSCounterStyleRule";
    }
  }

  class CSSViewTransitionRule extends CSSRule<0> {
    #rule: ViewTransitionData;
    constructor(token: symbol, parsed: BoundRule<ViewTransitionData>) {
      super(token, 0);
      this.#rule = parsed.data;
      parsed.bind(this);
    }
    get navigation() {
      return this.#rule.navigation;
    }
    get types() {
      return this.#rule.types;
    }
    get cssText() {
      return this.#rule.cssText;
    }
    get [Symbol.toStringTag]() {
      return "CSSViewTransitionRule";
    }
  }
  class CSSFontPaletteValuesRule extends CSSRule<0> {
    #rule: FontPaletteValuesData;
    constructor(token: symbol, parsed: BoundRule<FontPaletteValuesData>) {
      super(token, 0);
      this.#rule = parsed.data;
      parsed.bind(this);
    }
    get name() {
      return this.#rule.name;
    }
    get fontFamily() {
      return this.#rule.fontFamily;
    }
    get basePalette() {
      return this.#rule.basePalette;
    }
    get overrideColors() {
      return this.#rule.overrideColors;
    }
    get cssText() {
      return this.#rule.cssText;
    }
    get [Symbol.toStringTag]() {
      return "CSSFontPaletteValuesRule";
    }
  }
  class CSSNamespaceRule extends CSSRule<10> implements NamespaceRule {
    readonly #prefix: string;
    readonly #namespaceURI: string;
    constructor(token: symbol, prefix: string, namespaceURI: string) {
      super(token, 10);
      this.#prefix = prefix;
      this.#namespaceURI = namespaceURI;
    }
    get prefix(): string {
      return this.#prefix;
    }
    get namespaceURI(): string {
      return this.#namespaceURI;
    }
    get cssText(): string {
      const { string, ident }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
      const prefix = this.#prefix ? `${ident.encode(this.#prefix)} ` : "";
      return `@namespace ${prefix}url(${string.encode(this.#namespaceURI)});`;
    }
    get [Symbol.toStringTag](): string {
      return "CSSNamespaceRule";
    }
  }
  class CSSLayerStatementRule extends CSSRule<0> implements LayerStatementRule {
    readonly #nameList: readonly string[];
    constructor(token: symbol, names: string[]) {
      super(token, 0);
      this.#nameList = Object.freeze(names);
    }
    get nameList(): readonly string[] {
      return this.#nameList;
    }
    get cssText(): string {
      return `@layer ${this.#nameList.join(", ")};`;
    }
    get [Symbol.toStringTag](): string {
      return "CSSLayerStatementRule";
    }
  }
  const importSheets = new WeakMap<ImportRule, Sheet>();
  class CSSImportRule extends CSSRule<3> implements ImportRule {
    #href: string;
    #condition: ImportCondition;
    #media: SheetMedia | undefined;
    constructor(token: symbol, href: string, condition: ImportCondition) {
      super(token, 3);
      this.#href = href;
      this.#condition = condition;
    }
    get href(): string {
      return this.#href;
    }
    get styleSheet(): Sheet | null {
      return importSheets.get(this) ?? null;
    }
    get layerName(): string | null {
      return this.#condition.layerName;
    }
    get supportsText(): string | null {
      return this.#condition.supportsText;
    }
    get media(): SheetMedia {
      return (this.#media ??= mediaList(this.#condition.media));
    }
    set media(value: string | null) {
      this.media.mediaText = value === null ? "" : value;
    }
    get cssText(): string {
      const { string }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
      const parts = [
        `@import ${this.#condition.resourceText ?? `url(${string.encode(this.href)})`}`,
      ];
      if (this.layerName !== null)
        parts.push(this.layerName ? `layer(${this.layerName})` : "layer");
      if (this.supportsText !== null) parts.push(`supports(${this.supportsText})`);
      if (this.media.mediaText) parts.push(this.media.mediaText);
      return parts.join(" ") + ";";
    }
  }
  function groupFor(rule: object): GroupState {
    const group = ruleRecord(rule).group;
    if (!group) throw new TypeError("Illegal invocation");
    return group;
  }

  abstract class CSSGroupingRule<
    Kind extends 0 | 1 | 4 | 6 | 12 = 0 | 1 | 4 | 6 | 12,
  > extends CSSRule<Kind> {
    abstract get cssText(): string;

    constructor(token: symbol, kind: Kind, rules: Rule[]) {
      super(token, kind);
      ruleRecord(this).group = { rules, owner: groupOwner };
    }
    get cssRules(): RuleList {
      const group = groupFor(this);
      return (group.list ??= group.owner.list(group.rules));
    }
    insertRule(rule: string, index = 0): number {
      const group = groupFor(this);
      if (arguments.length === 0) throw new TypeError("A CSS rule is required");
      const text = `${rule}`;
      const position = +index >>> 0;
      if (position > group.rules.length)
        throw new Exception("Rule index out of bounds", "IndexSizeError");
      const sheet = ruleRecord(this).parentStyleSheet ?? null;
      const mode = group.owner.nesting(this);
      if (mode && text.trimStart().startsWith("@")) {
        const ordinary = group.owner.parse(text, group.owner.namespaces(sheet));
        const entry = ordinary.rules[0];
        if (
          ordinary.rules.length === 1 &&
          entry &&
          !["media", "supports", "container", "scope", "layer-block"].includes(entry.kind)
        )
          throw new Exception(
            "This at-rule is not allowed inside a style rule",
            "HierarchyRequestError",
          );
      }
      const parsed = group.owner.parse(
        text,
        group.owner.namespaces(sheet),
        group.owner.nesting(this),
      );
      const { rules } = parsed;
      const errors = parsed.errors.filter((message) => message !== "Colon is expected");
      const entry = rules[0];
      if (
        !errors.length &&
        rules.length === 1 &&
        (entry?.kind === "import" || entry?.kind === "namespace")
      )
        throw new Exception(
          "Imports and namespace rules cannot be nested",
          "HierarchyRequestError",
        );
      let invalid = errors.length !== 0;
      if (invalid && entry?.kind === "style" && rules.length === 1) {
        const { parse }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
        try {
          parse(text, { context: "rule", parseValue: false });
          invalid = false;
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
      }
      if (invalid || rules.length !== 1 || !entry)
        throw new Exception("The rule could not be parsed", "SyntaxError");
      attach(entry, sheet, this);
      group.rules.splice(position, 0, entry);
      edited();
      return position;
    }
    deleteRule(index: number): void {
      const group = groupFor(this);
      if (arguments.length === 0) throw new TypeError("A CSS rule index is required");
      const position = +index >>> 0;
      const entry = group.rules[position];
      if (!entry) throw new Exception("Rule index out of bounds", "IndexSizeError");
      detach(entry);
      group.rules.splice(position, 1);
      edited();
    }
  }

  function nestingMode(rule: object): NestingMode | undefined {
    // Every parent step leaves a node in the finite, acyclic CSSOM rule tree.
    for (
      let current: object | null = rule;
      current;
      current = ruleRecord(current).parentRule ?? null
    ) {
      if (current instanceof CSSStyleRule) return "style";
      if (current instanceof CSSScopeRule) return "scope";
    }
    return undefined;
  }
  class CSSStyleRule extends CSSGroupingRule<1> implements DeclarationRule {
    constructor(
      token: symbol,
      selection: { current: RuleSelection },
      style: Declaration | (() => Declaration),
      rules: Rule[],
    ) {
      super(token, 1, rules);
      const record = ruleRecord(this);
      record.selection = selection;
      record.declaration = style;
    }
    get style(): PublicDeclaration {
      return exposeDeclaration(ruleDeclaration(this), true);
    }
    set style(value: string) {
      const style = ruleDeclaration(this);
      style.cssText = `${value}`;
      edited(style);
    }
    get selectorText(): string {
      return selectionFor(this).current.text;
    }
    set selectorText(value: string) {
      const slot = selectionFor(this),
        owner = groupFor(this).owner;
      const namespaces = owner.namespaces(ruleRecord(this).parentStyleSheet ?? null);
      const parent = ruleRecord(this).parentRule;
      const selection = owner.selector(
        `${value}`,
        namespaces,
        parent ? owner.nesting(parent) : undefined,
      );
      if (selection) slot.current = selection;
      edited();
    }
    get cssText(): string {
      const children = groupFor(this)
        .rules.map((child) => child.view.cssText)
        .filter(Boolean);
      if (!children.length)
        return `${this.selectorText} { ${this.style.cssText}${this.style.length ? " " : ""}}`;
      const declarations = this.style.cssText;
      const parts = declarations ? [declarations, ...children] : children;
      return `${this.selectorText} {\n${parts.map((text) => `  ${text}`).join("\n")}\n}`;
    }
  }
  function selectionFor(rule: object) {
    const slot = ruleRecord(rule).selection;
    if (!slot) throw new TypeError("Illegal invocation");
    return slot;
  }
  class CSSNestedDeclarations extends CSSRule<0> implements NestedDeclarationsRule {
    constructor(token: symbol, style: Declaration) {
      super(token, 0);
      ruleRecord(this).declaration = style;
    }
    get style(): PublicDeclaration {
      return exposeDeclaration(ruleDeclaration(this), true);
    }
    set style(value: string) {
      const style = ruleDeclaration(this);
      style.cssText = `${value}`;
      edited(style);
    }
    get cssText(): string {
      return ruleDeclaration(this).cssText;
    }
    get [Symbol.toStringTag](): string {
      return "CSSNestedDeclarations";
    }
  }

  abstract class CSSConditionRule<
    Kind extends 0 | 4 | 12 = 0 | 4 | 12,
  > extends CSSGroupingRule<Kind> {
    abstract readonly conditionText: string;
    abstract readonly matches: boolean;
  }

  class CSSMarginRule extends CSSRule<9> {
    readonly #data: MarginData;
    constructor(token: symbol, data: MarginData) {
      super(token, 9);
      this.#data = data;
      bindCSSWrapper(data, this);
    }
    get name() {
      return this.#data.name;
    }
    get cssText() {
      return this.#data.cssText;
    }
    get style(): PublicDeclaration {
      return this.#data.style;
    }
    set style(value: string) {
      this.#data.style.cssText = value;
      edited();
    }
    get [Symbol.toStringTag]() {
      return "CSSMarginRule";
    }
  }

  class CSSPageRule extends CSSGroupingRule<6> implements PageRule {
    readonly #data: PageData;
    readonly #rules: Rule[];
    constructor(token: symbol, parsed: BoundRule<PageData>, rules: Rule[]) {
      super(token, 6, rules);
      this.#rules = rules;
      this.#data = parsed.data;
      parsed.bind(this);
      for (const child of Array.from(this.#data.cssRules)) {
        rules.push({ kind: "margin", view: new CSSMarginRule(key, child) });
      }
    }
    get style(): PublicDeclaration {
      return this.#data.style;
    }
    set style(value: string) {
      this.#data.style.cssText = value;
      edited();
    }
    get selectorText() {
      return this.#data.selectorText;
    }
    set selectorText(value: string) {
      this.#data.selectorText = value;
      edited();
    }
    get cssText() {
      return this.#data.cssText;
    }
    override insertRule(text: string, index = 0) {
      if (!arguments.length) throw new TypeError("CSS rule text is required");
      const position = editReference(() => this.#data.insertRule(text, index));
      const entry: Rule = {
        kind: "margin",
        view: new CSSMarginRule(key, this.#data.cssRules[position]!),
      };
      this.#rules.splice(position, 0, entry);
      attach(entry, ruleRecord(this).parentStyleSheet ?? null, this);
      edited();
      return position;
    }
    override deleteRule(index: number) {
      const position = +index >>> 0;
      editReference(() => this.#data.deleteRule(position));
      const [removed] = this.#rules.splice(position, 1);
      if (removed) detach(removed);
      edited();
    }
    get [Symbol.toStringTag]() {
      return "CSSPageRule";
    }
  }

  class CSSFunctionRule extends CSSGroupingRule<0> {
    #data: FunctionRuleData<RuleList>;
    constructor(token: symbol, parsed: NonNullable<ReturnType<typeof parseFunction>>) {
      super(token, 0, []);
      this.#data = parsed.data;
      parsed.bind(this);
    }
    get name() {
      return this.#data.name;
    }
    get returnType() {
      return this.#data.returnType;
    }
    getParameters() {
      return this.#data.getParameters();
    }
    get cssText() {
      return this.#data.cssText;
    }
    override get cssRules() {
      return this.#data.cssRules;
    }
    override insertRule(...args: [string, number?]) {
      const position = editReference(() => this.#data.insertRule(...args));
      edited();
      return position;
    }
    override deleteRule(...args: [number]) {
      editReference(() => this.#data.deleteRule(...args));
      edited();
    }
    get [Symbol.toStringTag]() {
      return "CSSFunctionRule";
    }
  }
  class CSSStartingStyleRule extends CSSGroupingRule<0> {
    constructor(token: symbol, rules: Rule[]) {
      super(token, 0, rules);
    }
    get cssText(): string {
      return groupingText(this, "@starting-style");
    }
    get [Symbol.toStringTag](): string {
      return "CSSStartingStyleRule";
    }
  }

  class CSSLayerBlockRule extends CSSGroupingRule<0> implements LayerBlockRule {
    readonly #name: string;
    constructor(token: symbol, name: string, rules: Rule[]) {
      super(token, 0, rules);
      this.#name = name;
    }
    get name(): string {
      return this.#name;
    }
    get cssText(): string {
      return groupingText(this, this.#name ? `@layer ${this.#name}` : "@layer");
    }
    get [Symbol.toStringTag](): string {
      return "CSSLayerBlockRule";
    }
  }

  class CSSMediaRule extends CSSConditionRule<4> implements MediaRule {
    #initialCondition: string;
    #media: SheetMedia | undefined;
    constructor(token: symbol, conditionText: string, rules: Rule[]) {
      super(token, 4, rules);
      this.#initialCondition = conditionText;
    }
    get media(): SheetMedia {
      return (this.#media ??= mediaList(this.#initialCondition));
    }
    set media(value: string | null) {
      this.media.mediaText = value === null ? "" : value;
    }
    get conditionText(): string {
      return this.media.mediaText;
    }
    get matches(): boolean {
      let sheet = this.parentStyleSheet;
      while (sheet?.parentStyleSheet) sheet = sheet.parentStyleSheet;
      return !!sheet?.ownerNode && matchesMedia(this.media);
    }
    get cssText(): string {
      return groupingText(this, `@media ${this.conditionText}`);
    }
  }

  class CSSScopeRule extends CSSGroupingRule<0> implements ScopeRule {
    readonly #start: string | null;
    readonly #end: string | null;
    constructor(
      token: symbol,
      bounds: { start: string | null; end: string | null },
      rules: Rule[],
    ) {
      super(token, 0, rules);
      this.#start = bounds.start;
      this.#end = bounds.end;
    }
    get start(): string | null {
      return this.#start;
    }
    get end(): string | null {
      return this.#end;
    }
    get cssText(): string {
      const start = this.#start === null ? "" : ` (${this.#start})`;
      const end = this.#end === null ? "" : ` to (${this.#end})`;
      return groupingText(this, `@scope${start}${end}`);
    }
    get [Symbol.toStringTag](): string {
      return "CSSScopeRule";
    }
  }

  class CSSContainerRule extends CSSConditionRule<0> implements ContainerRule {
    readonly #condition: NonNullable<ReturnType<typeof parseContainerConditions>>;
    constructor(
      token: symbol,
      condition: NonNullable<ReturnType<typeof parseContainerConditions>>,
      rules: Rule[],
    ) {
      super(token, 0, rules);
      this.#condition = condition;
    }
    get conditions() {
      return this.#condition.conditions;
    }
    get containerName() {
      return this.conditions.length === 1 ? this.conditions[0]!.name : "";
    }
    get containerQuery() {
      return this.conditions.length === 1 ? this.conditions[0]!.query : "";
    }
    get conditionText() {
      return this.#condition.text;
    }
    get matches(): boolean {
      return false;
    }
    get cssText(): string {
      return groupingText(this, `@container ${this.conditionText}`);
    }
    get [Symbol.toStringTag](): string {
      return "CSSContainerRule";
    }
  }

  class CSSSupportsRule extends CSSConditionRule<12> implements SupportsRule {
    #condition: string;
    #matches: boolean;
    constructor(token: symbol, condition: string, matches: boolean, rules: Rule[]) {
      super(token, 12, rules);
      this.#condition = condition;
      this.#matches = matches;
    }
    get conditionText(): string {
      return this.#condition;
    }
    get matches(): boolean {
      return this.#matches;
    }
    get cssText(): string {
      return groupingText(this, `@supports ${this.conditionText}`);
    }
  }

  function groupingText(rule: CSSGroupingRule, heading: string): string {
    const body = groupFor(rule)
      .rules.map((child) => child.view.cssText)
      .filter(Boolean)
      .map((text) => `  ${text}\n`)
      .join("");
    return `${heading} {\n${body}}`;
  }
  // Before a leaf is exposed or matched it has no editable child list or public identity.
  const noStyleChildren: Rule[] = [];
  let privateDeclarations: PrivateDeclarationCache | undefined;
  class PrivateStyleRule {
    readonly kind = "style" as const;
    rules = noStyleChildren;
    #view?: CSSStyleRule;
    #sheet: Sheet | null = null;
    #parent: RuleParents["parentRule"] = null;
    #declaration: RuleDeclarationFactory | undefined;
    #cascade?: DeclarationImplementation | undefined;

    constructor(
      public selection: { current: RuleSelection },
      declaration: RuleDeclarationFactory,
    ) {
      this.#declaration = declaration;
    }

    cascadeDeclaration(): DeclarationImplementation {
      if (this.#view) return ruleDeclaration(this.#view);
      const factory = this.#declaration;
      if (!factory) throw new Error("An unexposed rule must own its declaration factory");
      return (this.#cascade ??= factory((privateDeclarations ??= new WeakMap())));
    }

    get view(): CSSStyleRule {
      if (this.#view) return this.#view;
      const declaration = this.#declaration;
      if (!declaration) throw new Error("An unexposed style rule must own its declaration");
      // Private leaves may share a plan. Detach the editable selector slot on exposure.
      this.selection = { current: this.selection.current };
      const view = new CSSStyleRule(key, this.selection, declaration, (this.rules = []));
      const record = ruleRecord(view);
      record.parentStyleSheet = this.#sheet;
      record.parentRule = this.#parent;
      this.#declaration = undefined;
      this.#cascade = undefined;
      this.#sheet = null;
      this.#parent = null;
      return (this.#view = view);
    }

    attachWhilePrivate(sheet: Sheet | null, parent: RuleParents["parentRule"]): boolean {
      if (this.#view) return false;
      this.#sheet = sheet;
      this.#parent = parent;
      return true;
    }
  }

  function attach(
    rule: Rule,
    sheet: Sheet | null,
    parentRule: RuleParents["parentRule"] = null,
  ): void {
    if (rule instanceof PrivateStyleRule && rule.attachWhilePrivate(sheet, parentRule)) return;
    const record = ruleRecord(rule.view);
    record.parentRule = parentRule;
    record.parentStyleSheet = sheet;
    const declaration = record.declaration;
    if (declaration && typeof declaration !== "function")
      Reflect.set(declaration, "_parentRule", rule.view);
    // Recursion follows the finite rule tree produced by the parser.
    if (rule.kind === "keyframes") for (const child of rule.rules) attach(child, sheet, rule.view);
    if (
      rule.kind === "style" ||
      rule.kind === "media" ||
      rule.kind === "supports" ||
      rule.kind === "starting-style" ||
      rule.kind === "container" ||
      rule.kind === "scope" ||
      rule.kind === "layer-block" ||
      rule.kind === "page"
    ) {
      for (const child of rule.rules) attach(child, sheet, rule.view);
    }
  }
  function detach(rule: Rule): void {
    // Detachment clears sheet ownership without destroying author-held descendant lists.
    attach(rule, null);
  }
  const groupOwner: GroupOwner = {
    parse: parseRules,
    namespaces: namespacesForSheet,
    nesting: nestingMode,
    list: (rules) => new CSSRuleList(key, rules),
    selector: parseSelectorChange,
  };
  const interfaces = {
    key,
    PrivateStyleRule,
    CSSRule,
    CSSStyleRule,
    CSSNestedDeclarations,
    CSSFontFaceRule,
    CSSFontFeatureValuesRule,
    CSSPositionTryRule,
    descriptor,
    CSSViewTransitionRule,
    CSSFontPaletteValuesRule,
    parseFontFace,
    parseFunction,
    CSSFunctionRule,
    parseProperty,
    parsePosition,
    CSSPropertyRule,
    CSSNamespaceRule,
    CSSCounterStyleRule,
    CSSKeyframesRule,
    CSSKeyframeRule,
    CSSMarginRule,
    CSSPageRule,
    CSSLayerStatementRule,
    CSSStartingStyleRule,
    CSSLayerBlockRule,
    CSSImportRule,
    setImportSheet(rule: ImportRule, sheet: Sheet) {
      importSheets.set(rule, sheet);
    },
    CSSMediaRule,
    CSSSupportsRule,
    CSSContainerRule,
    CSSScopeRule,
    CSSGroupingRule,
    CSSConditionRule,
    CSSRuleList,
    attach,
    detach,
  };
  // CSSOM's legacy setter converts its argument even for rules whose text is read-only.
  for (const binding of Object.values(interfaces)) {
    if (typeof binding !== "function" || !(binding.prototype instanceof CSSRule)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(binding.prototype, "cssText");
    if (descriptor?.get && !descriptor.set)
      Object.defineProperty(binding.prototype, "cssText", {
        ...descriptor,
        set(value: unknown) {
          cssInput(value);
        },
      });
  }
  return interfaces;
}

const stylesheetSourceVersion = Symbol();
type StyleOwner = Raw.Element & { [stylesheetSourceVersion]?: number };
/** Invalidates an already observed style source after a successful DOM source mutation. */
export function invalidateStyleSource(node: Raw.ParentNode): boolean {
  if (
    !tree.isElementNode(node) ||
    node.namespaceURI !== html.NS.HTML ||
    elementLocalName(node) !== "style"
  )
    return false;
  const owner: StyleOwner = node;
  const revision = owner[stylesheetSourceVersion];
  if (revision === undefined) return false;
  owner[stylesheetSourceVersion] = revision + 1;
  return true;
}

type InlineStyle = { text: string; style: Declaration; syncing: boolean };
let inlineStyles: ReturnType<typeof createSlotTable<Raw.Element, InlineStyle>> | undefined;

let publicInlineViews:
  | ReturnType<typeof createSlotTable<Raw.Element, PublicDeclaration>>
  | undefined;

/** Updates an existing inline declaration after its content attribute changes. */
export function syncInlineStyle(node: Raw.Element): void {
  const entry = inlineStyles?.get(node);
  if (!entry) return;
  const text = node.attrs.find((attr) => !attr.namespace && attr.name === "style")?.value ?? "";
  if (entry.text === text) return;
  entry.syncing = true;
  try {
    entry.style.cssText = text;
    entry.text = text;
  } finally {
    entry.syncing = false;
  }
}

type Specificity = { readonly ids: number; readonly classes: number; readonly types: number };
const zeroSpecificity: Specificity = { ids: 0, classes: 0, types: 0 };
const specificityBase = 131_072;

function specificityScore(value: Specificity): number {
  // Three clamped 17-bit components fit exactly in a Number without carrying between columns.
  return (value.ids * specificityBase + value.classes) * specificityBase + value.types;
}

function selectorSpecificity(selector: Selector, nesting = zeroSpecificity): Specificity {
  const result = { ids: 0, classes: 0, types: 0 };
  // Recursive calls enter proper AST descendants; depth is bounded by the parsed token count.
  selector.children.forEach((node) => {
    const part = partSpecificity(node, nesting);
    result.ids = Math.min(specificityBase - 1, result.ids + part.ids);
    result.classes = Math.min(specificityBase - 1, result.classes + part.classes);
    result.types = Math.min(specificityBase - 1, result.types + part.types);
  });
  return result;
}

function argumentSpecificity(
  node: CssNode | null | undefined,
  nesting = zeroSpecificity,
): Specificity {
  if (node?.type === "Selector") return selectorSpecificity(node, nesting);
  if (node?.type === "Nth") return argumentSpecificity(node.selector ?? undefined, nesting);
  if (node?.type !== "SelectorList") return zeroSpecificity;
  let result = zeroSpecificity;
  node.children.forEach((selector) => {
    const candidate = argumentSpecificity(selector, nesting);
    if (specificityScore(candidate) > specificityScore(result)) result = candidate;
  });
  return result;
}

const wildcardPseudo =
  /^::(?:highlight|view-transition-(?:group(?:-children)?|image-pair|old|new))\(\*\)$/i;

function partSpecificity(node: CssNode, nesting = zeroSpecificity): Specificity {
  if (node.type === "NestingSelector") return nesting;
  if (node.type === "IdSelector") return { ids: 1, classes: 0, types: 0 };
  if (node.type === "ClassSelector" || node.type === "AttributeSelector")
    return { ids: 0, classes: 1, types: 0 };
  if (node.type === "TypeSelector")
    return { ids: 0, classes: 0, types: node.name === "*" || node.name.endsWith("|*") ? 0 : 1 };
  if (node.type !== "PseudoClassSelector" && node.type !== "PseudoElementSelector")
    return zeroSpecificity;
  const name = node.name.toLowerCase();
  if (name === "where") return zeroSpecificity;
  if (name === "is" || name === "not" || name === "has")
    return argumentSpecificity(node.children?.first, nesting);
  const hasSelectorArgument =
    name === "host" ||
    name === "host-context" ||
    name === "nth-child" ||
    name === "nth-last-child" ||
    name === "slotted";
  const argument = hasSelectorArgument
    ? argumentSpecificity(node.children?.first, nesting)
    : zeroSpecificity;
  const isElement = node.type === "PseudoElementSelector";
  if (
    isElement &&
    node.children?.first?.type === "Raw" &&
    node.children.first.value.trim() === "*" &&
    wildcardPseudo.test(`::${name}(*)`)
  )
    return zeroSpecificity;
  return {
    ids: argument.ids,
    classes: Math.min(specificityBase - 1, argument.classes + (isElement ? 0 : 1)),
    types: Math.min(specificityBase - 1, argument.types + (isElement ? 1 : 0)),
  };
}

function specificity(selector: Selector, nesting = zeroSpecificity): number {
  return specificityScore(selectorSpecificity(selector, nesting));
}

const maximumCachedSyntaxLength = 4096;
const maximumCachedSyntaxEntries = 32;
const stylesheetSyntax = new Map<string, CssNode>();
const maximumLargeStylesheetLength = 16_384;
const largeStylesheetSyntax = new Map<string, CssNode>();
const declarationBlocks = new Map<string, DeclarationBlock>();
// The syntax cache can retain a lookup key while the bounded text cache owns its snapshot.
const declarationBlockKeys = new WeakMap<Extract<CssNode, { type: "Block" }>, string>();
const syntaxDeclarationBlocks = new WeakMap<
  Extract<CssNode, { type: "Block" }>,
  DeclarationBlock
>();
/** The names `observes` is asked about: they affect style through selectors alone. */
function isSelectorOnlyName(name: string): boolean {
  return /^(?:role$|data-|aria-)/.test(name);
}

type SourceReads = { text: boolean; names?: readonly string[]; selectorOnly: boolean };
// Each sheet record's source is scanned once, so appending sheets one at a time stays linear.
const scannedSources = new WeakMap<SheetRecord, SourceReads>();

/**
 * What one sheet's source can read besides structure: text (`:empty`, `:has(` and other text
 * readers) and attribute names, lowercased; no `names` when anything may be read (an escape,
 * `@import`, `@scope`, `attr()`, or a bracket the scan cannot read). The scan over-collects
 * (strings, declarations) and never under-collects an unescaped selector.
 */
function sourceReads(record: SheetRecord): SourceReads {
  const known = scannedSources.get(record);
  if (known) return known;
  // Comments go, strings stay, so a comment cannot split a selector and a string cannot hide one.
  const css = record.text.replace(
    /"[^"\n]*(?:"|$)|'[^'\n]*(?:'|$)|\/\*[\s\S]*?(?:\*\/|$(?![\s\S]))/gm,
    (token) => (token.startsWith("/") ? "" : token),
  );
  // Every `[`, after an optional namespace prefix; an empty name is a bracket the scan cannot read.
  const names = Array.from(
    css.matchAll(/\[\s*(?:(?:\*|[^\s|\]=~^$*]*)\|(?!=))?([^\s|\]=~^$*]*)/g),
    ([, name]) => name?.toLowerCase() ?? "",
  );
  const reads =
    /\\|@import|@scope|attr\(/i.test(css) || names.includes("")
      ? { text: true, selectorOnly: true }
      : {
          text: /:(?:empty|has\(|dir\(|(?:in)?valid|user-|blank|placeholder-shown)|:first-l/i.test(
            css,
          ),
          names,
          selectorOnly: names.some(isSelectorOnlyName),
        };
  scannedSources.set(record, reads);
  return reads;
}

let userAgentNames: readonly string[] | undefined;
/**
 * The attribute names jsdom's default stylesheet's selectors read, lowercased. Its `:link` and
 * `:dir()` also read `href` and `dir`, which scoped style invalidation never skips anyway.
 */
function userAgentAttributeNames(): readonly string[] {
  if (userAgentNames) return userAgentNames;
  const names = new Set<string>();
  // The table's :is()/:not() nesting is finite.
  const visit = (selectors: readonly UserAgentSelector[]): void => {
    for (const { compounds } of selectors)
      for (const { attributes, pseudos } of compounds) {
        for (const [name] of attributes ?? []) names.add(name.toLowerCase());
        for (const pseudo of pseudos ?? [])
          if (pseudo[0] === "is" || pseudo[0] === "not") visit(pseudo[1]);
      }
  };
  for (const rule of userAgentTable().rules) visit(rule.selectors);
  return (userAgentNames = [...names]);
}

const statelessSelections = new Map<string, ParsedRuleSelection>();
const windowSelections = new WeakMap<
  Parameters<typeof compileSelector>[0]["statePseudos"],
  Map<string, ParsedRuleSelection>
>();
// Each Window's structure counter, keyed like its selection cache, so stepped `:nth-*(An+B)` in
// stylesheet matching reads cached sibling positions.
const windowStructures = new WeakMap<
  Parameters<typeof compileSelector>[0]["statePseudos"],
  NonNullable<Parameters<typeof compileSelector>[0]["structure"]>
>();

function rememberSyntax<T>(
  cache: Map<string, T>,
  key: string,
  value: T,
  limit = maximumCachedSyntaxEntries,
): void {
  if (cache.size >= limit) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, value);
}

function parseStyleSheetSyntax(text: string, recent?: Map<string, WeakRef<CssNode>>) {
  const cache = text.length <= maximumCachedSyntaxLength ? stylesheetSyntax : largeStylesheetSyntax;
  const cached = cache.get(text);
  if (cached) return { ast: cached, errors: [] as string[], reused: true };
  const recurring = text.length <= 1536 && recent?.get(text)?.deref();
  if (recurring) {
    // Keep the strongly retained FIFO identical to an ordinary parse on this miss.
    rememberSyntax(cache, text, recurring);
    return { ast: recurring, errors: [] as string[], reused: true };
  }
  text = ownedString(text);
  const errors: string[] = [];
  const ast = parseNestingStyleSheet(
    text,
    {
      positions: /@property\b/i.test(text),
      parseRulePrelude: false,
      parseAtrulePrelude: false,
      parseValue: false,
      onParseError(error) {
        errors.push(error.message);
      },
    },
    (message) => errors.push(message),
  );
  // Consumers only read this AST. CSSOM rules and parse diagnostics are built for each sheet.
  if (!errors.length && text.length <= maximumLargeStylesheetLength) {
    const limit = cache === stylesheetSyntax ? maximumCachedSyntaxEntries : 8;
    if (recent && text.length <= 1536) rememberSyntax(recent, text, new WeakRef(ast), 192);
    rememberSyntax(cache, text, ast, limit);
  }
  return { ast, errors, reused: false };
}

function mediaLength(text: string): number | undefined {
  const match = /^([+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?)(px|em|rem)?$/.exec(text);
  if (!match) return;
  const [, amount, unit] = match;
  const length = Number(amount);
  if (!Number.isFinite(length) || (!unit && length !== 0)) return;
  return length * (unit === "em" || unit === "rem" ? 16 : 1);
}

function compareMediaLength(left: number, operator: string, right: number): boolean {
  switch (operator) {
    case "<":
      return left < right;
    case "<=":
      return left <= right;
    case ">":
      return left > right;
    case ">=":
      return left >= right;
    case "=":
      return left === right;
    default:
      return false;
  }
}

function mediaRange(text: string): MediaPredicate | undefined {
  const match =
    /^\(\s*([^<=>\s]+)\s*(<=|>=|<|>|=)\s*([^<=>\s]+)(?:\s*(<=|>=|<|>)\s*([^<=>\s]+))?\s*\)$/.exec(
      text,
    );
  if (!match) return;
  const [, left = "", operator = "", middle = "", upperOperator, right] = match;
  if (left === "width" || left === "height") {
    const bound = mediaLength(middle);
    if (bound !== undefined && !upperOperator)
      return (viewport) => compareMediaLength(viewport[left], operator, bound);
    return;
  }
  if (middle !== "width" && middle !== "height") return;
  const bound = mediaLength(left);
  if (bound === undefined) return;
  if (!upperOperator) return (viewport) => compareMediaLength(bound, operator, viewport[middle]);
  if (operator[0] !== upperOperator[0]) return;
  const upper = mediaLength(right ?? "");
  if (upper === undefined) return;
  return (viewport) =>
    compareMediaLength(bound, operator, viewport[middle]) &&
    compareMediaLength(viewport[middle], upperOperator, upper);
}

function mediaResolution(text: string): number | undefined {
  const match = /^([+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?)(dppx|dpi|dpcm|x)$/i.exec(text);
  if (!match) return;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return;
  const unit = match[2]?.toLowerCase();
  if (unit === "dpi") return value / 96;
  if (unit === "dpcm") return (value * 2.54) / 96;
  return value;
}

function mediaFeature(text: string): MediaPredicate {
  const range = mediaRange(text);
  if (range) return range;
  const match = /^\(\s*(?:(min|max)-)?(width|height)\s*(?::\s*([^\s)]+)\s*)?\)$/.exec(text);
  if (match) {
    const [, bound, axis, amount] = match;
    const dimension = axis === "width" ? "width" : "height";
    if (amount === undefined) return (viewport) => bound === undefined && viewport[dimension] > 0;
    const pixels = mediaLength(amount);
    if (pixels === undefined) return () => null;
    const operator = bound === "min" ? ">=" : bound === "max" ? "<=" : "=";
    return (viewport) => compareMediaLength(viewport[dimension], operator, pixels);
  }
  const resolution =
    /^\(\s*(?:(min|max)-)?resolution\s*(?::\s*(?:calc\(([^()]+)\)|([^()\s]+))\s*)?\)$/.exec(text);
  if (resolution) {
    const [, bound, calculated, dimension] = resolution;
    const value = calculated ?? dimension;
    if (value === undefined) return (viewport) => bound === undefined && viewport.resolution > 0;
    const dppx = mediaResolution(value.trim());
    if (dppx === undefined) return () => null;
    const operator = bound === "min" ? ">=" : bound === "max" ? "<=" : "=";
    return (viewport) => compareMediaLength(viewport.resolution, operator, dppx);
  }
  const ratio =
    /^\(\s*(?:(min|max)-)?aspect-ratio\s*:\s*(\d+(?:\.\d+)?)(?:\s*\/\s*(\d+(?:\.\d+)?))?\s*\)$/.exec(
      text,
    );
  if (ratio) {
    const [, bound, numerator, denominator = "1"] = ratio;
    const width = Number(numerator);
    const height = Number(denominator);
    if (!height) return () => null;
    return (viewport) => {
      const actual = viewport.width * height;
      const expected = viewport.height * width;
      if (bound === "min") return actual >= expected;
      if (bound === "max") return actual <= expected;
      return actual === expected;
    };
  }
  const orientation = /^\(\s*orientation\s*:\s*(portrait|landscape)\s*\)$/.exec(text)?.[1];
  if (orientation) return ({ width, height }) => width > height === (orientation === "landscape");
  if (/^\(\s*orientation\s*\)$/.test(text)) return () => true;
  if (/^\(\s*aspect-ratio\s*\)$/.test(text)) return ({ width, height }) => width > 0 && height > 0;
  return () => null;
}

// css-tree's installed declarations describe its older media query AST.
type MediaConditionNode = {
  type: string;
  name?: string;
  children?: { toArray(): MediaConditionNode[] };
};
type MediaQueryNode = {
  type: string;
  mediaType: string | null;
  modifier: string | null;
  condition: MediaConditionNode | null;
};

function compileMediaCondition(
  node: MediaConditionNode,
  render: (node: MediaConditionNode) => string,
  allowOr = true,
): MediaPredicate | undefined {
  if (node.type !== "Condition") return mediaFeature(render(node).toLowerCase());
  const children = node.children?.toArray() ?? [];
  const [first, second] = children;
  if (!first) return;
  if (first.type === "Identifier" && first.name?.toLowerCase() === "not") {
    if (!second || children.length !== 2 || second.type === "Identifier") return;
    const match = compileMediaCondition(second, render);
    return (
      match &&
      ((viewport) => {
        const value = match(viewport);
        return value === null ? null : !value;
      })
    );
  }

  const operator = second?.name?.toLowerCase();
  if (children.length > 1 && operator !== "and" && !(allowOr && operator === "or")) return;
  const predicates: MediaPredicate[] = [];
  for (const [index, child] of children.entries()) {
    if (index % 2) {
      if (child.type !== "Identifier" || child.name?.toLowerCase() !== operator) return;
    } else {
      if (child.type === "Identifier") return;
      const predicate = compileMediaCondition(child, render);
      if (!predicate) return;
      predicates.push(predicate);
    }
  }
  if (children.length % 2 === 0) return;
  const decisive = operator === "or";
  return (viewport) => {
    let unknown = false;
    for (const predicate of predicates) {
      const value = predicate(viewport);
      if (value === decisive) return decisive;
      if (value === null) unknown = true;
    }
    return unknown ? null : !decisive;
  };
}

type CSSTokenizer = {
  tokenTypes: Record<string, number>;
  tokenize: (text: string, token: (type: number, start: number, end: number) => void) => void;
};

function mediaQueryMembers(query: string, { tokenize, tokenTypes }: CSSTokenizer): string[] {
  const members: string[] = [];
  const closers: { token: number | undefined; text: string }[] = [];
  let start = 0;
  let hasContent = false;
  let unclosedComment = false;
  tokenize(query, (type, offset, end) => {
    if (type === tokenTypes.Comment) {
      unclosedComment = end === query.length && !query.endsWith("*/");
      return;
    }
    if (type === tokenTypes.WhiteSpace) return;
    if (type === tokenTypes.Comma && closers.length === 0) {
      members.push(hasContent ? query.slice(start, offset).trim() : "");
      start = end;
      hasContent = false;
      return;
    }
    hasContent = true;
    if (type === tokenTypes.Function || type === tokenTypes.LeftParenthesis) {
      closers.push({ token: tokenTypes.RightParenthesis, text: ")" });
    } else if (type === tokenTypes.LeftSquareBracket) {
      closers.push({ token: tokenTypes.RightSquareBracket, text: "]" });
    } else if (type === tokenTypes.LeftCurlyBracket) {
      closers.push({ token: tokenTypes.RightCurlyBracket, text: "}" });
    } else if (type === closers.at(-1)?.token) {
      closers.pop();
    }
  });
  if (hasContent) {
    // CSS component values implicitly close open blocks at the end of the input.
    const closing = closers
      .reverse()
      .map(({ text }) => text)
      .join("");
    members.push(query.slice(start).trim() + (unclosedComment ? "*/" : "") + closing);
  } else if (members.length) members.push("");
  return members;
}

function simplifyResolutionCalculations(
  item: CssNode,
  css: typeof import("css-tree") & CSSTokenizer,
): void {
  css.walk(item, (node) => {
    const feature = node as unknown as { type: string; name?: string; value?: CssNode };
    if (
      feature.type !== "Feature" ||
      !/^(?:(?:min|max)-)?resolution$/i.test(feature.name ?? "") ||
      feature.value?.type !== "Function" ||
      feature.value.name.toLowerCase() !== "calc"
    )
      return;
    const expression = css.generate(feature.value);
    let normalized = "";
    let cursor = 0;
    css.tokenize(expression, (type, start, end) => {
      if (type !== css.tokenTypes.Dimension) return;
      const resolution = mediaResolution(expression.slice(start, end));
      if (resolution === undefined) return;
      normalized += expression.slice(cursor, start) + `${resolution}dppx`;
      cursor = end;
    });
    normalized += expression.slice(cursor);
    const { utils }: typeof import("@asamuzakjp/css-color") = require("./css-runtime.cjs").cssColor;
    const result = utils.cssCalc(normalized);
    const resolution = mediaResolution(result);
    if (resolution === undefined) return;
    const simplified = css.parse(`calc(${resolution}dppx)`, { context: "value" });
    if (simplified.type === "Value" && simplified.children.first)
      feature.value = simplified.children.first;
  });
}

/** Parses a CSSOM media query and shares its evaluator with stylesheet media rules. */
type ParsedMediaQuery = {
  media: string;
  queries: string[];
  matches: (viewport: Viewport) => boolean;
};
// Parsing depends only on the text, and matches() reads the viewport on every call, so one
// shared, never-mutated parse serves every MediaList, rule and matchMedia list with that text.
const parsedMediaQueries = new Map<string, ParsedMediaQuery>();
export function parseMediaQuery(query: string): ParsedMediaQuery {
  const known = parsedMediaQueries.get(query);
  if (known) return known;
  const parsed = readMediaQuery(query);
  if (query.length <= 1024) rememberSyntax(parsedMediaQueries, query, parsed, 256);
  return parsed;
}

function readMediaQuery(query: string): ParsedMediaQuery {
  const css: typeof import("css-tree") & CSSTokenizer = require("./css-runtime.cjs").cssTree;
  const { parse, generate } = css;
  const render = (node: MediaConditionNode) => generate(node as CssNode);
  const predicates: MediaPredicate[] = [];
  const serialized = mediaQueryMembers(query, css).map((member) => {
    if (!member) return "not all";
    const reference = member.includes("(") ? defaultMediaQuery(member) : undefined;
    const fallback = () => {
      if (reference?.matches !== undefined) predicates.push(() => reference.matches!);
      return reference?.media ?? specifiedMediaQuery(member);
    };
    let item: CssNode;
    try {
      item = parse(member, { context: "mediaQuery" });
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return fallback();
    }
    if (/resolution\s*:/i.test(member) && /calc\(/i.test(member))
      simplifyResolutionCalculations(item, css);
    const node = item as CssNode & MediaQueryNode;
    if (node.type !== "MediaQuery") return fallback();
    const type = node.mediaType?.toLowerCase();
    const modifier = node.modifier?.toLowerCase();
    node.mediaType = type ?? null;
    node.modifier = modifier ?? null;
    const match = node.condition && compileMediaCondition(node.condition, render, !type);
    if ((node.condition && !match) || type === "and" || type === "or" || type === "layer")
      return fallback();
    const screen = !type || type === "all" || type === "screen";
    predicates.push((viewport) => {
      if (
        reference?.matches !== undefined &&
        viewport.width === 1024 &&
        viewport.height === 768 &&
        viewport.resolution === 1
      )
        return reference.matches;
      const value = screen ? (match ? match(viewport) : true) : false;
      return value === null ? null : value !== (modifier === "not");
    });
    return (
      reference?.media ??
      generate(item)
        .replace(/^all and /i, "")
        .replace(/:(?=\S)/g, ": ")
        .replace(/\s*(<=|>=|<|>|=)\s*/g, " $1 ")
    );
  });
  return {
    media: serialized.join(", "),
    queries: serialized,
    matches: (viewport) =>
      !serialized.length || predicates.some((match) => match(viewport) === true),
  };
}

const legacyPseudoElements = new Set(["after", "before", "first-letter", "first-line"]);
const simplePseudoElements = new Set([
  ...legacyPseudoElements,
  "file-selector-button",
  "marker",
  "placeholder",
  "selection",
  "target-text",
  "grammar-error",
  "spelling-error",
  "highlight",
]);
const detailsContentStates = new Set(["active", "dir", "focus", "focus-within", "hover", "lang"]);

function pseudoElementName(node: CssNode | undefined): string | undefined {
  if (node?.type !== "PseudoClassSelector" && node?.type !== "PseudoElementSelector") return;
  if (node.children !== null) return;
  const name = node.name.toLowerCase();
  if (legacyPseudoElements.has(name)) return name;
  if (node.type === "PseudoElementSelector" && simplePseudoElements.has(name)) return name;
}

function detailsContentIndex(parts: CssNode[]): number {
  return parts.findIndex(
    (part) =>
      part.type === "PseudoElementSelector" &&
      part.children === null &&
      part.name.toLowerCase() === "details-content",
  );
}

const neverMatchesElement = () => false;

function serializeSelectorPart(part: CssNode, relationalDepth = 0): string {
  const { generate, ident, walk }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
  return generate(part, {
    decorator: (handlers) => ({
      ...handlers,
      node(node) {
        if (node.type === "PseudoClassSelector") {
          const name = ident.decode(node.name).toLowerCase();
          if (name === "has") {
            relationalDepth++;
            handlers.node(node);
            relationalDepth--;
            return;
          }
          const list = node.children?.first;
          if (
            relationalDepth &&
            (name === "is" || name === "where") &&
            list?.type === "SelectorList"
          ) {
            const branches = list.children.toArray().map((branch) => {
              let invalid = false;
              walk(branch, (part) => {
                if (
                  part.type === "PseudoClassSelector" &&
                  ident.decode(part.name).toLowerCase() === "has"
                )
                  invalid = true;
              });
              // Invalid forgiving branches remain raw tokens in CSSOM. They never
              // acquire the canonical combinator spacing of a valid selector.
              return invalid ? generate(branch) : serializeSelectorPart(branch, relationalDepth);
            });
            handlers.node({ type: "Raw", value: `:${node.name}(${branches.join(", ")})` });
            return;
          }
        }
        if (node.type === "SelectorList") {
          handlers.node({
            type: "Raw",
            value: node.children
              .toArray()
              .map((child) => serializeSelectorPart(child, relationalDepth))
              .join(", "),
          });
          return;
        }
        if (node.type === "Combinator" && node.name !== " ") {
          handlers.node({ type: "Raw", value: ` ${node.name} ` });
          return;
        }
        if (
          node.type === "PseudoClassSelector" &&
          ident.decode(node.name).toLowerCase() === "state"
        ) {
          let name: string;
          try {
            name = customStateIdentifier(node);
          } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
            // Keep invalid syntax for the selector validator, which owns rule/forgiving-branch rejection.
            handlers.node(node);
            return;
          }
          handlers.node({ type: "Raw", value: `:state(${ident.encode(name)})` });
          return;
        }
        if (node.type === "AttributeSelector" && node.flags) {
          const text = generate({ ...node, flags: null });
          handlers.node({
            type: "Raw",
            value: `${text.slice(0, -1)} ${ident.decode(node.flags).toLowerCase()}]`,
          });
        } else handlers.node(node);
      },
    }),
  });
}

function parseRuleSelection({
  text,
  isXML,
  statePseudos,
  requireMatchable,
  featureQuery = false,
  namespaces,
  nesting,
  parentSelection,
  quirks = false,
}: {
  text: string;
  isXML: boolean;
  /** Match ids and classes ASCII case-insensitively, as in a quirks-mode document. */
  quirks?: boolean;
  statePseudos: Parameters<typeof compileSelector>[0]["statePseudos"];
  requireMatchable: boolean;
  nesting?: NestingMode | undefined;
  parentSelection?: RuleSelection | undefined;
  featureQuery?: boolean;
  namespaces?: ReadonlyMap<string, string> | undefined;
}): RuleSelection | undefined {
  const { parse, generate, walk, ident }: typeof import("css-tree") =
    require("./css-runtime.cjs").cssTree;
  const selectorText = normalizeNestingSelector(trimCSS(cssInput(text, false)), nesting);
  if (!selectorText) return;
  if (
    !nesting &&
    /::(?:highlight|selection|grammar-error|spelling-error|target-text)\b/i.test(selectorText) &&
    !validPseudoSelectorList(selectorText, namespaces)
  )
    return;
  let canonicalText: string | undefined;
  // An undeclared namespace prefix invalidates the list, which only the grammar decides.
  const qualified = /\|(?!=)/.test(selectorText);
  if (qualified || (!nesting && (selectorText.includes(":") || selectorText.includes("\\")))) {
    const canonical = canonicalSelectorList(selectorText, namespaces);
    if (canonical === undefined) return;
    if (!nesting) canonicalText = canonical;
  }
  // State-independent functional selectors and pseudo-elements can share the
  // same compiled matchers across Windows. Unknown or escaped pseudos stay local.
  if (!nesting && !namespaces?.size) {
    const pure = /::(?:slotted|part)\(/i.test(selectorText)
      ? undefined
      : purePseudoSelector(selectorText);
    if (pure === null) return;
    if (pure) {
      const [ids, classes, types] = pure.specificity;
      return {
        text: canonicalText ?? pure.text,
        entries: [
          {
            match: neverMatchesElement,
            pseudo: { text: pure.text, match: () => true },
            hostOnly: false,
            specificity: specificityScore({ ids, classes, types }),
          },
        ],
      };
    }
  }
  let selections: Map<string, ParsedRuleSelection> | undefined;
  if (
    !featureQuery &&
    !namespaces?.size &&
    selectorText.length <= maximumCachedSyntaxLength &&
    !selectorText.includes("&")
  ) {
    const stateless =
      !selectorText.includes("\\") &&
      !/:(?!:|(?:where|is|not|has|before|after)(?![\w-]))/i.test(selectorText);
    if (stateless) {
      selections = statelessSelections;
    } else {
      selections = windowSelections.get(statePseudos);
      if (!selections) {
        selections = new Map();
        windowSelections.set(statePseudos, selections);
      }
    }
  }
  const cacheKey = `${isXML}:${quirks}:${selectorText}`;
  const cached = selections?.get(cacheKey);
  if (cached) return !requireMatchable || cached.allMatchable ? cached.selection : undefined;
  // A single unescaped class or ID is already in CSSOM serialization form.
  const simple = !namespaces?.size && !quirks && compileSimpleSubject(selectorText);
  if (simple) {
    const selection = {
      text: selectorText,
      treeDependent: true,
      entries: [
        {
          match: simple,
          hostOnly: false,
          subjectKey: selectorText,
          specificity: selectorText.startsWith("#") ? specificityBase ** 2 : specificityBase,
        },
      ],
    };
    return selection;
  }
  let prelude: CssNode;
  try {
    prelude = featureQuery
      ? parse(selectorText, { context: "selectorList" })
      : parseSelectorList(selectorText);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return;
  }
  if (prelude.type !== "SelectorList" || (featureQuery && prelude.children.size !== 1)) return;
  let invalidCompound = false;
  walk(prelude, {
    visit: "Selector",
    enter(selector) {
      if (!validSelectorCompounds(selector)) invalidCompound = true;
    },
  });
  if (invalidCompound) return;
  if (featureQuery) {
    let logicalDepth = 0;
    let invalid = false;
    const logical = (node: CssNode) =>
      node.type === "PseudoClassSelector" &&
      /^(?:is|where|has|not)$/.test(ident.decode(node.name).toLowerCase());
    walk(prelude, {
      enter(node: CssNode) {
        if (logical(node)) logicalDepth++;
        if (
          logicalDepth &&
          (node.type === "PseudoElementSelector" ||
            (node.type === "PseudoClassSelector" &&
              legacyPseudoElements.has(ident.decode(node.name).toLowerCase())))
        )
          invalid = true;
      },
      leave(node: CssNode) {
        if (logical(node)) logicalDepth--;
      },
    });
    if (invalid) return;
  }
  let containsNesting = false;
  walk(prelude, {
    enter(node: CssNode) {
      if (node.type === "NestingSelector") containsNesting = true;
    },
  });
  let nestingScore = 0;
  for (const entry of parentSelection?.entries ?? [])
    nestingScore = Math.max(nestingScore, entry.specificity);
  const nestingSpecificity = {
    ids: Math.floor(nestingScore / specificityBase / specificityBase),
    classes: Math.floor(nestingScore / specificityBase) % specificityBase,
    types: nestingScore % specificityBase,
  };
  let alias = "run-dom-css-nesting";
  const decodedSelector = ident.decode(selectorText).toLowerCase();
  // Each collision adds a character, bounded by the finite authored selector's length.
  while (decodedSelector.includes(alias) || Object.hasOwn(statePseudos, alias)) alias += "-";
  function matcherSource(selector: CssNode): string {
    if (!containsNesting) return generate(selector);
    return generate(selector, {
      decorator: (handlers) => ({
        ...handlers,
        node(node) {
          if (node.type === "NestingSelector")
            handlers.node({ type: "Raw", value: parentSelection ? `:${alias}` : ":where(:scope)" });
          else handlers.node(node);
        },
      }),
    });
  }
  const structure =
    selections === statelessSelections ? undefined : windowStructures.get(statePseudos);
  const compileOptions = {
    isXML,
    statePseudos: selections === statelessSelections ? {} : statePseudos,
    strictSyntax: featureQuery,
    namespaces,
    quirks,
    ...(structure && { structure }),
  };
  const selectors: SelectorEntry[] = [];
  const serializedSelectors: string[] = [];
  let treeOnly = true;
  prelude.children.forEach((selector) => {
    if (selector.type !== "Selector") return;
    const parts = selector.children.toArray();
    const partIndex = parts.findIndex(
      (n) => n.type === "PseudoElementSelector" && n.name.toLowerCase() === "part",
    );
    if (partIndex !== -1) {
      const part = parts[partIndex];
      if (part?.type !== "PseudoElementSelector" || !part.children?.first) return;
      const syntax = parse(generate(part.children.first), { context: "value" });
      if (
        syntax.type !== "Value" ||
        syntax.children.isEmpty ||
        syntax.children.some((n) => n.type !== "Identifier")
      )
        return;
      const names = syntax.children
        .toArray()
        .map((n) => ident.decode((n as { name: string }).name));
      const head = parts.slice(0, partIndex);
      if (head.some((n) => n.type === "PseudoElementSelector")) return;
      const single = head.length === 1 ? head[0] : undefined;
      const host =
        single?.type === "PseudoClassSelector" && single.name.toLowerCase() === "host"
          ? single
          : undefined;
      const nested =
        single?.type === "NestingSelector" && parentSelection?.entries.some((e) => e.hostOnly);
      const from = host
        ? host.children?.first
          ? generate(host.children.first)
          : "*"
        : head.map((n) => generate(n)).join("") || "*";
      const origin = nested
        ? (node: Raw.Element) => parentSelection!.entries.some((e) => e.hostOnly && e.match(node))
        : compileSelector({ selector: from, ...compileOptions });
      const suffix = parts.slice(partIndex + 1);
      const last = suffix.at(-1);
      const pseudo =
        last?.type === "PseudoElementSelector" ? computedPseudoTarget(generate(last)) : undefined;
      if (pseudo) suffix.pop();
      if (suffix.some((n) => n.type !== "PseudoClassSelector")) return;
      const match = compileSelector({
        selector:
          "*" +
          suffix
            .map((n) =>
              generate(n, {
                decorator: (handlers) => ({
                  ...handlers,
                  node(child) {
                    if (
                      child.type === "PseudoClassSelector" &&
                      /^(?:empty|root|scope|has|host|host-context|(?:first|last|only|nth|nth-last)-(?:child|of-type))$/i.test(
                        ident.decode(child.name),
                      )
                    )
                      handlers.node({ type: "Raw", value: ":not(*)" });
                    else handlers.node(child);
                  },
                }),
              }),
            )
            .join(""),
        ...compileOptions,
      });
      selectors.push({
        part: { names, local: !!host || !!nested, origin },
        match: pseudo ? neverMatchesElement : match,
        ...(pseudo && { pseudo: { text: pseudo, match } }),
        specificity: specificity(selector, nestingSpecificity),
        hostOnly: false,
      });
      serializedSelectors.push(serializeSelectorPart(selector));
      treeOnly = false;
      return;
    }
    const slotIndex = parts.findIndex(
      (n) => n.type === "PseudoElementSelector" && n.name.toLowerCase() === "slotted",
    );
    const slotted = parts[slotIndex];
    if (slotted?.type === "PseudoElementSelector") {
      const suffix = parts.slice(slotIndex + 1);
      const pseudo =
        suffix.length === 1 && suffix[0]?.type === "PseudoElementSelector"
          ? computedPseudoTarget(generate(suffix[0]))
          : undefined;
      if (suffix.length && !pseudo) return;
      const argument = slotted.children?.first;
      if (
        argument?.type !== "Selector" ||
        slotted.children?.size !== 1 ||
        argument.children.some(
          (part) => part.type === "Combinator" || part.type === "PseudoElementSelector",
        )
      )
        return;
      try {
        const origin = parts
          .slice(0, slotIndex)
          .map((part) => generate(part))
          .join("");
        const match = compileSelector({ selector: generate(argument), ...compileOptions });
        const slot = compileSelector({ selector: origin || "*", ...compileOptions });
        selectors.push({
          match: pseudo ? neverMatchesElement : match,
          ...(pseudo && { pseudo: { text: pseudo, match } }),
          slot,
          hostOnly: true,
          specificity: specificity(selector, nestingSpecificity),
        });
        serializedSelectors.push(serializeSelectorPart(selector));
        treeOnly = false;
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
      return;
    }
    const detailsIndex = detailsContentIndex(parts);
    const tail = parts.at(-1);
    const trailingPseudo =
      pseudoElementName(tail) ??
      (tail?.type === "PseudoElementSelector"
        ? (wildcardPseudo.test(generate(tail))
            ? generate(tail).toLowerCase()
            : computedPseudoTarget(generate(tail))
          )?.slice(2)
        : undefined);
    let pseudoText = "";
    let detailsStates = "";
    let validPseudo = true;
    if (detailsIndex !== -1) {
      const suffix = parts.splice(detailsIndex).slice(1);
      pseudoText = "::details-content";
      for (const [index, part] of suffix.entries()) {
        const child = pseudoElementName(part);
        if (child && legacyPseudoElements.has(child) && index === suffix.length - 1) {
          pseudoText += `::${child}`;
        } else if (
          part.type === "PseudoClassSelector" &&
          detailsContentStates.has(part.name.toLowerCase())
        ) {
          const state = generate(part);
          pseudoText += state;
          detailsStates += state;
        } else {
          pseudoText += generate(part);
          validPseudo = false;
        }
      }
    } else if (trailingPseudo) {
      parts.pop();
      pseudoText = `::${trailingPseudo}`;
      if (trailingPseudo === "marker") {
        const parent = pseudoElementName(parts.at(-1));
        if (parent === "before" || parent === "after") {
          parts.pop();
          pseudoText = `::${parent}::marker`;
        }
      }
    }
    let serialized = parts
      .map((part, index) => {
        if (part.type === "TypeSelector") {
          const separator = part.name.indexOf("|");
          const prefix = separator < 0 ? undefined : part.name.slice(0, separator);
          const local = part.name.slice(separator + 1);
          const hasDefault = namespaces?.has("") === true;
          const redundant =
            prefix === undefined ||
            (prefix === "*"
              ? !hasDefault
              : !!prefix &&
                namespaces?.has(prefix) &&
                namespaces.get(prefix) === namespaces.get(""));
          if (redundant) {
            const next = parts[index + 1];
            if (local === "*" && (next ? next.type !== "Combinator" : !!pseudoText)) return "";
            return generate({ ...part, name: local });
          }
        }
        if (part.type === "AttributeSelector" && part.name.name.startsWith("|"))
          return generate({ ...part, name: { ...part.name, name: part.name.name.slice(1) } });
        const text = serializeSelectorPart(part);
        return text;
      })
      .join("");
    serializedSelectors.push((serialized + pseudoText).trim());
    if (!validPseudo) return;
    try {
      if (pseudoText) {
        // Validate the originating selector while keeping pseudo-elements out of element matching.
        const origin = parts.map((part) => generate(part)).join("");
        const subject = parts.at(-1)?.type === "Combinator" ? `${origin}*` : origin || "*";
        const originMatches = compileSelector({ selector: subject, ...compileOptions });
        if (detailsStates) compileSelector({ selector: `*${detailsStates}`, ...compileOptions });
        selectors.push({
          match: neverMatchesElement,
          pseudo: { text: pseudoText, match: originMatches },
          specificity: specificity(selector, nestingSpecificity),
          hostOnly: false,
        });
        return;
      }
      const host = selector.children.first;
      if (host?.type === "PseudoClassSelector" && host.name.toLowerCase() === "host") {
        treeOnly = false;
        if (selector.children.size !== 1) return;
        const argument = host.children?.first;
        if (
          host.children &&
          (host.children.size !== 1 ||
            argument?.type !== "Selector" ||
            argument.children.some((part) => part.type === "Combinator"))
        )
          return;
        const match =
          argument?.type === "Selector"
            ? compileSelector({ selector: generate(argument), ...compileOptions })
            : () => true;
        selectors.push({
          match,
          hostOnly: true,
          specificity: specificity(selector, nestingSpecificity),
        });
        return;
      }
      const source = matcherSource(selector);
      function compile(root?: Raw.ParentNode) {
        const state =
          parentSelection && containsNesting
            ? {
                ...compileOptions.statePseudos,
                [alias]: (node: Raw.Element) =>
                  parentSelection.entries.some((entry) => entry.match(node, root)),
              }
            : compileOptions.statePseudos;
        return compileSelector({
          ...compileOptions,
          selector: source,
          statePseudos: state,
          ...(root ? { scope: root } : {}),
        });
      }
      const treeMatcher =
        !namespaces?.size && !featureQuery && !quirks && !/[\\&]/.test(source)
          ? compileTreeSelector(parts, isXML, compileOptions.statePseudos)
          : undefined;
      treeOnly &&= treeMatcher !== undefined && !source.includes(":");
      const unscoped = treeMatcher ?? compile();
      let scoped: WeakMap<Raw.ParentNode, (node: Raw.Element) => boolean> | undefined;
      const match: SelectorEntry["match"] =
        /:scope\b/i.test(source) || (containsNesting && parentSelection !== undefined)
          ? (node, root) => {
              if (!root) return unscoped(node);
              const cache = (scoped ??= new WeakMap());
              let matcher = cache.get(root);
              if (!matcher) {
                matcher = compile(root);
                cache.set(root, matcher);
              }
              return matcher(node);
            }
          : unscoped;
      // Only direct, positive tests in the subject compound constrain candidates.
      let subjectKey: string | undefined;
      let subjectType: string | undefined;
      for (const part of selector.children) {
        if (part.type === "Combinator") {
          subjectKey = undefined;
          subjectType = undefined;
        } else if (part.type === "TypeSelector" && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(part.name)) {
          subjectType = part.name.toLowerCase();
          // Quirks-mode keys would need case folding on both sides; such entries are not indexed.
        } else if (part.type === "IdSelector" && !quirks)
          subjectKey = `#${ident.decode(part.name.toWellFormed())}`;
        else if (part.type === "ClassSelector" && subjectKey === undefined && !quirks)
          subjectKey = `.${ident.decode(part.name.toWellFormed())}`;
      }
      selectors.push({
        match,
        specificity: specificity(selector, nestingSpecificity),
        hostOnly: false,
        ...(subjectKey === undefined ? {} : { subjectKey }),
        ...(subjectType === undefined ? {} : { subjectType }),
      });
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== "SyntaxError") throw error;
    }
  });
  let serializedText = serializedSelectors.join(", ");
  if (/:(?:is|where)\(/i.test(selectorText)) {
    try {
      parse(selectorText, { context: "selectorList" });
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      serializedText = selectorText;
      // Native grammar has already validated the surviving forgiving branches.
      const css: typeof import("css-tree") & {
        tokenTypes: { Comma: number };
        tokenize: (text: string, visit: (type: number, start: number, end: number) => void) => void;
      } = require("./css-runtime.cjs").cssTree;
      let cursor = 0,
        formatted = "";
      css.tokenize(selectorText, (type, start, end) => {
        if (type !== css.tokenTypes.Comma) return;
        formatted += selectorText.slice(cursor, start).trimEnd() + ", ";
        cursor = end;
        while (cursor < selectorText.length && /[\t\n\f\r ]/.test(selectorText[cursor] ?? ""))
          cursor++;
      });
      serializedText = formatted + selectorText.slice(cursor);
    }
  }
  const selection = {
    text: canonicalText ?? serializedText,
    entries: selectors,
    containsNesting,
    ...(treeOnly && !containsNesting && { treeDependent: true }),
  };
  const allMatchable = selectors.length === prelude.children.size;
  if (!containsNesting && selections)
    rememberSyntax(selections, cacheKey, { selection, allMatchable }, 128);
  return !requireMatchable || allMatchable ? selection : undefined;
}

type StylesheetDeclaration = Declaration & {
  snapshotBlock: (limit?: number, characterLimit?: number) => DeclarationBlock | undefined;
  restoreBlock: (block: DeclarationBlock) => void;
  retainSource: (read: () => string) => void;
  restrictToKeyframe: () => void;
};

function readStylesheetDeclaration(
  style: Declaration,
  entry: Extract<CssNode, { type: "Declaration" }>,
  generate: (typeof import("css-tree"))["generate"],
): void {
  const priority = entry.important ? "important" : "";
  const property = declaredName(entry.property);
  if (property === "--") return;
  if (!priority && style.getPropertyPriority(property) === "important") return;
  // The generator separates a final backslash from the next token, but none follows at EOF.
  const value = entry.value.type === "Raw" ? entry.value.value : generate(entry.value);
  style[setParsedDeclaration](
    property.startsWith("--") ? property : property.toLowerCase(),
    value,
    Boolean(entry.important),
  );
}

// Lean blocks: the entries cssstyle would store for declarations whose result is known without it.
// Each table entry is stored verbatim by the cssstyle path; css-lean-declarations-contracts.test.ts
// compares every admitted shape with that path, so a cssstyle upgrade that changes one fails there.
const leanKeywords = new Map<string, ReadonlySet<string>>(
  Object.entries({
    display: "block inline inline-block flex inline-flex grid inline-grid none contents flow-root",
    position: "static relative absolute fixed sticky",
    "box-sizing": "border-box content-box",
    "align-items": "flex-start flex-end center baseline stretch",
    "justify-items": "normal stretch center start end flex-start flex-end baseline",
    "align-self": "auto flex-start flex-end center baseline stretch",
    "align-content": "flex-start flex-end center space-between space-around stretch",
    "justify-content": "flex-start flex-end center space-between space-around space-evenly",
    "flex-direction": "row row-reverse column column-reverse",
    "flex-wrap": "nowrap wrap wrap-reverse",
    overflow: "hidden visible auto scroll",
    "overflow-x": "hidden visible auto scroll",
    "overflow-y": "hidden visible auto scroll",
    visibility: "visible hidden collapse",
    cursor: "pointer default auto text move not-allowed",
    "pointer-events": "auto none",
    "user-select": "none auto text",
    "font-style": "normal italic",
    "font-weight": "normal bold 300 400 500 600 700",
    "text-overflow": "ellipsis clip",
    "object-fit": "contain cover fill none",
    "transition-behavior": "normal allow-discrete",
    // Every element the user-agent sheet isolates computes this on the cascade path.
    "unicode-bidi": "normal isolate isolate-override plaintext embed bidi-override",
    // Form controls declare it initial, and their children inherit it.
    "text-transform": "none uppercase lowercase capitalize",
    // Computed values validate the longhands of the shorthands the lean tier expands here.
    "text-decoration-line": "none underline overline line-through",
    "text-decoration-style": "solid",
    "text-decoration-thickness": "auto",
    "white-space-collapse": "collapse preserve preserve-breaks break-spaces",
    "text-wrap-mode": "wrap nowrap",
    "white-space-trim": "none",
    "text-align-all": "left right center justify start end",
    "text-align-last": "auto",
    "list-style-type": "none disc",
    "list-style-position": "outside inside",
    "list-style-image": "none",
    "baseline-source": "auto",
    "alignment-baseline": "baseline middle text-top text-bottom",
    "baseline-shift": "0px top bottom sub super",
    "background-image": "none",
    "background-attachment": "scroll",
    "background-origin": "padding-box",
    "background-clip": "border-box",
    "background-blend-mode": "normal",
    "background-repeat-x": "repeat no-repeat",
    "background-repeat-y": "repeat no-repeat",
  }).map(([name, words]) => [name, new Set(words.split(" "))]),
);
// Lengths, percentages and (where accepted) unitless numbers in the spelling cssstyle stores as is.
// Negative zero is declined: cssstyle drops its sign.
const leanNumeral = String.raw`(?!-0(?![.\d]))-?(?:0|[1-9]\d{0,3})(?:\.\d{0,4}[1-9])?`;
const leanLength = new RegExp(`^${leanNumeral}(?:px|em|rem|%|vh|vw)$`);
const leanNumber = new RegExp(`^${leanNumeral}$`);
type LeanDimension = { negative: boolean; number: boolean; keyword?: string };
const leanDimensions = new Map<string, LeanDimension>([
  ...["width", "height", "min-width", "min-height"].map(
    (name) => [name, { negative: false, number: false, keyword: "auto" }] as const,
  ),
  ...["max-width", "max-height"].map(
    (name) => [name, { negative: false, number: false, keyword: "none" }] as const,
  ),
  ...borderSides.flatMap((side) => [
    [`margin-${side}`, { negative: true, number: false, keyword: "auto" }] as const,
    [`padding-${side}`, { negative: false, number: false }] as const,
    [side, { negative: true, number: false, keyword: "auto" }] as const,
  ]),
  // Flow-relative sides: user-agent margins and paddings reach every block's cascade.
  ...["block-start", "block-end", "inline-start", "inline-end"].flatMap((side) => [
    [`margin-${side}`, { negative: true, number: false, keyword: "auto" }] as const,
    [`padding-${side}`, { negative: false, number: false }] as const,
  ]),
  ["font-size", { negative: false, number: false }],
  ...["row-gap", "column-gap"].map(
    (name) => [name, { negative: false, number: false, keyword: "normal" }] as const,
  ),
  ["letter-spacing", { negative: true, number: false }],
  ["line-height", { negative: false, number: true }],
  ...["top-left", "top-right", "bottom-right", "bottom-left"].map(
    (corner) => [`border-${corner}-radius`, { negative: false, number: false }] as const,
  ),
]);
const leanTime = new RegExp(`^${leanNumeral}m?s$`);
const leanTransitionProperty = /^[a-z][a-z-]*$/;

function leanDimension(name: string, value: string): string | undefined {
  const accepts = leanDimensions.get(name);
  if (!accepts || (!accepts.negative && value.startsWith("-"))) return undefined;
  if (value === accepts.keyword || leanLength.test(value)) return value;
  return accepts.number && leanNumber.test(value) ? value : undefined;
}

/** cssstyle's position-shorthand serialization of one to four edge values. */
function leanEdges(values: readonly string[]): string {
  const [top, right = top, bottom = top, left = right] = values;
  if (top === undefined) return "";
  if (values.length === 3 && top === bottom) return top === right ? top : `${top} ${right}`;
  if (values.length === 3) return values.join(" ");
  if (right !== left) return `${top} ${right} ${bottom} ${left}`;
  if (top !== bottom) return `${top} ${right} ${bottom}`;
  return top === right ? top : `${top} ${right}`;
}

/** The [name, value] entries the cssstyle path stores for one declaration, or undefined to decline. */
function leanEntries(
  name: string,
  value: string,
): readonly (readonly [string, string])[] | undefined {
  if (value.length > 256 || value !== value.trim() || /[\\\0\r\f]|\/\*|url\(|var\(/i.test(value))
    return undefined;
  if (name.startsWith("--"))
    return value && name.length > 2 && !name.includes("\\") && !/["'([{]/.test(value)
      ? [[name, value]]
      : undefined;
  if (leanKeywords.get(name)?.has(value))
    return name === "overflow"
      ? [
          ["overflow-x", value],
          ["overflow-y", value],
        ]
      : [[name, value]];
  const dimension = leanDimension(name, value);
  if (dimension !== undefined) return [[name, dimension]];
  if (
    (name === "transition-delay" && leanTime.test(value)) ||
    (name === "transition-duration" && leanTime.test(value) && !value.startsWith("-")) ||
    (name === "transition-property" &&
      leanTransitionProperty.test(value) &&
      !reservedWords.has(value))
  )
    return [[name, value]];
  if (name === "color" || name === "background-color") {
    const color = value.startsWith("#") ? serializeHexColor(value) : serializeRGB(value);
    return color === undefined ? undefined : [[name, color]];
  }
  if (name === "font-family") {
    const families = value.includes("(") ? undefined : directSpecifiedValue(name, value);
    return families === undefined ? undefined : [[name, families]];
  }
  if (name === "padding" || name === "margin") {
    const parts = value.split(" ");
    if (parts.length > 4) return undefined;
    const edges: string[] = [];
    for (const part of parts) {
      const edge = leanDimension(`${name}-top`, part);
      if (edge === undefined) return undefined;
      edges.push(edge);
    }
    const [top, right = top, bottom = top, left = right] = edges;
    if (top === undefined || right === undefined || bottom === undefined || left === undefined)
      return undefined;
    return [
      [`${name}-top`, top],
      [`${name}-right`, right],
      [`${name}-bottom`, bottom],
      [`${name}-left`, left],
      [name, leanEdges(edges)],
    ];
  }
  if ((name === "border-radius" && !value.includes("(")) || leanExpansions.has(name))
    return directExpansion(name, value)?.entries;
  if (name === "text-decoration" || name === "box-shadow") {
    const expansion = directExpansion(name, value);
    return expansion && [...expansion.entries, [name, expansion.text]];
  }
  if (name === "content") {
    const content = directSpecifiedValue(name, value);
    return content === undefined ? undefined : [[name, content]];
  }
  if (name === "background") {
    // Comma-separated colors take the cssstyle path's expansion branch, the rest its layer parser.
    const expansion = value.includes(",") ? directExpansion(name, value) : undefined;
    if (expansion?.background)
      return [
        ...expansion.entries,
        ["background-position", expansion.background.position],
        ["background-repeat", expansion.background.repeat],
        [name, expansion.text],
      ];
    const color =
      value === "none" || value === "transparent"
        ? "transparent"
        : value.startsWith("#")
          ? serializeHexColor(value)
          : undefined;
    return color === undefined
      ? undefined
      : [
          ...leanBackgroundLayer,
          ["background-color", color],
          ["background-blend-mode", "normal"],
          ["background", value === "none" ? value : color],
        ];
  }
  return undefined;
}
// Shorthands whose stored entries are exactly their direct expansion.
const leanExpansions = new Set([
  "transition",
  "flex",
  "gap",
  "inset",
  "text-align",
  "white-space",
  "vertical-align",
  "list-style",
  "place-items",
]);
// What the cssstyle path stores ahead of the color for a color-only background layer.
const leanBackgroundLayer = [
  ["background-image", "none"],
  ["background-position", "0% 0%"],
  ["background-size", "auto"],
  ["background-repeat", "repeat"],
  ["background-attachment", "scroll"],
  ["background-origin", "padding-box"],
  ["background-clip", "border-box"],
] as const;

/** The text cssstyle stores for a declaration that stores only itself, when known without it. */
function leanStoredValue(name: string, value: string): string | undefined {
  const entries = leanEntries(name, value);
  const first = entries?.[0];
  return entries?.length === 1 && first?.[0] === name ? first[1] : undefined;
}

/** A block of plain declarations as cssstyle would store it, or undefined when any declaration declines. */
function leanDeclarationBlock(
  block: Extract<CssNode, { type: "Block" }>,
  generate: (typeof import("css-tree"))["generate"],
): DeclarationBlock | undefined {
  if (block.children.size > 64) return undefined;
  const values = new Map<string, string>();
  for (const child of block.children) {
    if (child.type !== "Declaration" || child.important) return undefined;
    const entries = leanEntries(child.property, generate(child.value));
    if (!entries) return undefined;
    // A name set twice (directly or through a shorthand) needs cssstyle's replacement rules.
    for (const [name, value] of entries) {
      if (values.has(name)) return undefined;
      values.set(name, value);
    }
  }
  const lean: DeclarationBlock = {
    values,
    priorities: new Map(),
    properties: [...values.keys()],
    borderOrder: undefined,
    lastBorderOrder: 0,
    overlap: exactBlock,
  };
  leanBlocks.add(lean);
  return lean;
}
const leanBlocks = new WeakSet<DeclarationBlock>();
const leanViews = new WeakMap<DeclarationBlock, LeanDeclaration>();
// Style attribute text to its immutable lean view, or null when cssstyle must read it.
const leanInlineViews = new Map<string, LeanDeclaration | null>();

/** The cascade's read-only view of a lean block; script gets a cssstyle declaration restored from it. */
class LeanDeclaration implements DeclarationImplementation {
  readonly [index: number]: string | undefined;
  readonly _length: number;
  readonly parentRule = null;
  readonly #block: DeclarationBlock;
  constructor(block: DeclarationBlock) {
    this.#block = block;
    this._length = block.properties.length;
    Object.assign(this, block.properties);
  }
  getPropertyValue(name: string): string {
    return this.#block.values.get(name) ?? "";
  }
  getPropertyPriority(name: string): string {
    return this.#block.priorities.get(name) ?? "";
  }
  get cssText(): string {
    throw new Error("A lean stylesheet declaration is never exposed to script");
  }
  setProperty(): void {
    throw new Error("A lean stylesheet declaration is never exposed to script");
  }
  removeProperty(): string {
    throw new Error("A lean stylesheet declaration is never exposed to script");
  }
}

type PrivateDeclarationCache = WeakMap<DeclarationBlock, WeakRef<Declaration>>;
/** Script gets a cssstyle declaration; the private cascade (given its cache) may get a lean view. */
type RuleDeclarationFactory = {
  (): Declaration;
  (cache: PrivateDeclarationCache): DeclarationImplementation;
};

function deferredDeclaration(
  declaration: () => StylesheetDeclaration,
  block: Extract<CssNode, { type: "Block" }>,
  generate: (typeof import("css-tree"))["generate"],
  retainedSource: boolean,
): RuleDeclarationFactory {
  function factory(): Declaration;
  function factory(cache: PrivateDeclarationCache): DeclarationImplementation;
  function factory(cache?: PrivateDeclarationCache): DeclarationImplementation {
    function restore(snapshot: DeclarationBlock): DeclarationImplementation {
      if (cache && leanBlocks.has(snapshot)) {
        let lean = leanViews.get(snapshot);
        if (!lean) leanViews.set(snapshot, (lean = new LeanDeclaration(snapshot)));
        return lean;
      }
      const known = cache?.get(snapshot)?.deref();
      if (known) return known;
      const style = declaration();
      style.restoreBlock(snapshot);
      style.retainSource(() => generate(block).slice(1, -1));
      cache?.set(snapshot, new WeakRef(style));
      return style;
    }
    const syntaxSnapshot = retainedSource ? syntaxDeclarationBlocks.get(block) : undefined;
    if (syntaxSnapshot) return restore(syntaxSnapshot);
    let key = retainedSource ? declarationBlockKeys.get(block) : undefined;
    if (key === undefined && block.children.size <= 64) {
      const text = generate(block);
      if (text && text.length <= 2048) {
        key = text;
        if (retainedSource) declarationBlockKeys.set(block, key);
      }
    }
    const cached = key === undefined ? undefined : declarationBlocks.get(key);
    if (cached) return restore(cached);
    const lean = leanDeclarationBlock(block, generate);
    if (lean) {
      if (key !== undefined) rememberSyntax(declarationBlocks, key, lean, 256);
      return restore(lean);
    }
    const style = declaration();
    for (const child of block.children)
      if (child.type === "Declaration") readStylesheetDeclaration(style, child, generate);
    style.retainSource(() => generate(block).slice(1, -1));
    const large = retainedSource && block.children.size > 64 && block.children.size <= 512;
    if (large || key !== undefined) {
      const snapshot = large ? style.snapshotBlock(512, 16_384) : style.snapshotBlock();
      if (snapshot) {
        cache?.set(snapshot, new WeakRef(style));
        if (large) syntaxDeclarationBlocks.set(block, snapshot);
        else if (key !== undefined) rememberSyntax(declarationBlocks, key, snapshot, 256);
      }
    }
    return style;
  }
  return factory;
}

// The pinned generator re-emits every token of raw text and only appends a newline after a
// backslash delimiter, so backslash-free raw text is already its own serialization.
function preludeText(prelude: CssNode, generate: (typeof import("css-tree"))["generate"]): string {
  return prelude.type === "Raw" && !prelude.value.includes("\\")
    ? prelude.value
    : generate(prelude);
}

type FlatStyleRule = {
  current: RuleSelection;
  declaration: RuleDeclarationFactory;
};

function prepareFlatRules(input: {
  ast: Extract<CssNode, { type: "StyleSheet" }>;
  generate: (typeof import("css-tree"))["generate"];
  declaration: () => StylesheetDeclaration;
  isXML: boolean;
  statePseudos: Parameters<typeof compileSelector>[0]["statePseudos"];
}): readonly FlatStyleRule[] | null {
  const { ast, generate, declaration, isXML, statePseudos } = input;
  if (
    ast.children.size > 64 ||
    ast.children.some((node) => node.type !== "Rule" || !hasOnlyDeclarations(node.block))
  )
    return null;
  const plan: FlatStyleRule[] = [];
  for (const node of ast.children) {
    if (node.type !== "Rule") continue;
    const selection = parseRuleSelection({
      text: preludeText(node.prelude, generate),
      isXML,
      statePseudos,
      requireMatchable: false,
    });
    if (selection)
      plan.push({
        current: selection,
        declaration: deferredDeclaration(declaration, node.block, generate, true),
      });
  }
  return plan;
}

let sheetSyntaxEngine: typeof import("css-tree") | undefined;
function parseSheet(
  text: string,
  isXML: boolean,
  statePseudos: Parameters<typeof compileSelector>[0]["statePseudos"],
  interfaces: ReturnType<typeof createRuleInterfaces>,
  declaration: () => StylesheetDeclaration,
  flatPlans: WeakMap<CssNode, readonly FlatStyleRule[] | null>,
  recentSyntax: Map<string, WeakRef<CssNode>>,
  namespaces?: Map<string, string>,
  nesting?: NestingMode,
  syntax?: ReturnType<typeof parseStyleSheetSyntax>,
): Omit<SheetRecord, "sheet"> {
  const { parse, generate, ident } = (sheetSyntaxEngine ??= require("./css-runtime.cjs")
    .cssTree as typeof import("css-tree"));
  // The parser retains its latest recovery callback. That callback captures only the error list.
  const { ast, errors, reused } =
    syntax ?? parseStyleSheetSyntax(nesting ? `x { ${text} }` : text, recentSyntax);
  const rules: Rule[] = [];
  if (ast.type !== "StyleSheet") return { text, rules, errors };

  // A cacheable one-rule sheet can publish its first compilation directly into the
  // per-Window plan. Its next owner only needs independent mutable CSSOM slots.
  const cacheSingleRule =
    ast.children.size === 1 &&
    ast.children.first?.type === "Rule" &&
    errors.length === 0 &&
    text.length <= maximumLargeStylesheetLength;
  if ((reused || cacheSingleRule) && !namespaces?.size && nesting === undefined) {
    let plan = flatPlans.get(ast);
    if (plan === undefined) {
      plan = prepareFlatRules({ ast, generate, declaration, isXML, statePseudos });
      flatPlans.set(ast, plan);
    }
    if (plan) {
      // CSSOM keeps independent rule and selector slots even when sources recur.
      for (const entry of plan) {
        rules.push(new interfaces.PrivateStyleRule(entry, entry.declaration));
      }
      return { text, rules, errors };
    }
  }

  function addLayerBlock(
    name: string,
    block: Extract<CssNode, { type: "Block" }>,
    target: Rule[],
    mode?: NestingMode,
  ): void {
    const nested: Rule[] = [];
    readContents(block, nested, mode);
    target.push({
      kind: "layer-block",
      rules: nested,
      view: new interfaces.CSSLayerBlockRule(interfaces.key, name, nested),
    });
  }

  function readContents(
    block: Extract<CssNode, { type: "Block" }>,
    target: Rule[],
    mode?: NestingMode,
    leading?: Declaration,
  ): void {
    let current: { style: Declaration; nodes: CssNode[] } | undefined = leading && {
      style: leading,
      nodes: [],
    };
    function open() {
      const style = declaration();
      const nodes: CssNode[] = [];
      style.retainSource(() => nodes.map((node) => generate(node)).join(";"));
      return { style, nodes };
    }
    function publish(): void {
      const style = current?.style;
      if (style && style !== leading && style.length)
        target.push({
          kind: "nested-declarations",
          view: new interfaces.CSSNestedDeclarations(interfaces.key, style),
        });
      current = undefined;
    }
    // Native parsing bounds iteration to this block's finite child list.
    for (const child of block.children) {
      if (child.type === "Declaration") {
        if (!mode) continue;
        current ??= open();
        current.nodes.push(child);
        readStylesheetDeclaration(current.style, child, generate);
      } else if (child.type === "Rule" || child.type === "Atrule") {
        const children: Rule[] = [];
        readRule(child, children, mode);
        if (children.length) {
          publish();
          target.push(...children);
        }
      }
    }
    publish();
  }

  function readRule(node: CssNode, target: Rule[], mode?: NestingMode): void {
    if (node.type === "Atrule" && node.name === "starting-style" && !node.prelude && node.block) {
      const rules: Rule[] = [];
      readContents(node.block, rules, mode);
      target.push({
        kind: "starting-style",
        rules,
        view: new interfaces.CSSStartingStyleRule(interfaces.key, rules),
      });
      return;
    }
    if (
      mode &&
      node.type === "Atrule" &&
      !(mode === "scope" && node.name === "property") &&
      !["media", "supports", "container", "layer", "scope", "import", "namespace"].includes(
        node.name,
      )
    )
      return;
    if (mode === "style" && node.type === "Atrule" && node.name === "layer" && !node.block) return;
    if (node.type === "Atrule" && node.name === "scope" && node.block) {
      const bounds: { start: string | null; end: string | null } = { start: null, end: null };
      if (node.prelude) {
        const text = generate(node.prelude).trim();
        let prelude: CssNode;
        try {
          prelude = parse(text, { context: "atrulePrelude", atrule: "scope", positions: true });
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          return;
        }
        if (prelude.type !== "AtrulePrelude") return;
        // CSS-tree supplies Scope nodes that are absent from its declaration package.
        type ScopePrelude = { type: "Scope"; root: CssNode | null; limit: CssNode | null };
        const parsed = prelude.children.first as CssNode | ScopePrelude | null;
        if (parsed?.type !== "Scope") return;
        for (const boundary of [parsed.root, parsed.limit]) {
          if (!boundary) continue;
          if (boundary.type !== "SelectorList" || !boundary.children.size) return;
          const invalid = boundary.children
            .toArray()
            .some(
              (selector) =>
                selector.type !== "Selector" ||
                !selector.children.toArray().some((part) => part.type !== "Combinator") ||
                selector.children.toArray().some((part) => part.type === "PseudoElementSelector"),
            );
          if (invalid) return;
        }
        const root = parsed.root?.loc;
        const limit = parsed.limit?.loc;
        const start =
          root && canonicalSelectorList(text.slice(root.start.offset, root.end.offset), namespaces);
        const end =
          limit &&
          canonicalSelectorList(text.slice(limit.start.offset, limit.end.offset), namespaces, true);
        if ((root && start === undefined) || (limit && end === undefined)) return;
        bounds.start = start ?? null;
        bounds.end = end ?? null;
      }
      const nested: Rule[] = [];
      readContents(node.block, nested, "scope");
      target.push({
        kind: "scope",
        rules: nested,
        view: new interfaces.CSSScopeRule(interfaces.key, bounds, nested),
      });
      return;
    }
    if (node.type === "Atrule" && node.name === "container" && node.prelude && node.block) {
      const condition = parseContainerConditions(generate(node.prelude));
      if (!condition) return;
      const nested: Rule[] = [];
      readContents(node.block, nested, mode);
      target.push({
        kind: "container",
        rules: nested,
        view: new interfaces.CSSContainerRule(interfaces.key, condition, nested),
      });
      return;
    }
    if (node.type === "Atrule" && node.name === "keyframes" && node.prelude && node.block) {
      const name = parseKeyframesName(generate(node.prelude));
      if (name === undefined) return;
      const frames: KeyframeEntry[] = [];
      for (const child of node.block.children) {
        if (child.type !== "Rule") continue;
        const offsets = normalizedKeyframes(generate(child.prelude));
        if (offsets === undefined) continue;
        // Nothing internal reads keyframe declarations, so they are built on first script access;
        // url() values keep eager parsing because their base is captured when they are set.
        const build = (): Declaration => {
          const style = declaration();
          style.restrictToKeyframe();
          for (const entry of child.block.children) {
            if (entry.type === "Declaration" && !entry.important)
              style.setProperty(entry.property, generate(entry.value));
          }
          return style;
        };
        const style = generate(child.block).includes("url(") ? build() : build;
        frames.push({
          kind: "keyframe",
          view: new interfaces.CSSKeyframeRule(interfaces.key, offsets, style),
        });
      }
      target.push({
        kind: "keyframes",
        rules: frames,
        view: new interfaces.CSSKeyframesRule(interfaces.key, name, frames),
      });
      return;
    }
    if (node.type === "Atrule" && node.name === "page" && node.block) {
      const page = interfaces.descriptor<PageData>("CSSPageRule", generate(node));
      if (page) {
        const nested: Rule[] = [];
        target.push({
          kind: "page",
          rules: nested,
          view: new interfaces.CSSPageRule(interfaces.key, page, nested),
        });
      }
      return;
    }
    if (node.type === "Atrule" && node.name === "counter-style" && node.block) {
      const rule = interfaces.descriptor<CounterStyleRule>("CSSCounterStyleRule", generate(node));
      if (rule)
        target.push({
          kind: "counter-style",
          view: new interfaces.CSSCounterStyleRule(interfaces.key, rule),
        });
      return;
    }
    if (node.type === "Atrule" && node.name === "view-transition" && node.block) {
      const rule = interfaces.descriptor<ViewTransitionData>(
        "CSSViewTransitionRule",
        generate(node),
      );
      if (rule)
        target.push({
          kind: "view-transition",
          view: new interfaces.CSSViewTransitionRule(interfaces.key, rule),
        });
      return;
    }
    if (node.type === "Atrule" && node.name === "font-palette-values" && node.block) {
      const rule = interfaces.descriptor<FontPaletteValuesData>(
        "CSSFontPaletteValuesRule",
        generate(node),
      );
      if (rule)
        target.push({
          kind: "font-palette-values",
          view: new interfaces.CSSFontPaletteValuesRule(interfaces.key, rule),
        });
      return;
    }
    if (node.type === "Atrule" && node.name === "namespace" && node.prelude && !node.block) {
      if (target !== rules) return;
      let prelude: CssNode;
      try {
        prelude = parse(generate(node.prelude), { context: "atrulePrelude", atrule: "namespace" });
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return;
      }
      if (prelude.type !== "AtrulePrelude") return;
      const [first, second, ...rest] = prelude.children.toArray();
      const prefix = first?.type === "Identifier" ? ident.decode(first.name) : "";
      const uri = prefix ? second : first;
      if (rest.length || (!prefix && second)) return;
      if (uri?.type === "String" || uri?.type === "Url") {
        (namespaces ??= new Map()).set(prefix, uri.value);
        target.push({
          kind: "namespace",
          view: new interfaces.CSSNamespaceRule(interfaces.key, prefix, uri.value),
        });
      }
      return;
    }
    if (node.type === "Atrule" && node.name === "layer") {
      if (node.block && !node.prelude) {
        addLayerBlock("", node.block, target, mode);
        return;
      }
      if (!node.prelude) return;
      let prelude: CssNode;
      try {
        prelude = parse(generate(node.prelude), { context: "atrulePrelude", atrule: "layer" });
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return;
      }
      const names: unknown = prelude.type === "AtrulePrelude" ? prelude.children.first : null;
      const layers: string[] = [];
      // The installed CSS-tree parser supports LayerList before its declaration package does.
      if (
        names &&
        typeof names === "object" &&
        "type" in names &&
        names.type === "LayerList" &&
        "children" in names &&
        names.children &&
        typeof names.children === "object" &&
        Symbol.iterator in names.children
      ) {
        for (const layer of names.children as Iterable<unknown>) {
          if (
            layer &&
            typeof layer === "object" &&
            "name" in layer &&
            typeof layer.name === "string"
          )
            layers.push(layer.name);
        }
      }
      if (node.block) {
        const [name] = layers;
        if (layers.length === 1 && name !== undefined)
          addLayerBlock(name, node.block, target, mode);
      } else if (layers.length) {
        target.push({
          kind: "layer-statement",
          view: new interfaces.CSSLayerStatementRule(interfaces.key, layers),
        });
      }
      return;
    }
    if (node.type === "Atrule" && node.name === "media" && node.block) {
      const conditionText = node.prelude ? generate(node.prelude) : "";
      const nested: Rule[] = [];
      readContents(node.block, nested, mode);
      target.push({
        kind: "media",
        rules: nested,
        view: new interfaces.CSSMediaRule(interfaces.key, conditionText, nested),
      });
      return;
    }
    if (node.type === "Atrule" && node.name === "supports" && node.prelude && node.block) {
      const condition = readSupportsCondition(generate(node.prelude));
      if (!condition) return;
      const nested: Rule[] = [];
      readContents(node.block, nested, mode);
      target.push({
        kind: "supports",
        rules: nested,
        view: new interfaces.CSSSupportsRule(
          interfaces.key,
          condition.conditionText,
          condition.matches,
          nested,
        ),
      });
      return;
    }
    if (node.type === "Atrule" && node.name === "import" && node.prelude) {
      if (target !== rules) return;
      let source = generate(node.prelude);
      let resourceText: string | undefined;
      if (node.prelude.type === "Raw" && /^url\(\s*["']/i.test(source)) {
        const resource = importResource(source);
        if (resource) {
          const { string }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
          resourceText = resource.cssText;
          source = string.encode(resource.href) + source.slice(resource.end);
        }
      }
      let prelude: CssNode;
      try {
        prelude = parse(source, { context: "atrulePrelude", atrule: "import", positions: true });
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        errors.push(error.message);
        return;
      }
      if (prelude.type !== "AtrulePrelude") return;
      const resource = prelude.children.first;
      if (resource?.type !== "String" && resource?.type !== "Url") return;
      const condition: ImportCondition = { layerName: null, supportsText: null, media: "" };
      if (resourceText) condition.resourceText = resourceText;
      // Native parsing owns modifier position and recovery. Invalid layer() remains
      // the beginning of the media tail; later functions cannot become modifiers.
      for (const item of prelude.children) {
        if (item.type === "Identifier" && item.name.toLowerCase() === "layer")
          condition.layerName = "";
        if (item.type === "Function" && item.name.toLowerCase() === "layer") {
          const layer: unknown = item.children.first;
          if (
            item.children.size === 1 &&
            layer &&
            typeof layer === "object" &&
            "type" in layer &&
            layer.type === "Layer" &&
            "name" in layer &&
            typeof layer.name === "string"
          ) {
            condition.layerName = layer.name;
          } else {
            const tail = item.loc ? source.slice(item.loc.start.offset) : generate(item);
            condition.media = specifiedMediaQuery(tail);
            break;
          }
        }
        if (item.type === "Function" && item.name.toLowerCase() === "supports") {
          const raw = item.loc
            ? source.slice(item.loc.start.offset, item.loc.end.offset)
            : generate(item);
          condition.supportsText = raw.slice(raw.indexOf("(") + 1, -1).trim();
        }
        if (item.type === "MediaQueryList")
          condition.media = item.loc ? source.slice(item.loc.start.offset) : generate(item);
      }
      target.push({
        kind: "import",
        view: new interfaces.CSSImportRule(interfaces.key, resource.value, condition),
      });
      return;
    }
    if (
      node.type === "Atrule" &&
      node.name.toLowerCase() === "property" &&
      node.block &&
      node.prelude
    ) {
      const registration = interfaces.parseProperty(
        node.loc
          ? (nesting ? `x { ${text} }` : text).slice(node.loc.start.offset, node.loc.end.offset)
          : generate(node),
      );
      if (registration) {
        target.push({
          kind: "property",
          view: new interfaces.CSSPropertyRule(interfaces.key, {
            names: Object.freeze([...registration.names]),
            syntax: registration.syntax,
            inherits: registration.inherits,
            initialValue: registration.initialValue,
          }),
        });
      }
      return;
    }
    if (node.type === "Atrule" && node.name === "position-try" && node.block) {
      const rule = interfaces.parsePosition(generate(node));
      if (rule)
        target.push({
          kind: "position-try",
          view: new interfaces.CSSPositionTryRule(interfaces.key, rule),
        });
      return;
    }
    if (node.type === "Atrule" && node.name === "function" && node.block) {
      const parsed = interfaces.parseFunction(generate(node));
      if (parsed)
        target.push({
          kind: "function",
          view: new interfaces.CSSFunctionRule(interfaces.key, parsed),
        });
      return;
    }
    if (node.type === "Atrule" && node.name === "font-feature-values" && node.block) {
      const features = fontFeatureValues(generate(node));
      if (features)
        target.push({
          kind: "font-feature-values",
          view: new interfaces.CSSFontFeatureValuesRule(interfaces.key, features),
        });
      return;
    }
    if (node.type === "Atrule" && node.name === "font-face" && node.block) {
      const parsed = interfaces.parseFontFace(generate(node));
      if (parsed)
        target.push({
          kind: "font-face",
          view: new interfaces.CSSFontFaceRule(interfaces.key, parsed),
        });
      return;
    }
    if (node.type !== "Rule") return;
    const prelude = preludeText(node.prelude, generate);
    // Such a prelude may be a broken declaration: a custom one is never a rule, and any other is one
    // only when its pseudo-class exists.
    if (/^[-\w\\\u0080-\uffff]+\s*:(?!:)/.test(prelude)) {
      if (declaredName(prelude).startsWith("--")) return;
      if (mode && canonicalSelectorList(prelude, namespaces) === undefined) return;
    }
    const parsed = parseRuleSelection({
      text: prelude,
      isXML,
      statePseudos,
      requireMatchable: false,
      namespaces,
      nesting: mode,
    });
    if (!parsed) return;
    const selection = { current: parsed };
    if (hasOnlyDeclarations(node.block)) {
      const declarationForRule = deferredDeclaration(
        declaration,
        node.block,
        generate,
        text.length <= maximumLargeStylesheetLength && errors.length === 0,
      );
      target.push(new interfaces.PrivateStyleRule(selection, declarationForRule));
      return;
    }
    const nested: Rule[] = [];
    const style = declaration();
    readContents(node.block, nested, "style", style);
    target.push({
      kind: "style",
      rules: nested,
      selection,
      view: new interfaces.CSSStyleRule(interfaces.key, selection, style, nested),
    });
  }

  const container = nesting ? ast.children.first : undefined;
  if (nesting && container?.type === "Rule") readContents(container.block, rules, nesting);
  else ast.children.forEach((node) => readRule(node, rules));
  return { text, rules, errors };
}

/** An initial URL resolves where its property is registered, not where the property is read. */
function withInitialBase(registration: RegisteredProperty, base: string): RegisteredProperty {
  const { initialValue, syntax } = registration;
  return initialValue !== undefined && syntax.trim() !== "*" && /url\(/i.test(initialValue)
    ? { ...registration, initialValue: resolveCSSURLs(initialValue, base) }
    : registration;
}

function resolveCSSURLs(value: string, base: string): string {
  const { parse, walk, string }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
  try {
    const ast = parse(value, { context: "value", positions: true });
    let result = "";
    let offset = 0;
    walk(ast, {
      visit: "Url",
      enter(node) {
        if (!node.loc) return;
        const href =
          node.value && !node.value.startsWith("#")
            ? (URL.parse(node.value, base)?.href ?? node.value)
            : node.value;
        result += value.slice(offset, node.loc.start.offset) + "url(" + string.encode(href) + ")";
        offset = node.loc.end.offset;
      },
    });
    return result + value.slice(offset);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return value;
  }
}

const initialFontSize = 16;
const absoluteFontSizes = new Map([
  ["xx-small", 9],
  ["x-small", 10],
  ["small", 13],
  ["medium", 16],
  ["large", 18],
  ["x-large", 24],
  ["xx-large", 32],
  ["xxx-large", 48],
]);
const fontRelativeLength = /[0-9]r?em\b/i;

function simplifyCSSCalculation(value: string): string {
  if (!/^(?:calc|min|max|clamp)\(/i.test(value)) return value;
  const { utils }: typeof import("@asamuzakjp/css-color") = require("./css-runtime.cjs").cssColor;
  return serializeCSSMath(utils.cssCalc(value));
}

// These dimensions need font metrics or a writing mode from the element's cascade.
// These longhands normalize lists, coordinates or ratios using the element's style context.
const contextualLonghand =
  /^(?:box-shadow(?:-(?:blur|color|spread|position|offset))?|(?:column|row)-rule-(?:style|color|width)|aspect-ratio|translate|transition-timing-function|counter-reset|counter-increment|counter-set|border-spacing|grid-auto-flow|font-style|rotate|background-size|grid-auto-rows|grid-auto-columns|zoom|scale|shape-outside|object-position|perspective-origin|transform-origin|offset-(?:anchor|path|position|rotate)|text-shadow|scrollbar-color|font-variation-settings|image-resolution|link-parameters|mask-position|text-decoration-inset|border-shape|list-style-image|overflow-clip-margin(?:-|$)|text-box-edge|background-position-[xy])$/;
// The pinned evaluator has a fixed viewport. RunDOM resolves physical viewport
// math against the dimensions captured for the declaration, including var() input.
function usesDynamicViewportMath(value: string): boolean {
  return (
    /^calc\((?!.*sibling-)[^,]*\)$/i.test(value) && /[0-9](?:[sld])?v(?:w|h|min|max)\b/i.test(value)
  );
}

/** The color evaluator RunDOM owns mixes exactly two colors. */
function mixesOtherThanTwoColors(text: string): boolean {
  const start = text.search(/color-mix\(/i);
  if (start < 0) return false;
  let depth = 0;
  let commas = 0;
  for (let index = text.indexOf("(", start); index < text.length; index++) {
    const character = text[index];
    if (character === "(") depth++;
    else if (character === ")" && --depth === 0) break;
    else if (character === "," && depth === 1) commas++;
  }
  // Without an interpolation method the first comma already separates colors.
  return commas !== (/^color-mix\(\s*in\s/i.test(text.slice(start)) ? 2 : 1);
}

function usesTypedValueGrammar(name: string, text: string): boolean {
  return (
    !name.startsWith("--") &&
    text.includes("(") &&
    (/url\(\s*["'][^"']*["']\s+[-_a-z]/i.test(text) ||
      /(?:linear|radial|conic)-gradient\(/i.test(text) ||
      (name === "cursor" && /(?:var|url)\(/i.test(text)) ||
      name === "clip-path" ||
      name === "opacity" ||
      /\bcalc\(/i.test(text) ||
      mixesOtherThanTwoColors(text) ||
      name === "mask-image" ||
      name === "filter" ||
      name === "backdrop-filter" ||
      (name === "transform" && /[0-9](?:grad|rad|turn)\b/i.test(text)) ||
      /(?:^|[^\w-])(?:src|alpha|palette-mix|light-dark|cross-fade|random-item|calc-size|sibling-count|sibling-index|image|image-set|min|max|clamp|acos|asin|atan2?|cos|sin|tan|hypot|pow|sqrt|log|exp|round|mod|rem|abs|sign|progress)\(/i.test(
        text,
      ) ||
      ((name === "transform" || /[/*]|\b(?:nan|infinity)\b/i.test(text)) && /calc\(/i.test(text)))
  );
}

const elementDimension =
  /^[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?(?:r?(?:ex|cap|ch|ic|lh)|[sld]?v[ib]|cq(?:w|h|i|b|min|max)|grad|rad|turn|dpi|dpcm|dppx)$/i;

function computeNumericValue(value: string, readViewport: () => Viewport): string {
  if (value.endsWith("ms") && /^[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?ms$/i.test(value))
    return `${Number((Number.parseFloat(value) / 1000).toPrecision(12))}s`;
  const math = /^(?:calc|min|max|clamp)\(/i.test(value);
  const viewportToken = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[sld])?v(?:w|h|min|max)$/i.test(value);
  if ((math || viewportToken) && /[0-9](?:[sld])?v(?:w|h|min|max)\b/i.test(value)) {
    const { utils }: typeof import("@asamuzakjp/css-color") = require("./css-runtime.cjs").cssColor;
    const { width, height } = readViewport();
    const units = {
      vw: width / 100,
      vh: height / 100,
      vmin: Math.min(width, height) / 100,
      vmax: Math.max(width, height) / 100,
    };
    // This viewport has no browser chrome that changes the available dimensions.
    const dimension: Record<string, number> = {};
    for (const [unit, length] of Object.entries(units)) {
      for (const prefix of ["", "s", "l", "d"]) dimension[prefix + unit] = length;
    }
    const calculation = /^calc\(/i.test(value) ? value : `calc(${value})`;
    return utils.cssCalc(calculation, { dimension });
  }
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:cm|mm|q|in|pc|pt)$/i.test(value))
    return simplifyCSSCalculation(`calc(${value})`);
  return simplifyCSSCalculation(value);
}

function snapOutlineWidth(value: string, resolution: number): string {
  if (!value.endsWith("px")) return value;
  const width = Number(value.slice(0, -2));
  if (!Number.isFinite(width)) return value;
  if (width <= 0) return "0px";
  const scale = Number.isFinite(resolution) && resolution > 0 ? resolution : 1;
  return `${Math.max(1, Math.floor(width * scale)) / scale}px`;
}

function computeFontSize(
  value: string | undefined,
  parentSize: number,
  rootSize: number,
  readViewport: () => Viewport,
) {
  if (!value || /^(?:inherit|unset|revert(?:-layer)?)$/i.test(value)) return parentSize;
  if (/^initial$/i.test(value)) return initialFontSize;
  const keyword = value.toLowerCase();
  const absolute = absoluteFontSizes.get(keyword);
  if (absolute !== undefined) return absolute;
  if (keyword === "larger") return parentSize * 1.2;
  if (keyword === "smaller") return parentSize / 1.2;
  value = computeNumericValue(
    resolveFontRelativeLengths(value, parentSize, rootSize, parentSize),
    readViewport,
  );
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(px|em|rem|%)$/i.exec(value);
  if (!match) return undefined;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount < 0) return undefined;
  switch (match[2]?.toLowerCase()) {
    case "%":
      return (parentSize * amount) / 100;
    case "em":
      return parentSize * amount;
    case "rem":
      return rootSize * amount;
    default:
      return amount;
  }
}

function resolveFontRelativeLengths(
  value: string,
  fontSize: number,
  rootSize: number,
  percentageBase?: number,
): string {
  if (!fontRelativeLength.test(value) && (percentageBase === undefined || !value.includes("%")))
    return value;
  const { parse, walk, generate }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
  try {
    const ast = parse(value, { context: "value" });
    let changed = false;
    walk(ast, (node, item) => {
      if (node.type === "Percentage" && percentageBase !== undefined) {
        const size = (Number(node.value) * percentageBase) / 100;
        if (!Number.isFinite(size)) return;
        item.data = { type: "Dimension", value: String(size), unit: "px" };
        changed = true;
      } else if (node.type === "Dimension") {
        const unit = node.unit.toLowerCase();
        if (unit !== "em" && unit !== "rem") return;
        const size = Number(node.value) * (unit === "em" ? fontSize : rootSize);
        if (!Number.isFinite(size)) return;
        node.value = String(size);
        node.unit = "px";
        changed = true;
      }
    });
    return changed ? generate(ast) : value;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return value;
  }
}

const variableSyntax = /var\(|\\/i;
// A var() whose name is itself substituted.
const computedVariableName = /var\(\s*(?!--|\s)/;
// Custom property text that only the token-preserving evaluator substitutes: tokens that would merge,
// comments, and CSS-wide keywords that take effect after substitution.
const exactCustomSubstitution =
  /\)(?:var\(|[-\w%\\\u0080-\uffff])|\/\*|var\(\s*(?!--|\s)|(?:^|[\s,)])(?:initial|inherit|unset|revert(?:-layer|-rule)?)(?=[\s,)]|$)/i;
// Only the resolver's serialized primitive output is shared across computations.
const literalSubstitutions = new Map<string, string>();
const directVariable = /^var\((--[-_a-zA-Z0-9]+)\)$/;
const maximumVariableDepth = 128;
const maximumExpandedValueLength = 1_000_000;

function createVariableResolver(lookup: (name: string) => string | undefined) {
  const css: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
  const active: string[] = [];
  const cyclic = new Set<string>();
  const resolved = new Map<string, { ast: Value; text: string } | undefined>();

  function readValue(text: string): Value | undefined {
    if (text.length > maximumExpandedValueLength) return;
    try {
      const value = css.parse(text, { context: "value", parseCustomProperty: true });
      if (value.type === "Value") return value;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }

  function readVariable(name: string, depth: number) {
    if (resolved.has(name)) return resolved.get(name);
    const start = active.indexOf(name);
    if (start !== -1) {
      for (const member of active.slice(start)) cyclic.add(member);
      return;
    }
    const source = lookup(name);
    if (source === undefined || /^(?:initial|inherit|unset|revert(?:-layer)?)$/i.test(source))
      return;
    const ast = readValue(source);
    if (!ast) return;
    active.push(name);
    const text = substitute(ast, source.length, depth);
    active.pop();
    const result = text === undefined || cyclic.has(name) ? undefined : { ast, text };
    resolved.set(name, result);
    return result;
  }

  // Bound recursion through nested fallbacks and custom property references, and cap expansion.
  function substitute(ast: Value, length: number, depth: number): string | undefined {
    if (depth > maximumVariableDepth) return;
    let invalid = false;
    // Filter inside the callback because the typed visit filter discards skip signals.
    const substitution: WalkOptionsNoVisit = {
      enter(node, item, list) {
        if (node.type !== "Function" || css.ident.decode(node.name).toLowerCase() !== "var") return;
        const [reference, comma, fallback] = node.children.toArray();
        const name = reference?.type === "Identifier" ? css.ident.decode(reference.name) : "";
        const value = name.startsWith("--") ? readVariable(name, depth + 1) : undefined;
        const replacement =
          value?.ast ??
          (comma?.type === "Operator" && fallback?.type === "Value" ? fallback : undefined);
        const text = value?.text ?? (replacement && substitute(replacement, length, depth + 1));
        if (replacement === undefined || text === undefined) {
          invalid = true;
          return this.break;
        }
        length += text.length;
        if (length > maximumExpandedValueLength) {
          invalid = true;
          return this.break;
        }
        list.replace(item, replacement.children.copy());
        return this.skip;
      },
    };
    css.walk(ast, substitution);
    return invalid ? undefined : css.generate(ast);
  }

  return (name: string, source: string): string | undefined => {
    if (name.startsWith("--")) return readVariable(name, 0)?.text;
    const ast = readValue(source);
    return ast && substitute(ast, source.length, 0);
  };
}

const initialColor = "rgb(0, 0, 0)";

// CSSStyleDeclaration serializes ordinary sRGB colors in this canonical form.
// Warm computed reads ask about the same frame color on every call; the check is pure.
let lastRGBValue: string | undefined;
let lastRGBSerialized = false;
function isSerializedRGB(value: string): boolean {
  if (value !== lastRGBValue) {
    lastRGBSerialized = serializeRGB(value) === value;
    lastRGBValue = value;
  }
  return lastRGBSerialized;
}

// CSSOM serializes an eight-bit alpha with two decimals when that round-trips,
// otherwise three. Opaque colors share the integer RGB serialization.
function serializeHexColor(value: string): string | undefined {
  const length = value.length;
  if (length !== 4 && length !== 5 && length !== 7 && length !== 9) return;
  const digits = value.slice(1);
  if (/[^a-fA-F0-9]/.test(digits)) return;
  const short = length <= 5;
  const number = Number.parseInt(digits, 16);
  const hasAlpha = length === 5 || length === 9;
  const bits = short ? 4 : 8;
  const mask = short ? 15 : 255;
  const scale = short ? 17 : 1;
  const rgb = hasAlpha ? number >>> bits : number;
  const channels = `${((rgb >>> (2 * bits)) & mask) * scale}, ${((rgb >>> bits) & mask) * scale}, ${(rgb & mask) * scale}`;
  const byte = hasAlpha ? (number & mask) * scale : 255;
  if (byte === 255) return `rgb(${channels})`;
  const percent = Math.round((byte * 100) / 255);
  const alpha =
    Math.round((percent * 255) / 100) === byte
      ? percent / 100
      : Math.round((byte * 1000) / 255) / 1000;
  return `rgba(${channels}, ${alpha})`;
}

// Color resolution is a pure function of its inputs; a restyled frame re-resolves the same
// foreground on every rebuild. Values that may draw random numbers are never kept.
const resolvedColors = new Map<string, string>();
function resolveColor(
  value: string,
  options: { currentColor: string; colorScheme: string; fallback?: string | undefined },
): string {
  const { currentColor, colorScheme, fallback } = options;
  if (value.length > 256 || /random/i.test(value))
    return resolveColorValue(value, currentColor, colorScheme, fallback);
  const key = `${value}\0${currentColor}\0${colorScheme}\0${fallback ?? "\u0001"}`;
  const known = resolvedColors.get(key);
  if (known !== undefined) return known;
  const resolved = resolveColorValue(value, currentColor, colorScheme, fallback);
  if (resolvedColors.size >= 4096) resolvedColors.clear();
  resolvedColors.set(key, resolved);
  return resolved;
}

function resolveColorValue(
  value: string,
  currentColor: string,
  colorScheme: string,
  fallback: string | undefined,
): string {
  const system = systemColor(value, colorScheme);
  if (system) return system;
  const rgb = value.startsWith("#") ? serializeHexColor(value) : serializeRGB(value);
  if (rgb !== undefined) return rgb;
  const functional = functionalColorValue(value, currentColor, colorScheme);
  if (functional !== undefined) return functional;
  const { resolve }: typeof import("@asamuzakjp/css-color") = require("./css-runtime.cjs").cssColor;
  return (
    resolve(replaceSystemColors(value, colorScheme), {
      currentColor,
      colorScheme,
      nullable: fallback !== undefined,
    }) ??
    fallback ??
    value
  );
}

function computedBoxShadow(
  value: string,
  currentColor: string,
  colorScheme: string,
  viewport: () => Viewport,
): string | undefined {
  if (value.toLowerCase() === "none") return "none";
  const { parse, generate, lexer }: typeof import("css-tree") =
    require("./css-runtime.cjs").cssTree;
  try {
    const ast = parse(value, { context: "value" });
    if (ast.type !== "Value") return undefined;
    const shadows: string[] = [];
    let lengths: string[] = [];
    let color = "";
    let inset = false;
    function finishShadow(): boolean {
      if (lengths.length < 2 || lengths.length > 4 || (lengths[2]?.startsWith("-") ?? false))
        return false;
      while (lengths.length < 4) lengths.push("0px");
      shadows.push([color || currentColor, ...lengths, ...(inset ? ["inset"] : [])].join(" "));
      lengths = [];
      color = "";
      inset = false;
      return true;
    }
    for (const token of ast.children) {
      if (token.type === "Operator" && token.value === ",") {
        if (!finishShadow()) return undefined;
        continue;
      }
      const component = generate(token);
      if (component.toLowerCase() === "inset" && !inset) {
        inset = true;
      } else if (lexer.matchType("length", token).error === null) {
        lengths.push(Number(component) === 0 ? "0px" : computeNumericValue(component, viewport));
      } else {
        if (color) return undefined;
        color = resolveColor(component, { currentColor, colorScheme, fallback: "" });
        if (!color) {
          // cssstyle also accepts legacy system colors absent from the color resolver.
          const {
            parsePropertyValue,
          }: {
            parsePropertyValue: (name: string, value: string) => unknown;
          } = require("./css-runtime.cjs").cssStyle;
          if (!parsePropertyValue("color", component)) return undefined;
          color = resolveColor(component, { currentColor, colorScheme });
        }
      }
    }
    return finishShadow() ? shadows.join(", ") : undefined;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

function computedTextColor(
  value: string | undefined,
  inheritedColor: string,
  colorScheme: string,
  substituted: boolean,
): string {
  switch (value?.toLowerCase()) {
    case "initial":
    case "canvastext":
      return systemColor("canvastext", colorScheme) ?? initialColor;
    case undefined:
    case "inherit":
    case "unset":
    case "currentcolor":
    case "revert":
    case "revert-layer":
      return inheritedColor;
    default:
      return resolveColor(value ?? initialColor, {
        currentColor: inheritedColor,
        colorScheme,
        fallback: substituted ? inheritedColor : undefined,
      });
  }
}

let declarationMetadataInitialized = false;
function initializeDeclarationMetadata(
  properties: ReadonlyMap<
    string,
    {
      initial?: string;
      inherited?: string;
      computedValue?: string;
      longhands?: readonly string[];
      legacyAliasOf?: string;
    }
  >,
): void {
  if (declarationMetadataInitialized) return;
  // Only use a specified keyword directly when it is also the computed initial.
  // The border-image component initials serialize identically on all four edges.
  for (const [name, metadata] of properties) {
    if (
      !name.startsWith("font-") &&
      !name.startsWith("background-") &&
      !dimensionProperties.has(name) &&
      !name.startsWith("border-image-") &&
      name !== "margin-trim" &&
      (metadata.longhands ||
        metadata.legacyAliasOf ||
        !/^(?:as specified|(?:the )?specified (?:keyword|value))$/i.test(
          metadata.computedValue ?? "",
        ) ||
        !/^(?:none|auto|normal|visible|hidden|start|end|stretch|row|nowrap|static|flat|manual|smooth|inline|always|baseline|horizontal-tb)$/.test(
          metadata.initial ?? "",
        ))
    )
      continue;
    if (!computedInitialValues.has(name) && metadata.initial !== undefined)
      computedInitialValues.set(name, metadata.initial);
  }
  declarationMetadataInitialized = true;
}

function computedFontWeight(value: string, parent: string): string {
  const inheritedWeight = Number(parent) || 400;
  if (value === "normal") return "400";
  if (value === "bold") return "700";
  if (value === "bolder") {
    if (inheritedWeight < 350) return "400";
    if (inheritedWeight < 550) return "700";
    return String(Math.max(900, inheritedWeight));
  }
  if (value === "lighter") {
    if (inheritedWeight < 550) return String(Math.min(100, inheritedWeight));
    return inheritedWeight < 750 ? "400" : "700";
  }
  const number = Number(simplifyCSSCalculation(value).replace(/^calc\(([-+.\deE]+)\)$/, "$1"));
  return Number.isFinite(number) ? String(Math.min(1000, Math.max(1, number))) : value;
}

function roundComputedInteger(property: string, source: string, value: string): string {
  if (!/^(?:calc|min|max|clamp)\(/i.test(source) || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value))
    return value;
  const number = Number(value);
  if (Number.isInteger(number)) return value;
  const { parsePropertyValue }: { parsePropertyValue: (name: string, value: string) => unknown } =
    require("./css-runtime.cjs").cssStyle;
  if (parsePropertyValue(property, value) !== undefined) return value;
  const rounded = String(Math.round(number));
  return parsePropertyValue(property, rounded) !== undefined ? rounded : value;
}

// These serialized values need neither native declaration validation nor a computed context.
const literalComputedValues = new Map([
  [
    "display",
    new Set([
      "none",
      "inline",
      "block",
      "inline-block",
      "flex",
      "inline-flex",
      "grid",
      "inline-grid",
      "contents",
      "flow-root",
      "list-item",
      "table",
    ]),
  ],
  ["visibility", new Set(["visible", "hidden", "collapse"])],
  ["content-visibility", new Set(["visible", "hidden", "auto"])],
  ["position", new Set(["static", "relative", "absolute", "fixed", "sticky"])],
]);

const fontWidths = new Map([
  ["ultra-condensed", "50%"],
  ["extra-condensed", "62.5%"],
  ["condensed", "75%"],
  ["semi-condensed", "87.5%"],
  ["normal", "100%"],
  ["semi-expanded", "112.5%"],
  ["expanded", "125%"],
  ["extra-expanded", "150%"],
  ["ultra-expanded", "200%"],
]);

const fontWidthKeywords = new Map([...fontWidths].map(([keyword, width]) => [width, keyword]));

// Defined outside the cascade so the reader's closure context holds only the captured map.
function capturedParentValues(captured: ReadonlyMap<string, string>) {
  return { getPropertyValue: (name: string) => captured.get(name) ?? "" };
}

/** Owns stylesheets and declarations for a single document. */
export function createStyles(input: {
  document: Raw.Document;
  ownerDocument: (root: Raw.ParentNode) => Raw.Document;
  wrapOwner: (node: Raw.Element) => object;
  assignedSlot: (node: Raw.Element) => Raw.Element | undefined;
  shadowRoot: (node: Raw.Element) => Raw.DocumentFragment | undefined;
  shadowHost: (root: Raw.ParentNode) => Raw.Element | undefined;
  shadowTrees: () => Raw.DocumentFragment[];
  hasShadowTrees: () => boolean;
  isConnected: (node: Raw.ParentNode) => boolean;
  styleScope: (node: Raw.Element) => Raw.ParentNode | undefined;
  viewport: () => Viewport;
  /** Tree-order descendants of root (the document by default), including every style and link element. */
  sheetOwnerCandidates: (root?: Raw.ParentNode) => Iterable<Raw.ChildNode>;
  treeRevision: (root: Raw.ParentNode) => number | undefined;
  styleRevision: (root: Raw.ParentNode) => number | undefined;
  focusRevision: () => number;
  isXML: boolean;
  /** Whether `node`'s document is in quirks mode (jsdom's `compatMode` "BackCompat"). */
  quirks: (node: Raw.Node) => boolean;
  statePseudos: Parameters<typeof compileSelector>[0]["statePseudos"];
  directionality: (node: Raw.Element) => "ltr" | "rtl";
  DOMException: typeof globalThis.DOMException;
  objectPrototype: object;
  functionPrototype: object;
  arrayValues: typeof Array.prototype.values;
  Promise: PromiseConstructor;
  report: (text: string, error: SyntaxError) => void;
  baseURL: (owner?: Raw.Document) => string;
  reportInvalidImport: (url: string, base: string) => void;
  documentEncoding: (node: Raw.Element) => string;
  loadImport: (
    node: Raw.Element,
    url: string,
    encoding: string,
  ) => Promise<
    | { status: "loaded"; code: string; url: string; encoding?: string }
    | { status: "failed" | "aborted" }
  >;
  track: (pending: Promise<void>, owner: Raw.Element) => void;
  resourcesEnabled: boolean;
  queueInlineLoad: (owner: Raw.Element) => void;
  importCompleted: (owner: Raw.Element, type: "load" | "error") => void;
  writeInlineStyle: (node: Raw.Element, text: string) => void;
  /** This Window's own intrinsic of that name. */
  realm: <Name extends "Array" | "TypeError" | "RangeError">(
    name: Name,
  ) => (typeof globalThis)[Name];
  exposeInterface: <T extends Function>(name: string, real: T) => T;
  structure: NonNullable<Parameters<typeof compileSelector>[0]["structure"]>;
}) {
  windowStructures.set(input.statePseudos, input.structure);
  // Adopted sheets change without a DOM mutation, so computed-style frame reuse stops in this Window.
  let didAdoptStylesheets = false;
  let adoptionRevision = 0;
  let cssNamespace: ReturnType<typeof createCSSNamespace> | undefined;
  let scriptRegistrations: Map<string, RegisteredProperty> | undefined;
  function css() {
    return (cssNamespace ??= createCSSNamespace((inputValue) => {
      const result = withInitialBase(
        registeredProperty(inputValue, scriptRegistrations, input.DOMException),
        input.baseURL(),
      );
      (scriptRegistrations ??= new Map()).set(result.name, result);
      linkedSheetChanged();
    }));
  }

  let descriptorParser: ReturnType<typeof createDescriptorRuleParser> | undefined;
  function descriptorRules() {
    return (descriptorParser ??= createDescriptorRuleParser(
      input.baseURL,
      linkedSheetChanged,
      () => views().CSSStyleDeclaration.prototype,
      input.exposeInterface,
      (name) => (name === "MediaList" ? MediaList : ruleInterfaces()[name]).prototype,
    ));
  }
  // Built on first use: a Window that never parses a sheet or reads a rule interface skips its classes.
  let ruleClasses: ReturnType<typeof createRuleInterfaces> | undefined;
  const ruleInterfaces = (): ReturnType<typeof createRuleInterfaces> =>
    (ruleClasses ??= createRuleInterfaces(
      parseRules,
      input.DOMException,
      (text) => new MediaList(mediaListKey, text),
      (media) => mediaListState(media).matches(input.viewport()),
      (text, namespaces, nesting) =>
        parseRuleSelection({
          text,
          isXML: input.isXML,
          statePseudos: input.statePseudos,
          requireMatchable: true,
          namespaces,
          nesting,
        }),
      namespacesForSheet,
      (style, cascades) => {
        if (cascades) ruleDeclarations.add(style);
        return views().expose(style);
      },
      (binding, text) => descriptorRules().descriptor(binding, text),
      (text) => descriptorRules().fontFace(text),
      (text) => descriptorRules().functionRule<RuleList>(text),
      (text) => descriptorRules().property(text),
      (text) => descriptorRules().position(text),
      (style, parent) => views().positionDescriptors(style, parent),
      cssomEdited,
    ));
  let declarationViews: DeclarationViews | undefined;
  function views(): DeclarationViews {
    return (declarationViews ??= createDeclarationViews({
      emptyComputed: () => {
        const empty = declaration();
        empty._readonly = true;
        empty._global = declarationGlobals;
        return empty;
      },
      styleProperties: declarationProperties,
      write: writePublicStyleProperty,
      edited: cssomEdited,
      objectPrototype: input.objectPrototype,
      functionPrototype: input.functionPrototype,
      arrayValues: input.arrayValues,
      exposeInterface: input.exposeInterface,
    }));
  }
  function declarationInterface() {
    return (sharedDeclarationInterface ??= createDeclarationInterface(declarationKey));
  }
  function declaration(onChange?: (text: string) => void) {
    const { CSSStyleProperties } = declarationInterface();
    const style = new CSSStyleProperties(declarationKey, onChange);
    views().register(style, true);
    return style;
  }
  // CSS-in-JS sources can recur after eviction from the shared syntax cache.
  // Window ownership bounds key lifetime and weak values leave V8 free to reclaim every AST.
  const recentSyntax = new Map<string, WeakRef<CssNode>>();
  const flatPlans = new WeakMap<CssNode, readonly FlatStyleRule[] | null>();
  function parseRules(
    text: string,
    namespaces?: Map<string, string>,
    nesting?: NestingMode,
    syntax?: ReturnType<typeof parseStyleSheetSyntax>,
  ) {
    return parseSheet(
      text,
      input.isXML,
      input.statePseudos,
      ruleInterfaces(),
      declaration,
      flatPlans,
      recentSyntax,
      namespaces,
      nesting,
      syntax,
    );
  }

  function namespacesForSheet(sheet: Sheet | null): Map<string, string> | undefined {
    if (!sheet || !sheetState(sheet).mayHaveNamespace) return undefined;
    let namespaces: Map<string, string> | undefined;
    for (const rule of sheetState(sheet).rules) {
      if (rule.kind === "namespace")
        (namespaces ??= new Map()).set(rule.view.prefix, rule.view.namespaceURI);
    }
    return namespaces;
  }

  const sheets = new WeakMap<Raw.Element, SheetRecord & { sourceVersion: number }>();
  let linkedSheetRevision = 0;

  type SheetState = {
    attached?: true;
    disabled?: boolean;
    mayHaveNamespace?: true;
    modificationDisallowed?: boolean;
    rules: Rule[];
    ruleList?: RuleList;
    media?: SheetMedia;
    owner?: Raw.Element;
    sourceOwner?: Raw.Element;
    importRule?: ImportRule & RuleParents;
    href?: string;
    base?: string;
    encoding?: string;
  };
  const sheetStates = new WeakMap<object, SheetState>();
  const attachedOptions = { disabled: false };

  function convertAdopted(value: unknown): Sheet {
    if (typeof value === "object" && value && stylesheetInstances.has(value)) return value as Sheet;
    throw new (input.realm("TypeError"))("Expected a CSSStyleSheet");
  }

  function checkAdoption(root: Raw.ParentNode, sheet: Sheet): void {
    if (constructedSheetDocuments.get(sheet) !== input.ownerDocument(root))
      throw new input.DOMException(
        "Only constructed stylesheets from the same document may be adopted",
        "NotAllowedError",
      );
    didAdoptStylesheets = true;
    anyAdoptedStylesheets = true;
  }

  /** Web IDL's observable array: `values` is the list, and the proxy's target holds only expandos. */
  function adoption(root: Raw.ParentNode) {
    const existing = adopted.get(root);
    if (existing) return existing;
    const values: Sheet[] = [];
    function changed(): void {
      declaringTrees.delete(root);
      adoptionRevision++;
    }
    function setLength(value: unknown): boolean {
      const length = Number(value);
      if (length >>> 0 !== length) throw new (input.realm("RangeError"))("Invalid array length");
      if (length > values.length) return false;
      values.length = length;
      changed();
      return true;
    }
    function setIndex(index: number, value: unknown): boolean {
      if (index > values.length) return false;
      const sheet = convertAdopted(value);
      checkAdoption(root, sheet);
      values.splice(index, 1, sheet);
      changed();
      return true;
    }
    const target: Sheet[] = Object.setPrototypeOf([], input.realm("Array").prototype);
    const view = new Proxy(target, {
      get(_, key, receiver) {
        if (key === "length") return values.length;
        const index = sheetIndex(key);
        return index === undefined ? Reflect.get(target, key, receiver) : values[index];
      },
      set(_, key, value, receiver) {
        if (key === "length") return setLength(value);
        const index = sheetIndex(key);
        return index === undefined
          ? Reflect.set(target, key, value, receiver)
          : setIndex(index, value);
      },
      has(_, key) {
        const index = sheetIndex(key);
        return index === undefined ? Reflect.has(target, key) : index < values.length;
      },
      ownKeys: () => [...values.keys()].map(String).concat(Reflect.ownKeys(target) as string[]),
      getOwnPropertyDescriptor(_, key) {
        if (key === "length")
          return { value: values.length, writable: true, enumerable: false, configurable: false };
        const index = sheetIndex(key);
        if (index === undefined) return Reflect.getOwnPropertyDescriptor(target, key);
        return index < values.length
          ? { value: values[index], writable: true, enumerable: true, configurable: true }
          : undefined;
      },
      defineProperty(_, key, descriptor) {
        const index = sheetIndex(key);
        if (key !== "length" && index === undefined)
          return Reflect.defineProperty(target, key, descriptor);
        // Items and the length keep their attributes; only a value can be defined.
        const fixed = key !== "length";
        if (
          Object.hasOwn(descriptor, "get") ||
          Object.hasOwn(descriptor, "set") ||
          descriptor.configurable === !fixed ||
          descriptor.enumerable === !fixed ||
          descriptor.writable === false
        )
          return false;
        if (!Object.hasOwn(descriptor, "value")) return true;
        return index === undefined
          ? setLength(descriptor.value)
          : setIndex(index, descriptor.value);
      },
      deleteProperty(_, key) {
        const index = sheetIndex(key);
        if (key !== "length" && index === undefined) return Reflect.deleteProperty(target, key);
        return index === values.length - 1 && setLength(index);
      },
      preventExtensions: () => false,
    });
    const entry = { values, view };
    adopted.set(root, entry);
    return entry;
  }

  function setAdopted(root: Raw.ParentNode, sheets: Iterable<unknown>): void {
    const replacement = Array.from(sheets, convertAdopted);
    const { values } = adoption(root);
    declaringTrees.delete(root);
    adoptionRevision++;
    values.length = 0;
    for (const sheet of replacement) {
      checkAdoption(root, sheet);
      values.push(sheet);
    }
  }

  function sheetState(sheet: object): SheetState {
    const state = sheetStates.get(sheet);
    if (!state) throw new TypeError("Illegal invocation");
    return state;
  }

  const mediaListKey = Symbol();
  const mediaLists = cssMediaLists;

  function mediaListState(list: SheetMedia): ReturnType<typeof parseMediaQuery> {
    const state = mediaLists.get(list);
    if (!state) throw new TypeError("Expected a MediaList");
    return state;
  }

  class MediaList implements SheetMedia {
    readonly [index: number]: string | undefined;

    constructor(key: symbol, text: string) {
      if (key !== mediaListKey) throw new TypeError("Illegal constructor");
      const list = new Proxy(this, {
        get(target, key, receiver) {
          if (typeof key === "string" && /^(?:0|[1-9]\d*)$/.test(key))
            return mediaListState(receiver as MediaList).queries[Number(key)];
          return Reflect.get(target, key, receiver);
        },
      });
      mediaLists.set(list, parseMediaQuery(text));
      return list;
    }
    get length(): number {
      return mediaListState(this).queries.length;
    }
    get mediaText(): string {
      return mediaListState(this).media;
    }
    set mediaText(value: string | null) {
      mediaListState(this);
      mediaLists.set(this, parseMediaQuery(value === null ? "" : `${value}`));
      cssomEdited();
    }
    toString(): string {
      return mediaListState(this).media;
    }
    item(index: number): string | null {
      return mediaListState(this).queries[Number(index) >>> 0] ?? null;
    }
    appendMedium(medium: string): void {
      const state = mediaListState(this);
      if (!arguments.length) throw new TypeError("A medium is required");
      const [entry, extra] = parseMediaQuery(`${medium}`).queries;
      if (!entry || extra || state.queries.includes(entry)) return;
      this.mediaText = [...state.queries, entry].join(", ");
    }
    deleteMedium(medium: string): void {
      const state = mediaListState(this);
      if (!arguments.length) throw new TypeError("A medium is required");
      const [entry, extra] = parseMediaQuery(`${medium}`).queries;
      if (!entry || extra) return;
      if (!state.queries.includes(entry))
        throw new input.DOMException(
          `Cannot delete a medium that is not in the media list.`,
          "NotFoundError",
        );
      this.mediaText = state.queries.filter((query) => query !== entry).join(", ");
    }
  }
  iterateAsArray(MediaList);

  const styleSheetKey = Symbol();
  class StyleSheet {
    constructor(key: symbol) {
      if (key !== styleSheetKey) throw new TypeError("Illegal constructor");
    }
    get disabled(): boolean {
      return sheetState(this).disabled ?? false;
    }
    set disabled(value: boolean) {
      sheetState(this).disabled = Boolean(value);
    }
    get type(): string {
      return "text/css";
    }
  }

  function hasOrdinaryRules(rules: Rule[]): boolean {
    return rules.some(
      (rule) =>
        rule.kind !== "import" && rule.kind !== "namespace" && rule.kind !== "layer-statement",
    );
  }

  class CSSStyleSheet extends StyleSheet implements Sheet {
    constructor(options?: {
      baseURL?: string | null;
      disabled?: boolean;
      media?: string | MediaList;
    }) {
      super(styleSheetKey);
      const requestedBase = options?.baseURL;
      const base =
        requestedBase == null ? undefined : URL.parse(`${requestedBase}`, input.baseURL())?.href;
      if (requestedBase != null && base === undefined)
        throw new input.DOMException("Invalid stylesheet base URL", "NotAllowedError");
      stylesheetInstances.add(this);
      if (options === attachedOptions) {
        sheetStates.set(this, { rules: [], attached: true });
        return;
      }
      constructedSheetDocuments.set(this, input.document);
      sheetStates.set(this, {
        rules: [],
        disabled: Boolean(options?.disabled),
        ...(base === undefined ? {} : { base }),
      });
      const media = options?.media;
      if (media !== undefined)
        this.media = media instanceof MediaList ? mediaListState(media).media : `${media}`;
    }
    get media(): SheetMedia {
      const state = sheetState(this);
      return (state.media ??= new MediaList(mediaListKey, ""));
    }
    set media(value: string) {
      this.media.mediaText = value;
    }
    get ownerNode(): object | null {
      const owner = sheetState(this).owner;
      return owner && input.isConnected(owner) ? input.wrapOwner(owner) : null;
    }
    get ownerRule(): (ImportRule & RuleParents) | null {
      return sheetState(this).importRule ?? null;
    }
    get parentStyleSheet(): Sheet | null {
      return sheetState(this).importRule?.parentStyleSheet ?? null;
    }
    get title(): string | null {
      return (
        sheetState(this).owner?.attrs.find((attr) => !attr.namespace && attr.name === "title")
          ?.value || null
      );
    }
    get href(): string | null {
      return sheetState(this).href ?? null;
    }
    get cssRules(): RuleList {
      const state = sheetState(this);
      return (state.ruleList ??= new (ruleInterfaces().CSSRuleList)(
        ruleInterfaces().key,
        state.rules,
      ));
    }
    get rules(): RuleList {
      return this.cssRules;
    }
    addRule(selector = "undefined", style = "", index?: number): number {
      const rule = `${selector} { ${style} }`;
      this.insertRule(rule, index === undefined ? sheetState(this).rules.length : index);
      return -1;
    }
    removeRule(index = 0): void {
      this.deleteRule(index);
    }
    insertRule(rule: string, index = 0): number {
      const state = sheetState(this);
      if (state.modificationDisallowed)
        throw new input.DOMException("Stylesheet replacement is in progress", "NotAllowedError");
      if (arguments.length === 0)
        throw new TypeError(
          "Failed to execute 'insertRule' on 'CSSStyleSheet': 1 argument required, but only 0 present.",
        );
      const position = Number(index) >>> 0;
      if (position > state.rules.length)
        throw new input.DOMException("Rule index out of bounds", "IndexSizeError");
      const text = String(rule);
      const featureRule = /^\s*@font-feature-values\b/i.test(text);
      const features = featureRule && descriptorRules().font(text);
      const parsed = featureRule
        ? {
            rules: features
              ? [
                  {
                    kind: "font-feature-values" as const,
                    view: new (ruleInterfaces().CSSFontFeatureValuesRule)(
                      ruleInterfaces().key,
                      features,
                    ),
                  },
                ]
              : [],
            errors: features ? [] : ["Invalid font feature values rule"],
          }
        : parseRules(text, namespacesForSheet(this));
      const { rules } = parsed;
      const errors = parsed.errors.filter((message) => message !== "Colon is expected");
      const entry = rules[0];
      let invalid = errors.length !== 0;
      if (invalid && entry?.kind === "style" && rules.length === 1) {
        const { parse }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
        try {
          parse(text, { context: "rule", parseValue: false });
          invalid = false;
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
      }
      if (invalid || rules.length !== 1 || !entry)
        throw new input.DOMException("The rule could not be parsed", "SyntaxError");
      if (entry.kind === "import") {
        if (!state.attached)
          throw new input.DOMException(
            "Cannot insert an import rule into a constructed stylesheet",
            "SyntaxError",
          );
        if (
          state.rules.some(
            (rule, index) =>
              index < position && rule.kind !== "import" && rule.kind !== "layer-statement",
          )
        )
          throw new input.DOMException(
            "@import rules must precede all other rules.",
            "HierarchyRequestError",
          );
      } else if (entry.kind === "namespace") {
        if (hasOrdinaryRules(state.rules))
          throw new input.DOMException(
            "Cannot insert @namespace rule when other rules exist.",
            "InvalidStateError",
          );
      } else if (
        entry.kind !== "layer-statement" &&
        position < state.rules.length &&
        state.rules.some(
          (rule, index) =>
            index >= position && (rule.kind === "import" || rule.kind === "namespace"),
        )
      ) {
        throw new input.DOMException(
          "Cannot insert a rule before @import or @namespace rules.",
          "HierarchyRequestError",
        );
      }
      if (entry.kind === "namespace") state.mayHaveNamespace = true;
      ruleInterfaces().attach(entry, this);
      state.rules.splice(position, 0, entry);
      cssomEdited();
      const sourceOwner = state.owner ?? state.sourceOwner;
      if (entry.kind === "import" && sourceOwner) {
        const base = state.href ?? input.baseURL();
        trackImportTree(
          sourceOwner,
          loadImportRule(
            sourceOwner,
            entry,
            base,
            new Set([base]),
            state.encoding ?? input.documentEncoding(sourceOwner),
          ),
        );
      }
      return position;
    }
    deleteRule(index: number): void {
      const state = sheetState(this);
      if (state.modificationDisallowed)
        throw new input.DOMException("Stylesheet replacement is in progress", "NotAllowedError");
      if (arguments.length === 0)
        throw new TypeError(
          "Failed to execute 'deleteRule' on 'CSSStyleSheet': 1 argument required, but only 0 present.",
        );
      const position = Number(index) >>> 0;
      if (position >= state.rules.length)
        throw new input.DOMException("Rule index out of bounds", "IndexSizeError");
      if (state.rules[position]?.kind === "namespace" && hasOrdinaryRules(state.rules))
        throw new input.DOMException(
          "Cannot delete @namespace rule when other rules exist.",
          "InvalidStateError",
        );
      const [removed] = state.rules.splice(position, 1);
      if (removed) ruleInterfaces().detach(removed);
      cssomEdited();
    }
    replaceSync(text: string): void {
      const state = sheetState(this);
      if (arguments.length === 0) throw new TypeError("Stylesheet text is required");
      if (state.attached || state.modificationDisallowed)
        throw new input.DOMException("This stylesheet cannot be replaced", "NotAllowedError");
      replaceSheetContents(this, String(text));
    }
    replace(text: string): Promise<this> {
      const missing = arguments.length === 0;
      return new input.Promise((resolve) => resolve(replaceSheet(this, text, missing)));
    }
  }
  Object.defineProperty(CSSStyleSheet.prototype, Symbol.toStringTag, {
    value: "CSSStyleSheet",
    configurable: true,
  });

  async function replaceSheet<Target extends Sheet>(
    sheet: Target,
    text: string,
    missing: boolean,
  ): Promise<Target> {
    const state = sheetState(sheet);
    if (missing) throw new TypeError("Stylesheet text is required");
    if (state.attached || state.modificationDisallowed)
      throw new input.DOMException("This stylesheet cannot be replaced", "NotAllowedError");
    const source = String(text);
    state.modificationDisallowed = true;
    try {
      await Promise.resolve();
      replaceSheetContents(sheet, source);
    } finally {
      state.modificationDisallowed = false;
    }
    return sheet;
  }

  function replaceSheetContents(sheet: Sheet, text: string): void {
    const state = sheetState(sheet);
    const parsed = parseRules(text);
    for (const rule of state.rules) ruleInterfaces().detach(rule);
    state.rules.length = 0;
    for (const rule of parsed.rules) {
      if (rule.kind === "import") continue;
      if (rule.kind === "namespace") state.mayHaveNamespace = true;
      ruleInterfaces().attach(rule, sheet);
      state.rules.push(rule);
    }
    cssomEdited();
  }

  function createAttachedSheet(
    metadata: Pick<SheetState, "owner" | "sourceOwner" | "importRule" | "href" | "media">,
  ) {
    const sheet = new CSSStyleSheet(attachedOptions);
    Object.assign(sheetState(sheet), metadata);
    return sheet;
  }

  function populateSheet(
    sheet: Sheet,
    text: string,
    sourceVersion = 0,
    syntax?: ReturnType<typeof parseStyleSheetSyntax>,
  ) {
    const state = sheetState(sheet);
    if (text === "") return { text, errors: [], rules: state.rules, sheet, sourceVersion };
    const { errors, rules } = parseRules(text, undefined, undefined, syntax);
    for (const rule of rules) {
      if (rule.kind === "namespace") state.mayHaveNamespace = true;
      ruleInterfaces().attach(rule, sheet);
      state.rules.push(rule);
    }
    return { text, errors, rules: state.rules, sheet, sourceVersion };
  }

  function deferAttachedRules(
    sheet: Sheet,
    text: string,
    sourceVersion: number,
    syntax: ReturnType<typeof parseStyleSheetSyntax>,
  ) {
    const state = sheetState(sheet);
    const storage = state.rules;
    const errors = syntax.errors;
    let pending: typeof syntax | undefined = syntax;
    // The first CSSOM access publishes the original mutable array, also used by rule lists.
    Object.defineProperty(state, "rules", {
      configurable: true,
      get() {
        Object.defineProperty(state, "rules", {
          configurable: true,
          writable: true,
          value: storage,
        });
        populateSheet(sheet, text, sourceVersion, pending);
        pending = undefined;
        return storage;
      },
    });
    return {
      sheet,
      text,
      sourceVersion,
      errors,
      get rules() {
        return state.rules;
      },
    };
  }

  function reportErrors(record: SheetRecord): void {
    for (const message of record.errors) input.report(record.text, new SyntaxError(message));
  }

  function loadImports(
    owner: Raw.Element,
    record: SheetRecord,
    base: string,
    ancestors: ReadonlySet<string>,
    encoding: string,
  ): Promise<boolean> | undefined {
    let pending: Promise<boolean>[] | undefined;
    for (const rule of record.rules) {
      if (rule.kind !== "import") continue;
      const load = loadImportRule(owner, rule, base, ancestors, encoding);
      if (load) (pending ??= []).push(load);
    }
    return pending && Promise.all(pending).then((outcomes) => outcomes.every(Boolean));
  }

  function loadImportRule(
    owner: Raw.Element,
    rule: Extract<Rule, { kind: "import" }>,
    base: string,
    ancestors: ReadonlySet<string>,
    encoding: string,
  ): Promise<boolean> | undefined {
    const condition = rule.view.supportsText;
    if (condition !== null && !css().supports(condition)) return Promise.resolve(true);
    const url = URL.parse(rule.view.href, base);
    const importedSheet = createAttachedSheet({
      sourceOwner: owner,
      importRule: rule.view,
      media: rule.view.media,
      ...(url ? { href: url.href } : {}),
    });
    ruleInterfaces().setImportSheet(rule.view, importedSheet);
    if (!url) {
      input.reportInvalidImport(rule.view.href, base);
      return;
    }
    if (ancestors.size >= 20 || ancestors.has(url.href)) return;
    if (!input.resourcesEnabled) return;
    return input.loadImport(owner, url.href, encoding).then((resource) => {
      if (resource.status !== "loaded") return resource.status !== "aborted";
      sheetState(importedSheet).href = resource.url;
      sheetState(importedSheet).encoding = resource.encoding ?? encoding;
      const imported = populateSheet(importedSheet, resource.code);
      rule.imported = imported;
      reportErrors(imported);
      return (
        loadImports(
          owner,
          imported,
          resource.url,
          new Set([...ancestors, url.href, resource.url]),
          resource.encoding ?? encoding,
        ) ?? true
      );
    });
  }

  function trackImportTree(owner: Raw.Element, loading: Promise<boolean> | undefined): void {
    if (loading)
      input.track(
        loading.then((completed) => {
          if (completed && owner.tagName === "style") input.importCompleted(owner, "load");
        }),
        owner,
      );
  }

  function applySheet(node: StyleOwner, text: string, base?: string, encoding?: string): Sheet {
    const href = node.tagName === "link" ? (base ?? input.baseURL()) : undefined;
    const existing = sheets.get(node);
    const sourceVersion = node[stylesheetSourceVersion] ?? 0;
    if (
      existing?.text === text &&
      existing.sourceVersion === sourceVersion &&
      (href === undefined || existing.sheet.href === href)
    )
      return existing.sheet;
    if (existing) delete sheetState(existing.sheet).owner;
    if (elementLocalName(node) === "style") node[stylesheetSourceVersion] = sourceVersion;
    const sheet = createAttachedSheet(href === undefined ? { owner: node } : { owner: node, href });
    if (href === undefined)
      sheetState(sheet).base = base ?? input.baseURL(input.ownerDocument(node));
    encoding ??= input.documentEncoding(node);
    sheetState(sheet).encoding = encoding;
    // Parse diagnostics and import requests are observable at attachment. For a large
    // import-free sheet, the CSSOM objects can wait until the first rule or cascade read.
    const syntax = text.length >= 4096 ? parseStyleSheetSyntax(text, recentSyntax) : undefined;
    const defer =
      syntax?.ast.type === "StyleSheet" &&
      !syntax.ast.children.some((node) => node.type === "Atrule" && node.name === "import");
    const record = defer
      ? deferAttachedRules(sheet, text, sourceVersion, syntax)
      : populateSheet(sheet, text, sourceVersion, syntax);
    sheets.set(node, record);
    if (href !== undefined) linkedSheetChanged();
    syncSheetMedia(node);
    // Inline sheets need the document base at attachment only for their imports.
    const importBase =
      !defer && record.rules.some((rule) => rule.kind === "import")
        ? (href ?? base ?? input.baseURL())
        : undefined;
    reportErrors(record);
    if (importBase !== undefined)
      trackImportTree(node, loadImports(node, record, importBase, new Set([importBase]), encoding));
    else if (node.tagName === "style") input.queueInlineLoad(node);
    return record.sheet;
  }

  function syncSheetMedia(node: Raw.Element): void {
    const record = sheets.get(node);
    if (!record) return;
    const media = node.attrs.find((attr) => !attr.namespace && attr.name === "media")?.value ?? "";
    const state = sheetState(record.sheet);
    if (state.media || media) record.sheet.media = media;
  }

  /** `base` resolves the attribute's initial URLs; later writes read the live document base. */
  function inlineStyle(node: Raw.Element, base?: string): Declaration {
    const inline = (inlineStyles ??= createSlotTable());
    const existing = inline.get(node);
    if (existing) return existing.style;
    const state = {
      text: "",
      style: declaration((text) => {
        if (state.syncing) return;
        state.text = text;
        writeInlineAttribute(node, text);
      }),
      syncing: false,
    };
    inline.set(node, state);
    const liveBase = () => input.baseURL(input.ownerDocument(node));
    inlineBaseReaders.set(state.style, base === undefined ? liveBase : () => base);
    const text = node.attrs.find((attr) => !attr.namespace && attr.name === "style")?.value;
    if (text) {
      const block = parseInlineBlock(text);
      if (block) {
        // These disjoint longhands already own CSSOM's exact specified values.
        // Seed the fresh indices in source order without issuing a second attribute mutation.
        state.style._updating = true;
        try {
          for (const [name, value] of block.entries) state.style._setProperty(name, value);
          state.text = text;
        } finally {
          state.style._updating = false;
        }
      } else syncInlineStyle(node);
    }
    if (base !== undefined) inlineBaseReaders.set(state.style, liveBase);
    const view = publicInlineViews?.get(node);
    if (view) views().materializedInline(view, state.style);
    return state.style;
  }

  const inlineAccess = {
    source(node: Raw.Element) {
      if (inlineStyles?.get(node)) return;
      return node.attrs.find((attr) => !attr.namespace && attr.name === "style")?.value ?? "";
    },
    update: writeInlineAttribute,
    materialize: inlineStyle,
  };
  function publicInlineStyle(node: Raw.Element): PublicDeclaration {
    const pending = publicInlineViews?.get(node);
    if (pending) return pending;
    const view = inlineStyles?.get(node)
      ? views().expose(inlineStyle(node))
      : views().inlineView(new InlineDeclaration(node, inlineAccess));
    (publicInlineViews ??= createSlotTable()).set(node, view);
    return view;
  }

  function sourceText(node: Raw.Element): string {
    let text = "";
    for (const child of node.childNodes) {
      if (tree.isTextNode(child)) text += child.value;
      else if (tree.isCommentNode(child) && xmlSpecial(child)?.kind === "cdata") text += child.data;
    }
    return text;
  }

  function applyInline(node: Raw.Element, base?: string): Sheet | null {
    const type = node.attrs.find((attr) => !attr.namespace && attr.name === "type")?.value;
    if (node.namespaceURI !== html.NS.HTML || (type && type.toLowerCase() !== "text/css")) {
      return null;
    }
    return applySheet(node, sourceText(node), base);
  }

  type CollectionSnapshot = {
    treeRevision: number;
    linkedRevision: number;
    entries: SheetRecord[];
  };
  let propertyTrees: PropertyTrees | undefined;
  // Whether each document or shadow tree declares `@property`, so a new component scans only itself.
  let declaringTrees = new WeakMap<Raw.Node, boolean>();
  let documentSheets: CollectionSnapshot | undefined;
  // What the current document sheet set reads; see `readsOf`.
  let sheetReads:
    | { entries: SheetRecord[]; text: boolean; names?: Set<string>; selectorOnly: boolean }
    | undefined;
  let scopedSheets: WeakMap<Raw.ParentNode, CollectionSnapshot> | undefined;

  /** Drops what was collected; `root` names the only tree whose sheet owners changed. */
  function invalidateSheetMembership(root?: Raw.Node): void {
    if (root) declaringTrees.delete(root);
    else declaringTrees = new WeakMap();
    // Sheet owners can keep an entire detached tree alive until the next CSS read.
    documentSheets = undefined;
    scopedSheets = undefined;
    sheetReads = undefined;
  }

  function linkedSheetChanged(): void {
    linkedSheetRevision++;
    invalidateSheetMembership();
  }

  let exposedStylesheets: WeakSet<Sheet> | undefined;

  // Advanced by every CSSOM edit. Revisions after `declarationEdits.base` were each an edit of one
  // of its style rule declarations, which changes only the elements whose frames take it.
  let cssomRevision = 0;
  let declarationEdits: { base: number; edited: Set<DeclarationImplementation> } | undefined;
  const ruleDeclarations = new WeakSet<DeclarationImplementation>();
  // `disabled` writes advance no revision, so exposed sheets' flags are compared on each read instead.
  const seenDisabled = new WeakMap<Sheet, boolean>();

  function cssomEdited(declaration?: DeclarationImplementation): void {
    if (declaration && !ruleDeclarations.has(declaration)) {
      // Inline declarations rewrite the style attribute, which advances the tree revision.
      if (Reflect.get(declaration, "_onChange")) return;
      declaration = undefined;
    }
    cssomRevision++;
    if (!declaration) declarationEdits = undefined;
    else if (declarationEdits && declarationEdits.edited.size < 16)
      declarationEdits.edited.add(declaration);
    else declarationEdits = { base: cssomRevision - 1, edited: new Set([declaration]) };
  }

  function pollDisabledSheets(): void {
    if (!exposedStylesheets) return;
    for (const { sheet } of collect(input.document))
      if (seenDisabled.get(sheet) !== sheet.disabled) {
        seenDisabled.set(sheet, sheet.disabled);
        cssomEdited();
      }
  }

  function privateSheet(sheet: Sheet): boolean {
    if (didAdoptStylesheets) return false;
    if (!exposedStylesheets) return true;
    // Imported rules are reachable from their owner rule; only directly owned
    // unexposed sheets retain the private rule and declaration indexes.
    return !!sheetState(sheet).owner && !exposedStylesheets.has(sheet);
  }

  let cascadeSheetIndexes = new WeakMap<SheetRecord[], SubjectIndex<SheetRecord> | null>();
  function privateSheetRule(record: SheetRecord): Rule | Rule[] | null | undefined {
    return privateSheet(record.sheet) ? sheetSubjects(record) : undefined;
  }

  function exposeSheet<T extends Sheet | null | undefined>(sheet: T): T {
    // Once a backing sheet escapes, arbitrary CSSOM writes need no DOM mutation.
    if (sheet && !exposedStylesheets?.has(sheet)) {
      (exposedStylesheets ??= new WeakSet()).add(sheet);
      // This sheet must now remain in the ordered fallback for arbitrary CSSOM edits.
      cascadeSheetIndexes = new WeakMap();
      // Frames matched it privately, so their inputs name none of its declarations.
      cssomEdited();
    }
    return sheet;
  }

  function collect(root: Raw.ParentNode = input.document): SheetRecord[] {
    const treeRevision = input.treeRevision(root);
    const linkedRevision = linkedSheetRevision;
    const snapshot = root === input.document ? documentSheets : scopedSheets?.get(root);
    if (
      snapshot &&
      snapshot.treeRevision === treeRevision &&
      snapshot.linkedRevision === linkedRevision
    )
      return snapshot.entries;
    const result: SheetRecord[] = [];
    for (const node of input.sheetOwnerCandidates(root)) {
      if (!tree.isElementNode(node) || node.namespaceURI !== html.NS.HTML) continue;
      if (elementLocalName(node) === "style" && !applyInline(node)) continue;
      const record = sheets.get(node);
      if (record) result.push(record);
    }
    // Error reporting can reenter and mutate the tree while a sheet is parsed.
    // Cache only membership, retaining live CSSOM records rather than computed values.
    if (
      treeRevision !== undefined &&
      input.treeRevision(root) === treeRevision &&
      linkedSheetRevision === linkedRevision
    ) {
      const current = { treeRevision, linkedRevision, entries: result };
      if (root === input.document) documentSheets = current;
      else (scopedSheets ??= new WeakMap()).set(root, current);
    } else if (root === input.document) documentSheets = undefined;
    else scopedSheets?.delete(root);
    return result;
  }

  type PropertyTrees = {
    tree: number | undefined;
    linked: number;
    cssom: number;
    adoption: number;
    roots: Raw.ParentNode[];
  };

  function holdsProperty(rules: readonly Rule[]): boolean {
    return rules.some(
      (rule) =>
        rule.kind === "property" ||
        (rule.kind === "import" && rule.imported && holdsProperty(rule.imported.rules)) ||
        ("rules" in rule && rule.kind !== "keyframes" && holdsProperty(rule.rules)),
    );
  }

  /**
   * The document and connected shadow trees whose sheets hold `@property` rules, which register for
   * the whole document wherever they are. Undefined when `scope` alone decides its registrations.
   */
  function registeringTrees(scope: Raw.ParentNode | undefined): Raw.ParentNode[] | undefined {
    if (!input.hasShadowTrees()) return;
    const membership = input.treeRevision(input.document);
    if (
      !propertyTrees ||
      propertyTrees.tree !== membership ||
      propertyTrees.linked !== linkedSheetRevision ||
      propertyTrees.cssom !== cssomRevision ||
      propertyTrees.adoption !== adoptionRevision
    ) {
      if (propertyTrees?.cssom !== cssomRevision) declaringTrees = new WeakMap();
      propertyTrees = {
        tree: membership,
        linked: linkedSheetRevision,
        cssom: cssomRevision,
        adoption: adoptionRevision,
        roots: [input.document, ...input.shadowTrees()].filter((root) => {
          const known = declaringTrees.get(root);
          if (known !== undefined) return known;
          const declares = declaresProperty(root);
          declaringTrees.set(root, declares);
          return declares;
        }),
      };
    }
    const { roots } = propertyTrees;
    if (!roots.length || (scope === input.document && roots.every((root) => root === scope)))
      return;
    return roots.filter(
      (root) =>
        root === input.document ||
        (input.isConnected(root) && input.ownerDocument(root) === input.document),
    );
  }

  function declaresProperty(root: Raw.ParentNode): boolean {
    // A tree that moved to a frame can hold sheets of that frame's Window.
    if (
      adopted.get(root)?.values.some((sheet) => holdsProperty(sheetStates.get(sheet)?.rules ?? []))
    )
      return true;
    if (root === input.document) return collect(root).some(({ rules }) => holdsProperty(rules));
    for (const node of input.sheetOwnerCandidates(root)) {
      if (!tree.isElementNode(node)) continue;
      const record = sheets.get(node);
      // An unread sheet stays unparsed unless its text can hold the rule.
      if (record && holdsProperty(record.rules)) return true;
      if (node.tagName === "style" && /@property/i.test(sourceText(node))) return true;
    }
    return false;
  }

  const styleSheetListKey = Symbol();
  const styleSheetLists = new WeakMap<Raw.ParentNode, StyleSheetList>();
  const styleSheetRoots = new WeakMap<StyleSheetList, Raw.ParentNode>();

  function listEntries(list: StyleSheetList): SheetRecord[] {
    const root = styleSheetRoots.get(list);
    if (!root) throw new TypeError("Illegal invocation");
    return collect(root);
  }

  class StyleSheetList {
    readonly [index: number]: Sheet | undefined;

    constructor(key: symbol, root: Raw.ParentNode) {
      if (key !== styleSheetListKey) throw new TypeError("Illegal constructor");
      const list: StyleSheetList = new Proxy(this, {
        get(target, key, receiver) {
          const index = sheetIndex(key);
          return index === undefined
            ? Reflect.get(target, key, receiver)
            : exposeSheet(listEntries(list)[index]?.sheet);
        },
        has(target, key) {
          const index = sheetIndex(key);
          return index === undefined ? Reflect.has(target, key) : index < listEntries(list).length;
        },
        ownKeys(target) {
          return [
            ...listEntries(list).map((_, index) => String(index)),
            ...Reflect.ownKeys(target),
          ];
        },
        getOwnPropertyDescriptor(target, key) {
          const index = sheetIndex(key);
          if (index === undefined) return Reflect.getOwnPropertyDescriptor(target, key);
          const value = exposeSheet(listEntries(list)[index]?.sheet);
          return value === undefined
            ? undefined
            : { value, writable: false, enumerable: true, configurable: true };
        },
        defineProperty(target, key, descriptor) {
          return sheetIndex(key) === undefined && Reflect.defineProperty(target, key, descriptor);
        },
        deleteProperty(target, key) {
          const index = sheetIndex(key);
          return index === undefined
            ? Reflect.deleteProperty(target, key)
            : index >= listEntries(list).length;
        },
        preventExtensions: () => false,
      });
      styleSheetRoots.set(list, root);
      return list;
    }

    get length(): number {
      return listEntries(this).length;
    }
    item(index: number): Sheet | null {
      if (arguments.length === 0) throw new TypeError("A stylesheet index is required");
      const position = +index >>> 0;
      return exposeSheet(listEntries(this)[position]?.sheet ?? null);
    }
    declare [Symbol.iterator]: () => ArrayIterator<Sheet>;
    get [Symbol.toStringTag](): string {
      return "StyleSheetList";
    }
  }
  iterateAsArray(StyleSheetList);

  function list(root: Raw.ParentNode): StyleSheetList {
    let existing = styleSheetLists.get(root);
    if (!existing) {
      existing = new StyleSheetList(styleSheetListKey, root);
      styleSheetLists.set(root, existing);
    }
    return existing;
  }

  const declarationGlobals = { DOMException: input.DOMException, TypeError };
  function finishComputedStyle(style: ReturnType<typeof declaration>): PublicDeclaration {
    style._global = declarationGlobals;
    style._computed = true;
    style._readonly = true;
    return views().expose(style, { fresh: true });
  }

  function scopeBoundaries(
    rule: Extract<Rule, { kind: "scope" }>,
    sheet: Sheet,
    parent?: RuleSelection,
  ): ScopeBoundaries | null {
    if (rule.boundaries && rule.boundaries.parent === parent) return rule.boundaries.value;
    const namespaces = namespacesForSheet(sheet);
    const parseBoundary = (text: string | null, nestingParent?: RuleSelection) =>
      text === null
        ? undefined
        : parseRuleSelection({
            text,
            isXML: input.isXML,
            statePseudos: input.statePseudos,
            requireMatchable: true,
            namespaces,
            parentSelection: nestingParent,
          });
    const root = parseBoundary(rule.view.start, parent);
    const limit = parseBoundary(rule.view.end);
    // Namespace rules cannot be edited while this ordinary rule belongs to the sheet.
    const value =
      (rule.view.start !== null && !root) || (rule.view.end !== null && !limit)
        ? null
        : { root, limit };
    rule.boundaries = { parent, value };
    return value;
  }

  type Winner = CascadePriority & {
    value: string;
    base?: string | undefined;
    shorthand?: string;
    previous?: Winner | undefined;
    literal?: string;
    em?: number;
  };
  // An inherited custom property without a local declaration is already a computed value.
  type ComputedWinner = Winner | string;
  type ComputedDeclaration = ReturnType<typeof declaration>;
  const viewportValue = /(?:[sld])?v(?:w|h|min|max)\b|\\/i;
  const documentURLValue = /url\s*\(|\\/i;
  type CustomBlock = {
    names: readonly string[];
    values: ReadonlyMap<string, string>;
    characters: number;
    usesViewport: boolean;
    usesDocumentURL: boolean;
  };
  type InheritedCustomBlock = {
    block: CustomBlock;
    groups: readonly ProjectedIndexGroup[];
  };
  type CustomPlacement = { before: string | undefined; end: number };
  type CustomProjection = { block: CustomBlock; placements: readonly CustomPlacement[] };
  const minimumPackedTokens = 24;
  const maximumPackedGroups = 8;
  const recentCustomBlocks: WeakRef<CustomBlock>[] = [];
  let inheritedCustomBlocks: WeakMap<ComputedDeclaration, InheritedCustomBlock> | undefined;
  let shareableCustomBlocks: WeakMap<ComputedDeclaration, CustomBlock | null> | undefined;

  function customBlock(values: Map<string, string>): CustomBlock {
    const names = [...values.keys()];
    for (const reference of recentCustomBlocks) {
      const block = reference.deref();
      if (
        block?.names.length === names.length &&
        names.every(
          (name, index) =>
            name === block.names[index] && values.get(name) === block.values.get(name),
        )
      )
        return block;
    }
    let characters = 0;
    let usesViewport = false;
    let usesDocumentURL = false;
    for (const [name, value] of values) {
      characters += name.length + value.length;
      usesViewport ||= viewportValue.test(value);
      usesDocumentURL ||= documentURLValue.test(value);
    }
    const block = { names, values, characters, usesViewport, usesDocumentURL };
    if (characters <= 32768) {
      if (recentCustomBlocks.length === 4) recentCustomBlocks.shift();
      recentCustomBlocks.push(new WeakRef(block));
    }
    return block;
  }

  function shareableCustomBlock(style: ComputedDeclaration): CustomBlock | undefined {
    const shared = inheritedCustomBlocks?.get(style);
    if (shared) return shared.block;
    if (style._length < minimumPackedTokens) return;
    const cached = shareableCustomBlocks?.get(style);
    if (cached !== undefined) return cached ?? undefined;
    const values = new Map<string, string>();
    for (let index = 0; index < style._length; index++) {
      const name = style[index] ?? "";
      if (!name.startsWith("--")) continue;
      const value = style._values.get(name);
      if (!value || variableSyntax.test(value)) {
        (shareableCustomBlocks ??= new WeakMap()).set(style, null);
        return;
      }
      values.set(name, value);
    }
    const block = values.size >= minimumPackedTokens ? customBlock(values) : undefined;
    (shareableCustomBlocks ??= new WeakMap()).set(style, block ?? null);
    return block;
  }

  function isLiteralToken(value: string): boolean {
    return (
      !!value &&
      !variableSyntax.test(value) &&
      !substitutionFunction.test(value) &&
      cssInput(value).trim() === value &&
      !/^(?:initial|inherit|unset|revert(?:-layer|-rule)?)$/i.test(value)
    );
  }

  function packCustomWinners(winners: Map<string, ComputedWinner>): CustomProjection | undefined {
    if (winners.size < minimumPackedTokens) return;
    const values = new Map<string, string>();
    const placements: CustomPlacement[] = [];
    let pending = false;
    for (const [name, winner] of winners) {
      if (name.startsWith("--")) {
        const value = typeof winner === "string" ? winner : winner.value;
        if (!isLiteralToken(value)) return;
        values.set(name, value);
        pending = true;
      } else if (pending) {
        placements.push({ before: name, end: values.size });
        if (placements.length > maximumPackedGroups) return;
        pending = false;
      }
    }
    if (pending) placements.push({ before: undefined, end: values.size });
    if (values.size < minimumPackedTokens || placements.length > maximumPackedGroups) return;
    for (const name of values.keys()) winners.delete(name);
    return { block: customBlock(values), placements };
  }

  function sameCustomProjection(
    left: CustomProjection | undefined,
    right: CustomProjection | undefined,
  ): boolean {
    if (left === right) return true;
    return (
      !!left &&
      !!right &&
      left.block === right.block &&
      left.placements.length === right.placements.length &&
      left.placements.every(
        (placement, index) =>
          placement.before === right.placements[index]?.before &&
          placement.end === right.placements[index]?.end,
      )
    );
  }

  function computedView(style: ComputedDeclaration): PublicDeclaration {
    return declarationInterface().computedView(views(), style, inheritedCustomBlocks?.get(style));
  }

  type CascadeEntry = {
    base?: string;
    shorthand?: string;
    name: string;
    value: string;
    important: boolean;
    order: number | undefined;
    /** A user-agent value already computed by the table. */
    literal?: string;
    /** A user-agent length in em of the element's own font size. */
    em?: number;
  };
  const privateRuleEntries = new WeakMap<DeclarationImplementation, readonly CascadeEntry[]>();
  const themeBlocks = new WeakMap<readonly CascadeEntry[], CustomBlock>();
  const recentThemeEntries = new WeakMap<
    DeclarationImplementation,
    WeakRef<readonly CascadeEntry[]>
  >();
  function ruleEntries(style: DeclarationImplementation): readonly CascadeEntry[] {
    const known =
      privateRuleEntries.get(style) ??
      (style._length > 96 ? recentThemeEntries.get(style)?.deref() : undefined);
    if (known) return known;
    const entries: CascadeEntry[] = [];
    const order = borderColorSourceOrder.get(style);
    for (let index = 0; index < style._length; index++) {
      const name = style[index] ?? "";
      const source = shorthandSources?.get(style)?.get(name);
      entries.push({
        name,
        ...(source && { shorthand: source.shorthand }),
        value:
          source?.text ?? calculationSources?.get(style)?.get(name) ?? style.getPropertyValue(name),
        important: style.getPropertyPriority(name) === "important",
        order: order?.get(name),
      });
    }
    if (entries.length <= 96) privateRuleEntries.set(style, entries);
    if (
      entries.length >= minimumPackedTokens &&
      entries.length <= 512 &&
      entries.every(({ name, value }) => name.startsWith("--") && isLiteralToken(value))
    ) {
      const block = customBlock(new Map(entries.map(({ name, value }) => [name, value])));
      if (block.characters <= 32768) {
        themeBlocks.set(entries, block);
        if (entries.length > 96) recentThemeEntries.set(style, new WeakRef(entries));
      }
    }
    return entries;
  }
  type CascadeInput = {
    outerDepth?: number;
    weight: number;
    hostContext: boolean;
    base: string | undefined;
    proximity: number;
    layerIndex: number | undefined;
    entries: readonly CascadeEntry[];
    userAgent?: true;
    // The script-reachable declaration the entries were read from.
    declaration?: DeclarationImplementation;
  };
  // One shared input per user-agent rule and specificity, so frame reuse compares identities.
  const userAgentInputs = new Map<number, CascadeInput>();
  function userAgentInput(rule: number, specificity: number): CascadeInput {
    const key = rule * 2 ** 32 + specificity;
    let known = userAgentInputs.get(key);
    if (!known) {
      const entries = userAgentEntries(rule).map((entry) => ({ ...entry, order: undefined }));
      known = {
        weight: specificity,
        hostContext: false,
        base: undefined,
        proximity: Infinity,
        layerIndex: undefined,
        entries,
        userAgent: true,
      };
      userAgentInputs.set(key, known);
    }
    return known;
  }
  type FrameRevision = {
    tree: number;
    linked: number;
    authorSheets: boolean;
    cssom: number;
  };
  type DeferredComputed = {
    publish: () => PublicDeclaration;
    retained?: FrameOwner;
  };
  type FrameValues =
    | { style: ComputedDeclaration; deferred: undefined }
    | { style: undefined; deferred: DeferredComputed };
  // Every field is always present, so all frames share one hidden class; optional or spread-in
  // fields left frames in dictionary mode, which made the literal a third of a restyle.
  type ComputedFrame = {
    reuse: FrameRevision | undefined;
    winners: ReadonlyMap<string, ComputedWinner>;
    inputs: readonly CascadeInput[] | undefined;
    formattingContainer: true | undefined;
    userAgentFocus: true | undefined;
    // Identity shared by a frame and its copies (one family), so a descendant built under one copy fits under all.
    id: number;
    // The parent frame's id, held without retaining the parent or creating a WeakRef per frame.
    parent: number | undefined;
    documentChild: boolean;
    fontSize: number;
    rootFontSize: number;
    color: string;
    viewport: Viewport | undefined;
    baseURL: string | undefined;
    focusRevision: number | undefined;
    substitution: SubstitutionFrame | undefined;
    // The frame's values depend only on winners and ancestors: reusable, and not inherited.
    staticSubstitution: true | undefined;
    siblingColor: boolean | undefined;
    registered: boolean | undefined;
    custom: CustomProjection | undefined;
    // The frame this one was copied from when its element adopted a sibling's or its parent's frame.
    family: ComputedFrame | undefined;
    // A parent frame shared under `transparentOver`: right for descendants, not published for its element.
    transparent: true | undefined;
    // The derived values a deferred target resolves against, kept for inline restyles.
    resolution: ResolutionValues | undefined;
    units: number;
    characters: number;
    declarationCharacters: number;
    // Its registration in the Window's eviction order while it is an element's remembered frame.
    owner: FrameOwner | undefined;
  } & FrameValues;
  type FrameRole = "target" | "ancestor";
  const computedFrames = new WeakMap<
    Raw.Element,
    { target: ComputedFrame | undefined; ancestor: ComputedFrame | undefined }
  >();
  // Registrations form a doubly linked list, oldest first; hits move ancestors to the end.
  type FrameOwner = {
    node: WeakRef<Raw.Element>;
    role: FrameRole;
    frame: ComputedFrame;
    older: FrameOwner | undefined;
    newer: FrameOwner | undefined;
  };
  let oldestFrame: FrameOwner | undefined;
  let newestFrame: FrameOwner | undefined;
  let frameCount = 0;
  function unlinkFrame(owner: FrameOwner): void {
    if (owner.older) owner.older.newer = owner.newer;
    else oldestFrame = owner.newer;
    if (owner.newer) owner.newer.older = owner.older;
    else newestFrame = owner.older;
  }
  function appendFrame(owner: FrameOwner): void {
    owner.older = newestFrame;
    owner.newer = undefined;
    if (newestFrame) newestFrame.newer = owner;
    else oldestFrame = owner;
    newestFrame = owner;
  }
  let frameIds = 0;
  let frameBlocks: Map<CustomBlock, number> | undefined;
  let frameUnits = 0;
  let frameCharacters = 0;

  function forgetComputedFrame(frame: ComputedFrame): void {
    const owner = frame.owner;
    if (!owner) return;
    frame.owner = undefined;
    unlinkFrame(owner);
    // A published deferred view may keep the record; it must not keep its neighbours.
    owner.older = owner.newer = undefined;
    frameCount--;
    frameUnits -= frame.units;
    frameCharacters -= frame.characters;
    const block = frame.custom?.block;
    if (block && frameBlocks) {
      const references = frameBlocks.get(block);
      if (references === 1) {
        frameBlocks.delete(block);
        frameUnits -= block.names.length * 2;
        frameCharacters -= block.characters * 2;
      } else if (references !== undefined) frameBlocks.set(block, references - 1);
    }
    const node = owner.node.deref();
    const slots = node && computedFrames.get(node);
    if (node && slots?.[owner.role] === frame) {
      // Assigning keeps the slots object's shape; `delete` turned it into a dictionary.
      slots[owner.role] = undefined;
      if (!slots.target && !slots.ancestor) computedFrames.delete(node);
    }
  }

  // Recent frames per parent frame, element shape (namespace, tag, role) and partition, newest
  // first. Sibling lists alternate between a few shapes, such as odd and even rows; the partition
  // is the immutable entries of the last input, so siblings that differ by one rule each keep
  // their own four candidates. At most `siblingPartitionLimit` partitions live per Window.
  type SiblingPartitions = Map<readonly CascadeEntry[] | undefined, ComputedFrame[]>;
  const siblingFrames = {
    target: new WeakMap<ComputedFrame, Map<string, SiblingPartitions>>(),
    ancestor: new WeakMap<ComputedFrame, Map<string, SiblingPartitions>>(),
  };
  const siblingPartitionLimit = 1024;
  const siblingPartitionOrder: [SiblingPartitions, readonly CascadeEntry[]][] = [];
  let siblingPartitionNext = 0;
  function siblingPartition(inputs: readonly CascadeInput[]): readonly CascadeEntry[] | undefined {
    const last = inputs[inputs.length - 1];
    return last && !last.declaration ? last.entries : undefined;
  }
  function siblingCandidates(
    parent: ComputedFrame,
    role: FrameRole,
    shape: string,
    inputs: readonly CascadeInput[],
  ): readonly ComputedFrame[] {
    return siblingFrames[role].get(parent)?.get(shape)?.get(siblingPartition(inputs)) ?? [];
  }
  function sameCascadeInputs(a: readonly CascadeInput[], b: readonly CascadeInput[]): boolean {
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index++) {
      const x = a[index]!,
        y = b[index]!;
      if (
        x.weight !== y.weight ||
        x.hostContext !== y.hostContext ||
        x.base !== y.base ||
        x.proximity !== y.proximity ||
        x.layerIndex !== y.layerIndex ||
        x.outerDepth !== y.outerDepth ||
        x.entries.length !== y.entries.length ||
        // A frame names the rule declarations it takes, so CSSOM edits find it.
        (x.declaration !== y.declaration &&
          ((!!x.declaration && ruleDeclarations.has(x.declaration)) ||
            (!!y.declaration && ruleDeclarations.has(y.declaration)) ||
            !x.declaration !== !y.declaration))
      )
        return false;
      if (x.entries === y.entries) continue;
      for (let entry = 0; entry < x.entries.length; entry++) {
        const p = x.entries[entry]!,
          q = y.entries[entry]!;
        if (
          p !== q &&
          (p.name !== q.name ||
            p.value !== q.value ||
            p.important !== q.important ||
            p.order !== q.order ||
            p.base !== q.base ||
            p.shorthand !== q.shorthand)
        )
          return false;
      }
    }
    return true;
  }
  function rememberSiblingFrame(
    parent: ComputedFrame,
    role: FrameRole,
    shape: string,
    frame: ComputedFrame,
    inputs: readonly CascadeInput[],
  ): void {
    let shapes = siblingFrames[role].get(parent);
    if (!shapes) siblingFrames[role].set(parent, (shapes = new Map()));
    let partitions = shapes.get(shape);
    if (!partitions) shapes.set(shape, (partitions = new Map()));
    const key = siblingPartition(inputs);
    const frames = partitions.get(key);
    if (!frames) {
      partitions.set(key, [frame]);
      if (key) {
        // Oldest partitions go first, wherever they live.
        const oldest = siblingPartitionOrder[siblingPartitionNext];
        if (oldest) oldest[0].delete(oldest[1]);
        siblingPartitionOrder[siblingPartitionNext] = [partitions, key];
        siblingPartitionNext = (siblingPartitionNext + 1) % siblingPartitionLimit;
      }
    } else {
      frames.unshift(frame);
      if (frames.length > 4) frames.pop();
    }
  }

  function prioritizeAncestor(frame: ComputedFrame): void {
    const owner = frame.owner;
    if (owner?.role !== "ancestor" || owner === newestFrame) return;
    unlinkFrame(owner);
    appendFrame(owner);
  }

  function rememberComputedFrame(node: Raw.Element, role: FrameRole, frame: ComputedFrame): void {
    const block = frame.custom?.block;
    const blockUnits = (block?.names.length ?? 0) * 2;
    const blockCharacters = (block?.characters ?? 0) * 2;
    // A large declaration still computes normally, without consuming a persistent cache budget.
    if (frame.units + blockUnits > 2048 || frame.characters + blockCharacters > 32768) return;
    let slots = computedFrames.get(node);
    const previous = slots?.[role];
    if (previous) forgetComputedFrame(previous);
    // A scan that cycles through more frames than fit evicts each before its next read, so the
    // budget covers a typical test page whole: about 1.5 frames of 95 units and 2,100 characters
    // per element. 2,048 frames cost about 0.4 MB per Window when full.
    while (
      oldestFrame &&
      (frameCount >= 2048 ||
        frameUnits + frame.units + (block && !frameBlocks?.has(block) ? blockUnits : 0) > 131072 ||
        frameCharacters +
          frame.characters +
          (block && !frameBlocks?.has(block) ? blockCharacters : 0) >
          4194304)
    ) {
      forgetComputedFrame(oldestFrame.frame);
    }
    // Eviction above may have dropped this element's emptied slots.
    slots = computedFrames.get(node);
    if (!slots) computedFrames.set(node, (slots = { target: undefined, ancestor: undefined }));
    slots[role] = frame;
    const owner: FrameOwner = {
      node: new WeakRef(node),
      role,
      frame,
      older: undefined,
      newer: undefined,
    };
    frame.owner = owner;
    appendFrame(owner);
    frameCount++;
    frameUnits += frame.units;
    frameCharacters += frame.characters;
    if (block) {
      const blocks = (frameBlocks ??= new Map());
      const references = blocks.get(block) ?? 0;
      if (!references) {
        frameUnits += blockUnits;
        frameCharacters += blockCharacters;
      }
      blocks.set(block, references + 1);
    }
  }

  function sameWinners(
    left: ReadonlyMap<string, ComputedWinner>,
    right: ReadonlyMap<string, ComputedWinner>,
  ): boolean {
    if (left.size !== right.size) return false;
    const entries = left.entries();
    // Declaration order affects shorthand serialization, so compare the ordered maps.
    for (const [name, value] of right) {
      const previous = entries.next().value;
      if (!previous || previous[0] !== name) return false;
      const prior = previous[1];
      if (typeof prior === "string" || typeof value === "string") {
        if (prior !== value) return false;
        continue;
      }
      if (
        prior.value !== value.value ||
        prior.base !== value.base ||
        prior.shorthand !== value.shorthand ||
        prior.context !== value.context ||
        prior.weight !== value.weight ||
        prior.layer !== value.layer ||
        prior.layerIndex !== value.layerIndex ||
        prior.proximity !== value.proximity ||
        prior.block !== value.block ||
        prior.order !== value.order
      )
        return false;
    }
    return true;
  }

  // Winners that feed a deferred target's derived values (foreground, font size, display
  // transformation, custom projection, writing mode) or replace the whole cascade.
  const restyleStructural = new Set([
    "all",
    "color",
    "color-scheme",
    "direction",
    "display",
    "float",
    "font-size",
    "math-depth",
    "position",
    "text-orientation",
    "writing-mode",
    "zoom",
  ]);
  // Values that read the environment, other declarations, the parent or random draws.
  const restyleContextual =
    /var\(|env\(|attr\(|if\(|url\(|random|sibling-|anchor|inherit|initial|unset|revert|\\|(?:\d|\b)(?:[sld]?v(?:w|h|i|b|min|max)|cq(?:w|h|i|b|min|max))\b/i;

  /**
   * Character growth when `next` differs from `previous` only in the literal values of
   * inline-declared, non-structural longhands at the same positions; undefined otherwise.
   */
  function restyledCharacters(
    previous: ReadonlyMap<string, ComputedWinner>,
    next: ReadonlyMap<string, ComputedWinner>,
  ): number | undefined {
    if (previous.size !== next.size) return;
    const entries = previous.entries();
    let characters = 0;
    let changed = false;
    for (const [name, value] of next) {
      const old = entries.next().value;
      if (!old || old[0] !== name) return;
      const prior = old[1];
      if (typeof prior === "string" || typeof value === "string") {
        if (prior !== value) return;
        continue;
      }
      if (
        prior.base !== value.base ||
        prior.shorthand !== value.shorthand ||
        prior.context !== value.context ||
        prior.weight !== value.weight ||
        prior.layer !== value.layer ||
        prior.layerIndex !== value.layerIndex ||
        prior.proximity !== value.proximity ||
        prior.block !== value.block ||
        prior.order !== value.order
      )
        return;
      if (prior.value === value.value) continue;
      if (
        value.weight !== 2 ** 52 ||
        value.shorthand ||
        name.startsWith("--") ||
        restyleStructural.has(name) ||
        restyleContextual.test(value.value)
      )
        return;
      characters += value.value.length - prior.value.length;
      changed = true;
    }
    return changed ? characters : undefined;
  }

  /**
   * The previous deferred target frame with new winners, when an inline write changed only
   * literal values of properties that its foreground, font size, display transformation and
   * custom projection do not read; deferred values then resolve lazily from the new winners.
   * The caller has established the same parent family, user-agent context and environment.
   */
  function restyledFrame(
    previous: ComputedFrame,
    inputs: readonly CascadeInput[],
    winners: ReadonlyMap<string, ComputedWinner>,
    custom: CustomProjection | undefined,
    parentFrame: ComputedFrame | undefined,
  ): ComputedFrame | undefined {
    const resolution = previous.resolution;
    if (
      !resolution ||
      !previous.deferred ||
      !previous.inputs ||
      previous.substitution ||
      !sameCustomProjection(previous.custom, custom)
    )
      return;
    const restyled = restyledCharacters(previous.winners, winners);
    if (restyled === undefined) return;
    const before = cascadeInputSize(previous.inputs);
    const after = cascadeInputSize(inputs);
    const units = previous.units - before.units + after.units;
    const characters = previous.characters - before.characters + restyled + after.characters;
    // The same retention limits as a fully computed frame; otherwise compute it fully.
    if (
      units + (custom?.block.names.length ?? 0) * 2 > 2048 ||
      characters + (custom?.block.characters ?? 0) * 2 > 32768
    )
      return;
    // The values differ from the source frame: no proof or family carries over.
    return {
      ...previous,
      reuse: undefined,
      focusRevision: undefined,
      family: undefined,
      style: undefined,
      deferred: deferComputedValues(
        winners,
        resolution,
        winningValueResolver(winners, custom?.block, undefined, undefined),
        previous.viewport,
        previous.baseURL,
      ),
      inputs,
      winners,
      id: ++frameIds,
      parent: parentFrame?.id,
      units,
      characters,
      owner: undefined,
    };
  }

  function publishRestyledFrame(element: Raw.Element, frame: ComputedFrame): PublicDeclaration {
    rememberComputedFrame(element, "target", frame);
    const owner = frame.owner;
    if (frame.deferred && owner) frame.deferred.retained = owner;
    return computedFrameView(frame);
  }

  /**
   * Whether an element with cascade `inputs` computes exactly the complete style of its parent
   * `frame`: each of its declarations is a literal non-inherited longhand that the parent's
   * winners repeat with the same value and base, and the parent has no other non-inherited winner.
   * Inherited values then match by inheritance. The parent must not transform child display.
   */
  function transparentOver(frame: ComputedFrame, inputs: readonly CascadeInput[]): boolean {
    const style = frame.style;
    if (
      !style ||
      frame.formattingContainer ||
      frame.registered ||
      frame.siblingColor ||
      (frame.substitution && !frame.staticSubstitution)
    )
      return false;
    let own: Map<string, CascadeEntry & { source: CascadeInput }> | undefined;
    for (const source of inputs)
      for (const entry of source.entries) {
        const { name, value } = entry;
        // The shorthands `expand` leaves to their stored longhands.
        if (
          name === "flex" ||
          borderShorthands.has(name) ||
          boxShorthands.has(name) ||
          (/^(?:font|background|text-decoration)$/.test(name) && !variableSyntax.test(value))
        )
          continue;
        if (
          name === "all" ||
          name === "background-position" ||
          name.startsWith("--") ||
          inherited.has(name) ||
          entry.shorthand !== undefined ||
          logicalCounterparts.has(name) ||
          logicalBorderColorShorthands.has(name) ||
          deferredShorthandLonghands.has(name) ||
          restyleContextual.test(value) ||
          own?.has(name)
        )
          return false;
        (own ??= new Map()).set(name, { ...entry, source });
      }
    let repeated = 0;
    for (const [name, winner] of frame.winners) {
      if (typeof winner === "string" || inherited.has(name) || name.startsWith("--")) continue;
      const entry = own?.get(name);
      if (
        !entry ||
        entry.value !== winner.value ||
        (entry.base ?? entry.source.base) !== winner.base ||
        entry.literal !== winner.literal ||
        entry.em !== winner.em
      )
        return false;
      repeated++;
    }
    // The parent's display must be its own winner's, untransformed by its parent or the root.
    return (
      repeated === (own?.size ?? 0) &&
      (style._values.get("display") ?? "inline") === (own?.get("display")?.value ?? "inline")
    );
  }

  /** The budget a frame charges for retaining its cascade inputs. */
  function cascadeInputSize(inputs: readonly CascadeInput[]): {
    units: number;
    characters: number;
  } {
    let characters = 0,
      units = inputs.length;
    for (const source of inputs) {
      characters += source.base?.length ?? 0;
      units += source.entries.length;
      for (const entry of source.entries) characters += entry.name.length + entry.value.length;
    }
    return { units, characters };
  }

  const scopeSelections = new WeakMap<Raw.ParentNode, RuleSelection>();
  function scopeSelection(root: Raw.ParentNode): RuleSelection {
    const existing = scopeSelections.get(root);
    if (existing) return existing;
    const reference = new WeakRef(root);
    const selection = {
      text: ":where(:scope)",
      entries: [
        {
          match: (node: Raw.Element) => node === reference.deref(),
          specificity: 0,
          hostOnly: false,
        },
      ],
    };
    scopeSelections.set(root, selection);
    return selection;
  }

  const nestingSelections = new WeakMap<
    Rule,
    { source: RuleSelection; parent: RuleSelection | undefined; bound: RuleSelection }
  >();
  const quirksSelections = new WeakMap<
    Rule,
    { source: RuleSelection; parent: RuleSelection | undefined; bound: RuleSelection }
  >();
  function styleSelection(
    rule: Extract<Rule, { kind: "style" }>,
    parent: RuleSelection | undefined,
    quirks: boolean,
  ): RuleSelection {
    const source = rule.selection.current;
    // Only id and class selectors match differently in a quirks-mode document.
    const folded = quirks && /[#.]/.test(source.text);
    if (!source.containsNesting && !folded) return source;
    const bindings = folded ? quirksSelections : nestingSelections;
    const binding = source.containsNesting ? parent : undefined;
    const previous = bindings.get(rule);
    if (previous?.source === source && previous.parent === binding) return previous.bound;
    const bound = parseRuleSelection({
      text: source.text,
      isXML: input.isXML,
      statePseudos: input.statePseudos,
      requireMatchable: false,
      parentSelection: binding,
      namespaces: namespacesForSheet(rule.view.parentStyleSheet),
      quirks: folded,
    }) ?? { text: source.text, entries: [] };
    bindings.set(rule, { source, parent: binding, bound });
    return bound;
  }

  let userAgentSnapshots: WeakMap<Raw.Element, () => PublicDeclaration> | undefined;
  let userAgentStates: WeakMap<Raw.Element, UserAgentSnapshot | null> | undefined;
  let userAgentSiblings: WeakMap<Raw.ParentNode, Map<string, UserAgentSnapshot | null>> | undefined;
  let userAgentRevision: number | undefined;
  let userAgentSnapshotCount = 0;

  function siblingSnapshots(
    element: Raw.Element,
  ): Map<string, UserAgentSnapshot | null> | undefined {
    const parent = element.parentNode;
    if (!parent) return;
    const siblings = (userAgentSiblings ??= new WeakMap());
    let known = siblings.get(parent);
    if (!known) siblings.set(parent, (known = new Map()));
    return known;
  }

  let userAgentMatchRevision: number | undefined;
  let userAgentMatchSiblings: WeakMap<Raw.ParentNode, Map<string, UserAgentMatches>> | undefined;

  /** The user-agent matches of `element`, shared with its like siblings within one document revision. */
  function sharedUserAgentMatches(
    element: Raw.Element,
    root: Raw.ParentNode | undefined,
  ): UserAgentMatches {
    const revision = root === input.document ? input.styleRevision(root) : undefined;
    const parent = element.parentNode;
    const key = revision === undefined || !parent ? undefined : userAgentSiblingKey(element, input);
    if (key === undefined || !parent) return matchUserAgentRules(element, input);
    if (userAgentMatchRevision !== revision) {
      // User-agent rules never read inline style, so matches outlive revisions that only it advanced.
      if (!onlyInlineSteps(userAgentMatchRevision, revision)) userAgentMatchSiblings = undefined;
      userAgentMatchRevision = revision;
    }
    const siblings = (userAgentMatchSiblings ??= new WeakMap());
    let known = siblings.get(parent);
    if (!known) siblings.set(parent, (known = new Map()));
    const shared = known.get(key);
    if (shared) return shared;
    const matches = matchUserAgentRules(element, input);
    if (!matches.direction && !matches.positional) known.set(key, matches);
    return matches;
  }

  /** The table's snapshot of `node`, computed top-down from its nearest known ancestor. */
  function userAgentState(node: Raw.Element): UserAgentSnapshot | null {
    const states = (userAgentStates ??= new WeakMap());
    const chain: Raw.Element[] = [];
    let known: UserAgentSnapshot | null | undefined;
    for (let element: Raw.Element | undefined = node; element;) {
      known = states.get(element);
      if (known !== undefined) break;
      chain.push(element);
      const parent: Raw.ParentNode | null = element.parentNode;
      element = parent && tree.isElementNode(parent) ? parent : undefined;
    }
    let state = known;
    for (const element of chain.reverse()) {
      // An unanswerable ancestor leaves its descendants unanswerable.
      state =
        state === null ||
        input.shadowRoot(element) ||
        (inlineStyles?.get(element)?.style._length ?? 0) !== 0 ||
        element.attrs.some((attr) => !attr.namespace && attr.name === "style" && attr.value)
          ? null
          : (userAgentSnapshot(element, input, state, siblingSnapshots(element)) ?? null);
      states.set(element, state);
    }
    return state ?? null;
  }

  function userAgentSnapshotView(
    node: Raw.Element,
    revision: number | undefined,
  ): PublicDeclaration | undefined {
    // Focus changes advance no revision; the focus ring is read on every call.
    if (adopted.get(input.document)?.values.length || input.statePseudos["focus-visible"]?.(node))
      return;
    if (userAgentRevision !== revision || userAgentSnapshotCount >= 128) {
      userAgentSnapshots = undefined;
      userAgentStates = undefined;
      userAgentSiblings = undefined;
      userAgentRevision = revision;
      userAgentSnapshotCount = 0;
    }
    const previous = userAgentSnapshots?.get(node);
    if (previous) return previous();
    const state = userAgentState(node);
    if (revision === undefined) {
      userAgentStates = undefined;
      userAgentSiblings = undefined;
    }
    if (!state || state.declines) return;
    const { values } = state;
    const publish = views().deferredPublisher(
      (name) =>
        values.get(name) ??
        (name === "display"
          ? "inline"
          : name === "visibility"
            ? "visible"
            : name === "color"
              ? initialColor
              : // The table lists every margin a rule changes, physical and flow-relative alike.
                /^margin-(?:top|right|bottom|left|(?:block|inline)-(?:start|end))$/.test(name)
                ? "0px"
                : declarationInterface().unsetValue(name, values.keys())),
      () => {
        const style = declaration();
        for (const [name, value] of values) style._setProperty(name, value, "");
        if (!values.has("color")) style._setProperty("color", initialColor, "");
        style._global = declarationGlobals;
        style._computed = true;
        style._readonly = true;
        return { style };
      },
    );
    if (revision !== undefined) {
      (userAgentSnapshots ??= new WeakMap()).set(node, publish);
      userAgentSnapshotCount++;
    }
    return publish();
  }

  let latestFrameRevision: FrameRevision | undefined;

  // Style revisions after `base`, up to `base + count`, were each advanced by nothing but one
  // CSSOM inline write; each written element remembers the revision of its latest such write
  // in a slot, so the record retains no element.
  let inlineSteps: { base: number; count: number } | undefined;
  const inlineWriteRevisions = createSlotTable<Raw.Element, number>();

  /** Writes reflected inline text and records the revision step when the write was its only cause. */
  function writeInlineAttribute(node: Raw.Element, text: string): void {
    const before = input.styleRevision(input.document);
    input.writeInlineStyle(node, text);
    const after = input.styleRevision(input.document);
    if (before === undefined || after === before) return;
    // Synchronous reactions to the attribute (custom element callbacks) may have mutated more.
    if (after !== before + 1) {
      inlineSteps = undefined;
      return;
    }
    if (!inlineSteps || inlineSteps.base + inlineSteps.count !== before)
      inlineSteps = { base: before, count: 0 };
    inlineSteps.count++;
    inlineWriteRevisions.set(node, after);
  }

  /**
   * What the document sheet set and the user-agent table can read besides structure: the union of
   * `sourceReads`. Exposed or adopted sheets can change without new source, so `observes` checks
   * those first.
   */
  function readsOf(entries: SheetRecord[]): NonNullable<typeof sheetReads> {
    if (sheetReads?.entries === entries) return sheetReads;
    let text = false;
    let names: Set<string> | undefined = new Set(userAgentAttributeNames());
    let selectorOnly = [...names].some(isSelectorOnlyName);
    for (const record of entries) {
      const source = sourceReads(record);
      text ||= source.text;
      selectorOnly ||= source.selectorOnly;
      if (!source.names) {
        names = undefined;
        break;
      }
      for (const name of source.names) names.add(name);
    }
    const reads = { entries, text, selectorOnly, ...(names && { names }) };
    // Only a stable document collection answers `observes`; invalidateSheetMembership clears it.
    if (entries === documentSheets?.entries) sheetReads = reads;
    return reads;
  }

  /**
   * Whether a text edit (no `name`), or a write to attribute `name`, can change a completed computed
   * style. Callers pass only names that affect style through selectors alone: `role`, `data-*` and
   * `aria-*`, not namespaced. Without a collected document sheet set the answer is yes: this runs
   * inside mutations, so it never collects sheets itself. Inline `attr()` is handled where frames
   * certify.
   */
  function observes(name?: string): boolean {
    // Pure over cached source scans, so it may run inside a mutation; a defined snapshot is current.
    const reads = sheetReads ?? (documentSheets && readsOf(documentSheets.entries));
    if (!reads || exposedStylesheets || didAdoptStylesheets) return true;
    if (name === undefined) return reads.text;
    // Names compare lowercased: XML keeps case, and folding only adds matches.
    return reads.selectorOnly && (!reads.names || reads.names.has(name.toLowerCase()));
  }

  /** True when no document rule's selector can read a `style` attribute (conservatively). */
  function selectorsIgnoreStyleAttribute(): boolean {
    return readsOf(collect(input.document)).names?.has("style") === false;
  }

  /** Whether every revision after `from` up to `to` was advanced by one CSSOM inline write. */
  function onlyInlineSteps(from: number | undefined, to: number | undefined): boolean {
    const steps = inlineSteps;
    return (
      steps !== undefined &&
      from !== undefined &&
      to !== undefined &&
      from >= steps.base &&
      from < to &&
      to === steps.base + steps.count
    );
  }

  /** Whether every revision after `proven` up to `current` was an inline write that `node` cannot see. */
  function inlineStepsSpare(
    proven: number,
    current: number | undefined,
    node: Raw.Element,
  ): boolean {
    const steps = inlineSteps;
    if (
      !steps ||
      current === undefined ||
      proven < steps.base ||
      proven >= current ||
      current !== steps.base + steps.count
    )
      return false;
    // Descendants inherit from a written element; nothing else reads its declarations.
    for (
      let at: Raw.ParentNode | null = node;
      at;
      at = tree.isElementNode(at) ? at.parentNode : null
    ) {
      const written = tree.isElementNode(at) ? inlineWriteRevisions.get(at) : undefined;
      if (written !== undefined && written > proven) return false;
    }
    return selectorsIgnoreStyleAttribute();
  }

  /**
   * Whether `node`'s matched cascade inputs are still those of its certified `frame`: every
   * revision since was an inline write to another element that no selector can see, and the
   * frame's focus, focus-ring and sheet dependencies hold. Its values may still need recomputing.
   */
  function inputsUnchanged(frame: ComputedFrame, node: Raw.Element): boolean {
    const proof = frame.reuse;
    if (
      !proof ||
      !frame.inputs ||
      proof.linked !== linkedSheetRevision ||
      (proof.authorSheets &&
        proof.cssom !== cssomRevision &&
        !declarationsSpare(frame, node, true)) ||
      didAdoptStylesheets ||
      (frame.focusRevision !== undefined && frame.focusRevision !== input.focusRevision()) ||
      !!frame.userAgentFocus !== (input.statePseudos["focus-visible"]?.(node) === true) ||
      // Media rules matched against the captured viewport.
      !sameCompletedEnvironment(frame, node)
    )
      return false;
    const current = input.styleRevision(input.document);
    if (proof.tree === current) return true;
    const steps = inlineSteps;
    if (
      !steps ||
      current === undefined ||
      proof.tree < steps.base ||
      proof.tree >= current ||
      current !== steps.base + steps.count
    )
      return false;
    const written = inlineWriteRevisions.get(node);
    return (written === undefined || written <= proof.tree) && selectorsIgnoreStyleAttribute();
  }

  /**
   * Whether every CSSOM edit since `frame` was proven edited a declaration that neither it nor,
   * through the chain of parent frames it inherited from, any ancestor takes. With `own`, only
   * the frame's matched inputs count.
   */
  function declarationsSpare(frame: ComputedFrame, node: Raw.Element, own: boolean): boolean {
    const edits = declarationEdits;
    if (!edits || !frame.reuse || frame.reuse.cssom < edits.base) return false;
    for (let at = node, current = frame; ;) {
      if (!current.inputs) return false;
      for (const source of current.inputs)
        if (source.declaration && edits.edited.has(source.declaration)) return false;
      if (own) return true;
      const parent = at.parentNode;
      if (current.parent === undefined) return !parent || !tree.isElementNode(parent);
      if (!parent || !tree.isElementNode(parent)) return false;
      const above = computedFrames.get(parent)?.ancestor;
      // A parent frame proven since the edits is the one this frame was computed against.
      if (!above?.reuse || above.id !== current.parent || above.reuse.cssom < edits.base)
        return false;
      if (above.reuse.cssom === cssomRevision) return true;
      at = parent;
      current = above;
    }
  }

  function completedFrame(
    frame: ComputedFrame | undefined,
    node: Raw.Element,
    currentRevision: number | undefined,
  ): frame is ComputedFrame {
    const proof = frame?.reuse;
    if (!frame || !proof) return false;
    const stepped =
      proof.tree !== currentRevision &&
      input.styleRevision(input.document) === currentRevision &&
      inlineStepsSpare(proof.tree, currentRevision, node);
    const tree = stepped ? currentRevision : proof.tree;
    const cssom = !proof.authorSheets || proof.cssom === cssomRevision;
    const current =
      tree === currentRevision &&
      proof.linked === linkedSheetRevision &&
      !didAdoptStylesheets &&
      ((!frame.viewport && frame.baseURL === undefined) ||
        (sameCompletedEnvironment(frame, node) &&
          input.styleRevision(input.document) === tree &&
          linkedSheetRevision === proof.linked &&
          !didAdoptStylesheets)) &&
      (frame.focusRevision === undefined || frame.focusRevision === input.focusRevision()) &&
      // The UA focus ring is the one focus input every frame has; rules add the revision.
      !!frame.userAgentFocus === (input.statePseudos["focus-visible"]?.(node) === true) &&
      (cssom || declarationsSpare(frame, node, false));
    if (current && (stepped || !cssom) && tree !== undefined) {
      // Re-prove at the current revisions so later reads skip the step walks.
      if (
        latestFrameRevision?.tree !== tree ||
        latestFrameRevision.linked !== proof.linked ||
        latestFrameRevision.authorSheets !== proof.authorSheets ||
        latestFrameRevision.cssom !== cssomRevision
      )
        latestFrameRevision = {
          tree,
          linked: proof.linked,
          authorSheets: proof.authorSheets,
          cssom: cssomRevision,
        };
      frame.reuse = latestFrameRevision;
    }
    return current;
  }

  function setComputedForeground(style: ComputedDeclaration, color: string): void {
    if (isSerializedRGB(color)) style._setProperty("color", color, "");
    else style.setProperty("color", color);
  }

  function publishAncestorAsTarget(frame: ComputedFrame): PublicDeclaration | undefined {
    // Element-relative SVG paints need the target cascade. Ordinary declarations
    // differ from their ancestor frame only by the finalized foreground.
    if (frame.transparent) return;
    const style = frame.style;
    const independent = style && partialAncestors?.get(style)?.target;
    if (independent) {
      prioritizeAncestor(frame);
      return independent();
    }
    if (
      !style ||
      partialAncestors?.has(style) ||
      frame.winners.has("fill") ||
      frame.winners.has("stroke") ||
      style._values.has("fill") ||
      style._values.has("stroke") ||
      style._values.has("color") ||
      !isSerializedRGB(frame.color)
    )
      return;
    style._global = declarationGlobals;
    prioritizeAncestor(frame);
    return declarationInterface().computedView(
      views(),
      style,
      inheritedCustomBlocks?.get(style),
      frame.color,
    );
  }

  function computedFrameView(frame: ComputedFrame): PublicDeclaration {
    if (frame.deferred) return frame.deferred.publish();
    frame.style._global = declarationGlobals;
    return computedView(frame.style);
  }

  type AncestorDisplays = Map<Raw.Element, boolean>;
  function focusDisplayCheck(): ((node: Raw.Element) => boolean | undefined) | undefined {
    if (exposedStylesheets || didAdoptStylesheets || !views().hasNativePropertyReader()) return;
    const displays: AncestorDisplays = new Map();
    const tree = input.styleRevision(input.document);
    const linked = linkedSheetRevision;
    const focus = input.focusRevision();
    function stillCurrent(): boolean {
      return (
        tree === input.styleRevision(input.document) &&
        linked === linkedSheetRevision &&
        focus === input.focusRevision() &&
        !exposedStylesheets &&
        !didAdoptStylesheets
      );
    }
    return (node) => {
      if (!stillCurrent() || !views().hasNativePropertyReader()) return;
      const cached = displays.get(node);
      if (cached !== undefined) return cached;
      if (input.styleScope(node) !== input.document) return;
      const ancestor = computedFrames.get(node)?.ancestor;
      if (completedFrame(ancestor, node, tree))
        return ancestor.style?._values.get("display") === "none";
      const style = computedStyle(node, input.document, displays);
      const hidden = style.getPropertyValue("display") === "none";
      if (!stillCurrent()) displays.clear();
      return hidden;
    };
  }

  function computedStyle(
    node: Raw.Element,
    root?: Raw.ParentNode,
    displays?: AncestorDisplays,
  ): PublicDeclaration {
    if (root && input.shadowHost(root) && !input.isConnected(node))
      return finishComputedStyle(declaration());
    if (root !== input.document) return computeStyle(node, root, collect(root));

    const revision = input.styleRevision(root);
    const linked = linkedSheetRevision;
    pollDisabledSheets();
    const frames = computedFrames.get(node);
    if (completedFrame(frames?.target, node, revision)) return computedFrameView(frames.target);
    if (completedFrame(frames?.ancestor, node, revision)) {
      const publicStyle = publishAncestorAsTarget(frames.ancestor);
      if (publicStyle) return publicStyle;
    }

    const available = collect(root);
    const stableCollection =
      revision !== undefined &&
      input.styleRevision(root) === revision &&
      linkedSheetRevision === linked;
    if (
      !available.length &&
      !scriptRegistrations &&
      stableCollection &&
      !input.isXML &&
      !registeringTrees(root)
    ) {
      const snapshot = userAgentSnapshotView(node, revision);
      if (snapshot) return snapshot;
    }
    let proof: FrameRevision | undefined;
    if (stableCollection && !didAdoptStylesheets) {
      // Edits to a shadow tree's sheet can register a property here.
      const authorSheets = available.length !== 0 || input.hasShadowTrees();
      if (
        latestFrameRevision?.tree !== revision ||
        latestFrameRevision.linked !== linked ||
        latestFrameRevision.authorSheets !== authorSheets ||
        latestFrameRevision.cssom !== cssomRevision
      )
        latestFrameRevision = { tree: revision, linked, authorSheets, cssom: cssomRevision };
      proof = latestFrameRevision;
    }
    return computeStyle(node, root, available, proof, displays);
  }

  function sameCompletedEnvironment(frame: ComputedFrame, node: Raw.Element): boolean {
    if (frame.viewport) {
      const current = input.viewport();
      if (
        current.width !== frame.viewport.width ||
        current.height !== frame.viewport.height ||
        current.resolution !== frame.viewport.resolution
      )
        return false;
    }
    return (
      frame.baseURL === undefined || frame.baseURL === input.baseURL(input.ownerDocument(node))
    );
  }

  function winningValueResolver(
    winners: ReadonlyMap<string, ComputedWinner>,
    custom: CustomBlock | undefined,
    substitution: SubstitutionFrame | undefined,
    registrations: ReadonlyMap<string, RegisteredProperty> | undefined,
  ) {
    let resolver: ReturnType<typeof createVariableResolver> | undefined;
    function lookup(name: string): string | undefined {
      const entry = winners.get(name);
      return typeof entry === "string" ? entry : (entry?.value ?? custom?.values.get(name));
    }
    function resolveValue(name: string, value: string): string | undefined {
      if (
        substitution &&
        !usesDynamicViewportMath(value) &&
        (substitutionFunction.test(value) || variableSyntax.test(value))
      )
        return substitution.read(name) || undefined;
      if (!variableSyntax.test(value)) return value;
      const variable = !name.startsWith("--") && directVariable.exec(value)?.[1];
      const literal = variable ? lookup(variable) : undefined;
      const shareable =
        literal !== undefined && literal.length <= 256 && !variableSyntax.test(literal);
      if (shareable) {
        const known = literalSubstitutions.get(literal);
        if (known !== undefined) return known;
      }
      const resolved = (resolver ??= createVariableResolver(lookup))(name, value);
      if (shareable && resolved !== undefined && resolved.length <= 256)
        rememberSyntax(literalSubstitutions, literal, resolved, 128);
      return resolved;
    }
    let pending: Map<string, Declaration> | undefined;
    function expandPending(name: string, shorthand: string, source: string): string | undefined {
      // All components of a winning shorthand share the same immutable variable environment.
      const key = `${shorthand}\0${source}`;
      const declarations = (pending ??= new Map());
      let expanded = declarations.get(key);
      if (!expanded) {
        const value = resolveValue(shorthand, source);
        if (value === undefined) return;
        const colorPair = logicalBorderColorShorthands.get(shorthand);
        if (colorPair) return splitLogicalBorderColors(shorthand, value)?.[colorPair.indexOf(name)];
        expanded = declaration();
        expanded.setProperty(shorthand, value);
        if (shorthand === "background-position") {
          const axes = splitBackgroundPosition(expanded.getPropertyValue(shorthand));
          if (axes) {
            expanded.setProperty(backgroundPositionAxes[0], axes[0]);
            expanded.setProperty(backgroundPositionAxes[1], axes[1]);
          }
        }
        declarations.set(key, expanded);
      }
      return expanded.getPropertyValue(name) || undefined;
    }
    return { resolveValue, expandPending, substitution, registrations };
  }

  // A computed write whose validation stores exactly its own normalized longhand, with no
  // provenance, is replayed from that text instead of re-validating per element.
  const validatedWrites = new Map<string, string | null>();
  // cssstyle's border, flex and box longhand setters rebuild their shorthand from sibling state.
  const statefulSetter =
    /^(?:border(?:-(?:top|right|bottom|left))?(?:-(?:width|style|color))?|flex(?:-(?:grow|shrink|basis))?|(?:margin|padding)(?:-(?:top|right|bottom|left))?)$/;
  // cssstyle's overflow axes and radius corners also rebuild their shorthand from sibling state.
  const statefulInline = /^(?:overflow-[xy]|border-(?:top|bottom)-(?:left|right)-radius)$/;
  /** The cascade's view of a style attribute whose every declaration stores only itself, or undefined. */
  function leanInlineDeclaration(text: string): LeanDeclaration | undefined {
    const known = leanInlineViews.get(text);
    if (known !== undefined) return known ?? undefined;
    let lean: LeanDeclaration | null = null;
    // A semicolon only ends a declaration outside quotes, comments and blocks; decline all three.
    if (text.length <= 1024 && !/["'\\!{}[\]]|\/\*/.test(text)) {
      const values = new Map<string, string>();
      for (const part of text.split(";")) {
        if (/^[\t\n\f\r ]*$/.test(part)) continue;
        const match = /^[\t\n\f\r ]*([a-z][a-z-]*)[\t\n\f\r ]*:[\t\n\f\r ]*(.*?)[\t\n\f\r ]*$/.exec(
          part,
        );
        const [, name = "", value = ""] = match ?? [];
        const stored =
          !values.has(name) &&
          !statefulSetter.test(name) &&
          !statefulInline.test(name) &&
          !/[\t\n\f\r]| {2}/.test(value)
            ? // The inline recognizer's values are the ones inlineStyle() seeds into cssstyle.
              (leanStoredValue(name, value) ??
              parseInlineBlock(`${name}: ${value}`)?.entries[0]?.[1])
            : undefined;
        if (stored === undefined) {
          values.clear();
          break;
        }
        values.set(name, stored);
      }
      if (values.size || /^[\t\n\f\r ;]*$/.test(text))
        lean = new LeanDeclaration({
          values,
          priorities: new Map(),
          properties: [...values.keys()],
          borderOrder: undefined,
          lastBorderOrder: 0,
          overlap: exactBlock,
        });
    }
    rememberSyntax(leanInlineViews, text, lean, 256);
    return lean ?? undefined;
  }
  function setComputedProperty(style: ComputedDeclaration, name: string, value: string): void {
    const key = name + "\0" + value;
    let stored = validatedWrites.get(key);
    if (stored === undefined) {
      if (key.length > 512 || statefulSetter.test(name)) {
        style.setProperty(name, value);
        return;
      }
      stored = leanStoredValue(name, value);
    }
    if (stored === undefined) {
      const probe = declaration();
      probe.setProperty(name, value);
      const text = probe._values.get(name);
      stored =
        probe._length === 1 &&
        probe[0] === name &&
        text !== undefined &&
        probe.getPropertyPriority(name) === "" &&
        !shorthandSources?.get(probe)?.size &&
        !calculationSources?.get(probe)?.size &&
        !declarationBases?.get(probe)?.size &&
        !borderColorSourceOrder.has(probe)
          ? text
          : null;
      if (validatedWrites.size >= 4096) validatedWrites.clear();
      validatedWrites.set(key, stored);
    }
    if (stored === null) style.setProperty(name, value);
    else style._setProperty(name, stored, "");
  }

  // Resolution reads only named parent values, so a captured subset can stand in for the parent.
  type ParentValues = Pick<ComputedDeclaration, "getPropertyValue">;
  type ResolutionValues = {
    transformedDisplay: string | undefined;
    prior: ParentValues | undefined;
    custom: CustomProjection | undefined;
    projected: CustomBlock | undefined;
    fontSize: number;
    rootFontSize: number;
    specifiedFontSize: string | undefined;
    computedFontSize: number | undefined;
    color: string;
    colorScheme: string;
    target: boolean;
  };

  // A child usually needs only inherited values. Keep a complete read available
  // for explicit inheritance of a non-inherited shorthand component.
  // An independent projection resolved only inherited values and display eagerly.
  // It captures the parent values it reads and can publish the element as a deferred target.
  type AncestorProjection = {
    complete: () => ComputedDeclaration;
    target?: () => PublicDeclaration;
    units: number;
    characters: number;
  };
  let partialAncestors: WeakMap<ParentValues, AncestorProjection> | undefined;
  function resolveDeclaration(
    winners: ReadonlyMap<string, ComputedWinner>,
    values: ResolutionValues,
    resolver: ReturnType<typeof winningValueResolver>,
    readViewport: () => Viewport,
    readBaseURL: () => string,
    property?: string,
    inheritanceOnly: boolean | "independent" = false,
  ): ComputedDeclaration {
    const {
      prior,
      projected,
      fontSize,
      rootFontSize,
      computedFontSize,
      color,
      colorScheme,
      target,
    } = values;
    const { resolveValue, expandPending } = resolver;
    const { custom, specifiedFontSize } = values;
    const placements = property === undefined ? custom?.placements : undefined;
    let placementIndex = 0;
    const result = declaration();
    const requested = property === undefined ? undefined : winners.get(property);
    const entries =
      property === undefined
        ? winners
        : requested === undefined
          ? []
          : [[property, requested] as const];
    for (const [name, winner] of entries) {
      // Invalid property names reserve positions across native shorthand rewrites.
      if (placements?.[placementIndex]?.before === name)
        result._setProperty(` ${placementIndex++}`, "1", "");
      if (
        inheritanceOnly &&
        typeof winner !== "string" &&
        (inheritanceOnly === "independent"
          ? name !== "display" && !name.startsWith("--")
          : winner.shorthand) &&
        !inherited.has(name)
      )
        continue;
      if (resolver.substitution && resolver.registrations?.has(name)) {
        const computed = resolver.substitution.read(name);
        if (computed) result._setProperty(name, computed, "");
        continue;
      }
      if (typeof winner === "string") {
        result._setProperty(name, winner, "");
        continue;
      }
      if (winner.literal !== undefined) {
        result._setProperty(name, winner.literal, "");
        continue;
      }
      if (winner.em !== undefined) {
        // jsdom serializes computed lengths with six significant digits.
        result._setProperty(name, `${Number((winner.em * fontSize).toPrecision(6))}px`, "");
        continue;
      }
      if (name === "color") continue;
      const { value: specified, base, shorthand } = winner;
      const isCustomProperty = name.startsWith("--");
      if (name === "font-size" && computedFontSize !== undefined) {
        result._setProperty(name, `${Number(fontSize.toPrecision(6))}px`, "");
        continue;
      }
      // `box-shadow: none` computes to `none` with a literal `transparent` color longhand, as in
      // jsdom; the substitution read would serialize it as `rgba(0, 0, 0, 0) none`.
      const offset = name === "box-shadow-color" ? winners.get("box-shadow-offset") : undefined;
      if (
        (name === "box-shadow" && specified.toLowerCase() === "none") ||
        (typeof offset === "object" && offset.value === "none" && specified === "transparent")
      ) {
        result._setProperty(name, specified.toLowerCase(), "");
        continue;
      }
      if (
        resolver.substitution &&
        (!shorthand ||
          variableSyntax.test(specified) ||
          substitutionFunction.test(specified) ||
          contextualLonghand.test(name)) &&
        !usesDynamicViewportMath(specified) &&
        (substitutionFunction.test(specified) ||
          contextualLonghand.test(name) ||
          usesTypedValueGrammar(name, specified) ||
          variableSyntax.test(specified) ||
          (!isCustomProperty && elementDimension.test(specified)))
      ) {
        const computed = resolver.substitution.read(name);
        if (shorthand && /^(?:(?:column|row)-)?rule$/.test(shorthand))
          computedGapRules.set(result, resolver.substitution);
        if (computed) result._setProperty(name, computed, "");
        continue;
      }
      const substituted =
        shorthand === undefined
          ? resolveValue(name, specified)
          : expandPending(name, shorthand, specified);
      const value =
        substituted === undefined || isCustomProperty || name === "font"
          ? substituted
          : roundComputedInteger(
              name,
              substituted,
              computeNumericValue(
                resolveFontRelativeLengths(substituted, fontSize, rootFontSize),
                readViewport,
              ),
            );
      if (value === undefined) {
        const inheritedValue = inherited.has(name) && prior?.getPropertyValue(name);
        if (inheritedValue) setComputedProperty(result, name, inheritedValue);
        continue;
      }
      if (isCustomProperty && /^(?:initial|inherit|unset|revert-layer)$/i.test(value)) continue;
      if (name === "-webkit-box-orient" && (value === "inline-axis" || value === "block-axis")) {
        result._setProperty(name, value === "inline-axis" ? "horizontal" : "vertical", "");
        continue;
      }
      if (name === "opacity" || name.endsWith("-opacity")) {
        const fraction = value.endsWith("%") ? Number(value.slice(0, -1)) / 100 : Number(value);
        if (Number.isFinite(fraction)) {
          // jsdom 31.3.0 clamps only `opacity`; the SVG `*-opacity` values keep their range.
          const clamped = name === "opacity" ? Math.max(0, Math.min(1, fraction)) : fraction;
          result._setProperty(name, String(clamped), "");
          continue;
        }
      }
      // Only whether the longhand has an initial value matters; every user-agent longhand has one.
      const knownLonghand =
        computedInitialValues.has(name) ||
        (!isCustomProperty &&
          /^(?:initial|inherit|unset)$/i.test(value) &&
          (isUserAgentLonghand(name) || longhandDefinition(name)?.initial !== undefined));
      if (knownLonghand) {
        const keyword = value.toLowerCase();
        if (keyword === "initial") continue;
        if (keyword === "inherit" || keyword === "unset") {
          const shouldInherit = keyword === "inherit" || inherited.has(name);
          const source =
            shouldInherit && !inherited.has(name) && prior
              ? (partialAncestors?.get(prior)?.complete() ?? prior)
              : prior;
          const inheritedValue = shouldInherit ? source?.getPropertyValue(name) : undefined;
          if (inheritedValue) setComputedProperty(result, name, inheritedValue);
          continue;
        }
      }
      if (value === "revert") {
        const inheritedValue =
          inherited.has(name) || isCustomProperty
            ? (projected?.values.get(name) ?? prior?.getPropertyValue(name))
            : undefined;
        const fallback = inheritedValue || (name === "font-size" ? "16px" : "");
        if (fallback) setComputedProperty(result, name, fallback);
        continue;
      }
      if (isCustomProperty) {
        // The cascade already selected the case-sensitive name and discarded
        // importance. Custom tokens only need the declaration's value cleanup.
        const tokens = trimCSS(value.replace(/\0/g, "\uFFFD"));
        result._setProperty(name, tokens || " ", "");
        continue;
      }
      if (name === "background-image" && /-gradient\(/i.test(value)) {
        let images = serializeGradientImages(value, { currentColor: color, colorScheme });
        if (/url\(/i.test(images)) images = resolveCSSURLs(images, base ?? readBaseURL());
        result._setProperty(name, images, "");
        continue;
      }
      if (name === "box-shadow") {
        const shadow = computedBoxShadow(value, color, colorScheme, readViewport);
        if (shadow) result._setProperty(name, shadow, "");
        continue;
      }
      if (name === "background-position-x" || name === "background-position-y") {
        result._setProperty(name, computePositionAxis(value), "");
        continue;
      }
      if (name === "flex-basis") {
        setComputedProperty(result, name, simplifyCSSCalculation(value));
        continue;
      }
      if (name === "font-weight") {
        result._setProperty(
          name,
          computedFontWeight(value, prior?.getPropertyValue(name) ?? "400"),
          "",
        );
        continue;
      }
      if (name === "font-stretch" || name === "font-width") {
        result._setProperty(name, fontWidths.get(value) ?? value, "");
        continue;
      }
      if (
        borderWidthStyles.has(name) ||
        borderSideStyles.has(name) ||
        borderSideColors.has(name) ||
        logicalBorderColorNames.has(name) ||
        boxLonghands.has(name)
      ) {
        if (/^(?:initial|inherit|unset|revert-layer)$/i.test(value)) continue;
        if (value !== specified) {
          const { lexer }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
          if (lexer.matchProperty(name, value).error !== null) continue;
        }
        // Resolve system colors in the declaring frame before inheritance;
        // currentColor remains a dependency of the element that uses it.
        const computed =
          borderSideColors.has(name) || logicalBorderColorNames.has(name)
            ? replaceSystemColors(value, colorScheme)
            : value;
        result._setProperty(name, computed, "");
        continue;
      }
      if (name === "outline-width" || name === "outline-offset") {
        if (/^(?:initial|unset|revert-layer)$/i.test(value)) continue;
        const currentViewport = readViewport();
        const length = computeNumericValue(value, () => currentViewport);
        const computed =
          name === "outline-width" ? snapOutlineWidth(length, currentViewport.resolution) : length;
        setComputedProperty(result, name, computed);
        continue;
      }
      if (
        name === "caret-color" ||
        (value.toLowerCase() === "auto" && (name === "outline-color" || name === "accent-color"))
      ) {
        result._setProperty(name, replaceSystemColors(value, colorScheme), "");
        continue;
      }
      // A colour computes with `currentcolor` kept as the keyword, so it inherits as one, as in
      // jsdom; the colours in usedColorProperties resolve it when read.
      const keepsCurrentColor =
        (name.endsWith("-color") || name === "fill" || name === "stroke") &&
        /currentcolor/i.test(value);
      const kept = keepsCurrentColor ? replaceSystemColors(value, colorScheme) : value;
      const computed = keepsCurrentColor
        ? usedColorProperties.has(name)
          ? kept
          : kept.trim().toLowerCase() === "currentcolor"
            ? "currentcolor"
            : (functionalColorValue(kept) ?? kept)
        : name.endsWith("-color")
          ? resolveColor(value, { currentColor: color, colorScheme })
          : /url\(/i.test(value)
            ? resolveCSSURLs(value, base ?? readBaseURL())
            : value;
      // System colors compute in their declaring element's scheme.
      const paint = target && !keepsCurrentColor && (name === "fill" || name === "stroke");
      setComputedProperty(
        result,
        name,
        paint
          ? resolveColor(computed, { currentColor: color, colorScheme, fallback: computed })
          : name === "fill" || name === "stroke" || name === "text-shadow"
            ? replaceSystemColors(computed, colorScheme)
            : computed,
      );
    }
    if (
      values.transformedDisplay !== undefined &&
      (property === undefined || property === "display")
    )
      result._setProperty("display", values.transformedDisplay, "");
    const lineHeight = result._values.get("line-height");
    if (lineHeight) {
      const percentage = lineHeight.endsWith("%");
      const multiplier = Number(percentage ? lineHeight.slice(0, -1) : lineHeight);
      if (Number.isFinite(multiplier)) {
        // jsdom serializes computed numbers with six significant digits.
        const pixels =
          Number(((fontSize * multiplier) / (percentage ? 100 : 1)).toPrecision(6)) + "px";
        if (percentage) result._setProperty("line-height", pixels, "");
        else unitlessLineHeights.set(result, pixels);
      }
    }
    if (property !== undefined) return result;
    if (placements && placementIndex < placements.length)
      result._setProperty(` ${placementIndex}`, "1", "");
    // A flow-relative longhand and its physical pair share one cascade, as in jsdom: the
    // higher-ranked or later declaration of either sets both.
    let paired: Map<string, Winner> | undefined;
    const { writtenLogicalLonghands } = declarationInterface();
    for (const [name, winner] of winners) {
      if (typeof winner === "string") continue;
      for (const member of writtenLogicalLonghands(name)) {
        const incumbent = (paired ??= new Map()).get(member);
        if (!incumbent || outranks(winner, incumbent)) paired.set(member, winner);
      }
    }
    if (paired) {
      const writingMode = result.getPropertyValue("writing-mode");
      const rtl =
        result.getPropertyValue("direction") === "rtl" &&
        !(
          writingMode.startsWith("vertical-") &&
          result.getPropertyValue("text-orientation") === "upright"
        );
      for (const [logical, physical] of logicalPairs(writingMode, rtl)) {
        const logicalWinner = paired.get(logical);
        const physicalWinner = paired.get(physical);
        if (!logicalWinner && !physicalWinner) continue;
        const logicalWins =
          logicalWinner !== undefined &&
          (physicalWinner === undefined || outranks(logicalWinner, physicalWinner));
        // Copy the stored value so each side's read-time rules (border styles, currentcolor) apply.
        // A side a stored shorthand wrote (overflow, border-radius) is stored too.
        const source = logicalWins ? logical : physical;
        const stored = result._values.get(source);
        let value = stored ?? result.getPropertyValue(source);
        if (!value) continue;
        if (logicalWins && logical.startsWith("background-position-")) {
          const [block, , inline] = physicalBorderSides(writingMode, rtl);
          const side = logical.endsWith("inline") ? inline : block;
          value = computeFlowPositionAxis(value, side === "right" || side === "bottom");
          result._setProperty(logical, value, "");
        }
        if (stored === undefined) result._setProperty(source, value, "");
        result._setProperty(logicalWins ? physical : logical, value, "");
      }
    }
    if (borderColorSourceOrder.has(result)) {
      const writingMode = result.getPropertyValue("writing-mode");
      const rtl =
        result.getPropertyValue("direction") === "rtl" &&
        result.getPropertyValue("text-orientation") !== "upright";
      const physicalSides = physicalBorderSides(writingMode, rtl);
      for (const [index, logical] of logicalBorderColors.entries()) {
        const physical = `border-${physicalSides[index]}-color`;
        const logicalWinner = objectWinner(winners.get(logical));
        const physicalWinner = objectWinner(winners.get(physical));
        if (!logicalWinner && !physicalWinner) continue;
        const logicalWins =
          logicalWinner && (!physicalWinner || outranks(logicalWinner, physicalWinner));
        const value = result.getPropertyValue(logicalWins ? logical : physical);
        result._setProperty(logical, value, "");
        result._setProperty(physical, value, "");
      }
    }
    // A shorthand serializer may have rewritten the longhand while storing font.
    if (specifiedFontSize !== undefined && computedFontSize !== undefined)
      result._setProperty("font-size", `${Number(fontSize.toPrecision(6))}px`, "");
    // Finish the target before retaining it: public views must not rewrite color
    // and materialize their shared maps on every getComputedStyle call.
    if (target) setComputedForeground(result, color);
    if (custom) {
      const groups = custom.placements.map(({ end }, index) => {
        const marker = ` ${index}`;
        const offset = result._propertyIndices.get(marker) ?? result._length;
        result.removeProperty(marker);
        return { offset, end };
      });
      (inheritedCustomBlocks ??= new WeakMap()).set(result, { block: custom.block, groups });
    }
    return result;
  }

  function objectWinner(value: ComputedWinner | undefined): Winner | undefined {
    return typeof value === "string" ? undefined : value;
  }

  const independentProperties = new Set([
    ...dimensionProperties,
    "box-sizing",
    "content-visibility",
    "display",
    "margin-top",
    "margin-right",
    "margin-bottom",
    "margin-left",
    "opacity",
    "pointer-events",
    "position",
    "visibility",
    "z-index",
  ]);

  function canDeferValues(
    winners: ReadonlyMap<string, ComputedWinner>,
    values: ResolutionValues,
    viewport: Viewport | undefined,
    baseURL: string | undefined,
  ): boolean {
    if (
      viewport &&
      (typeof viewport.width !== "number" ||
        typeof viewport.height !== "number" ||
        typeof viewport.resolution !== "number")
    )
      return false;
    if (viewport && baseURL !== undefined) return true;
    const needsEnvironment = (value: string) =>
      (!viewport && viewportValue.test(value)) ||
      (baseURL === undefined && documentURLValue.test(value));
    let usesCustom = false;
    for (const [name, winner] of winners) {
      if (name.startsWith("--")) continue;
      if (!viewport && (name === "outline-width" || name === "outline-offset")) return false;
      const value = typeof winner === "string" ? winner : winner.value;
      if (needsEnvironment(value)) return false;
      usesCustom ||= variableSyntax.test(value);
    }
    if (!usesCustom) return true;
    const shared = values.custom?.block;
    if ((!viewport && shared?.usesViewport) || (baseURL === undefined && shared?.usesDocumentURL))
      return false;
    for (const [name, winner] of winners)
      if (
        name.startsWith("--") &&
        needsEnvironment(typeof winner === "string" ? winner : winner.value)
      )
        return false;
    return true;
  }

  function capturedEnvironment(viewport: Viewport | undefined, baseURL: string | undefined) {
    return {
      readViewport() {
        if (!viewport) throw new Error("Expected a captured viewport");
        return viewport;
      },
      readBaseURL() {
        if (baseURL === undefined) throw new Error("Expected a captured document base URL");
        return baseURL;
      },
    };
  }

  function registerAncestorProjection(
    style: ComputedDeclaration,
    winners: ReadonlyMap<string, ComputedWinner>,
    values: ResolutionValues,
    resolver: ReturnType<typeof winningValueResolver>,
    viewport: Viewport | undefined,
    baseURL: string | undefined,
    units: number,
    characters: number,
    independent = false,
  ): void {
    const { readViewport, readBaseURL } = capturedEnvironment(viewport, baseURL);
    (partialAncestors ??= new WeakMap()).set(style, {
      complete: () => resolveDeclaration(winners, values, resolver, readViewport, readBaseURL),
      ...(independent && {
        target: () =>
          deferComputedValues(
            winners,
            { ...values, target: true },
            resolver,
            viewport,
            baseURL,
          ).publish(),
      }),
      units,
      characters,
    });
  }

  // Non-inherited literal values read the parent only through explicit inheritance.
  function independentOfParent(winners: ReadonlyMap<string, ComputedWinner>): boolean {
    for (const [name, winner] of winners) {
      // The foreground resolves before the declaration and never reads it.
      if (
        typeof winner === "string" ||
        inherited.has(name) ||
        name.startsWith("--") ||
        name === "color"
      )
        continue;
      if (
        winner.shorthand ||
        variableSyntax.test(winner.value) ||
        substitutionFunction.test(winner.value) ||
        winner.value.toLowerCase() === "inherit"
      )
        return false;
    }
    return true;
  }

  function deferComputedValues(
    winners: ReadonlyMap<string, ComputedWinner>,
    values: ResolutionValues,
    resolver: ReturnType<typeof winningValueResolver>,
    viewport: Viewport | undefined,
    baseURL: string | undefined,
  ): DeferredComputed {
    // No DOM reads can occur after publication. Cascade inputs and the prior
    // declaration are immutable, and environment-dependent writes use captured values.
    const { readViewport, readBaseURL } = capturedEnvironment(viewport, baseURL);
    let reads: Map<string, string> | undefined;
    const deferred: DeferredComputed = {
      publish: views().deferredPublisher(
        (name) => {
          if (name === "display" && values.transformedDisplay !== undefined)
            return values.transformedDisplay;
          if (resolver.substitution && resolver.registrations?.has(name))
            return resolver.substitution.read(name);
          if (name === "color" && isSerializedRGB(values.color)) return values.color;
          // The shorthand and axes can affect each other's computed values.
          // Without a winner anywhere in the family, all three retain their initial value.
          if (
            (name === "overflow" || name === "overflow-x" || name === "overflow-y") &&
            !winners.has("all") &&
            !winners.has("overflow") &&
            !winners.has("overflow-x") &&
            !winners.has("overflow-y") &&
            !winners.has("overflow-block") &&
            !winners.has("overflow-inline")
          )
            return "visible";
          const custom = name.startsWith("--");
          if (winners.has("all")) return;
          if (!custom && !independentProperties.has(name))
            return declarationInterface().unsetValue(name, winners.keys());
          if (declarationInterface().writesCounterpart(name, winners.keys())) return;
          const known = reads?.get(name);
          if (known !== undefined) return known;
          const winner = winners.get(name);
          if (!winner)
            return custom
              ? (values.custom?.block.values.get(name) ?? "")
              : (computedInitialValues.get(name) ?? longhandDefinition(name)?.initial ?? "");
          if (typeof winner !== "string") {
            if (winner.shorthand || variableSyntax.test(winner.value)) return;
            if (winner.literal !== undefined) return winner.literal;
            if (literalComputedValues.get(name)?.has(winner.value)) return winner.value;
          }
          const style = resolveDeclaration(
            winners,
            values,
            resolver,
            readViewport,
            readBaseURL,
            name,
          );
          style._computed = true;
          const value = style.getPropertyValue(name);
          (reads ??= new Map()).set(name, value);
          return value;
        },
        () => {
          const style = resolveDeclaration(winners, values, resolver, readViewport, readBaseURL);
          style._global = declarationGlobals;
          const owner = deferred.retained;
          const node = owner?.node.deref();
          const frame = owner && node && computedFrames.get(node)?.[owner.role];
          if (frame && frame.owner === owner) forgetComputedFrame(frame);
          return declarationInterface().computedContext(
            views(),
            style,
            inheritedCustomBlocks?.get(style),
            undefined,
            style,
          );
        },
      ),
    };
    return deferred;
  }

  // Substitution frames outlive this computation; keep their reader's context to the element.
  function elementBaseURL(element: Raw.Element): () => string {
    return () => input.baseURL(input.ownerDocument(element));
  }

  function computeStyle(
    node: Raw.Element,
    root: Raw.ParentNode | undefined,
    available: SheetRecord[],
    proof?: FrameRevision,
    displays?: AncestorDisplays,
    pseudo?: string,
  ): PublicDeclaration {
    let reusableEligible = proof !== undefined;
    // The subject index keys ids and classes by exact case, so quirks mode matches every rule.
    const quirks = input.quirks(node);
    // Set once a focus-dependent selector is a candidate anywhere along the computed path.
    let focusRevision: number | undefined;
    function certify(frame: ComputedFrame): void {
      if (
        reusableEligible &&
        proof &&
        !didAdoptStylesheets &&
        (!proof.authorSheets || proof.cssom === cssomRevision) &&
        (!viewport ||
          (typeof viewport.width === "number" &&
            typeof viewport.height === "number" &&
            typeof viewport.resolution === "number")) &&
        input.styleRevision(input.document) === proof.tree &&
        linkedSheetRevision === proof.linked &&
        (focusRevision === undefined || focusRevision === input.focusRevision())
      ) {
        // A previously retained frame can acquire a media dependency without changing its winners.
        frame.viewport ??= viewport && { ...viewport };
        frame.reuse = proof;
        frame.focusRevision = focusRevision;
      }
    }
    let otherScopes: Map<Raw.ParentNode | undefined, SheetRecord[]> | undefined;
    function sheetsIn(scope: Raw.ParentNode | undefined): SheetRecord[] {
      if (scope === root) return available;
      const cache = (otherScopes ??= new Map());
      const known = cache.get(scope);
      if (known) return known;
      const found = collect(scope);
      cache.set(scope, found);
      return found;
    }

    let viewport: Viewport | undefined;
    let documentBase: string | undefined;
    // Only layered styles pay for a global ordering pass. The table lives for this
    // computation, so CSSOM edits, media changes and adoption need no invalidation cache.
    let layerOrders: Map<Raw.ParentNode | undefined, Map<Rule, number>> | undefined;
    let registrationsByScope:
      | Map<Raw.ParentNode | undefined, Map<string, RegisteredProperty>>
      | undefined;
    function layerOrder(target: Raw.ParentNode | undefined): Map<Rule, number> {
      const cache = (layerOrders ??= new Map());
      const previous = cache.get(target);
      if (previous) return previous;
      type Layer = { children: Map<string | Rule, Layer>; rank: number };
      const outer: Layer = { children: new Map(), rank: Infinity };
      const assignments = new Map<Rule, Layer>();
      function register(parent: Layer, name: string, rule: Rule): Layer {
        const css: typeof import("css-tree") & {
          tokenTypes: { Ident: number };
          tokenize: (
            source: string,
            visit: (type: number, start: number, end: number) => void,
          ) => void;
        } = require("./css-runtime.cjs").cssTree;
        const names: (string | Rule)[] = [];
        css.tokenize(name, (type, start, end) => {
          if (type === css.tokenTypes.Ident) names.push(css.ident.decode(name.slice(start, end)));
        });
        if (!names.length) names.push(rule);
        for (const segment of names) {
          let child = parent.children.get(segment);
          if (!child) {
            child = { children: new Map(), rank: 0 };
            parent.children.set(segment, child);
          }
          parent = child;
        }
        return parent;
      }
      const stack: { sheet: Sheet; rules: Rule[]; parent: Layer; index: number }[] = [];
      function push(sheet: Sheet, rules: Rule[], parent: Layer): void {
        const media = sheetState(sheet).media;
        if (
          !sheet.disabled &&
          (!media || mediaListState(media).matches((viewport ??= input.viewport())))
        )
          stack.push({ sheet, rules, parent, index: 0 });
      }
      const sheets = sheetsIn(target).map(({ sheet }) => sheet);
      sheets.push(...(adopted.get(target ?? input.document)?.values ?? []));
      for (const sheet of [...new Set(sheets.reverse())].reverse()) {
        push(sheet, sheetState(sheet).rules, outer);
        // Each frame advances once per finite rule; imports are acyclic and depth-bounded by loading.
        while (stack.length) {
          const frame = stack[stack.length - 1];
          if (!frame) break;
          const rule = frame.rules[frame.index++];
          if (!rule) {
            stack.pop();
            continue;
          }
          let parent = frame.parent;
          if (rule.kind === "layer-statement") {
            for (const name of rule.view.nameList) register(parent, name, rule);
          } else if (rule.kind === "import") {
            if (rule.view.supportsText !== null && !css().supports(rule.view.supportsText))
              continue;
            if (!mediaListState(rule.view.media).matches((viewport ??= input.viewport()))) continue;
            if (rule.view.layerName !== null) parent = register(parent, rule.view.layerName, rule);
            assignments.set(rule, parent);
            if (rule.imported) push(rule.imported.sheet, rule.imported.rules, parent);
          } else if (rule.kind === "layer-block") {
            parent = register(parent, rule.view.name, rule);
            assignments.set(rule, parent);
            push(frame.sheet, rule.rules, parent);
          } else if (rule.kind === "media") {
            if (mediaListState(rule.view.media).matches((viewport ??= input.viewport())))
              push(frame.sheet, rule.rules, parent);
          } else if (rule.kind === "supports") {
            if (rule.view.matches) push(frame.sheet, rule.rules, parent);
          } else if (rule.kind === "property") {
            assignments.set(rule, parent);
          } else if (
            rule.kind === "style" ||
            rule.kind === "scope" ||
            rule.kind === "container" ||
            rule.kind === "starting-style"
          ) {
            // Element-sensitive conditions reserve layer order even when they do not match this element.
            push(frame.sheet, rule.rules, parent);
          }
        }
      }
      const pending = [...outer.children.values()]
        .reverse()
        .map((layer) => ({ layer, visited: false }));
      let rank = 0;
      // Postorder keeps a parent's implicit layer after every child and before the next sibling.
      while (pending.length) {
        const entry = pending.pop();
        if (!entry) break;
        if (entry.visited) entry.layer.rank = ++rank;
        else {
          pending.push({ layer: entry.layer, visited: true });
          for (const child of [...entry.layer.children.values()].reverse())
            pending.push({ layer: child, visited: false });
        }
      }
      const order = new Map([...assignments].map(([rule, layer]) => [rule, layer.rank]));
      const registrations = [...assignments]
        .filter(([rule]) => rule.kind === "property")
        .sort((left, right) => left[1].rank - right[1].rank);
      if (registrations.length) {
        const definitions = new Map<string, RegisteredProperty>();
        for (const [rule] of registrations) {
          if (rule.kind !== "property") continue;
          const def = rule.view;
          for (const name of def.names) {
            try {
              const sheet = rule.view.parentStyleSheet;
              const { href, base } = sheet ? sheetState(sheet) : {};
              const parsed = registeredProperty(
                {
                  name,
                  syntax: def.syntax,
                  inherits: def.inherits,
                  ...(def.initialValue !== null ? { initialValue: def.initialValue } : {}),
                },
                undefined,
                input.DOMException,
              );
              definitions.set(name, withInitialBase(parsed, href ?? base ?? input.baseURL()));
            } catch (error) {
              // Invalid descriptors keep their CSSOM rule but do not enter the registration map.
              if (!(error instanceof input.DOMException && error.name === "SyntaxError"))
                throw error;
            }
          }
        }
        (registrationsByScope ??= new Map()).set(target, definitions);
      }
      cache.set(target, order);
      return order;
    }
    let sharedRegistrations: Map<string, RegisteredProperty> | undefined;
    for (const registering of registeringTrees(root) ?? []) {
      layerOrder(registering);
      const found = registrationsByScope?.get(registering);
      if (found) sharedRegistrations = new Map([...(sharedRegistrations ?? []), ...found]);
    }
    if (sharedRegistrations) reusableEligible = false;
    const parents: { node: Raw.Element; scope: Raw.ParentNode | undefined; pseudo?: string }[] =
      pseudo
        ? [
            // `::after::marker` inherits from `::after`, which inherits from the element.
            ...(pseudo.match(/::[^:()]+(?:\([^)]*\))?/g) ?? [])
              .map((_, index, chain) => ({
                node,
                scope: root,
                pseudo: chain.slice(0, index + 1).join(""),
              }))
              .reverse(),
            { node, scope: root },
          ]
        : [{ node, scope: root }];
    let inheritedFrame: ComputedFrame | undefined;
    let scope = root;
    for (let parent = node.parentNode; parent;) {
      if (tree.isElementNode(parent)) {
        if (proof && scope === root) {
          const known = computedFrames.get(parent)?.ancestor;
          if (completedFrame(known, parent, proof.tree)) {
            prioritizeAncestor(known);
            inheritedFrame = known;
            viewport = known.viewport;
            documentBase = known.baseURL;
            focusRevision = known.focusRevision;
            break;
          }
        }
        parents.push({ node: parent, scope });
        parent = parent.parentNode;
      } else {
        const host = input.shadowHost(parent);
        if (!host) break;
        scope = input.styleScope(host);
        parent = host;
      }
    }
    let result = inheritedFrame?.style;
    let frame = inheritedFrame;
    let fontSize = inheritedFrame?.fontSize ?? initialFontSize;
    let rootFontSize = inheritedFrame?.rootFontSize ?? initialFontSize;
    let color = inheritedFrame?.color ?? initialColor;
    for (const { node: element, scope, pseudo: activePseudo } of parents.reverse()) {
      const pseudoFamily = activePseudo?.includes("(")
        ? activePseudo.slice(0, activePseudo.indexOf("(")) + "(*)"
        : undefined;
      let subjectTypeName: string | undefined;
      let subjectKeys: Set<string> | undefined;
      function elementSubjectKeys(): Set<string> {
        if (subjectKeys) return subjectKeys;
        const keys = new Set([`|${(subjectTypeName ??= elementLocalName(element).toLowerCase())}`]);
        for (const attr of element.attrs) {
          if (attr.namespace) continue;
          if (attr.name === "id") keys.add(`#${attr.value}`);
          if (attr.name === "class")
            for (const name of attr.value.split(/[\t\n\f\r ]+/)) if (name) keys.add(`.${name}`);
        }
        subjectKeys = keys;
        return keys;
      }
      function candidates(rules: Rule[], sheet: Sheet): Rule[] {
        if (activePseudo || quirks || !privateSheet(sheet)) return rules;
        const index = cascadeSubjectIndex(rules, cascadeRuleIndexes, identityRule);
        return index ? indexedSubjects(index, elementSubjectKeys()) : rules;
      }
      let prior = result;
      const parentFrame = frame;
      const role = element === node && activePseudo === pseudo ? "target" : "ancestor";
      const documentChild = element.parentNode?.nodeName === "#document";
      let previous = activePseudo ? undefined : computedFrames.get(element)?.[role];
      let siblingAdopted = false;
      // Inline writes elsewhere along the path leave this element's matched inputs as they were.
      const matched =
        proof && previous && inputsUnchanged(previous, element) ? previous : undefined;
      const inputs: CascadeInput[] = matched?.inputs ? [...matched.inputs] : [];
      let themeEntries: readonly CascadeEntry[] | undefined;
      const userAgent = matched
        ? undefined
        : activePseudo
          ? matchUserAgentRules(element, input, activePseudo)
          : sharedUserAgentMatches(element, root);
      // A pseudo-element of a flex or grid container is blockified.
      const pseudoDisplay =
        activePseudo && /^(?:inline-)?(?:flex|grid)$/.test(prior?.getPropertyValue("display") ?? "")
          ? "block"
          : undefined;
      const userAgentFocus = matched
        ? !!matched.userAgentFocus
        : !activePseudo && !!userAgent?.focus;
      for (const { rule, specificity } of userAgent?.rules ?? [])
        inputs.push(userAgentInput(rule, specificity));
      if (matched) {
        // What matching would have recorded besides the inputs; its proof rules out the rest.
        for (const source of inputs)
          if (source.entries.length >= minimumPackedTokens && themeBlocks.has(source.entries))
            themeEntries = source.entries;
        if (matched.focusRevision !== undefined) focusRevision = matched.focusRevision;
        if (matched.viewport) viewport ??= input.viewport();
      }
      function sameEnvironment(cached: ComputedFrame): boolean {
        if (
          (cached.substitution && !cached.staticSubstitution) ||
          cached.siblingColor ||
          cached.registered ||
          scriptRegistrations
        )
          return false;
        const currentViewport = cached.viewport && (viewport ??= input.viewport());
        const sameViewport =
          !cached.viewport ||
          (currentViewport &&
            cached.viewport.width === currentViewport.width &&
            cached.viewport.height === currentViewport.height &&
            cached.viewport.resolution === currentViewport.resolution);
        const currentBase =
          cached.baseURL === undefined
            ? undefined
            : (documentBase ??= input.baseURL(input.ownerDocument(element)));
        return !!sameViewport && cached.baseURL === currentBase;
      }
      function sameContextAs(previous: ComputedFrame): boolean {
        return (
          (parentFrame ? previous.parent === parentFrame.id : previous.parent === undefined) &&
          previous.documentChild === documentChild &&
          !!previous.userAgentFocus === userAgentFocus
        );
      }
      let sameContext = !!previous && sameContextAs(previous);
      // An element without its own frame may adopt the frame of a sibling with the same shape
      // under the same parent frame when its freshly matched inputs, user-agent rules included,
      // are equal. Adoption never certifies: the frame's proof belongs to its owner.
      // Roles keep separate tables, and an HTML element's tag name is its whole key.
      const shape =
        previous || activePseudo || !parentFrame
          ? undefined
          : element.namespaceURI === "http://www.w3.org/1999/xhtml"
            ? element.tagName
            : `${element.namespaceURI ?? ""} ${element.tagName}`;
      // Automatic direction and shadow styling retain the complete path. Inline declarations
      // can certify: every change to them rewrites the style attribute, which advances the
      // style revision, and their URL bases are fixed when declared.
      if (reusableEligible && (userAgent?.direction || input.shadowRoot(element)))
        reusableEligible = false;
      let borderColorBlock = 0;
      let collectLosers = false,
        hasHistory = false,
        hasRollback = false;
      let outerPart: { host: Raw.Element; names: Set<string>; depth: number } | undefined;
      function take(
        style: DeclarationImplementation,
        weight: number,
        hostContext = false,
        base?: string,
        proximity = Infinity,
        layerIndex?: number,
        immutable = false,
      ): void {
        const old = previous?.inputs?.[inputs.length];
        const depth = outerPart?.depth ?? (activeSlot ? -1 : undefined);
        if (immutable) {
          const entries = ruleEntries(style);
          if (entries.length >= minimumPackedTokens && themeBlocks.has(entries))
            themeEntries = entries;
          if (
            old?.entries === entries &&
            old.weight === weight &&
            old.outerDepth === depth &&
            old.hostContext === hostContext &&
            old.base === base &&
            old.proximity === proximity &&
            old.layerIndex === layerIndex
          )
            inputs.push(old);
          else
            inputs.push({
              weight,
              hostContext,
              base,
              proximity,
              layerIndex,
              entries,
              ...(depth !== undefined && { outerDepth: depth }),
            });
          return;
        }
        let entries: CascadeEntry[] | undefined;
        const declarationOrder = borderColorSourceOrder.get(style);
        let index = 0;
        for (; index < style._length; index++) {
          const name = style[index] ?? "";
          const important = style.getPropertyPriority(name) === "important";
          const source = shorthandSources?.get(style)?.get(name);
          const value =
            source?.text ??
            calculationSources?.get(style)?.get(name) ??
            style.getPropertyValue(name);
          const order = declarationOrder?.get(name);
          const propertyBase = declarationBases?.get(style)?.get(name);
          const priorEntry = old?.entries[index];
          const equal =
            priorEntry &&
            priorEntry.base === propertyBase &&
            priorEntry.name === name &&
            priorEntry.value === value &&
            priorEntry.important === important &&
            priorEntry.shorthand === source?.shorthand &&
            priorEntry.order === order;
          if (!entries && !equal) entries = old ? old.entries.slice(0, index) : [];
          if (entries)
            entries.push(
              equal
                ? priorEntry
                : {
                    name,
                    important,
                    value,
                    order,
                    ...(propertyBase && { base: propertyBase }),
                    ...(source && { shorthand: source.shorthand }),
                  },
            );
        }
        if (!entries && old && index !== old.entries.length) entries = old.entries.slice(0, index);
        if (
          !entries &&
          old &&
          old.declaration === style &&
          old.weight === weight &&
          old.outerDepth === depth &&
          old.hostContext === hostContext &&
          old.base === base &&
          old.proximity === proximity &&
          old.layerIndex === layerIndex
        ) {
          inputs.push(old);
        } else {
          inputs.push({
            weight,
            hostContext,
            base,
            proximity,
            layerIndex,
            entries: entries ?? old?.entries ?? [],
            declaration: style,
            ...(depth !== undefined && { outerDepth: depth }),
          });
        }
      }
      let sheetRegistrations = sharedRegistrations;
      let activeSlot: Raw.Element | undefined;
      function apply(
        sheet: Sheet,
        rules: Rule[],
        hostContext: boolean,
        scoped?: { root: Raw.ParentNode; proximity: number },
        parentSelection?: RuleSelection,
        layerIndex?: number,
        targetScope: Raw.ParentNode | undefined = scope,
      ): void {
        if (sheet.disabled) return;
        const { media, href, base } = sheetState(sheet);
        if (media && !mediaListState(media).matches((viewport ??= input.viewport()))) return;
        // Imports form an acyclic graph bounded by loadImports.
        for (const rule of hostContext || outerPart || scoped || parentSelection
          ? rules
          : candidates(rules, sheet)) {
          if (
            !hostContext &&
            !sheetRegistrations &&
            (rule.kind === "property" ||
              rule.kind === "scope" ||
              rule.kind === "container" ||
              rule.kind === "starting-style")
          ) {
            layerOrder(targetScope);
            sheetRegistrations = registrationsByScope?.get(targetScope);
          }
          if (rule.kind === "property" || rule.kind === "starting-style") continue;
          if (rule.kind === "media") {
            if (mediaListState(rule.view.media).matches((viewport ??= input.viewport())))
              apply(
                sheet,
                rule.rules,
                hostContext,
                scoped,
                parentSelection,
                layerIndex,
                targetScope,
              );
            continue;
          }
          if (rule.kind === "supports") {
            reusableEligible = false;
            if (rule.view.matches)
              apply(
                sheet,
                rule.rules,
                hostContext,
                scoped,
                parentSelection,
                layerIndex,
                targetScope,
              );
            continue;
          }
          if (rule.kind === "import") {
            reusableEligible = false;
            if (rule.imported) {
              let importedLayer = layerIndex;
              if (rule.view.layerName !== null) {
                collectLosers = true;
                importedLayer = layerOrder(targetScope).get(rule);
              }
              apply(
                rule.imported.sheet,
                rule.imported.rules,
                hostContext,
                scoped,
                parentSelection,
                importedLayer,
                targetScope,
              );
            }
            continue;
          }
          if (rule.kind === "layer-block") {
            reusableEligible = false;
            collectLosers = true;
            apply(
              sheet,
              rule.rules,
              hostContext,
              scoped,
              parentSelection,
              layerOrder(targetScope).get(rule),
              targetScope,
            );
            continue;
          }
          if (rule.kind === "scope") {
            reusableEligible = false;
            const boundaries = scopeBoundaries(rule, sheet, parentSelection);
            if (!boundaries) continue;
            const { root: rootSelectors, limit: limitSelectors } = boundaries;
            const ownerParent = sheetState(sheet).owner?.parentNode;
            const implicitRoot =
              ownerParent && tree.isElementNode(ownerParent)
                ? ownerParent
                : (scope ?? input.document);
            const path: Raw.Element[] = [];
            for (
              let candidate: Raw.ParentNode | null = element;
              candidate;
              candidate = tree.isElementNode(candidate) ? candidate.parentNode : null
            ) {
              const root = candidate;
              const isRoot = rootSelectors
                ? tree.isElementNode(root) &&
                  rootSelectors.entries.some(({ match }) => match(root, scoped?.root))
                : root === (scoped?.root ?? implicitRoot);
              if (isRoot) {
                const limited =
                  limitSelectors &&
                  path.some((node) =>
                    limitSelectors.entries.some(({ match }) => match(node, root)),
                  );
                // Different roots can make different :scope selectors match.
                if (!limited)
                  apply(
                    sheet,
                    rule.rules,
                    hostContext,
                    { root, proximity: path.length },
                    scopeSelection(root),
                    layerIndex,
                    targetScope,
                  );
              }
              if (candidate === scoped?.root) break;
              if (tree.isElementNode(candidate)) path.push(candidate);
            }
            continue;
          }
          if (
            rule.kind === "layer-statement" ||
            rule.kind === "namespace" ||
            rule.kind === "view-transition" ||
            rule.kind === "font-palette-values" ||
            rule.kind === "counter-style" ||
            rule.kind === "font-face" ||
            rule.kind === "function" ||
            rule.kind === "font-feature-values" ||
            rule.kind === "position-try" ||
            rule.kind === "margin" ||
            rule.kind === "page" ||
            rule.kind === "keyframe" ||
            rule.kind === "keyframes" ||
            rule.kind === "container"
          )
            continue;
          const selection =
            rule.kind === "style" ? styleSelection(rule, parentSelection, quirks) : undefined;
          const selectors =
            rule.kind === "nested-declarations"
              ? (parentSelection?.entries ?? [])
              : rule.kind === "declaration"
                ? rule.selectors
                : (selection?.entries ?? []);
          let score = -1;
          for (const entry of selectors) {
            if (entry.part) {
              if (hostContext || entry.part.local === !!outerPart) continue;
              const host = outerPart?.host ?? (scope && input.shadowHost(scope));
              if (!host || !entry.part.origin(host)) continue;
              const names =
                outerPart?.names ??
                new Set(
                  (
                    element.attrs.find((attr) => !attr.namespace && attr.name === "part")?.value ??
                    ""
                  ).split(/[\t\n\f\r ]+/),
                );
              if (!entry.part.names.every((name) => names.has(name))) continue;
              reusableEligible = false;
            } else if (outerPart) continue;
            const { specificity, hostOnly, subjectKey, subjectType } = entry;
            const match = activePseudo
              ? entry.pseudo &&
                (entry.pseudo.text === activePseudo || entry.pseudo.text === pseudoFamily)
                ? entry.pseudo.match
                : neverMatchesElement
              : entry.match;
            if (
              match === neverMatchesElement ||
              hostOnly !== hostContext ||
              (entry.slot ? !activeSlot || !entry.slot(activeSlot, scoped?.root) : !!activeSlot) ||
              (subjectType !== undefined &&
                subjectType !== (subjectTypeName ??= elementLocalName(element).toLowerCase())) ||
              (subjectKey !== undefined && !elementSubjectKeys().has(subjectKey))
            )
              continue;
            // A stateful selector can only affect this frame if its subject is a candidate.
            if (reusableEligible) {
              if (!selection) reusableEligible = false;
              else if (
                !(selection.treeDependent ??= queryDependsOnlyOnTree(
                  selection.text.replace(revisionedPseudos, ":is(*)"),
                ))
              ) {
                if (
                  (selection.focusDependent ??= queryDependsOnTreeOrFocus(
                    selection.text.replace(revisionedPseudos, ":is(*)"),
                  ))
                ) {
                  const revision = input.focusRevision();
                  reusableEligible = focusRevision === undefined || focusRevision === revision;
                  focusRevision = revision;
                } else reusableEligible = false;
              }
            }
            if (match(element, scoped?.root)) score = Math.max(score, specificity);
          }
          if (score >= 0) {
            const immutable = privateSheet(sheet);
            const style =
              immutable && rule instanceof ruleInterfaces().PrivateStyleRule
                ? rule.cascadeDeclaration()
                : ruleDeclaration(rule.view);
            take(style, score, hostContext, base ?? href, scoped?.proximity, layerIndex, immutable);
          }
          if (rule.kind === "style" && rule.rules.length) {
            reusableEligible = false;
            apply(sheet, rule.rules, hostContext, scoped, selection, layerIndex, targetScope);
          }
        }
      }
      function applyScope(target: Raw.ParentNode | undefined, hostContext: boolean): void {
        const records = sheetsIn(target);
        // CSS-in-JS frequently distributes rules across separate style elements.
        // Only private, individually anchored sheets can be omitted; unindexed
        // groups keep their exact place in document order.
        const index =
          !activePseudo && !hostContext && !outerPart && !didAdoptStylesheets && !quirks
            ? cascadeSubjectIndex(
                records,
                cascadeSheetIndexes,
                exposedStylesheets ? privateSheetRule : sheetSubjects,
              )
            : undefined;
        for (const record of index ? indexedSubjects(index, elementSubjectKeys()) : records)
          apply(record.sheet, record.rules, hostContext, undefined, undefined, undefined, target);
        const adoptedSheets = adopted.get(target ?? input.document)?.values;
        if (adoptedSheets) {
          for (const sheet of adoptedSheets)
            apply(
              sheet,
              sheetState(sheet).rules,
              hostContext,
              undefined,
              undefined,
              undefined,
              target,
            );
        }
      }
      if (!matched) applyScope(scope, false);
      const exposed =
        !matched &&
        scope &&
        input.shadowHost(scope) &&
        element.attrs.find((attr) => !attr.namespace && attr.name === "part")?.value;
      if (exposed && scope) {
        let host = input.shadowHost(scope);
        let names = new Set(exposed.split(/[\t\n\f\r ]+/).filter(Boolean));
        let depth = 0;
        while (host && names.size) {
          const outer = input.styleScope(host);
          if (!outer) break;
          outerPart = { host, names, depth: ++depth };
          applyScope(outer, false);
          const forwarded = new Set<string>();
          for (const mapping of (
            host.attrs.find((attr) => !attr.namespace && attr.name === "exportparts")?.value ?? ""
          ).split(",")) {
            const match =
              /^[\t\n\f\r ]*([^\t\n\f\r :,]+)[\t\n\f\r ]*(?::[\t\n\f\r ]*([^\t\n\f\r :,]+)[\t\n\f\r ]*)?$/.exec(
                mapping,
              );
            if (match && names.has(match[1]!)) forwarded.add(match[2] ?? match[1]!);
          }
          names = forwarded;
          host = input.shadowHost(outer);
        }
        outerPart = undefined;
      }
      const shadow = !matched && input.shadowRoot(element);
      if (shadow) applyScope(shadow, true);
      const parent = element.parentNode;
      const slotRoot = !matched && parent && tree.isElementNode(parent) && input.shadowRoot(parent);
      if (slotRoot) {
        activeSlot = input.assignedSlot(element);
        while (activeSlot) {
          reusableEligible = false;
          applyScope(input.styleScope(activeSlot), true);
          activeSlot = input.assignedSlot(activeSlot);
        }
      }
      if (!activePseudo && !matched) {
        const text = element.attrs.find((attr) => !attr.namespace && attr.name === "style")?.value;
        // attr() reads attribute writes that `observes` lets pass without a revision.
        if (text && /attr\(|\\/i.test(text)) reusableEligible = false;
        const inline = inlineStyles?.get(element)?.style;
        if (inline) take(inline, 2 ** 52);
        // A lean view leaves el.style unmaterialized; its values hold no URL needing a base.
        else if (text) take(leanInlineDeclaration(text) ?? inlineStyle(element), 2 ** 52);
      }
      if (shape && !sheetRegistrations) {
        for (const candidate of siblingCandidates(
          parentFrame!.family ?? parentFrame!,
          role,
          shape,
          inputs,
        )) {
          if (
            candidate.inputs &&
            sameCascadeInputs(candidate.inputs, inputs) &&
            sameContextAs(candidate) &&
            sameEnvironment(candidate)
          ) {
            previous = candidate;
            siblingAdopted = sameContext = true;
            break;
          }
        }
      }
      if (
        previous &&
        !sheetRegistrations &&
        sameContext &&
        previous.inputs &&
        previous.inputs.length === inputs.length &&
        (siblingAdopted || inputs.every((source, index) => source === previous!.inputs?.[index])) &&
        sameEnvironment(previous)
      ) {
        if (siblingAdopted) {
          // The owner's proof stays with the owner. A copy carries this element's proof and
          // shares the owner's immutable values, including a deferred publisher.
          const copy: ComputedFrame = {
            ...previous,
            // Equal inputs can come from another sheet's rules; a later edit names its own rule.
            inputs: inputs.every(
              ({ declaration }, index) => declaration === previous!.inputs?.[index]?.declaration,
            )
              ? previous.inputs
              : inputs,
            family: previous.family ?? previous,
            reuse: undefined,
            focusRevision: undefined,
            owner: undefined,
          };
          certify(copy);
          rememberComputedFrame(element, role, copy);
          previous = copy;
        } else {
          prioritizeAncestor(previous);
          certify(previous);
        }
        if (role === "target") return computedFrameView(previous);
        result = previous.style;
        if (displays) displays.set(element, result?._values.get("display") === "none");
        frame = previous;
        fontSize = previous.fontSize;
        rootFontSize = previous.rootFontSize;
        color = previous.color;
        continue;
      }
      // An ancestor whose own cascade repeats its parent's non-inherited values exactly computes
      // the same complete style, so it shares the parent frame instead of copying values.
      if (
        role === "ancestor" &&
        !activePseudo &&
        !documentChild &&
        !userAgentFocus &&
        !sheetRegistrations &&
        !scriptRegistrations &&
        parentFrame &&
        transparentOver(parentFrame, inputs)
      ) {
        const copy: ComputedFrame = {
          ...parentFrame,
          reuse: undefined,
          inputs,
          userAgentFocus: undefined,
          parent: parentFrame.id,
          documentChild: false,
          focusRevision: undefined,
          family: parentFrame.family ?? parentFrame,
          transparent: true,
          owner: undefined,
        };
        certify(copy);
        rememberComputedFrame(element, role, copy);
        result = copy.style;
        if (displays) displays.set(element, result?._values.get("display") === "none");
        frame = copy;
        continue;
      }
      {
        // Winner resolution has its own lexical context; cache hits never allocate it.
        const winners = new Map<string, Winner>();
        let hasVariableShorthand = false;
        let usesSubstitution = false;
        let environmentSubstitution = false;
        // A contextual longhand left out of the frame below, and a custom property reading var()
        // or an escape, whose text the frame-free path serializes differently from jsdom.
        let skippedFrame = false;
        let variableCustomProperty = false;
        let tokenReaders: string[] | undefined;

        // Cached frames return above without allocating winner-expansion closures.
        const consider = (name: string, candidate: Winner): void => {
          const previous = winners.get(name);
          if (previous && outranks(previous, candidate)) {
            if (collectLosers) {
              candidate.previous = previous.previous;
              previous.previous = candidate;
              hasHistory = true;
            }
            return;
          }
          if (previous) {
            candidate.previous = previous;
            hasHistory = true;
          }
          winners.set(name, candidate);
        };
        const expand = (source: CascadeInput): void => {
          const { weight, hostContext, base, proximity, layerIndex } = source;
          const block = ++borderColorBlock;
          const inline = weight === 2 ** 52;
          const unmodifiedLayer = inline ? Infinity : layerIndex;
          const importantLayer = inline
            ? Infinity
            : layerIndex === undefined
              ? undefined
              : -layerIndex;
          let position = 0;
          for (const {
            name,
            important,
            value,
            order,
            shorthand,
            base: propertyBase,
            literal,
            em,
          } of source.entries) {
            position++;
            // Normal declarations prefer the outer scope. Important declarations prefer the inner scope.
            const offset =
              source.outerDepth && source.outerDepth > 0
                ? source.outerDepth / (2 * (source.outerDepth + 1))
                : 0;
            // User-agent declarations: normal below every author origin, important above.
            const context = source.userAgent
              ? important
                ? Infinity
                : -1
              : important
                ? hostContext
                  ? source.outerDepth === -1
                    ? 2.75
                    : 3
                  : 2 - offset
                : hostContext
                  ? source.outerDepth === -1
                    ? 0.25
                    : 0
                  : 1 + offset;
            if (value.length === 11 && value.toLowerCase() === "revert-rule") continue;
            if (
              (value.length === 6 || value.length === 12) &&
              /^(?:revert|revert-layer)$/i.test(value)
            )
              hasRollback = true;

            if (!environmentSubstitution && literal === undefined && em === undefined) {
              // Texts that compute to themselves and CSS-wide keywords need no evaluation frame.
              // Box-shadow and rule keywords keep it: the frame-free path adds a shadow spread and
              // resolves an inherited currentcolor against the parent. Material UI pairs easing
              // lists with var() colors on every transitioned element.
              const contextual = contextualLonghand.test(name);
              const evaluated =
                (contextual &&
                  !keepsOwnText(name, value) &&
                  (/^(?:box-shadow|column-rule|row-rule)/.test(name) ||
                    !/^(?:inherit|initial|unset)$/i.test(value))) ||
                (value.includes("(") && usesTypedValueGrammar(name, value));
              skippedFrame ||= contextual && !evaluated;
              variableCustomProperty ||= name.startsWith("--") && variableSyntax.test(value);
              // var() in evaluated values and pending shorthands is checked once the
              // custom properties it reads are known.
              const tokenReader =
                (evaluated || !!shorthand || deferredShorthandLonghands.has(name)) &&
                variableSyntax.test(value);
              if (tokenReader) {
                if (dependsOnWinnersOnly(value.replace(/var\(/gi, "calc(")))
                  (tokenReaders ??= []).push(value);
                else environmentSubstitution = true;
              }
              environmentSubstitution ||=
                (evaluated && !tokenReader && !dependsOnWinnersOnly(value)) ||
                (value.includes("var(") &&
                  (name.startsWith("--") ? exactCustomSubstitution : computedVariableName).test(
                    value,
                  )) ||
                ((name === "container-type" || name === "container") &&
                  /(?:^|[ /])(?:inline-)?size(?:$| )/.test(value)) ||
                (value.includes("(") && substitutionFunction.test(value)) ||
                (value.includes("{") && variableSyntax.test(value) && !name.startsWith("--")) ||
                (!name.startsWith("--") && elementDimension.test(value));
              usesSubstitution ||= evaluated || environmentSubstitution;
            }
            const winner: Winner = {
              context,
              weight,
              proximity,
              value,
              base: propertyBase ?? base,
            };
            if (literal !== undefined) winner.literal = literal;
            if (em !== undefined) winner.em = em;
            const layer = important ? importantLayer : layerIndex;
            if (layer !== undefined) winner.layer = layer;
            if (unmodifiedLayer !== undefined) winner.layerIndex = unmodifiedLayer;
            if (order !== undefined) {
              winner.block = block;
              winner.order = order;
            } else if (logicalCounterparts.has(name)) {
              // A flow-relative longhand and its physical pair compete by declaration position.
              winner.block = block;
              winner.order = position;
            }
            if (shorthand) {
              hasVariableShorthand = true;
              consider(name, { ...winner, block, shorthand });
              continue;
            }
            const colorPair = logicalBorderColorShorthands.get(name);
            if (colorPair) {
              const deferred = variableSyntax.test(value);
              const colors = deferred ? [value, value] : splitLogicalBorderColors(name, value);
              if (!colors) continue;
              for (const [edge, longhand] of colorPair.entries()) {
                const color = colors[edge];
                if (color !== undefined) {
                  consider(longhand, {
                    ...winner,
                    value: color,
                    ...(deferred ? { shorthand: name } : {}),
                  });
                }
              }
              continue;
            }
            const longhands = deferredShorthandLonghands.get(name);
            if (longhands && /var\(/i.test(value)) {
              hasVariableShorthand = true;
              for (const longhand of longhands) {
                consider(longhand, { ...winner, block, shorthand: name });
              }
              continue;
            }
            if (name === "background-position") {
              const position = splitBackgroundPosition(value);
              if (position) {
                for (const [axis, property] of backgroundPositionAxes.entries()) {
                  const value = position[axis];
                  if (value !== undefined) consider(property, { ...winner, value });
                }
                continue;
              }
            }
            // cssstyle enumerates these shorthands as well as their expanded longhands.
            if (
              name === "flex" ||
              borderShorthands.has(name) ||
              boxShorthands.has(name) ||
              (/^(?:font|background|text-decoration)$/.test(name) && !variableSyntax.test(value))
            )
              continue;
            consider(name, winner);
          }
        };
        if (activePseudo === "::before" || activePseudo === "::after")
          winners.set("content", { context: -1, weight: 0, value: "none" });
        if (pseudoDisplay) winners.set("display", { context: -1, weight: 0, value: pseudoDisplay });
        const block = themeEntries && themeBlocks.get(themeEntries);
        // Only a single contribution may own each projected name. Its first name
        // marks the original insertion position while ordinary winners are resolved.
        const theme =
          block &&
          !inputs.some(
            (source) =>
              source.entries !== themeEntries &&
              source.entries.some((entry) => block.values.has(entry.name)),
          )
            ? block
            : undefined;
        const marker = theme?.names[0];
        for (const source of inputs) {
          if (theme && marker && source.entries === themeEntries) {
            winners.set(marker, { context: 0, weight: 0, value: "" });
          } else expand(source);
        }
        // Flat styles avoid allocating rollback exclusions or scanning untouched UA winners.
        if (hasRollback) {
          for (const [name, winner] of winners) {
            let current: Winner | undefined = winner;
            const excluded: Winner[] = [];
            // Each rollback excludes at least its own declaration from this finite candidate chain.
            while (current && /^(?:revert|revert-layer)$/i.test(current.value)) {
              excluded.push(current);
              let best: Winner | undefined;
              for (
                let candidate: Winner | undefined = winner;
                candidate;
                candidate = candidate.previous
              ) {
                const blocked = excluded.some((rollback) => {
                  if (rollback.value.toLowerCase() === "revert") return candidate.context >= 0;
                  if (candidate.context < 0) return false;
                  const sameContext =
                    (candidate.context === 0 || candidate.context === 3) ===
                    (rollback.context === 0 || rollback.context === 3);
                  if (!sameContext) return false;
                  if (rollback.layerIndex === Infinity) return candidate.layerIndex === Infinity;
                  // Important rollback removes the current layer and every normal/important
                  // declaration between its two levels in the cascade, including inline normals.
                  return (candidate.layerIndex ?? Infinity) >= (rollback.layerIndex ?? Infinity);
                });
                if (!blocked && (!best || outranks(candidate, best))) best = candidate;
              }
              current = best;
            }
            if (!current) winners.delete(name);
            else {
              if (current.previous) current.previous = undefined;
              if (current !== winner) winners.set(name, current);
            }
          }
        } else if (hasHistory) {
          for (const winner of winners.values()) if (winner.previous) winner.previous = undefined;
        }
        const registrations =
          sheetRegistrations && scriptRegistrations
            ? new Map([...sheetRegistrations, ...scriptRegistrations])
            : (scriptRegistrations ?? sheetRegistrations);
        if (registrations) {
          const inheritedBlock = prior && inheritedCustomBlocks?.get(prior)?.block;
          for (const [name, registration] of registrations) {
            const current = winners.get(name);
            if (
              current?.value === "initial" ||
              ((!current || current.value === "unset") &&
                (!registration.inherits ||
                  !(inheritedBlock?.values.get(name) ?? prior?.getPropertyValue(name))))
            ) {
              if (registration.initialValue !== undefined)
                winners.set(name, { context: -1, weight: 0, value: registration.initialValue });
              else winners.delete(name);
            }
          }
        }
        // Custom properties keep jsdom's text only through the frame the skipped longhand made.
        if (skippedFrame && variableCustomProperty) usesSubstitution = true;
        const substitutionValues =
          usesSubstitution ||
          hasVariableShorthand ||
          (parentFrame?.substitution && !parentFrame.staticSubstitution) ||
          registrations?.size
            ? new Map([...winners].map(([name, winner]) => [name, winner.value]))
            : undefined;
        const computedWinners: Map<string, ComputedWinner> = winners;
        let custom: CustomProjection | undefined;
        const parentProjection = prior && partialAncestors?.get(prior);
        let materializedParent = false;
        if (parentProjection) {
          // A new substitution chain copies every parent value, including non-inherited ones.
          materializedParent = !!(
            parentProjection.target &&
            substitutionValues &&
            !parentFrame?.substitution
          );
          for (const [name, winner] of winners) {
            if (materializedParent) break;
            materializedParent = !inherited.has(name) && winner.value.toLowerCase() === "inherit";
          }
          if (materializedParent) prior = parentProjection.complete();
        }
        const projected = prior && inheritedCustomBlocks?.get(prior);
        if (prior) {
          let shared = theme || registrations ? undefined : shareableCustomBlock(prior);
          if (shared) {
            for (const name of winners.keys()) {
              if (shared.values.has(name)) {
                shared = undefined;
                break;
              }
            }
          }
          const placements = shared && new Array<CustomPlacement>();
          let customEnd = 0;
          let placedEnd = 0;
          function inheritName(name: string, tokens?: string): void {
            if (theme?.values.has(name)) return;
            const winner = winners.get(name);
            const value = winner?.value;
            const isCustom = name.startsWith("--");
            if (isCustom && registrations?.get(name)?.inherits === false && value !== "inherit")
              return;
            if (isCustom && !winner) {
              if (shared && !projected && shared.values.has(name)) {
                customEnd++;
                return;
              }
              if (tokens && !variableSyntax.test(tokens)) {
                if (placements && customEnd !== placedEnd) {
                  placements.push({ before: name, end: customEnd });
                  placedEnd = customEnd;
                }
                computedWinners.set(name, tokens);
                return;
              }
            }
            if (
              value === "inherit" ||
              (isCustom && value === "unset") ||
              (value === undefined && (inherited.has(name) || isCustom))
            ) {
              if (placements && !winner && customEnd !== placedEnd) {
                placements.push({ before: name, end: customEnd });
                placedEnd = customEnd;
              }
              winners.set(name, {
                ...(winner ?? { context: 0, weight: 0 }),
                value: tokens ?? prior?.getPropertyValue(name) ?? "",
              });
            }
          }
          let groupIndex = 0;
          const names = projected?.block.names;
          // Projected indices address the ordinary declaration. A complete block
          // with no local overrides can cross an ancestor without visiting its tokens.
          for (let index = 0; index <= prior._length; index++) {
            let group = projected?.groups[groupIndex];
            // Groups may share an offset when the ordinary separator computes to no entry.
            while (group?.offset === index && names) {
              if (!shared && projected.block !== theme) {
                for (let token = customEnd; token < group.end; token++) {
                  const name = names[token];
                  if (name !== undefined) inheritName(name, projected.block.values.get(name));
                }
              }
              customEnd = group.end;
              group = projected?.groups[++groupIndex];
            }
            const name = prior[index];
            if (name !== undefined)
              inheritName(name, name.startsWith("--") ? prior._values.get(name) : undefined);
          }
          if (shared && placements) {
            if (customEnd !== placedEnd) placements.push({ before: undefined, end: customEnd });
            custom = { block: shared, placements };
          }
        }
        if (theme && marker) {
          let found = false;
          let before: string | undefined;
          for (const name of winners.keys()) {
            if (found) {
              before = name;
              break;
            }
            found = name === marker;
          }
          winners.delete(marker);
          custom = { block: theme, placements: [{ before, end: theme.names.length }] };
        }
        custom ??= packCustomWinners(computedWinners);
        if (tokenReaders && !environmentSubstitution) {
          const block = custom?.block;
          const token = (name: string): string | undefined => {
            const winner = computedWinners.get(name);
            return typeof winner === "string" ? winner : (winner?.value ?? block?.values.get(name));
          };
          environmentSubstitution = tokenReaders.some(
            (value) => !dependsOnWinnersOnly(value, token),
          );
        }
        if (
          previous &&
          sameContext &&
          sameCustomProjection(previous.custom, custom) &&
          sameWinners(previous.winners, computedWinners) &&
          sameEnvironment(previous)
        ) {
          if (!siblingAdopted) {
            prioritizeAncestor(previous);
            // Equal winners from other inputs: the frame must name the declarations it now takes.
            if (previous.inputs) previous.inputs = inputs;
            certify(previous);
          }
          if (role === "target") return computedFrameView(previous);
          result = previous.style;
          if (displays) displays.set(element, result?._values.get("display") === "none");
          frame = previous;
          fontSize = previous.fontSize;
          rootFontSize = previous.rootFontSize;
          color = previous.color;
          continue;
        }
        // An inline write that changed only literal values of properties nothing else in the
        // frame derives from keeps the previous frame's derived values (see restyledFrame).
        const restyled =
          role === "target" &&
          previous?.resolution &&
          sameContext &&
          !siblingAdopted &&
          !substitutionValues &&
          !registrations &&
          !theme &&
          !materializedParent &&
          sameEnvironment(previous)
            ? restyledFrame(previous, inputs, computedWinners, custom, parentFrame)
            : undefined;
        if (restyled) {
          certify(restyled);
          return publishRestyledFrame(element, restyled);
        }
        let substitution: SubstitutionFrame | undefined;
        if (substitutionValues) {
          const baseURL = elementBaseURL(element);
          let inheritedFrame = parentFrame?.substitution;
          if (
            !inheritedFrame &&
            prior &&
            element.parentNode &&
            tree.isElementNode(element.parentNode)
          ) {
            const inheritedValues = new Map(prior._values);
            inheritedValues.set("color", color);
            for (const [name, value] of projected?.block.values ?? [])
              inheritedValues.set(name, value);
            let root = element.parentNode;
            while (root.parentNode && tree.isElementNode(root.parentNode)) root = root.parentNode;
            const rootFrame =
              root === element.parentNode
                ? undefined
                : substitutionFrame(
                    root,
                    undefined,
                    new Map([["font-size", rootFontSize + "px"]]),
                    !!input.isXML,
                    baseURL,
                    registrations,
                  );
            inheritedFrame = substitutionFrame(
              element.parentNode,
              rootFrame,
              inheritedValues,
              !!input.isXML,
              baseURL,
              registrations,
            );
          }
          if (custom) {
            for (const [name, value] of custom.block.values)
              if (!substitutionValues.has(name)) substitutionValues.set(name, value);
          }
          let sheetBases: Map<string, string> | undefined;
          for (const [name, winner] of winners)
            if (winner.base) (sheetBases ??= new Map()).set(name, winner.base);
          substitution = substitutionFrame(
            element,
            inheritedFrame,
            substitutionValues,
            !!input.isXML,
            baseURL,
            registrations,
            // css-substitution supplies the user-agent origin itself.
            inputs.filter((source) => !source.userAgent),
            hasVariableShorthand
              ? new Map(
                  [...winners].flatMap(([name, winner]) =>
                    winner.shorthand ? [[name, winner.shorthand] as const] : [],
                  ),
                )
              : undefined,
            sheetBases,
          );
        }
        const resolver = winningValueResolver(
          computedWinners,
          custom?.block,
          substitution,
          registrations,
        );
        const { resolveValue } = resolver;
        const specifiedScheme = winners.get("color-scheme")?.value;
        const scheme =
          specifiedScheme === undefined ? undefined : resolveValue("color-scheme", specifiedScheme);
        const colorScheme =
          scheme === undefined ||
          scheme === "unset" ||
          scheme === "inherit" ||
          scheme === "revert" ||
          scheme === "revert-layer"
            ? prior?.getPropertyValue("color-scheme") || "normal"
            : scheme === "initial"
              ? "normal"
              : scheme;
        if (!prior) color = systemColor("canvastext", colorScheme) ?? initialColor;
        const specifiedColor = winners.get("color")?.value;
        let resolvedColor =
          specifiedColor === undefined ? undefined : resolveValue("color", specifiedColor);
        const siblingColor =
          resolvedColor !== undefined && /sibling-(?:index|count)\(/i.test(resolvedColor);
        if (siblingColor && resolvedColor) {
          const siblings = element.parentNode?.childNodes.filter(tree.isElementNode) ?? [element];
          // Color syntax has already been validated and contains no string tokens.
          resolvedColor = resolvedColor.replace(
            /\bsibling-(index|count)\(\s*\)/gi,
            (_, kind: string) =>
              String(
                kind.toLowerCase() === "count" ? siblings.length : siblings.indexOf(element) + 1,
              ),
          );
        }
        if (substitution && specifiedColor && usesTypedValueGrammar("color", specifiedColor))
          color = substitution.read("color");
        else
          color = computedTextColor(
            resolvedColor,
            color,
            colorScheme,
            resolvedColor !== specifiedColor,
          );
        const specifiedFontSize = winners.get("font-size")?.value;
        const resolvedFontSize =
          specifiedFontSize === undefined
            ? undefined
            : resolveValue("font-size", specifiedFontSize);
        const computedFontSize = computeFontSize(
          resolvedFontSize,
          fontSize,
          rootFontSize,
          () => (viewport ??= input.viewport()),
        );
        if (computedFontSize !== undefined) fontSize = computedFontSize;
        if (element.parentNode?.nodeName === "#document") rootFontSize = fontSize;
        const layoutValue = (name: string, fallback: string) => {
          const declared = winners.get(name)?.value;
          if (declared === undefined) return fallback;
          const value = resolveValue(name, declared);
          if (value === "inherit") return prior?.getPropertyValue(name) || fallback;
          return value && !/^(?:initial|unset|revert(?:-layer)?)$/.test(value) ? value : fallback;
        };
        let display = layoutValue("display", "inline");
        const rootBox = documentChild && !activePseudo;
        let transformedDisplay: string | undefined;
        if (display.includes("math") && (activePseudo || element.namespaceURI !== html.NS.MATHML))
          transformedDisplay = display = display.includes("block") ? "block" : "inline";
        if (display === "contents") {
          if (rootBox) transformedDisplay = "block";
        } else if (
          /^(?:inline(?:$|[- ])|table-(?:cell|caption|column|row|header|footer)|ruby(?:$|-))/.test(
            display,
          ) &&
          (rootBox ||
            parentFrame?.formattingContainer ||
            /^(?:absolute|fixed)$/.test(layoutValue("position", "static")) ||
            layoutValue("float", "none") !== "none")
        ) {
          const inside = display.replace(/^inline[- ]?/, "");
          transformedDisplay = /^(?:flex|grid|table|list-item)$/.test(inside) ? inside : "block";
        }
        const formattingContainer =
          /^(?:inline[- ])?(?:flex|grid)$/.test(display) ||
          (display === "contents" && !rootBox && parentFrame?.formattingContainer);
        const attributes = {
          transformedDisplay,
          prior,
          custom,
          projected: projected?.block,
          fontSize,
          rootFontSize,
          specifiedFontSize,
          computedFontSize,
          color,
          colorScheme,
          target: role === "target",
        };
        // An independent projection captures its parent values, so chains retain no parent.
        const independent =
          !materializedParent &&
          role === "ancestor" &&
          independentOfParent(computedWinners) &&
          canDeferValues(computedWinners, attributes, viewport, documentBase);
        // Keep at most one retained inheritance recipe along an ancestor chain.
        const partial =
          independent ||
          (!materializedParent &&
            role === "ancestor" &&
            hasVariableShorthand &&
            (!prior || !partialAncestors?.has(prior)) &&
            canDeferValues(computedWinners, attributes, viewport, documentBase));
        const resolved: FrameValues =
          !materializedParent &&
          role === "target" &&
          canDeferValues(computedWinners, attributes, viewport, documentBase)
            ? {
                style: undefined,
                deferred: deferComputedValues(
                  computedWinners,
                  attributes,
                  resolver,
                  viewport,
                  documentBase,
                ),
              }
            : {
                style: resolveDeclaration(
                  computedWinners,
                  attributes,
                  resolver,
                  () => (viewport ??= input.viewport()),
                  () => (documentBase ??= input.baseURL(input.ownerDocument(element))),
                  undefined,
                  independent ? "independent" : partial,
                ),
                deferred: undefined,
              };
        result = resolved.style;
        let characters = 0;
        for (const [name, winner] of computedWinners) {
          characters += name.length;
          characters +=
            typeof winner === "string"
              ? winner.length
              : winner.value.length + (winner.base?.length ?? 0) + (winner.shorthand?.length ?? 0);
        }
        let declarationCharacters = 0;
        if (result)
          for (const [name, value] of result._values)
            declarationCharacters += name.length + value.length;
        const retainedPriorBlock =
          (!result || partial) && projected?.block !== custom?.block ? projected?.block : undefined;
        // Captures retain the parent's declaration and its token block, not its matching inputs.
        characters += result
          ? declarationCharacters
          : (parentFrame?.declarationCharacters ?? 0) + (retainedPriorBlock?.characters ?? 0) * 2;
        let inputCharacters = 0,
          inputUnits = inputs.length;
        for (const source of inputs) {
          inputCharacters += source.base?.length ?? 0;
          inputUnits += source.entries.length;
          for (const entry of source.entries)
            inputCharacters += entry.name.length + entry.value.length;
        }
        let parentValues: Map<string, string> | undefined;
        let parentValueCharacters = 0;
        if (independent && prior) {
          parentValues = new Map();
          for (const [name, winner] of computedWinners) {
            if (typeof winner === "string" || (!inherited.has(name) && !name.startsWith("--")))
              continue;
            const value = prior.getPropertyValue(name);
            parentValues.set(name, value);
            parentValueCharacters += name.length + value.length;
          }
        }
        const parentUnits =
          (parentValues?.size ?? prior?._values.size ?? 0) +
          (retainedPriorBlock?.names.length ?? 0) * 2;
        const parentCharacters =
          (parentValues ? parentValueCharacters : (parentFrame?.declarationCharacters ?? 0)) +
          (retainedPriorBlock?.characters ?? 0) * 2;
        if (partial && result) {
          characters += parentCharacters;
          const captured = parentValues;
          // A later target can retain this private declaration after its original
          // frame is evicted. Charge the captured winners and parent to that target.
          registerAncestorProjection(
            result,
            computedWinners,
            independent
              ? {
                  ...attributes,
                  prior: captured && capturedParentValues(captured),
                }
              : attributes,
            resolver,
            viewport,
            documentBase,
            winners.size + parentUnits,
            characters - declarationCharacters,
            independent,
          );
        }
        const capturedProjection = !result && prior ? partialAncestors?.get(prior) : undefined;
        characters += capturedProjection?.characters ?? 0;
        const units =
          (capturedProjection?.units ?? 0) +
          (partial ? parentUnits : 0) +
          winners.size +
          (result?._values.size ??
            (prior?._values.size ?? 0) + (retainedPriorBlock?.names.length ?? 0) * 2);
        const retainInputs =
          units + inputUnits + (custom?.block.names.length ?? 0) * 2 <= 2048 &&
          characters + inputCharacters + (custom?.block.characters ?? 0) * 2 <= 32768;
        frame = {
          // Both branches list style, then deferred, so the clone starts from one hidden class.
          ...resolved,
          reuse: undefined,
          formattingContainer: formattingContainer ? true : undefined,
          substitution: substitution || undefined,
          staticSubstitution:
            substitution &&
            !environmentSubstitution &&
            !registrations?.size &&
            (!parentFrame?.substitution || parentFrame.staticSubstitution)
              ? true
              : undefined,
          siblingColor: siblingColor || undefined,
          registered: registrations ? true : undefined,
          inputs: retainInputs ? inputs : undefined,
          userAgentFocus: userAgentFocus ? true : undefined,
          winners: computedWinners,
          id: ++frameIds,
          parent: parentFrame?.id,
          documentChild,
          fontSize,
          rootFontSize,
          color,
          viewport: viewport && { ...viewport },
          baseURL: documentBase,
          focusRevision: undefined,
          custom: custom || undefined,
          family: undefined,
          transparent: undefined,
          resolution: resolved.deferred ? attributes : undefined,
          declarationCharacters,
          units: units + (retainInputs ? inputUnits : 0),
          characters: characters + (retainInputs ? inputCharacters : 0),
          owner: undefined,
        };
        certify(frame);
        if (!activePseudo) rememberComputedFrame(element, role, frame);
        if (shape && frame.inputs)
          rememberSiblingFrame(
            parentFrame!.family ?? parentFrame!,
            role,
            shape,
            frame,
            frame.inputs,
          );
        const owner = frame.owner;
        if (frame.deferred && owner) frame.deferred.retained = owner;
        if (role === "target") return computedFrameView(frame);
        if (displays) displays.set(element, result?._values.get("display") === "none");
      }
    }
    if (result) {
      result._global = declarationGlobals;
      return computedView(result);
    }
    const computed = declaration();
    {
      if (isSerializedRGB(color)) computed._setProperty("color", color, "");
      else computed.setProperty("color", color);
    }
    return finishComputedStyle(computed);
  }

  return {
    closeComputed: () => views().closeComputed(),
    StyleSheet,
    css,
    CSSStyleSheet,
    get CSSRule() {
      return ruleInterfaces().CSSRule;
    },
    get CSSRuleList() {
      return ruleInterfaces().CSSRuleList;
    },
    get CSSStyleRule() {
      return ruleInterfaces().CSSStyleRule;
    },
    get CSSNestedDeclarations() {
      return ruleInterfaces().CSSNestedDeclarations;
    },
    get CSSImportRule() {
      return ruleInterfaces().CSSImportRule;
    },
    get CSSMediaRule() {
      return ruleInterfaces().CSSMediaRule;
    },
    get CSSSupportsRule() {
      return ruleInterfaces().CSSSupportsRule;
    },
    get CSSContainerRule() {
      return ruleInterfaces().CSSContainerRule;
    },
    get CSSScopeRule() {
      return ruleInterfaces().CSSScopeRule;
    },
    get CSSGroupingRule() {
      return ruleInterfaces().CSSGroupingRule;
    },
    get CSSConditionRule() {
      return ruleInterfaces().CSSConditionRule;
    },
    get CSSFontFaceRule() {
      return ruleInterfaces().CSSFontFaceRule;
    },
    get CSSFontFeatureValuesRule() {
      return ruleInterfaces().CSSFontFeatureValuesRule;
    },
    get CSSFontFaceDescriptors() {
      return descriptorRules().fontFaceDescriptors();
    },
    get CSSViewTransitionRule() {
      return ruleInterfaces().CSSViewTransitionRule;
    },
    get CSSFontPaletteValuesRule() {
      return ruleInterfaces().CSSFontPaletteValuesRule;
    },
    get CSSFunctionRule() {
      return ruleInterfaces().CSSFunctionRule;
    },
    get CSSFunctionDeclarations() {
      return descriptorRules().functionInterfaces().CSSFunctionDeclarations;
    },
    get CSSFunctionDescriptors() {
      return descriptorRules().functionInterfaces().CSSFunctionDescriptors;
    },
    get CSSPositionTryRule() {
      return ruleInterfaces().CSSPositionTryRule;
    },
    get CSSPositionTryDescriptors() {
      return views().CSSPositionTryDescriptors;
    },
    get CSSPropertyRule() {
      return ruleInterfaces().CSSPropertyRule;
    },
    get CSSNamespaceRule() {
      return ruleInterfaces().CSSNamespaceRule;
    },
    get CSSCounterStyleRule() {
      return ruleInterfaces().CSSCounterStyleRule;
    },
    get CSSKeyframesRule() {
      return ruleInterfaces().CSSKeyframesRule;
    },
    get CSSKeyframeRule() {
      return ruleInterfaces().CSSKeyframeRule;
    },
    get CSSMarginDescriptors() {
      return descriptorRules().pageInterfaces().CSSMarginDescriptors;
    },
    get CSSPageDescriptors() {
      return descriptorRules().pageInterfaces().CSSPageDescriptors;
    },
    get CSSMarginRule() {
      return ruleInterfaces().CSSMarginRule;
    },
    get CSSPageRule() {
      return ruleInterfaces().CSSPageRule;
    },
    get CSSLayerStatementRule() {
      return ruleInterfaces().CSSLayerStatementRule;
    },
    get CSSStartingStyleRule() {
      return ruleInterfaces().CSSStartingStyleRule;
    },
    get CSSLayerBlockRule() {
      return ruleInterfaces().CSSLayerBlockRule;
    },
    get CSSStyleDeclaration() {
      return views().CSSStyleDeclaration;
    },
    get CSSStyleProperties() {
      return views().CSSStyleProperties;
    },
    MediaList,
    syncSheetMedia,
    invalidateSheetMembership,
    observes,
    adopted: (root: Raw.ParentNode) => adoption(root).view,
    setAdopted,
    applySheet,
    applyInline,
    captureInlineBase: inlineStyle,
    exposeSheet,
    inlineStyle: publicInlineStyle,
    computedStyle,
    computedPseudoTarget,
    pseudoStyle(node: Raw.Element, root: Raw.ParentNode, pseudo: string) {
      return computeStyle(node, root, collect(root), undefined, undefined, pseudo);
    },
    liveView(
      node: Raw.Element,
      read: () => PublicDeclaration | undefined,
      pseudo: string | null | undefined,
      eligible: () => boolean,
    ) {
      if (pseudo !== undefined)
        return views().liveView(
          () => (eligible() ? read() : undefined),
          () => pseudo !== null && input.isConnected(node) && eligible(),
        );
      let frame: ComputedFrame | undefined;
      let snapshot: PublicDeclaration | undefined;
      return views().liveView(
        () => {
          if (!eligible()) return;
          const revision = input.styleRevision(input.document);
          pollDisabledSheets();
          if (snapshot && completedFrame(frame, node, revision)) return snapshot;
          // A completed document frame proves the element is still where read() found it: moving
          // it, or installing a shadow root above it, advances the revision. So a fresh view of an
          // unchanged element takes computedStyle's first answer without re-deriving its scope.
          const frames = computedFrames.get(node);
          const known = frames?.target;
          if (completedFrame(known, node, revision)) {
            frame = known;
            return (snapshot = computedFrameView(known));
          }
          // Likewise a user-agent snapshot stored at this revision, under computedStyle's own checks.
          const publish =
            !frames?.ancestor && userAgentRevision === revision
              ? userAgentSnapshots?.get(node)
              : undefined;
          if (
            publish &&
            !scriptRegistrations &&
            !input.isXML &&
            !collect().length &&
            !adopted.get(input.document)?.values.length &&
            !registeringTrees(input.document) &&
            !input.statePseudos["focus-visible"]?.(node)
          ) {
            frame = undefined;
            return (snapshot = publish());
          }
          snapshot = read();
          frame = snapshot ? computedFrames.get(node)?.target : undefined;
          return snapshot;
        },
        () => input.isConnected(node) && eligible(),
      );
    },
    focusDisplayCheck,
    removeLinkedSheet(node: Raw.Element): void {
      if (sheets.delete(node)) linkedSheetChanged();
    },
    sheet: (node: Raw.Element) => sheets.get(node)?.sheet ?? null,
    StyleSheetList,
    list,
    initialize() {
      collect();
    },
  };
}
