// Compares Window identity with the installed jsdom, so a cheaper or lazier Window build cannot change which constructors, prototypes and functions belong to which Window, or what reflection and Vitest's global copy observe.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Implementation = typeof JSDOM;

const implementations: Readonly<Record<"rundom" | "jsdom", Implementation>> = {
  rundom: JSDOM,
  jsdom: reference.JSDOM,
};
const modes = [
  ["host", { url: "https://example.test/" }],
  ["vm", { url: "https://example.test/", runScripts: "dangerously" }],
] as const;

/** Interfaces both implementations expose as data properties in every mode. */
const dataInterfaces = [
  "EventTarget",
  "Node",
  "Element",
  "HTMLElement",
  "HTMLDivElement",
  "HTMLParagraphElement",
  "HTMLSpanElement",
  "HTMLInputElement",
  "HTMLAnchorElement",
  "HTMLFormElement",
  "HTMLButtonElement",
  "SVGElement",
  "CharacterData",
  "Text",
  "Comment",
  "Document",
  "DocumentFragment",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "KeyboardEvent",
  "FocusEvent",
  "Range",
  "DOMParser",
  "NodeList",
  "HTMLCollection",
] as const;

/** Known differences from jsdom 31.3.0; a new entry means the Window build changed what reflection sees. */
const sharedOnlyInRunDOM = ["Blob", "File", "Headers", "URLSearchParams"];
const keysOnlyInRunDOM = [
  "CustomStateSet",
  "DataTransfer",
  "DataTransferItem",
  "DataTransferItemList",
  "FormDataEvent",
  "MessageChannel",
  "MessagePort",
  "PerformanceEntry",
  "PerformanceObserver",
  "PerformanceObserverEntryList",
  "PerformanceResourceTiming",
  "ReadableStream",
  "TextDecoderStream",
  "TextEncoderStream",
  "TransformStream",
  "WritableStream",
  // jsdom 31.3.0 gap, not yet ported: jsdom dropped XPathException.
  "XPathException",
  "oncommand",
  "onpagereveal",
  "onpageswap",
  "onselectionchange",
  "onselectstart",
];
// jsdom's underscore-prefixed implementation members are excluded before comparing.
const keysOnlyInJsdom = [
  "CSSFontPaletteValuesRule",
  "CSSPseudoElement",
  // jsdom 31.3.0 gap, not yet ported: the geometry interfaces and matchMedia.
  "DOMMatrix",
  "DOMMatrixReadOnly",
  "DOMPoint",
  "DOMPointReadOnly",
  "DOMQuad",
  "DOMRectList",
  "WebKitCSSMatrix",
  "captureEvents",
  "matchMedia",
  "releaseEvents",
  "reportError",
];
// RunDOM builds these on first read, so their bindings are accessors where jsdom has data.
const accessorOnlyInRunDOM = [
  "AbortController",
  "AbortSignal",
  "Blob",
  "CSS",
  "CSSConditionRule",
  "CSSContainerRule",
  "CSSCounterStyleRule",
  "CSSFontFaceDescriptors",
  "CSSFontFaceRule",
  "CSSFontFeatureValuesRule",
  "CSSFunctionDeclarations",
  "CSSFunctionDescriptors",
  "CSSFunctionRule",
  "CSSGroupingRule",
  "CSSImportRule",
  "CSSKeyframeRule",
  "CSSKeyframesRule",
  "CSSLayerBlockRule",
  "CSSLayerStatementRule",
  "CSSMarginDescriptors",
  "CSSMarginRule",
  "CSSMediaRule",
  "CSSNamespaceRule",
  "CSSNestedDeclarations",
  "CSSPageDescriptors",
  "CSSPageRule",
  "CSSPositionTryDescriptors",
  "CSSPositionTryRule",
  "CSSPropertyRule",
  "CSSRule",
  "CSSRuleList",
  "CSSScopeRule",
  "CSSStartingStyleRule",
  "CSSStyleDeclaration",
  "CSSStyleProperties",
  "CSSStyleRule",
  "CSSStyleSheet",
  "CSSSupportsRule",
  "CSSViewTransitionRule",
  "ElementInternals",
  "File",
  "FileList",
  "FileReader",
  "FormData",
  "Headers",
  "History",
  "Location",
  "MediaList",
  "MimeType",
  "MimeTypeArray",
  "MutationObserver",
  "MutationRecord",
  "NodeFilter",
  "NodeIterator",
  "Plugin",
  "PluginArray",
  "ProgressEvent",
  "Storage",
  "StyleSheet",
  "StyleSheetList",
  "TreeWalker",
  "URL",
  "WebSocket",
  "XMLHttpRequest",
  "XMLHttpRequestEventTarget",
  "XMLHttpRequestUpload",
  "XPathEvaluator",
  "XPathExpression",
  "XPathResult",
  "console",
  "name",
];
const prototypeTagsDifferingFromJsdom = [
  "CSSConditionRule",
  "CSSGroupingRule",
  "CSSImportRule",
  "CSSMediaRule",
  "CSSRule",
  "CSSStyleRule",
  "CSSSupportsRule",
  "CustomElementRegistry",
  "DOMImplementation",
  "ErrorEvent",
  "EventTarget",
  "History",
  "MediaList",
  "MutationObserver",
  "StyleSheet",
  "XPathEvaluator",
  "XPathExpression",
];

/** Runs `read` on two fresh Windows of one implementation and closes them. */
function withWindows<T>(
  Implementation: Implementation,
  options: object,
  read: (first: Window, second: Window) => T,
): T {
  const first = new Implementation("<!doctype html><body><p id=p>text</p></body>", options).window;
  const second = new Implementation("<!doctype html><body><p id=p>text</p></body>", options).window;
  try {
    return read(first, second);
  } finally {
    first.close();
    second.close();
  }
}

/** Runs `read` for both implementations and returns RunDOM's and jsdom's answers. */
function both<T>(options: object, read: (first: Window, second: Window) => T): [T, T] {
  return [
    withWindows(implementations.rundom, options, read),
    withWindows(implementations.jsdom, options, read),
  ];
}

function binding(window: Window, name: string): unknown {
  return Reflect.get(window, name);
}

function constructorOf(window: Window, name: string): { prototype: object } & Function {
  const value = binding(window, name);
  if (typeof value !== "function") throw new Error(`Missing interface ${name}`);
  return value as { prototype: object } & Function;
}

function isInterfaceName(window: Window, name: string): boolean {
  return /^[A-Z]/.test(name) && typeof binding(window, name) === "function";
}

function descriptorShape(window: Window, name: PropertyKey): string {
  const descriptor = Object.getOwnPropertyDescriptor(window, name);
  if (!descriptor) return "absent";
  const flags = `${descriptor.enumerable ? "e" : "-"}${descriptor.configurable ? "c" : "-"}`;
  return "value" in descriptor
    ? `data ${flags}${descriptor.writable ? "w" : "-"}`
    : `accessor ${flags}${descriptor.set ? "s" : "-"}`;
}

/** Instances of several kinds from one Window, for instanceof checks against both Windows. */
function samples(window: Window): Record<string, object> {
  const document = window.document;
  return {
    div: document.createElement("div"),
    p: document.querySelector("#p")!,
    input: document.createElement("input"),
    a: document.createElement("a"),
    svg: document.createElementNS("http://www.w3.org/2000/svg", "svg"),
    text: document.createTextNode("t"),
    comment: document.createComment("c"),
    document,
    fragment: document.createDocumentFragment(),
    event: new window.Event("x"),
    custom: new window.CustomEvent("x"),
  };
}

function instanceMatrix(first: Window, second: Window): string[] {
  const rows: string[] = [];
  for (const [kind, value] of Object.entries(samples(first)))
    for (const name of dataInterfaces) {
      const own = value instanceof constructorOf(first, name);
      const foreign = value instanceof constructorOf(second, name);
      rows.push(`${kind} ${name} ${own} ${foreign}`);
    }
  return rows;
}

/** A seeded generator, so both implementations take the same random path. */
function random(seed: number): (limit: number) => number {
  // mulberry32: unlike a plain LCG, its low bits do not cycle with a short period.
  let state = seed >>> 0;
  return (limit) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
  };
}

const tags = ["div", "p", "span", "input", "a", "form", "button"];
const members = ["appendChild", "querySelector", "getAttribute", "addEventListener", "click"];

/** Interleaves reflection, reads, node creation and instanceof in a seeded order and logs answers. */
function accessLog(window: Window, seed: number): string[] {
  const next = random(seed);
  const log: string[] = [];
  const firstRead = new Map<string, unknown>();
  for (let step = 0; step < 40; step++) {
    const name = dataInterfaces[next(dataInterfaces.length)]!;
    const operation = next(5);
    if (operation === 0) log.push(`describe ${name} ${descriptorShape(window, name)}`);
    else if (operation === 1) {
      const value = binding(window, name);
      if (!firstRead.has(name)) firstRead.set(name, value);
      log.push(`read ${name} ${typeof value} ${firstRead.get(name) === value}`);
    } else if (operation === 2) {
      const element = window.document.createElement(tags[next(tags.length)]!);
      log.push(
        `create ${Object.prototype.toString.call(element)} ${name} ${element instanceof constructorOf(window, name)}`,
      );
    } else if (operation === 3) {
      const member = members[next(members.length)]!;
      log.push(
        `member ${name}.${member} ${typeof Reflect.get(constructorOf(window, name).prototype, member)}`,
      );
    } else log.push(`keys ${Object.keys(window).includes(name)} ${name in window}`);
  }
  return log;
}

/** Mirrors Vitest's populateGlobal with bindFunctions: one read of every key, getters on the target. */
function copyGlobals(window: Window): Record<string, unknown> {
  const target: Record<string, unknown> = {};
  for (const key of Object.getOwnPropertyNames(window)) {
    if (key === "window" || key === "self" || key === "top" || key === "parent") continue;
    const value = binding(window, key);
    const bound =
      typeof value === "function" && key[0] !== key[0]!.toUpperCase()
        ? value.bind(window)
        : undefined;
    Object.defineProperty(target, key, {
      get: () => bound ?? binding(window, key),
      configurable: true,
    });
  }
  return target;
}

describe("Window identity against jsdom", () => {
  for (const [label, options] of modes) {
    it(`gives each ${label} Window its own interface constructors and prototypes`, () => {
      // Given: two Windows of each implementation.
      // When: every interface binding of the first is compared with the second's.
      const [ours, theirs] = both(options, (first, second) =>
        Object.getOwnPropertyNames(first)
          .filter((name) => isInterfaceName(first, name))
          .map((name) => {
            const a = constructorOf(first, name);
            const b = constructorOf(second, name);
            return [
              name,
              `${a === b} ${a.prototype !== undefined && a.prototype === b.prototype}`,
            ] as const;
          }),
      );
      // Then: sharing matches jsdom except the known module-shared classes.
      const reference = new Map(theirs);
      const differing = ours
        .filter(([name, facts]) => reference.has(name) && reference.get(name) !== facts)
        .map(([name]) => name);
      expect(differing.toSorted()).toEqual(sharedOnlyInRunDOM);
      for (const name of dataInterfaces) expect(new Map(ours).get(name), name).toBe("false false");
    });

    it(`answers instanceof within and across ${label} Windows like jsdom`, () => {
      // Given: nodes and events of several kinds created in the first Window.
      // When: each is tested against the same interface of both Windows.
      const [ours, theirs] = both(options, instanceMatrix);
      // Then: every answer matches jsdom.
      expect(ours).toEqual(theirs);
    });
  }

  it("keeps prototype expandos and replaced methods inside their own Window", () => {
    // Given: an expando on one Window's HTMLElement.prototype and a replaced Element method.
    // When: elements of both Windows read them.
    const [ours, theirs] = both(modes[0][1], (first, second) => {
      const firstElement = constructorOf(first, "HTMLElement").prototype as Record<string, unknown>;
      firstElement.expando = "first";
      const firstBase = constructorOf(first, "Element").prototype as Record<string, unknown>;
      firstBase.getAttribute = () => "patched";
      const own = first.document.createElement("p") as unknown as Record<string, unknown>;
      const foreign = second.document.createElement("p") as unknown as Record<string, unknown>;
      return [
        own.expando,
        foreign.expando,
        "expando" in foreign,
        Reflect.get(first.document.body!, "expando"),
        first.document.querySelector("#p")!.getAttribute("id"),
        second.document.querySelector("#p")!.getAttribute("id"),
        // Class members are per-Window functions in both implementations.
        ...members.map(
          (member) =>
            Reflect.get(constructorOf(first, "HTMLElement").prototype, member) ===
            Reflect.get(constructorOf(second, "HTMLElement").prototype, member),
        ),
        Object.getOwnPropertyDescriptor(constructorOf(first, "Node").prototype, "nodeType")!.get ===
          Object.getOwnPropertyDescriptor(constructorOf(second, "Node").prototype, "nodeType")!.get,
      ];
    });
    // Then: nothing leaks to the other Window, as in jsdom.
    expect(ours).toEqual(theirs);
    expect(ours.slice(0, 6)).toEqual(["first", undefined, false, "first", "patched", "p"]);
  });

  for (const [label, options] of modes)
    it(`differs from jsdom's ${label} Window keys and descriptor shapes only where known`, () => {
      // Given: one Window of each implementation.
      // When: their own keys and the descriptors of shared keys are reflected.
      const [ours, theirs] = both(options, (first) =>
        Object.getOwnPropertyNames(first)
          .filter((name) => !name.startsWith("_"))
          .map((name) => [name, descriptorShape(first, name)] as const),
      );
      const reference = new Map(theirs);
      const own = new Map(ours);
      // Then: only the known keys are missing on either side.
      const intrinsic = new Set(
        withWindows(implementations.jsdom, { runScripts: "dangerously" }, (first) =>
          Object.getOwnPropertyNames(first),
        ),
      );
      expect([...own.keys()].filter((name) => !reference.has(name)).toSorted()).toEqual(
        label === "vm" ? keysOnlyInRunDOM : keysOnlyInRunDOM.filter((name) => !intrinsic.has(name)),
      );
      expect([...reference.keys()].filter((name) => !own.has(name)).toSorted()).toEqual(
        keysOnlyInJsdom,
      );
      // And: shared keys differ in shape only for the bindings RunDOM builds on first read.
      const differing = ours
        .filter(([name, shape]) => reference.has(name) && reference.get(name) !== shape)
        .map(([name]) => name);
      expect(differing.toSorted()).toEqual(accessorOnlyInRunDOM);
      for (const name of dataInterfaces) expect(own.get(name), name).toBe("data -cw");
    });

  it("names, tags and stringifies interfaces like jsdom", () => {
    // Given: every interface both implementations expose.
    // When: names, prototype tags, instance tags and source text are read.
    const [ours, theirs] = both(modes[0][1], (first) => {
      const facts = new Map<string, string>();
      for (const name of Object.getOwnPropertyNames(first).filter((key) =>
        isInterfaceName(first, key),
      )) {
        const constructor = constructorOf(first, name);
        const source = Function.prototype.toString.call(constructor);
        const tag =
          typeof constructor.prototype === "object"
            ? Object.prototype.toString.call(constructor.prototype)
            : "-";
        facts.set(name, `${constructor.name}|${tag}|${source.startsWith(`class ${name}`)}`);
      }
      const instances = Object.entries(samples(first)).map(
        ([kind, value]) => `${kind} ${Object.prototype.toString.call(value)}`,
      );
      const method = Function.prototype.toString.call(
        constructorOf(first, "Element").prototype.getAttribute,
      );
      return { facts, instances, method: method.startsWith("getAttribute(") };
    });
    // Then: instance tags and method source shapes match.
    expect(ours.instances).toEqual(theirs.instances);
    expect(ours.method).toBe(theirs.method);
    // And: prototype tags differ only where known; names and class source agree for data interfaces.
    const tagOf = (facts: string | undefined) => facts?.split("|")[1];
    const differing = [...ours.facts]
      .filter(
        ([name, facts]) => theirs.facts.has(name) && tagOf(theirs.facts.get(name)) !== tagOf(facts),
      )
      .map(([name]) => name);
    expect(differing.toSorted()).toEqual(prototypeTagsDifferingFromJsdom);
    for (const name of dataInterfaces)
      if (!prototypeTagsDifferingFromJsdom.includes(name))
        expect(ours.facts.get(name), name).toBe(theirs.facts.get(name));
  });

  it("subclasses interfaces and defines custom elements like jsdom", () => {
    // Given: subclasses of one Window's HTMLElement and Event.
    // When: they are defined, constructed, created by the parser path and used across Windows.
    const [ours, theirs] = both(modes[1][1], (first, second) => {
      const Base = first.HTMLElement;
      class Widget extends Base {}
      first.customElements.define("x-widget", Widget);
      const created = first.document.createElement("x-widget");
      const constructed = new Widget();
      const body = first.document.body!;
      body.innerHTML = "<x-widget></x-widget>";
      const parsed = body.firstChild;
      const BaseEvent = first.Event;
      class Ping extends BaseEvent {}
      const ping = new Ping("ping");
      let heard = false;
      created.addEventListener("ping", () => (heard = true));
      created.dispatchEvent(ping);
      let foreign: string;
      try {
        second.customElements.define("x-widget", Widget);
        foreign = `defined ${second.document.createElement("x-widget") instanceof Widget}`;
      } catch (error) {
        foreign = `threw ${(error as Error).name}`;
      }
      return [
        created instanceof Widget,
        created instanceof Base,
        created instanceof constructorOf(second, "HTMLElement"),
        Object.getPrototypeOf(created) === Widget.prototype,
        created.constructor === Widget,
        constructed instanceof Widget,
        parsed instanceof Widget,
        Object.prototype.toString.call(created),
        ping instanceof BaseEvent,
        Object.prototype.toString.call(ping),
        heard,
        foreign,
      ];
    });
    // Then: every answer matches jsdom.
    expect(ours).toEqual(theirs);
  });

  it("survives Vitest's copy of every Window global like jsdom", () => {
    // Given: Vitest-style getters for every key of one Window, read once at setup.
    // When: the copied globals are used the way a test file uses them.
    const [ours, theirs] = both(modes[1][1], (first) => {
      const globals = copyGlobals(first);
      const Div = globals.HTMLDivElement;
      const EventType = globals.Event;
      if (typeof Div !== "function" || typeof EventType !== "function")
        throw new Error("Vitest's copy lost an interface");
      return {
        types: new Map(dataInterfaces.map((name) => [name, typeof globals[name]])),
        identity: dataInterfaces.every((name) => globals[name] === binding(first, name)),
        document: globals.document === first.document,
        div: first.document.createElement("div") instanceof Div,
        event: Reflect.construct(EventType, ["x"]) instanceof EventType,
        timer: typeof globals.setTimeout,
        reread: dataInterfaces.every((name) => globals[name] === globals[name]),
      };
    });
    // Then: the same values and identities are seen as with jsdom.
    expect(ours).toEqual(theirs);
    expect(ours.identity && ours.document && ours.div && ours.event && ours.reread).toBe(true);
  });

  it("answers the same whatever order Window bindings are first reflected in", () => {
    // Given: seeded sequences interleaving descriptor reads, binding reads, node creation and keys.
    for (let seed = 1; seed <= 24; seed++) {
      // When: each implementation runs the same sequence on a fresh Window.
      const [ours, theirs] = both(modes[seed % 2]![1], (first) => accessLog(first, seed));
      // Then: every answer matches jsdom, so no binding changes shape or identity on first use.
      expect(ours, `seed ${seed}`).toEqual(theirs);
    }
  });
});
