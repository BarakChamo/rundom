// Publishes one Window's XPathEvaluator, XPathExpression and XPathResult over the XPath engine.
// Argument conversion, errors and results follow jsdom 31.3.0's bindings and lib/jsdom/living/xpath
// (MIT License, Copyright (c) 2010 Elijah Insua and jsdom contributors).
import {
  compile,
  evaluate,
  XPathError,
  type Expression,
  type XPathTree,
  type XPathValue,
} from "./xpath-engine.js";

const resultTypes = {
  ANY_TYPE: 0,
  NUMBER_TYPE: 1,
  STRING_TYPE: 2,
  BOOLEAN_TYPE: 3,
  UNORDERED_NODE_ITERATOR_TYPE: 4,
  ORDERED_NODE_ITERATOR_TYPE: 5,
  UNORDERED_NODE_SNAPSHOT_TYPE: 6,
  ORDERED_NODE_SNAPSHOT_TYPE: 7,
  ANY_UNORDERED_NODE_TYPE: 8,
  FIRST_ORDERED_NODE_TYPE: 9,
} as const;
// Only the scalar result types request a conversion; node-set types share one node set.
const conversions = ["any", "number", "string", "boolean"] as const;
const naturalTypes = new Map([
  ["number", 1],
  ["string", 2],
  ["boolean", 3],
]);

/** Web IDL `unsigned short`: modulo 2^16, with NaN and infinities as 0. */
function unsignedShort(value: number): number {
  // Unary plus throws for a Symbol or BigInt, as Web IDL's ToNumber does.
  return (+value >>> 0) & 0xffff;
}

/** A callback, or an object whose `lookupNamespaceURI` maps a prefix to a namespace. */
export type XPathNSResolver =
  | ((prefix: string) => string | null)
  | { lookupNamespaceURI: (prefix: string) => string | null };

/**
 * Creates the DOM XPath interfaces of one Window.
 *
 * @param input.tree - DOM access for the engine over private records; an attribute has one too.
 * @param input.record - The private record of a public node.
 * @param input.wrap - The public node of a record, called only for nodes a result hands out.
 * @param input.observeVersion - Reads the mutation version of a node's document, which
 * invalidates node iterators.
 * @param input.reportResolverError - Reports an exception thrown by a namespace resolver, which
 * then resolves to null as in jsdom.
 * @returns The interface classes and the operations Document shares with XPathEvaluator, whose
 * argument errors name `label`.
 */
export function createXPath<Node extends object, Record extends object>(input: {
  Exception: typeof DOMException;
  tree: XPathTree<Record>;
  record: (node: Node) => Record;
  wrap: (record: Record) => Node;
  isNode: (value: unknown) => value is Node;
  observeVersion: (node: Node) => () => number;
  reportResolverError: (resolver: object, error: unknown) => void;
  makeTypeError: (message: string) => TypeError;
}) {
  const key = Symbol();
  const { Exception, makeTypeError } = input;

  function requireArguments(count: number, required: number, operation: string): void {
    if (count < required)
      throw makeTypeError(
        `Failed to execute ${operation}: ${required} argument${required === 1 ? "" : "s"} required, but only ${count} present.`,
      );
  }
  function toNode(value: unknown, context: string): Node {
    if (!input.isNode(value)) throw makeTypeError(`${context} is not of type 'Node'.`);
    return value;
  }
  function checkResult(value: unknown, context: string): void {
    if (value != null && !(value instanceof XPathResult))
      throw makeTypeError(`${context} is not of type 'XPathResult'.`);
  }

  function translateErrors<T>(operation: () => T): T {
    try {
      return operation();
    } catch (error) {
      if (error instanceof XPathError) throw new Exception(error.message, error.name);
      throw error;
    }
  }

  function checkResolver(resolver: unknown, context: string): void {
    if (resolver != null && typeof resolver !== "object" && typeof resolver !== "function")
      throw makeTypeError(`${context} is not an object.`);
  }

  function compileExpression(source: string, resolver: unknown, context: string): Expression {
    checkResolver(resolver, context);
    function resolvePrefix(prefix: string): string | null {
      if (resolver == null) return null;
      try {
        const callback: unknown =
          typeof resolver === "function" ? resolver : Reflect.get(resolver, "lookupNamespaceURI");
        if (typeof callback !== "function")
          throw makeTypeError(`${context} does not correctly implement XPathNSResolver.`);
        const value: unknown = Reflect.apply(
          callback,
          typeof resolver === "function" ? undefined : resolver,
          [prefix],
        );
        if (value == null) return null;
        if (typeof value === "symbol")
          throw makeTypeError(`${context} is a symbol, which cannot be converted to a string.`);
        return String(value);
      } catch (error) {
        // Report exceptions from the callback separately from the resulting `NamespaceError`.
        input.reportResolverError(resolver, error);
        return null;
      }
    }
    return translateErrors(() => compile(source, resolvePrefix));
  }

  function evaluateCompiled(compiled: Expression, node: Node, type: number): XPathResult {
    const context = input.record(node);
    const nodeType = input.tree.nodeType(context);
    if (nodeType === 10 || nodeType === 11)
      throw new Exception("Unsupported XPath context node.", "NotSupportedError");
    const conversion = conversions[type] ?? "any";
    const value = translateErrors(() => evaluate(compiled, context, input.tree, conversion));
    return new XPathResult(key, type, value, node);
  }

  class XPathResult {
    declare static readonly ANY_TYPE: 0;
    declare static readonly NUMBER_TYPE: 1;
    declare static readonly STRING_TYPE: 2;
    declare static readonly BOOLEAN_TYPE: 3;
    declare static readonly UNORDERED_NODE_ITERATOR_TYPE: 4;
    declare static readonly ORDERED_NODE_ITERATOR_TYPE: 5;
    declare static readonly UNORDERED_NODE_SNAPSHOT_TYPE: 6;
    declare static readonly ORDERED_NODE_SNAPSHOT_TYPE: 7;
    declare static readonly ANY_UNORDERED_NODE_TYPE: 8;
    declare static readonly FIRST_ORDERED_NODE_TYPE: 9;
    declare readonly ANY_TYPE: 0;
    declare readonly NUMBER_TYPE: 1;
    declare readonly STRING_TYPE: 2;
    declare readonly BOOLEAN_TYPE: 3;
    declare readonly UNORDERED_NODE_ITERATOR_TYPE: 4;
    declare readonly ORDERED_NODE_ITERATOR_TYPE: 5;
    declare readonly UNORDERED_NODE_SNAPSHOT_TYPE: 6;
    declare readonly ORDERED_NODE_SNAPSHOT_TYPE: 7;
    declare readonly ANY_UNORDERED_NODE_TYPE: 8;
    declare readonly FIRST_ORDERED_NODE_TYPE: 9;

    readonly #type: number;
    readonly #nodes: Record[] = [];
    readonly #scalar: number | string | boolean = 0;
    #index = 0;
    readonly #version: (() => number) | undefined;
    readonly #initialVersion: number | undefined;

    constructor(token: symbol, type: number, value: XPathValue<Record>, node: Node) {
      if (token !== key) throw makeTypeError("Illegal constructor");
      if (type > 9) throw new Exception("Unsupported XPath result type.", "NotSupportedError");
      const resultType = type === 0 ? (naturalTypes.get(typeof value) ?? 4) : type;
      if (resultType >= 4) {
        if (!Array.isArray(value))
          throw makeTypeError("The XPath expression did not evaluate to a node set.");
        this.#nodes = value;
      } else if (!Array.isArray(value)) {
        this.#scalar = value;
      }
      this.#type = resultType;
      if (resultType === 4 || resultType === 5) {
        this.#version = input.observeVersion(node);
        this.#initialVersion = this.#version();
      }
    }

    #check(first: number, second = first): void {
      if (this.#type !== first && this.#type !== second)
        throw makeTypeError("The requested operation is incompatible with the XPath result type.");
    }

    #publicNode(index: number): Node | null {
      const record = this.#nodes[index];
      return record === undefined ? null : input.wrap(record);
    }

    get resultType(): number {
      return this.#type;
    }
    get numberValue(): number {
      this.#check(1);
      return Number(this.#scalar);
    }
    get stringValue(): string {
      this.#check(2);
      return String(this.#scalar);
    }
    get booleanValue(): boolean {
      this.#check(3);
      return Boolean(this.#scalar);
    }
    get singleNodeValue(): Node | null {
      this.#check(8, 9);
      return this.#publicNode(0);
    }
    get invalidIteratorState(): boolean {
      return this.#version !== undefined && this.#version() !== this.#initialVersion;
    }
    get snapshotLength(): number {
      this.#check(6, 7);
      return this.#nodes.length;
    }
    iterateNext(): Node | null {
      this.#check(4, 5);
      if (this.invalidIteratorState)
        throw new Exception("The document has been mutated.", "InvalidStateError");
      return this.#publicNode(this.#index++);
    }
    snapshotItem(index: number): Node | null {
      this.#check(6, 7);
      requireArguments(arguments.length, 1, "'snapshotItem' on 'XPathResult'");
      return this.#publicNode(+index >>> 0);
    }
  }
  for (const [name, value] of Object.entries(resultTypes)) {
    const descriptor = { value, enumerable: true };
    Object.defineProperty(XPathResult, name, descriptor);
    Object.defineProperty(XPathResult.prototype, name, descriptor);
  }

  class XPathExpression {
    readonly #compiled: Expression;
    constructor(token: symbol, compiled: Expression) {
      if (token !== key) throw makeTypeError("Illegal constructor");
      this.#compiled = compiled;
    }
    evaluate(contextNode: Node, type = 0, result: XPathResult | null = null): XPathResult {
      const operation = "'evaluate' on 'XPathExpression'";
      requireArguments(arguments.length, 1, operation);
      const node = toNode(contextNode, `Failed to execute ${operation}: parameter 1`);
      const resultType = unsignedShort(type);
      checkResult(result, `Failed to execute ${operation}: parameter 3`);
      return evaluateCompiled(this.#compiled, node, resultType);
    }
  }

  /**
   * The XPathEvaluatorBase operations Document shares; `label` names the interface and `count`
   * is the caller's argument count, for argument errors.
   */
  const operations = {
    createExpression(
      label: string,
      count: number,
      expression: string,
      resolver: XPathNSResolver | null,
    ): XPathExpression {
      const operation = `'createExpression' on '${label}'`;
      requireArguments(count, 1, operation);
      const source = String(expression);
      const context = `Failed to execute ${operation}: parameter 2`;
      return new XPathExpression(key, compileExpression(source, resolver, context));
    },
    createNSResolver(label: string, count: number, nodeResolver: Node): Node {
      const operation = `'createNSResolver' on '${label}'`;
      requireArguments(count, 1, operation);
      return toNode(nodeResolver, `Failed to execute ${operation}: parameter 1`);
    },
    evaluate(
      label: string,
      count: number,
      expression: string,
      contextNode: Node,
      resolver: XPathNSResolver | null,
      type: number,
      result: XPathResult | null,
    ): XPathResult {
      const operation = `'evaluate' on '${label}'`;
      requireArguments(count, 2, operation);
      const source = String(expression);
      const node = toNode(contextNode, `Failed to execute ${operation}: parameter 2`);
      const context = `Failed to execute ${operation}: parameter 3`;
      checkResolver(resolver, context);
      const resultType = unsignedShort(type);
      checkResult(result, `Failed to execute ${operation}: parameter 5`);
      return evaluateCompiled(compileExpression(source, resolver, context), node, resultType);
    },
  };

  // Defaulted parameters keep each operation's `length` at its required argument count.
  class XPathEvaluator {
    createExpression(expression: string, resolver: XPathNSResolver | null = null): XPathExpression {
      return operations.createExpression("XPathEvaluator", arguments.length, expression, resolver);
    }
    createNSResolver(nodeResolver: Node): Node {
      return operations.createNSResolver("XPathEvaluator", arguments.length, nodeResolver);
    }
    evaluate(
      expression: string,
      contextNode: Node,
      resolver: XPathNSResolver | null = null,
      type = 0,
      result: XPathResult | null = null,
    ): XPathResult {
      const count = arguments.length;
      return operations.evaluate(
        "XPathEvaluator",
        count,
        expression,
        contextNode,
        resolver,
        type,
        result,
      );
    }
  }

  // Generated jsdom interfaces have no required constructor arguments and a data toStringTag.
  for (const [name, constructor] of [
    ["XPathEvaluator", XPathEvaluator],
    ["XPathExpression", XPathExpression],
    ["XPathResult", XPathResult],
  ] as const) {
    Object.defineProperty(constructor, "length", { value: 0 });
    Object.defineProperty(constructor.prototype, Symbol.toStringTag, {
      value: name,
      configurable: true,
    });
  }
  return { XPathEvaluator, XPathExpression, XPathResult, operations };
}
