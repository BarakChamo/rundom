// Evaluates CSS feature queries with the pinned jsdom grammar, which declarations and stylesheets also use.
import { remembered } from "./bounded-cache.js";
import { directSpecifiedValue } from "./css-direct-values.js";
import { ownedString } from "./owned-string.js";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

type Grammar = {
  parseGrammar(text: string, grammar: string, global: object): unknown;
  parseDeclarationValue(value: string, property: string, context: object): unknown;
};
function grammar(): Grammar {
  return require("rundom-css-reference/lib/jsdom/living/css/parse/parser.js");
}
function isFailure(value: unknown): boolean {
  const values: {
    isFailure(value: unknown): boolean;
  } = require("rundom-css-reference/lib/jsdom/living/css/values/value.js");
  return values.isFailure(value);
}

let ruleContext: object | undefined;
const declarations = new Map<string, boolean>();
function supportedDeclaration(property: string, value: string): boolean {
  if (directSpecifiedValue(property, value) !== undefined) return true;
  if (property.length + value.length > 1024) return parsesDeclaration(property, value);
  return remembered(declarations, `${property.length}:${property}${value}`, 256, () =>
    parsesDeclaration(property, value),
  );
}
function parsesDeclaration(property: string, value: string): boolean {
  const {
    createVirtualContext,
  }: {
    createVirtualContext(global: object, rule: string): object;
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/context.js");
  ruleContext ??= createVirtualContext(globalThis, "@style");
  return !isFailure(grammar().parseDeclarationValue(value, property, ruleContext));
}

type Condition = { conditionText: string; matches: boolean };
const conditions = new Map<string, Condition | null>();

/** Parses a stylesheet's `@supports` prelude; an invalid one drops its rule. */
export function readSupportsCondition(text: string): Condition | undefined {
  const condition = remembered(conditions, text, 256, () => {
    const parsed = grammar().parseGrammar(text, "<supports-condition>", globalThis);
    if (isFailure(parsed)) return null;
    const evaluate: (
      condition: unknown,
      global: object,
    ) => boolean = require("rundom-css-reference/lib/jsdom/living/css/match/support.js");
    const {
      serializeComponentValue,
    }: {
      serializeComponentValue(value: unknown): string;
    } = require("rundom-css-reference/lib/jsdom/living/css/serialize.js");
    return {
      conditionText: serializeComponentValue(parsed),
      matches: evaluate(parsed, globalThis),
    };
  });
  return condition ?? undefined;
}

/** Creates the Window CSS namespace and shares its condition evaluator with CSS imports. */
export function createCSSNamespace(register: (definition: unknown) => void) {
  const namespace = {
    registerProperty(definition: unknown): void {
      if (!arguments.length) throw new TypeError("A property definition is required");
      register(definition);
    },
    supports(conditionOrProperty: string, value?: string): boolean {
      if (arguments.length === 0) throw new TypeError("A CSS condition or property is required");
      const source = ownedString(`${conditionOrProperty}`);
      return arguments.length > 1
        ? supportedDeclaration(source, ownedString(`${value}`))
        : (readSupportsCondition(`(${source})`)?.matches ?? false);
    },
    escape(value: string): string {
      if (arguments.length === 0) throw new TypeError("A CSS identifier is required");
      const { ident }: typeof import("css-tree") = require("./css-runtime.cjs").cssTree;
      return ident.encode(`${value}`);
    },
  };
  Object.defineProperty(namespace, Symbol.toStringTag, { value: "CSS", configurable: true });
  return namespace;
}
