// Pins that fresh computed views reusing a remembered frame or user-agent snapshot, user-agent matches kept across inline writes, receivers resolved without a slot on the view, and declaration classes shared between Windows all read as jsdom 31.0.1 does.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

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
