// Pins that fresh computed views reusing a remembered frame or user-agent snapshot, user-agent matches kept across inline writes, ancestors sharing their parent's frame or keeping their matches across inline writes above them, frames kept across CSSOM edits of rules they do not take, receivers resolved without a slot on the view, declaration classes shared between Windows, and siblings sharing a frame among many alternating rules all read as jsdom 31.0.1 does.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { measureScaling } from "./scaling.js";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Element = InstanceType<Window["Element"]>;
type HTMLElement = InstanceType<Window["HTMLElement"]>;
type Declaration = ReturnType<Window["getComputedStyle"]>;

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

const properties = [
  "display",
  "visibility",
  "color",
  "background-color",
  "margin-left",
  "margin-top",
  "padding-left",
  "font-size",
  "font-weight",
  "font-style",
  "opacity",
  "width",
  "text-align",
  "border-top-width",
  "--tone",
  "--size",
];

const sheet = `
  :root { --tone: rgb(1, 2, 3); --size: 4px }
  main { --tone: rgb(0, 128, 0) }
  .a { color: var(--tone); margin-left: var(--size) }
  .b { display: none }
  .c { color: inherit; font-weight: bold !important; padding-left: 1em }
  #x { visibility: hidden; margin-top: 2px }
  [data-k] { background-color: rgb(9, 9, 9); font-size: 20px }
  [data-k="2"] { color: initial }
  section > p { margin-top: revert; opacity: 0.5 }
  li:first-child { font-style: italic }
  @layer low, high;
  @layer high { .a { width: 10px } }
  @layer low { .a { width: 20px !important } }
  @media (min-width: 1px) { .c { text-align: right } }
  @media (max-width: 1px) { .c { text-align: left } }
  p::before { content: "x"; color: rgb(4, 5, 6) }`;

const markup = `<main id="m"><section><p class="a" id="p1">t<b>b</b></p><p class="c">u</p></section>
  <ul><li>i</li><li class="a">j</li><li data-k="1">k</li></ul><h1>h</h1><h2 hidden>g</h2>
  <dialog>d</dialog><input id="in"><button>s</button><span><em>e</em></span><host-x></host-x></main>`;

const inlineValues: readonly (readonly [string, string, string?])[] = [
  ["color", "rgb(200, 0, 0)"],
  ["color", "inherit"],
  ["color", "unset"],
  ["color", "revert"],
  ["display", "block"],
  ["display", "none", "important"],
  ["margin-left", "var(--size)"],
  ["margin-left", "3em"],
  ["font-size", "initial"],
  ["font-size", "150%"],
  ["--tone", "rgb(7, 7, 7)"],
  ["--size", "9px"],
  ["visibility", "visible"],
  ["opacity", "0.25"],
];

const rules = [
  ".a { color: rgb(1, 1, 1) }",
  "p { margin-left: 5px }",
  "li { display: inline }",
  "#x { color: rgb(2, 2, 2) !important }",
  "@layer high { p { font-weight: 300 } }",
  "@media (min-width: 1px) { em { font-style: normal } }",
  "main { --tone: rgb(3, 3, 3) }",
  "[data-k] { visibility: collapse }",
  "h1 { font-size: 10px }",
];

function open(make: typeof JSDOM, css: string | null): Window {
  const style = css === null ? "" : `<style>${css}</style>`;
  return new make(`<!doctype html><html><head>${style}</head><body>${markup}</body></html>`).window;
}

function elementsOf(window: Window): Element[] {
  const roots: (Window["document"] | ShadowRoot)[] = [window.document];
  for (const host of window.document.querySelectorAll("host-x"))
    if (host.shadowRoot) roots.push(host.shadowRoot);
  return roots.flatMap((root) => [...root.querySelectorAll("*")]);
}

type ShadowRoot = NonNullable<HTMLElement["shadowRoot"]>;

/** One random change of a kind that could make a remembered frame or match stale. */
function change(window: Window, next: (limit: number) => number): void {
  const document = window.document;
  const pick = <T>(items: readonly T[]): T => {
    const item = items[next(items.length)];
    if (item === undefined) throw new Error("Expected a non-empty choice");
    return item;
  };
  const elements = elementsOf(window).filter(
    (element) => element.localName !== "style" && element.localName !== "head",
  );
  const target = pick(elements) as HTMLElement;
  const sheets = [...document.styleSheets];
  const cssom = sheets[0];
  switch (next(16)) {
    case 0:
    case 1: {
      const [name, value, priority] = pick(inlineValues);
      target.style.setProperty(name, value, priority ?? "");
      break;
    }
    case 2:
      if (next(2)) target.style.cssText = "";
      else target.removeAttribute("style");
      break;
    case 3:
      target.classList.toggle(pick(["a", "b", "c"]));
      break;
    case 4:
      if (next(2)) target.id = pick(["x", "y"]);
      else target.removeAttribute("id");
      break;
    case 5:
      if (next(3)) target.setAttribute(pick(["data-k", "hidden", "open"]), pick(["1", "2", ""]));
      else target.removeAttribute(pick(["data-k", "hidden", "open"]));
      break;
    case 6:
      if (cssom) cssom.insertRule(pick(rules), next(cssom.cssRules.length + 1));
      break;
    case 7:
      if (cssom && cssom.cssRules.length) cssom.deleteRule(next(cssom.cssRules.length));
      break;
    case 8: {
      // Removes, re-adds or disables a sheet; a document may lose or gain all author sheets.
      const owner = document.querySelector("style");
      if (owner && next(2)) owner.remove();
      else if (owner && cssom) cssom.disabled = !cssom.disabled;
      else document.head?.insertAdjacentHTML("beforeend", `<style>${sheet}</style>`);
      break;
    }
    case 9: {
      const rule = cssom?.cssRules[next(cssom.cssRules.length || 1)];
      if (rule && "style" in rule) {
        const [name, value, priority] = pick(inlineValues);
        (rule.style as Declaration).setProperty(name, value, priority ?? "");
      }
      break;
    }
    case 10: {
      const parent = pick(elements);
      if (!target.contains(parent) && parent.localName !== "html")
        parent.insertBefore(target, next(2) ? parent.firstChild : null);
      break;
    }
    case 11: {
      const host = document.querySelector("host-x");
      if (host && !host.shadowRoot) {
        const shadow = host.attachShadow({ mode: "open" });
        shadow.innerHTML = `<style>:host { color: rgb(8, 8, 8) } p { margin-left: 1em }</style><p class="a">s<slot></slot></p>`;
      } else document.querySelector("main")?.insertAdjacentHTML("beforeend", "<host-x></host-x>");
      break;
    }
    case 12: {
      const text = target.firstChild;
      if (text && text.nodeType === 3 && "data" in text) text.data = pick(["", "t"]);
      else target.append(pick(["", "t"]));
      break;
    }
    case 13:
      if (target.isConnected && "focus" in target) target.focus();
      break;
    case 14:
      if (target.localName !== "html" && target.localName !== "body") target.remove();
      break;
    default:
      if (elements.length < 24) document.body?.insertAdjacentHTML("beforeend", markup);
      else target.style.setProperty("color", pick(["red", "blue"]));
  }
}

/** Reads through fresh views, as role queries do, plus retained views and pseudo-elements. */
function trace(make: typeof JSDOM, css: string | null, seed: number, steps: number): string[] {
  const window = open(make, css);
  const next = random(seed);
  const reads: string[] = [];
  const retained: Declaration[] = [];
  try {
    for (let step = 0; step < steps; step++) {
      change(window, next);
      const elements = elementsOf(window);
      for (let read = 0; read < 6; read++) {
        const element = elements[next(elements.length)];
        if (!element) continue;
        const name = properties[next(properties.length)] ?? "color";
        const kind = next(8);
        const view =
          kind === 0
            ? window.getComputedStyle(element, "::before")
            : window.getComputedStyle(element);
        // The same element read twice in a row reuses its frame for the second fresh view.
        reads.push(view.getPropertyValue(name), window.getComputedStyle(element).color);
        if (kind === 1) retained.push(view);
      }
      for (const view of retained.slice(-4))
        reads.push(view.display, view.getPropertyValue("--tone"));
    }
  } finally {
    window.close();
  }
  return reads;
}

function firstDifference(left: readonly string[], right: readonly string[]): string | null {
  for (let index = 0; index < Math.max(left.length, right.length); index++)
    if (left[index] !== right[index])
      return `read ${index}: ${String(left[index])} != ${String(right[index])}`;
  return null;
}

describe("Window.getComputedStyle fresh views under random change", () => {
  it.each([
    ["an author sheet", 1, sheet],
    ["an author sheet", 2, sheet],
    ["no author sheet", 3, null],
    ["no author sheet", 4, null],
  ] as const)(
    "should match jsdom with %s (seed %i)",
    (_, seed, css) => {
      // Given: a varied document. When: 300 random changes run, each followed by fresh, repeated,
      // retained and pseudo-element reads of many properties. Then: every read equals jsdom's.
      const reads = trace(JSDOM, css, seed, 300);
      expect(new Set(reads).size, "distinct values read").toBeGreaterThan(24);
      expect(firstDifference(reads, trace(reference.JSDOM, css, seed, 300))).toBe(null);
    },
    120_000,
  );
});

describe("Window.getComputedStyle user-agent values across inline writes", () => {
  it("should match jsdom when inline writes on other elements alternate with reads", () => {
    // Given: elements whose values come from the user-agent sheet: headings, a hidden element,
    // a dialog, list items and form controls. When: inline writes on their ancestors and on
    // themselves alternate with attribute edits the user-agent sheet reads. Then: reads match.
    const run = (make: typeof JSDOM): string[] => {
      const window = open(make, "p { color: rgb(1, 1, 1) }");
      const document = window.document;
      const reads: string[] = [];
      const targets = [...document.querySelectorAll("h1, h2, dialog, li, input, button, b, em")];
      const main = document.querySelector("main") as HTMLElement;
      for (let step = 0; step < 40; step++) {
        main.style.setProperty("font-size", `${10 + step}px`);
        const target = targets[step % targets.length] as HTMLElement;
        if (step % 3 === 0) target.style.setProperty("margin-left", `${step}px`);
        if (step % 5 === 0) target.toggleAttribute("hidden");
        if (step % 7 === 0) document.querySelector("dialog")?.toggleAttribute("open");
        for (const element of targets) {
          const style = window.getComputedStyle(element);
          for (const name of ["display", "font-size", "margin-left", "font-weight"])
            reads.push(style.getPropertyValue(name));
        }
      }
      window.close();
      return reads;
    };
    expect(firstDifference(run(JSDOM), run(reference.JSDOM))).toBe(null);
  });
});

describe("Window.getComputedStyle after a linked sheet loads", () => {
  it("should apply the loaded sheet to an element first read without author sheets", async () => {
    // Given: a document whose only sheet is a link still loading, so reads use the user-agent
    // snapshot. When: the link loads, which changes no tree revision. Then: reads match jsdom.
    const run = async (make: typeof JSDOM): Promise<string[]> => {
      const { window } = new make(`<!doctype html><body><p>x</p><h1>h</h1></body>`, {
        resources: "usable",
      });
      const document = window.document;
      const p = document.querySelector("p") as HTMLElement;
      const reads = [window.getComputedStyle(p).color, window.getComputedStyle(p).display];
      const link = document.createElement("link");
      link.setAttribute("rel", "stylesheet");
      link.setAttribute(
        "href",
        `data:text/css,${encodeURIComponent("p { color: rgb(1, 2, 3); display: flex }")}`,
      );
      const loaded = new Promise((resolve) => link.addEventListener("load", resolve));
      document.head?.append(link);
      reads.push(window.getComputedStyle(p).color, window.getComputedStyle(p).display);
      await loaded;
      const retained = window.getComputedStyle(p);
      reads.push(retained.color, window.getComputedStyle(p).display, retained.display);
      window.close();
      return reads;
    };
    expect(await run(JSDOM)).toEqual(await run(reference.JSDOM));
  });
});

describe("computed declaration receivers", () => {
  it("should accept the view itself and reject a wrapping proxy on every path", async () => {
    // Given: a computed view. When: its members are reached through the view, through detached
    // prototype functions in a later turn, through Reflect with another receiver, and through
    // a user Proxy wrapping it. Then: results and errors follow jsdom.
    const run = async (make: typeof JSDOM): Promise<string[]> => {
      const window = new make(`<p style="color: red; margin-left: 2px">x</p>`).window;
      const element = window.document.querySelector("p") as HTMLElement;
      const view = window.getComputedStyle(element);
      const prototype = window.CSSStyleDeclaration.prototype;
      const lengthOf = Object.getOwnPropertyDescriptor(prototype, "length")?.get;
      const cssTextOf = Object.getOwnPropertyDescriptor(prototype, "cssText")?.get;
      const colorOf = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(view) as object,
        "color",
      )?.get;
      const wrapped = new Proxy(view, {});
      const attempt = (read: () => unknown): string => {
        try {
          return String(read());
        } catch (error) {
          return error instanceof Error ? error.name : `other ${String(error)}`;
        }
      };
      const reads = () => [
        attempt(() => prototype.getPropertyValue.call(view, "color")),
        attempt(() => (lengthOf?.call(view) as number) > 300),
        attempt(() => cssTextOf?.call(view)),
        attempt(() => colorOf?.call(view)),
        attempt(() => prototype.item.call(view, 0)),
        attempt(() => Reflect.get(window.getComputedStyle(element), "color", view)),
        attempt(() => prototype.getPropertyValue.call(wrapped, "color")),
        attempt(() => lengthOf?.call(wrapped)),
        attempt(() => colorOf?.call(wrapped)),
        attempt(() => wrapped.display),
        attempt(() => prototype.getPropertyValue.call({}, "color")),
        attempt(() => view instanceof window.CSSStyleDeclaration),
      ];
      const now = reads();
      // A later turn releases the trap memo, so receivers resolve through the probe.
      await new Promise((resolve) => setTimeout(resolve, 0));
      element.style.color = "blue";
      const later = reads();
      window.close();
      return [...now, ...later];
    };
    expect(await run(JSDOM)).toEqual(await run(reference.JSDOM));
  });
});

describe("declaration classes shared between Windows", () => {
  it("should keep each Window's interfaces and values its own", () => {
    // Given: two Windows with different sheets. When: both read, write inline styles and
    // enumerate computed declarations, one closes, and the other keeps reading. Then: values,
    // brands and prototype chains match jsdom.
    const run = (make: typeof JSDOM): unknown[] => {
      const one = open(make, ".a { color: rgb(10, 0, 0) }");
      const two = open(make, ".a { color: rgb(0, 20, 0) }");
      const a = one.document.querySelector(".a") as HTMLElement;
      const b = two.document.querySelector(".a") as HTMLElement;
      const results: unknown[] = [];
      for (let step = 0; step < 6; step++) {
        a.style.setProperty("margin-left", `${step}px`);
        const left = one.getComputedStyle(a);
        const right = two.getComputedStyle(b);
        results.push(
          left.color,
          right.color,
          left.getPropertyValue("margin-left"),
          right.getPropertyValue("margin-left"),
          left instanceof one.CSSStyleDeclaration,
          left instanceof two.CSSStyleDeclaration,
          right instanceof two.CSSStyleDeclaration,
          Object.getPrototypeOf(left) === one.CSSStyleProperties.prototype,
          Object.getPrototypeOf(b.style) === two.CSSStyleProperties.prototype,
          one.CSSStyleDeclaration === two.CSSStyleDeclaration,
          Array.from(left).length === Array.from(right).length,
        );
      }
      one.close();
      results.push(two.getComputedStyle(b).color, two.getComputedStyle(b).length > 0);
      two.close();
      return results;
    };
    expect(run(JSDOM)).toEqual(run(reference.JSDOM));
  });
});

// Ancestors whose own declarations repeat their parent's non-inherited values (`.ml` under `.ml`,
// nested divs, `.blk` spans in a div), a flex parent that blockifies its children, and descendants
// whose values depend on their parent beyond plain inheritance.
const inheritanceSheet = `
  .blk { display: block }
  .ml { margin-left: 5px }
  .fx { display: flex }
  .w { width: 10px }
  .v { color: var(--tone, rgb(1, 1, 1)); margin-left: var(--gap, 2px) }
  .inh { margin-left: inherit; display: inherit; width: inherit; padding-left: inherit }
  .uns { color: unset; margin-left: unset; display: unset }
  .rev { color: revert; margin-left: revert; display: revert }
  .em { padding-left: 2em; letter-spacing: 0.1em; margin-top: 1lh }
  .cc { border-top-style: solid; border-top-color: currentcolor; outline-color: currentcolor }
  .lg { margin-inline-start: 7px; padding-inline-end: 3px }
  .red { color: rgb(9, 0, 0); visibility: hidden }
  .op { opacity: 0.5 }
  .op2 { opacity: 0.25 }
  .inh { opacity: inherit }`;

const inheritanceMarkup = `<main id="m"><div id="d1"><div id="d2" class="ml"><section id="s1" class="ml">
  <div id="d3"><div id="d4"><p id="p1" class="v">a<b>b</b></p><p class="inh">c</p>
  <span class="uns">d</span><span class="rev">e</span><h1 class="em">h</h1><span class="cc">f</span>
  <span class="lg">g</span><span class="blk"><em class="inh">i</em></span><span class="v">j</span></div></div>
  </section></div></div><div class="fx"><span id="fs"><span><em class="inh">x</em></span><span>y</span></span></div>
  <section><section><h1>t</h1><h2 class="em">u</h2><p class="inh v">w</p></section></section></main>`;

const ancestorWrites: readonly (readonly [string, string])[] = [
  ["display", "block"],
  ["display", "flex"],
  ["display", "inline"],
  ["margin-left", "5px"],
  ["margin-left", "inherit"],
  ["width", "10px"],
  ["color", "rgb(200, 0, 0)"],
  ["color", "currentcolor"],
  ["--tone", "rgb(7, 7, 7)"],
  ["--tone", "rgb(0, 0, 9)"],
  ["--gap", "9px"],
  ["--gap", "inherit"],
  ["font-size", "20px"],
  ["font-size", "2em"],
  ["line-height", "2"],
  ["direction", "rtl"],
  ["visibility", "hidden"],
  ["letter-spacing", "2px"],
  ["cursor", "pointer"],
  ["text-transform", "uppercase"],
];

const inheritanceReads = [
  "color",
  "visibility",
  "font-size",
  "line-height",
  "letter-spacing",
  "cursor",
  "text-transform",
  "direction",
  "display",
  "width",
  "margin-left",
  "margin-right",
  "margin-top",
  "padding-left",
  "padding-right",
  "border-top-color",
  "outline-color",
  "opacity",
  "--tone",
  "--gap",
];

/** Writes inline styles and classes on ancestors at every depth and reads descendants after each. */
function inheritanceTrace(
  make: typeof JSDOM,
  seed: number,
  steps: number,
  extraCSS: string,
): string[] {
  const { window } = new make(
    `<!doctype html><html><head><style>${inheritanceSheet}${extraCSS}</style></head><body>${inheritanceMarkup}</body></html>`,
  );
  const document = window.document;
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T => {
    const item = items[next(items.length)];
    if (item === undefined) throw new Error("Expected a non-empty choice");
    return item;
  };
  const elements = [...document.querySelectorAll("body, body *")] as HTMLElement[];
  const ancestors = elements.filter((element) => element.firstElementChild);
  const reads: string[] = [];
  try {
    for (let step = 0; step < steps; step++) {
      const target = pick(ancestors);
      const kind = next(8);
      if (kind < 5) {
        const [name, value] = pick(ancestorWrites);
        target.style.setProperty(name, value);
      } else if (kind === 5) target.removeAttribute("style");
      else target.classList.toggle(pick(["blk", "ml", "fx", "w", "em", "red", "op"]));
      // Every property of several descendants of the changed ancestor, sometimes of the
      // ancestor itself or a ::before.
      const below = [...target.querySelectorAll("*")];
      for (let read = 0; read < 4; read++) {
        const element = read === 3 ? target : (below[next(below.length)] ?? target);
        const view =
          next(10) === 0
            ? window.getComputedStyle(element, "::before")
            : window.getComputedStyle(element);
        for (const name of inheritanceReads) reads.push(view.getPropertyValue(name));
      }
    }
  } finally {
    window.close();
  }
  return reads;
}

describe("Window.getComputedStyle under inline and class writes on ancestors", () => {
  it.each([
    ["no selector reading style attributes", 11, ""],
    ["no selector reading style attributes", 12, ""],
    ["a selector reading style attributes", 13, "main [style] > .v { padding-right: 4px }"],
  ] as const)(
    "should match jsdom for every descendant read with %s (seed %i)",
    (_, seed, extraCSS) => {
      // Given: nested ancestors that repeat or differ from their parent's values, and descendants
      // reading through var(), inherit, unset, revert, em, lh, currentcolor and logical
      // properties. When: 400 random inline or class writes on ancestors, each followed by
      // reads below the written element. Then: every read equals jsdom's.
      const reads = inheritanceTrace(JSDOM, seed, 400, extraCSS);
      expect(new Set(reads).size, "distinct values read").toBeGreaterThan(40);
      expect(firstDifference(reads, inheritanceTrace(reference.JSDOM, seed, 400, extraCSS))).toBe(
        null,
      );
    },
    120_000,
  );

  it("should give a child the values of a parent that repeats or differs from its own parent", () => {
    // Given: every pairing of a parent's and a child's own declarations (none, display, two
    // opacities, an inherited color, flex), each pair above a leaf inheriting non-inherited values and a
    // ::before. When: each leaf, then its middle element, is read. Then: all values match jsdom.
    const classes = ["", "blk", "op", "op2", "red", "fx", "op blk"];
    const run = (make: typeof JSDOM): string[] => {
      const pairs = classes.flatMap((outer) =>
        classes.map(
          (inner) =>
            `<div class="${outer}"><section class="${inner}"><p class="inh"><b>x</b></p></section><span class="${inner}"><em class="inh">y</em></span></div>`,
        ),
      );
      const { window } = new make(
        `<style>${inheritanceSheet} .inh { display: inherit; color: inherit }</style><main>${pairs.join("")}</main>`,
      );
      const reads: string[] = [];
      for (const leaf of window.document.querySelectorAll(".inh, b")) {
        const middle = leaf.parentElement as HTMLElement;
        for (const element of [leaf, middle]) {
          const style = window.getComputedStyle(element);
          reads.push(
            ...["opacity", "display", "color", "visibility"].map((name) =>
              style.getPropertyValue(name),
            ),
          );
          reads.push(window.getComputedStyle(element, "::before").display);
        }
      }
      window.close();
      return reads;
    };
    expect(firstDifference(run(JSDOM), run(reference.JSDOM))).toBe(null);
  });

  it("should rematch a descendant when a selector reads the written ancestor's style attribute", () => {
    // Given: a rule matching children of an element with a style attribute. When: inline writes
    // on the parent alternate with reads of the child. Then: the child gains the rule as in jsdom.
    const run = (make: typeof JSDOM): string[] => {
      const { window } = new make(
        `<style>main [style] > .v { padding-right: 4px }</style><main><div><p class="v">x</p></div></main>`,
      );
      const parent = window.document.querySelector("div") as HTMLElement;
      const child = window.document.querySelector("p") as HTMLElement;
      const reads = [window.getComputedStyle(child).getPropertyValue("padding-right")];
      for (const color of ["red", "blue"]) {
        parent.style.color = color;
        reads.push(
          window.getComputedStyle(child).getPropertyValue("padding-right"),
          window.getComputedStyle(child).color,
        );
      }
      window.close();
      return reads;
    };
    expect(run(JSDOM)).toEqual(run(reference.JSDOM));
  });

  it("should read an ancestor that shares its parent's frame as itself", () => {
    // Given: a section repeating its div parent's display and margin, already read through as
    // an ancestor. When: the section itself, its ::before and its parent are read. Then: each
    // reads its own values, as in jsdom.
    const run = (make: typeof JSDOM): string[] => {
      const { window } = new make(
        `<style>div { margin-left: 5px; padding-top: 1px } section { margin-left: 5px; padding-top: 1px }</style><div><section><p>x</p></section></div>`,
      );
      const document = window.document;
      const p = document.querySelector("p") as HTMLElement;
      const section = document.querySelector("section") as HTMLElement;
      const reads = [window.getComputedStyle(p).getPropertyValue("margin-left")];
      for (const element of [section, document.querySelector("div") as HTMLElement, p]) {
        const style = window.getComputedStyle(element);
        reads.push(
          style.display,
          style.getPropertyValue("margin-left"),
          style.getPropertyValue("padding-top"),
          style.length > 0 ? "n" : "0",
        );
        reads.push(window.getComputedStyle(element, "::before").display);
      }
      window.close();
      return reads;
    };
    expect(run(JSDOM)).toEqual(run(reference.JSDOM));
  });

  it("should not grow with the other descendants when one is read after an ancestor write", () => {
    // Given: n leaves under four nested sections. When: an inline custom property on the top
    // ancestor alternates and one leaf is read. Then: the cost does not depend on n.
    const verdict = measureScaling(
      (size) => {
        const rows = `<p class="v">r</p>`.repeat(size);
        const { window } = new JSDOM(
          `<style>${inheritanceSheet}</style><main>${"<section>".repeat(4)}${rows}${"</section>".repeat(4)}</main>`,
        );
        const main = window.document.querySelector("main") as HTMLElement;
        const leaf = window.document.querySelector("p") as HTMLElement;
        return { window, main, leaf, step: 0 };
      },
      (fixture) => {
        fixture.main.style.setProperty("--tone", fixture.step++ % 2 ? "red" : "blue");
        return fixture.window.getComputedStyle(fixture.leaf).color;
      },
      ({ window }) => window.close(),
    );
    expect(verdict.ratio, "time ratio for 4x more leaves").toBeLessThan(2.5);
  }, 30_000);
});

// Plain style and media rules let frames certify; the second sheet's rules follow at index 5.
const cssomPlain = `
  .a { color: rgb(1, 2, 3); margin-top: 2px }
  section { font-size: 20px; color: rgb(7, 7, 7) }
  .c { color: rgb(4, 5, 6) }
  .d { opacity: 0.5 }
  @media (min-width: 1px) { .c { padding-left: 3px } }`;
const cssomDescriptors = `
  @keyframes k { from { color: red } }
  @counter-style cs { system: cyclic; symbols: a }
  @page { margin: 1px }
  @font-feature-values Foo { @swash { a: 1 } }`;
// Rules that keep frames from certifying.
const cssomGroups = `
  @supports (display: block) { .d { height: 5px } }
  @layer l { .d { width: 5px } }
  .n { & b { font-weight: 300 } color: rgb(0, 0, 200) }`;
const cssomMarkup = (extra: string) => `<style>${cssomPlain}${extra}</style>
  <style>.c, p b { font-weight: bold }</style>
  <main><section class="n"><p class="a">t<b>b</b></p><p class="c">u<span>s</span></p></section>
  <div class="d"><span>x</span><i>y</i></div></main>`;
const cssomReads = [
  "color",
  "font-size",
  "margin-top",
  "padding-left",
  "opacity",
  "font-weight",
  "width",
  "height",
  "display",
];

type Step = (window: Window) => void;
function ruleOf<T>(
  window: Window,
  index: number,
  kind: abstract new (...args: never[]) => T,
  sheetIndex = 0,
): T {
  const rule = window.document.styleSheets[sheetIndex]?.cssRules[index];
  if (!(rule instanceof kind)) throw new Error(`Rule ${index} is not a ${kind.name}`);
  return rule;
}
const sheetOf = (window: Window, index = 0) => {
  const sheet = window.document.styleSheets[index];
  if (!sheet) throw new Error("Expected a sheet");
  return sheet;
};
const styleRule = (window: Window, index: number) => ruleOf(window, index, window.CSSStyleRule);
const mediaRule = (window: Window) => ruleOf(window, 4, window.CSSMediaRule);
const nested = (window: Window) => {
  const child = styleRule(window, 7).cssRules[1];
  if (!(child instanceof window.CSSNestedDeclarations)) throw new Error("Expected declarations");
  return child;
};
const keyframes = (window: Window) => ruleOf(window, 5, window.CSSKeyframesRule);
const keyframe = (window: Window) => {
  const child = keyframes(window).cssRules[0];
  if (!(child instanceof window.CSSKeyframeRule)) throw new Error("Expected a keyframe");
  return child;
};
const nestedRule = (window: Window) => {
  const child = styleRule(window, 7).cssRules[0];
  if (!(child instanceof window.CSSStyleRule)) throw new Error("Expected a nested rule");
  return child;
};

/** Each mutating CSSOM member reachable from a document sheet, as one or more edits. */
const cssomEdits: readonly (readonly [string, string, ...Step[]])[] = [
  [
    "CSSStyleDeclaration.setProperty",
    "",
    (w) => styleRule(w, 0).style.setProperty("color", "rgb(10, 20, 30)"),
  ],
  [
    "setProperty on an ancestor's rule",
    "",
    (w) => styleRule(w, 1).style.setProperty("font-size", "30px"),
  ],
  [
    "setProperty with priority",
    "",
    (w) => styleRule(w, 2).style.setProperty("font-weight", "100", "important"),
  ],
  ["CSSStyleDeclaration.removeProperty", "", (w) => styleRule(w, 1).style.removeProperty("color")],
  [
    "CSSStyleDeclaration.cssText",
    "",
    (w) => (styleRule(w, 3).style.cssText = "opacity: 0.25; display: none"),
  ],
  ["a named property setter", "", (w) => (styleRule(w, 2).style.color = "rgb(50, 60, 70)")],
  [
    "a dashed named property setter",
    "",
    (w) => (
      styleRule(w, 0).style.setProperty("margin-top", "6px"),
      Reflect.set(styleRule(w, 0).style, "margin-top", "8px")
    ),
  ],
  ["CSSStyleRule.style", "", (w) => Reflect.set(styleRule(w, 0), "style", "margin-top: 7px")],
  ["CSSStyleRule.selectorText", "", (w) => (styleRule(w, 2).selectorText = ".d")],
  [
    "CSSStyleSheet.insertRule",
    "",
    (w) => sheetOf(w).insertRule(".d span { color: rgb(9, 9, 9) }", 4),
  ],
  ["CSSStyleSheet.deleteRule", "", (w) => sheetOf(w).deleteRule(1)],
  ["CSSStyleSheet.addRule", "", (w) => sheetOf(w).addRule("span", "font-size: 9px")],
  ["CSSStyleSheet.removeRule", "", (w) => sheetOf(w).removeRule(0)],
  ["MediaList.mediaText on a rule", "", (w) => (mediaRule(w).media.mediaText = "(max-width: 1px)")],
  [
    "MediaList.appendMedium and deleteMedium on a rule",
    "",
    (w) => (mediaRule(w).media.mediaText = "(max-width: 1px)"),
    (w) => mediaRule(w).media.appendMedium("(min-width: 1px)"),
    (w) => mediaRule(w).media.deleteMedium("(min-width: 1px)"),
  ],
  ["CSSMediaRule.media", "", (w) => Reflect.set(mediaRule(w), "media", "(max-width: 1px)")],
  [
    "CSSMediaRule.insertRule and deleteRule",
    "",
    (w) => mediaRule(w).insertRule(".d { padding-left: 8px }", 1),
    (w) => mediaRule(w).deleteRule(0),
  ],
  [
    "CSSSupportsRule.insertRule and deleteRule",
    cssomGroups,
    (w) => ruleOf(w, 5, w.CSSSupportsRule).insertRule(".c { height: 3px }", 0),
    (w) => ruleOf(w, 5, w.CSSSupportsRule).deleteRule(1),
  ],
  [
    "CSSLayerBlockRule.insertRule",
    cssomGroups,
    (w) => ruleOf(w, 6, w.CSSLayerBlockRule).insertRule("span { width: 2px }", 0),
  ],
  [
    "CSSStyleRule.insertRule and deleteRule",
    cssomGroups,
    (w) => styleRule(w, 7).insertRule("& span { color: rgb(1, 1, 1) }", 0),
    (w) => styleRule(w, 7).deleteRule(1),
  ],
  [
    "a nested rule's declaration",
    cssomGroups,
    (w) => nestedRule(w).style.setProperty("font-weight", "900"),
  ],
  [
    "CSSNestedDeclarations.style.setProperty",
    cssomGroups,
    (w) => nested(w).style.setProperty("color", "rgb(3, 3, 3)"),
  ],
  [
    "CSSNestedDeclarations.style",
    cssomGroups,
    (w) => Reflect.set(nested(w), "style", "color: rgb(4, 4, 4)"),
  ],
  [
    "the sheet's MediaList",
    "",
    (w) => (sheetOf(w).media.mediaText = "print"),
    (w) => sheetOf(w).media.deleteMedium("print"),
    (w) => sheetOf(w).media.appendMedium("print"),
    (w) => Reflect.set(sheetOf(w, 1), "media", "print"),
  ],
  [
    "a sibling adopting a frame matched before its sheet was reached",
    "",
    (w) => {
      void w.document.styleSheets[0];
      const sibling = w.document.createElement("p");
      sibling.className = "a";
      w.document.querySelector(".a")?.before(sibling);
    },
    (w) => styleRule(w, 0).style.setProperty("color", "rgb(10, 20, 30)"),
  ],
  [
    "CSSStyleSheet.disabled",
    "",
    (w) => (sheetOf(w).disabled = true),
    (w) => (sheetOf(w).disabled = false),
  ],
  ["a second sheet's disabled", "", (w) => (sheetOf(w, 1).disabled = true)],
  [
    "CSSKeyframesRule members",
    cssomDescriptors,
    (w) => (keyframes(w).name = "z"),
    (w) => keyframes(w).appendRule("to { color: blue }"),
    (w) => (keyframe(w).keyText = "50%"),
    (w) => keyframe(w).style.setProperty("color", "green"),
    (w) => keyframes(w).deleteRule("to"),
  ],
  [
    "CSSPageRule members",
    cssomDescriptors,
    (w) => (ruleOf(w, 7, w.CSSPageRule).selectorText = ":first"),
    (w) => ruleOf(w, 7, w.CSSPageRule).style.setProperty("margin", "2px"),
  ],
  [
    "CSSCounterStyleRule and CSSFontFeatureValuesRule members",
    cssomDescriptors,
    (w) => Reflect.set(sheetOf(w).cssRules[6] ?? {}, "name", "zz"),
    (w) => Reflect.set(sheetOf(w).cssRules[6] ?? {}, "symbols", "b"),
    (w) => Reflect.set(sheetOf(w).cssRules[8] ?? {}, "fontFamily", "Bar"),
  ],
];

/**
 * Every value of every element after each step, each step preceded by reads that prove frames.
 * `eager` first reaches every top-level rule's declaration; otherwise only the second sheet is
 * reached, so the steps reach the first sheet after frames matched it.
 */
function cssomTrace(
  make: typeof JSDOM,
  extra: string,
  steps: readonly Step[],
  eager: boolean,
): string[] {
  const { window } = new make(cssomMarkup(extra));
  const sheets = window.document.styleSheets;
  if (eager) {
    for (const sheet of sheets)
      for (const rule of sheet.cssRules) if (rule instanceof window.CSSStyleRule) void rule.style;
  } else void sheets[1];
  const reads: string[] = [];
  const readAll = (): void => {
    const elements = [...window.document.querySelectorAll("main, main *")];
    // A fresh view's first read decides whether its element's frame still holds.
    for (const element of elements) reads.push(window.getComputedStyle(element).color);
    for (const element of elements) {
      const view = window.getComputedStyle(element);
      for (const name of cssomReads) reads.push(view.getPropertyValue(name));
    }
    // Reading inherited values can replace frames; color alone leaves them proven for the next step.
    for (const element of elements) reads.push(window.getComputedStyle(element).color);
  };
  try {
    readAll();
    for (const step of steps) {
      step(window);
      readAll();
      // A second pass reads the frames the first pass proved.
      readAll();
    }
  } finally {
    window.close();
  }
  return reads;
}

describe("Window.getComputedStyle after each CSSOM edit", () => {
  it.each(
    cssomEdits.flatMap(([name, extra, ...steps]) =>
      [true, false].map((eager): [string, boolean, string, Step[]] => [name, eager, extra, steps]),
    ),
  )("should match jsdom after %s (rules reached first: %s)", (_, eager, extra, steps) => {
    // Given: every element read once, so frames are proven. When: one CSSOM member edits a sheet.
    // Then: every value of every element equals jsdom's, read twice.
    expect(
      firstDifference(
        cssomTrace(JSDOM, extra, steps, eager),
        cssomTrace(reference.JSDOM, extra, steps, eager),
      ),
    ).toBe(null);
  });

  it("should match jsdom across random runs of declaration edits and inline writes", () => {
    // Given: proven frames. When: 60 random edits of four rules' declarations, mixed with inline
    // writes, each followed by reads. Then: every value equals jsdom's.
    const edits: readonly (readonly [number, string, string])[] = [
      [0, "color", "rgb(11, 0, 0)"],
      [0, "margin-top", "3px"],
      [1, "font-size", "11px"],
      [1, "color", "rgb(0, 11, 0)"],
      [2, "padding-left", "5px"],
      [3, "opacity", "0.75"],
      [3, "width", "inherit"],
    ];
    const steps = (): Step[] => {
      const next = random(21);
      return Array.from({ length: 60 }, (): Step => {
        const [index, name, value] = edits[next(edits.length)]!;
        const inline = next(4) === 0;
        const remove = next(5) === 0;
        return (w) => {
          if (inline)
            (w.document.querySelector(index ? "section" : "p") as HTMLElement).style.setProperty(
              name,
              value,
            );
          else if (remove) styleRule(w, index).style.removeProperty(name);
          else styleRule(w, index).style.setProperty(name, value);
        };
      });
    };
    const reads = cssomTrace(JSDOM, "", steps(), false);
    expect(new Set(reads).size, "distinct values read").toBeGreaterThan(15);
    expect(firstDifference(reads, cssomTrace(reference.JSDOM, "", steps(), false))).toBe(null);
  });
});

describe("Window.getComputedStyle for siblings alternating among many rules", () => {
  const listSheet = Array.from(
    { length: 8 },
    (_, index) =>
      `.k${index} { ${index % 2 ? `color: rgb(${index}, 0, 0)` : `margin-left: ${index}px`} }`,
  ).join("\n");
  const listMarkup = `<ul id="m">${Array.from(
    { length: 40 },
    (_, index) =>
      `<li class="k${index % 8} k${(index * 3 + 1) % 8}">t<b class="k${(index * 3) % 8}">b</b></li>`,
  ).join("")}</ul>`;

  /** Reads every element in document order after each random change, as a role query walks. */
  function walkTrace(make: typeof JSDOM, seed: number, steps: number): string[] {
    const window = new make(
      `<!doctype html><html><head><style>${listSheet}</style></head><body>${listMarkup}</body></html>`,
    ).window;
    const next = random(seed);
    const reads: string[] = [];
    try {
      for (let step = 0; step < steps; step++) {
        const items = [...window.document.querySelectorAll("li, b")] as HTMLElement[];
        const item = items[next(items.length)];
        // Script that reaches a sheet sends its rules down the exposed path, so the first half
        // changes only the tree, classes and inline styles.
        const kind = step < steps / 2 ? [0, 2, 4, 5][next(4)] : next(7);
        switch (kind) {
          case 5:
            if (item) item.parentElement?.append(item);
            break;
          case 0:
            if (item) item.className = `k${next(9)} k${next(9)}`;
            break;
          case 1: {
            const rule = window.document.styleSheets[0]?.cssRules[next(8)];
            if (rule && "style" in rule)
              (rule.style as Declaration).setProperty("margin-left", `${next(20)}px`);
            break;
          }
          case 2:
            item?.style.setProperty("color", next(2) ? "inherit" : "rgb(9, 9, 9)");
            break;
          case 3:
            window.document.styleSheets[0]?.insertRule(`.k${next(9)} { padding-left: 2px }`, 0);
            break;
          case 4:
            if (item && items.length > 8) item.remove();
            break;
          default:
            change(window, next);
        }
        for (const element of window.document.querySelectorAll("li, b")) {
          const view = window.getComputedStyle(element);
          reads.push(
            view.getPropertyValue("margin-left"),
            view.color,
            view.getPropertyValue("padding-left"),
          );
        }
      }
    } finally {
      window.close();
    }
    return reads;
  }

  it.each([5, 6])(
    "should match jsdom when every element is read after each change (seed %i)",
    (seed) => {
      // Given: a list whose items cycle through pairs of eight rules, more than the four
      // candidates one partition keeps, so items with the same last rule differ in the other.
      // When: classes, rules, inline styles and the tree change between walks.
      // Then: every read equals jsdom's.
      const reads = walkTrace(JSDOM, seed, 40);
      expect(new Set(reads).size, "distinct values read").toBeGreaterThan(8);
      expect(firstDifference(reads, walkTrace(reference.JSDOM, seed, 40))).toBe(null);
    },
    120_000,
  );
});
