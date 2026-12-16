// Pins that computed reads of undeclared longhands answer what a materialized declaration and jsdom 31.0.1 answer, without materializing.
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { JSDOM: ReferenceJSDOM }: { JSDOM: typeof JSDOM } = require("jsdom");
type Window = JSDOM["window"];
type Element = InstanceType<Window["Element"]>;
type Declaration = ReturnType<Window["getComputedStyle"]>;

type Fixture = {
  readonly html: string;
  readonly target: (window: Window) => Element;
  readonly pseudo?: string;
  /** Declares the property under test on the target's parent; returns the undo. */
  readonly prepare?: (window: Window, name: string, value: string) => void;
};

function required<T>(value: T | null, what: string): T {
  if (value === null) throw new Error(`Expected ${what}`);
  return value;
}
const byId = (window: Window) =>
  required(window.document.getElementById("t"), "a fixture element with id t");
const unusedSheet = "<style>.unused { color: red }</style>";
const shorthands =
  "transition: opacity 1s; list-style: square; inset: 1px; place-items: center; text-decoration: underline; columns: 2; grid-area: 1 / 2; white-space: pre; animation: x 1s; overflow: hidden; outline: 1px solid; gap: 1px; margin-inline: 4px; flex-flow: column wrap; border-radius: 2px; font: bold 12px serif; border-block-color: red; padding-inline: 3px; text-wrap: balance; container-name: c; scroll-margin: 2px; inset-block: 2px; place-self: end; background: url(x.png) no-repeat; word-wrap: break-word; -webkit-box-flex: 1";
const userAgentElements = [
  "<p id=t>p</p>",
  "<button id=t>b</button>",
  "<input id=t>",
  "<input id=t type=hidden>",
  "<input id=t type=tel>",
  "<textarea id=t></textarea>",
  "<select id=t><option>o</option></select>",
  "<mark id=t>m</mark>",
  "<a id=t href=x>a</a>",
  "<bdi id=t>b</bdi>",
  "<ul><li id=t>l</li></ul>",
  "<h1 id=t>h</h1>",
  "<table><tbody><tr><td id=t>c</td></tr></tbody></table>",
  "<dialog id=t></dialog>",
  "<details open><summary id=t>s</summary></details>",
  "<div id=t hidden></div>",
  "<pre id=t></pre>",
  "<svg><circle id=t /></svg>",
];

const fixtures: Record<string, Fixture> = {
  "a plain element in a document without stylesheets": {
    html: "<div><span id=t>x</span></div>",
    target: byId,
  },
  "a plain element under an unrelated stylesheet": {
    html: unusedSheet + "<div><span id=t>x</span></div>",
    target: byId,
  },
  "an element whose parent declares the property": {
    html: "<div id=p><span id=t>x</span></div>",
    target: byId,
    prepare(window, name, value) {
      window.document.getElementById("p")?.style.setProperty(name, value);
    },
  },
  "an element whose parent declares the property under a stylesheet": {
    html: unusedSheet + "<div id=p><span id=t>x</span></div>",
    target: byId,
    prepare(window, name, value) {
      window.document.getElementById("p")?.style.setProperty(name, value);
    },
  },
  "an element with winners for other properties": {
    html: "<style>#t { width: 3px } .c { cursor: pointer }</style><div class=c><span id=t style='z-index: 2; float: left'>x</span></div>",
    target: byId,
  },
  "an element with shorthand winners in a rule": {
    html: `<style>#t { ${shorthands} }</style><div><span id=t>x</span></div>`,
    target: byId,
  },
  "an element with inline shorthand winners": {
    html: `<div><span id=t style="${shorthands}">x</span></div>`,
    target: byId,
  },
  "an element with all: unset": {
    html: "<style>#t { all: unset; opacity: .5 }</style><div><span id=t>x</span></div>",
    target: byId,
  },
  "an element under a display:none ancestor": {
    html: "<style>.hide { display: none; pointer-events: none }</style><div class=hide><span id=t>x</span></div>",
    target: byId,
  },
  "an element with flow-relative margins and vertical writing": {
    html: "<style>#t { writing-mode: vertical-rl; margin-inline-start: 3px; padding-block-end: 2px }</style><div dir=rtl><span id=t>x</span></div>",
    target: byId,
  },
  "an element with explicit inheritance": {
    html: "<style>#p { float: left; transform: scale(2) } #t { float: inherit; transform: inherit }</style><div id=p><span id=t>x</span></div>",
    target: byId,
  },
  "a detached element": {
    html: "",
    target: (window) => window.document.createElement("div"),
  },
  "a detached child of a styled detached parent": {
    html: "",
    target: (window) => {
      const parent = window.document.createElement("div");
      parent.style.setProperty("transform", "scale(2)");
      return parent.appendChild(window.document.createElement("span"));
    },
  },
  "a ::before pseudo-element": {
    html: "<style>#t::before { content: 'x' }</style><div><span id=t>x</span></div>",
    target: byId,
    pseudo: "::before",
  },
  "a ::after pseudo-element without stylesheets": {
    html: "<div><span id=t>x</span></div>",
    target: byId,
    pseudo: "::after",
  },
  "a shadow-tree element": {
    html: "<div id=h></div>",
    target: (window) => {
      const host = window.document.getElementById("h");
      if (!host) throw new Error("Expected a shadow host");
      const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
      if (!root.firstChild) root.innerHTML = "<style>p { color: red }</style><p id=t>s</p>";
      const target = root.getElementById("t");
      if (!target) throw new Error("Expected a shadow-tree element");
      return target;
    },
  },
  "the root element": {
    html: "<div>x</div>",
    target: (window) => required(window.document.documentElement, "a root element"),
  },
  "the body under a stylesheet": {
    html: unusedSheet + "<div>x</div>",
    target: (window) => required(window.document.body, "a body"),
  },
  ...Object.fromEntries(
    userAgentElements.flatMap((html) => [
      [`user-agent element ${html}`, { html, target: byId }],
      [`user-agent element ${html} under a stylesheet`, { html: unusedSheet + html, target: byId }],
    ]),
  ),
};

// Materialized RunDOM values that already differed from jsdom 31.0.1 before reads were deferred,
// keyed by fixture with and without the unrelated stylesheet. RunDOM inherits fewer properties
// than jsdom's definitions mark inherited, and its user-agent sheet and shorthand expansion are
// smaller. Remove a name once its materialized value matches jsdom.
const knownDivergences: Record<string, string> = {
  "a shadow-tree element": "margin-block-end margin-block-start margin-bottom margin-top",
  "an element whose parent declares the property":
    "-webkit-text-fill-color -webkit-text-stroke-color -webkit-text-stroke-width accent-color border-collapse border-spacing caret-color color-interpolation color-interpolation-filters empty-cells fill-opacity hyphenate-limit-chars hyphenate-limit-lines hyphenate-limit-zone image-orientation initial-letter-align initial-letter-wrap interest-delay-end interest-delay-start line-height-step line-padding list-style-image list-style-position list-style-type marker-end marker-mid marker-start math-depth quotes ruby-align ruby-merge stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity stroke-width tab-size text-align-all text-align-last text-autospace text-combine-upright text-decoration-skip-box text-decoration-skip-spaces text-emphasis-color text-emphasis-position text-emphasis-style text-indent text-justify text-size-adjust text-spacing-trim text-underline-offset text-underline-position text-wrap-mode voice-balance",
  "an element with flow-relative margins and vertical writing": "padding-left",
  "an element with inline shorthand winners":
    "background-repeat-block background-repeat-inline border-end-end-radius border-end-start-radius border-start-end-radius border-start-start-radius bottom inset-inline-end inset-inline-start overflow-block overflow-inline overflow-wrap overflow-x overflow-y padding-left padding-right scroll-margin-block-end scroll-margin-block-start scroll-margin-inline-end scroll-margin-inline-start text-decoration-color top",
  "an element with shorthand winners in a rule":
    "background-repeat-block background-repeat-inline border-end-end-radius border-end-start-radius border-start-end-radius border-start-start-radius bottom inset-inline-end inset-inline-start overflow-block overflow-inline overflow-wrap overflow-x overflow-y padding-left padding-right scroll-margin-block-end scroll-margin-block-start scroll-margin-inline-end scroll-margin-inline-start text-decoration-color top",
  "an element with winners for other properties": "inline-size",
  "user-agent element <a id=t href=x>a</a>":
    "-webkit-text-fill-color -webkit-text-stroke-color border-block-end-color border-block-start-color border-bottom-color border-inline-end-color border-inline-start-color border-left-color border-right-color border-top-color caret-color color column-rule-color cursor outline-color row-rule-color text-decoration-color text-decoration-line text-emphasis-color",
  "user-agent element <button id=t>b</button>":
    "align-content appearance box-sizing text-align-all",
  "user-agent element <details open><summary id=t>s</summary></details>":
    "counter-increment list-style-position list-style-type",
  "user-agent element <dialog id=t></dialog>":
    "background-color block-size border-block-end-style border-block-end-width border-block-start-style border-block-start-width border-bottom-style border-bottom-width border-inline-end-style border-inline-end-width border-inline-start-style border-inline-start-width border-left-style border-left-width border-right-style border-right-width border-top-style border-top-width height inline-size inset-inline-end inset-inline-start left margin-block-end margin-block-start margin-bottom margin-inline-end margin-inline-start margin-left margin-right margin-top padding-block-end padding-block-start padding-bottom padding-inline-end padding-inline-start padding-left padding-right padding-top position right width",
  "user-agent element <h1 id=t>h</h1>":
    "font-size font-weight margin-block-end margin-block-start margin-bottom margin-top",
  "user-agent element <input id=t type=hidden>":
    "align-content overflow-block overflow-inline overflow-x overflow-y",
  "user-agent element <input id=t type=tel>":
    "align-content appearance overflow-block overflow-inline overflow-x overflow-y",
  "user-agent element <input id=t>":
    "align-content appearance overflow-block overflow-inline overflow-x overflow-y",
  "user-agent element <p id=t>p</p>":
    "margin-block-end margin-block-start margin-bottom margin-top",
  "user-agent element <pre id=t></pre>":
    "margin-block-end margin-block-start margin-bottom margin-top text-wrap-mode white-space-collapse",
  "user-agent element <select id=t><option>o</option></select>":
    "appearance background-color box-sizing",
  "user-agent element <svg><circle id=t /></svg>": "transform-origin",
  "user-agent element <table><tbody><tr><td id=t>c</td></tr></tbody></table>":
    "alignment-baseline border-spacing padding-block-end padding-block-start padding-bottom padding-inline-end padding-inline-start padding-left padding-right padding-top",
  "user-agent element <textarea id=t></textarea>": "appearance white-space-collapse",
  "user-agent element <ul><li id=t>l</li></ul>": "text-align-all text-align-last",
};

function camelName(name: string): string {
  const camel = name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
  return name.startsWith("-webkit-") ? "webkit" + camel.slice("Webkit".length) : camel;
}

function longhands(window: Window): string[] {
  const style = window.getComputedStyle(
    required(window.document.documentElement, "a root element"),
  );
  return Array.from({ length: style.length }, (_, index) => style.item(index));
}

/** One non-initial value per longhand that jsdom accepts and computes differently from the unset value. */
let parentValues: Map<string, string> | undefined;
function declaredValues(names: readonly string[]): Map<string, string> {
  if (parentValues) return parentValues;
  const candidates =
    "none auto 1px 2 10px hidden red center bold italic pointer scroll fixed absolute flex rtl uppercase underline 0.5 1s url(x.png) nowrap column wrap --x small-caps solid collapse start end both left right break-all clip contain strict isolate multiply sticky smooth manual stretch baseline space-between row dense hide always avoid balance fill stroke all inset round square circle lower-roman inside repeat-x cover border-box content-box horizontal vertical-rl x 45deg mixed upright sub italic".split(
      " ",
    );
  const { window } = new ReferenceJSDOM("<div id=p></div>");
  const parent = window.document.getElementById("p");
  if (!parent) throw new Error("Expected the probe element");
  const values = new Map<string, string>();
  for (const name of names) {
    const unset = window.getComputedStyle(parent).getPropertyValue(name);
    for (const candidate of candidates) {
      parent.style.setProperty(name, candidate);
      const accepted = parent.style.getPropertyValue(name) !== "";
      const differs = window.getComputedStyle(parent).getPropertyValue(name) !== unset;
      parent.style.removeProperty(name);
      if (accepted && differs) {
        values.set(name, candidate);
        break;
      }
    }
  }
  window.close();
  return (parentValues = values);
}

type Reads = { deferred: string; camel: string; dashed: string; materialized: string };

/** Reads every longhand on a fresh computation, then the same view after enumeration. */
function rundomReads(fixture: Fixture, names: readonly string[], values: Map<string, string>) {
  const { window } = new JSDOM(fixture.html);
  const reads = new Map<string, Reads>();
  try {
    const target = fixture.target(window);
    for (const [index, name] of names.entries()) {
      const value = values.get(name);
      if (fixture.prepare && value === undefined) continue;
      if (fixture.prepare && value !== undefined) fixture.prepare(window, name, value);
      // Any attribute write advances the style revision, so no frame or snapshot survives.
      required(window.document.documentElement, "a root element").setAttribute(
        "data-revision",
        String(index),
      );
      const style: Declaration = window.getComputedStyle(target, fixture.pseudo);
      const deferred = style.getPropertyValue(name);
      const camel = String(Reflect.get(style, camelName(name)));
      void style.length;
      reads.set(name, {
        deferred,
        camel,
        dashed: String(Reflect.get(style, name)),
        materialized: style.getPropertyValue(name),
      });
      if (fixture.prepare) window.document.getElementById("p")?.style.removeProperty(name);
    }
  } finally {
    window.close();
  }
  return reads;
}

function referenceReads(fixture: Fixture, names: readonly string[], values: Map<string, string>) {
  const { window } = new ReferenceJSDOM(fixture.html);
  const reads = new Map<string, string>();
  try {
    const target = fixture.target(window);
    for (const name of names) {
      const value = values.get(name);
      if (fixture.prepare && value === undefined) continue;
      if (fixture.prepare && value !== undefined) fixture.prepare(window, name, value);
      reads.set(name, window.getComputedStyle(target, fixture.pseudo).getPropertyValue(name));
      if (fixture.prepare) window.document.getElementById("p")?.style.removeProperty(name);
    }
  } finally {
    window.close();
  }
  return reads;
}

describe("getComputedStyle longhand reads", () => {
  const { window: probe } = new JSDOM("");
  const names = longhands(probe);
  probe.close();

  it("should enumerate the same longhands as jsdom", () => {
    // Given: a computed declaration in each implementation
    const { window } = new ReferenceJSDOM("");
    // When: both enumerate their longhands
    // Then: the lists are identical, so every longhand below is exercised in both
    expect(names).toEqual(longhands(window));
    expect(names.length).toBeGreaterThan(500);
    window.close();
  });

  for (const [name, fixture] of Object.entries(fixtures)) {
    it(`should answer every longhand of ${name} as the materialized declaration and jsdom do`, () => {
      // Given: the fixture in RunDOM and in jsdom, and a non-initial parent value per longhand
      const values = declaredValues(names);
      // When: each longhand is read on a fresh computation and again after enumeration
      const ours = rundomReads(fixture, names, values);
      const theirs = referenceReads(fixture, names, values);
      // Then: every access form agrees with the materialized value, and with jsdom outside the
      // divergences that predate deferred initial values
      const known = new Set(knownDivergences[name.replace(/ under a stylesheet$/, "")]?.split(" "));
      const disagreements: string[] = [];
      for (const [property, read] of ours) {
        const reference = theirs.get(property);
        if (
          read.deferred !== read.materialized ||
          read.camel !== read.materialized ||
          read.dashed !== read.materialized ||
          (read.materialized !== reference && !known.has(property))
        )
          disagreements.push(`${property}: ${JSON.stringify(read)} jsdom ${reference}`);
      }
      expect(disagreements).toEqual([]);
      expect(ours.size).toBe(fixture.prepare ? values.size : names.length);
    }, 60_000);
  }
});

const cheapProperties = [
  "transform",
  "float",
  "clear",
  "isolation",
  "mixBlendMode",
  "objectFit",
  "willChange",
  "filter",
  "opacity",
  "zIndex",
  "position",
];

describe("getComputedStyle initial-value reads", () => {
  it("should answer undeclared non-inherited longhands without materializing a declaration", () => {
    // Given: a fresh process counting every declaration cssstyle constructs
    const runtime = fileURLToPath(new URL("../../dom/dist/css-runtime.cjs", import.meta.url));
    const entry = fileURLToPath(new URL("../dist/jsdom.cjs", import.meta.url));
    const output = execFileSync(
      process.execPath,
      [
        "--input-type=commonjs",
        "-e",
        `
        const runtime = require(${JSON.stringify(runtime)});
        const counts = { declarations: 0 };
        const original = Object.getOwnPropertyDescriptor(runtime, "cssStyle");
        let counted;
        Object.defineProperty(runtime, "cssStyle", {
          get() {
            if (counted) return counted;
            const real = original.get ? original.get.call(runtime) : original.value;
            class Counting extends real.CSSStyleDeclaration {
              constructor(...args) { super(...args); counts.declarations++; }
            }
            return (counted = new Proxy(real, {
              get: (target, key) => (key === "CSSStyleDeclaration" ? Counting : Reflect.get(target, key)),
            }));
          },
        });
        const { JSDOM } = require(${JSON.stringify(entry)});
        const properties = ${JSON.stringify(cheapProperties)};
        const items = '<span class="a">x</span><b class="b">y</b><i>z</i>'.repeat(8);
        const result = {};
        const run = (sheet, read) => {
          const { window } = new JSDOM(sheet + "<div id=w>w</div><section>" + items + "</section>");
          void window.getComputedStyle(window.document.getElementById("w")).display;
          const before = counts.declarations;
          const values = new Set();
          for (const element of window.document.querySelectorAll("section > *"))
            for (const property of read) values.add(property + "=" + window.getComputedStyle(element)[property]);
          window.close();
          return { values: [...values], declarations: counts.declarations - before };
        };
        for (const [name, sheet] of [["bare", ""], ["styled", "<style>.a { color: red; width: 3px } .b { margin: 1px }</style>"]]) {
          // When: one read prepares the stylesheet, then every element reads display alone,
          // and in a second window display and then each undeclared property
          const baseline = run(sheet, ["display"]).declarations;
          const { values, declarations } = run(sheet, ["display", ...properties]);
          result[name] = { values: values.slice(1), added: declarations - baseline };
        }
        process.stdout.write(JSON.stringify(result));
        `,
      ],
      { encoding: "utf8", timeout: 30000 },
    );
    const result = JSON.parse(output) as Record<string, { values: string[]; added: number }>;
    // Then: both documents read the initial values and construct no declaration beyond the
    // ancestor frames a display read already resolves
    const initial = [
      "transform=none",
      "float=none",
      "clear=none",
      "isolation=auto",
      "mixBlendMode=normal",
      "objectFit=fill",
      "willChange=auto",
      "filter=none",
      "opacity=1",
      "zIndex=auto",
      "position=static",
    ];
    expect(result).toEqual({
      bare: { values: initial, added: 0 },
      styled: { values: initial, added: 0 },
    });
  });

  function enumeration(style: Declaration) {
    const keys: string[] = [];
    for (const key in style) keys.push(key);
    const items = Array.from({ length: style.length }, (_, index) => style.item(index));
    return {
      items,
      values: items.map((name) => style.getPropertyValue(name)),
      cssText: style.cssText,
      keys: Object.keys(style),
      forIn: keys,
      json: JSON.stringify(style),
    };
  }

  it("should enumerate the same declaration whether or not deferred reads came first", () => {
    // Given: two identical documents with rules, inline style and a pseudo-element
    const html =
      "<style>.c { width: 3px; transition: opacity 1s } #t::before { content: 'x' }</style><div class=c><span id=t class=c style='z-index: 2'>x</span></div>";
    const first = new JSDOM(html).window;
    const second = new JSDOM(html).window;
    try {
      const target = (window: Window) => byId(window);
      // When: one document reads undeclared longhands before enumerating and the other enumerates directly
      for (const pseudo of [undefined, "::before"]) {
        const early = first.getComputedStyle(target(first), pseudo);
        for (const property of cheapProperties) void Reflect.get(early, property);
        // Then: length, items, values, cssText, keys, for...in and JSON are identical
        expect(enumeration(first.getComputedStyle(target(first), pseudo))).toEqual(
          enumeration(second.getComputedStyle(target(second), pseudo)),
        );
      }
    } finally {
      first.close();
      second.close();
    }
  });

  it("should reflect rules, inline styles, classes and parent styles on the next read", () => {
    // Given: a child with nothing declared, in RunDOM and in jsdom
    const html = "<style id=s></style><div id=p><span id=t>x</span></div>";
    const steps = (window: Window) => {
      const parent = window.document.getElementById("p");
      const sheet = window.document.getElementById("s");
      const target = byId(window);
      if (!parent || !sheet) throw new Error("Expected the fixture elements");
      const read = (property: string) =>
        String(Reflect.get(window.getComputedStyle(target), property));
      const seen = [
        read("float"),
        read("isolation"),
        read("objectFit"),
        read("cursor"),
        read("transform"),
      ];
      // When: a rule is added, an inline style set, a class toggled and the parent restyled
      sheet.textContent = "#t { float: left } .on { object-fit: cover }";
      seen.push(read("float"));
      target.style.setProperty("isolation", "isolate");
      seen.push(read("isolation"));
      target.classList.add("on");
      seen.push(read("objectFit"));
      target.classList.remove("on");
      seen.push(read("objectFit"));
      parent.style.setProperty("cursor", "pointer");
      parent.style.setProperty("transform", "scale(2)");
      seen.push(read("cursor"), read("transform"));
      return seen;
    };
    const ours = new JSDOM(html).window;
    const theirs = new ReferenceJSDOM(html).window;
    try {
      // Then: every read is jsdom's: changed winners show, the inherited cursor follows the parent
      // and the non-inherited transform keeps its initial value
      expect(steps(ours)).toEqual(steps(theirs));
      expect(steps(new JSDOM(html).window).slice(5)).toEqual([
        "left",
        "isolate",
        "cover",
        "fill",
        "pointer",
        "none",
      ]);
    } finally {
      ours.close();
      theirs.close();
    }
  });
});
