// Pins that stylesheet blocks built without cssstyle store, cascade and expose exactly what the cssstyle path does.
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { JSDOM: ReferenceJSDOM }: { JSDOM: typeof JSDOM } = require("jsdom");
type StyleRule = {
  readonly cssText: string;
  readonly style: Iterable<string> & {
    cssText: string;
    readonly length: number;
    item(index: number): string;
    getPropertyValue(name: string): string;
    getPropertyPriority(name: string): string;
    setProperty(name: string, value: string, priority?: string): void;
    removeProperty(name: string): string;
  };
};

// A leading declaration that the lean builder declines and the cssstyle path drops, so the block
// behind it takes the general path while storing the same entries.
const decline = "rundom-decline: 1 !important; ";

const keywords: Record<string, readonly string[]> = {
  display: [
    "block",
    "inline",
    "inline-block",
    "flex",
    "inline-flex",
    "grid",
    "inline-grid",
    "none",
    "contents",
    "flow-root",
  ],
  position: ["static", "relative", "absolute", "fixed", "sticky"],
  "box-sizing": ["border-box", "content-box"],
  "align-items": ["flex-start", "flex-end", "center", "baseline", "stretch"],
  "align-self": ["auto", "flex-start", "flex-end", "center", "baseline", "stretch"],
  "align-content": ["flex-start", "flex-end", "center", "space-between", "space-around", "stretch"],
  "justify-content": [
    "flex-start",
    "flex-end",
    "center",
    "space-between",
    "space-around",
    "space-evenly",
  ],
  "flex-direction": ["row", "row-reverse", "column", "column-reverse"],
  "flex-wrap": ["nowrap", "wrap", "wrap-reverse"],
  overflow: ["hidden", "visible", "auto", "scroll"],
  "overflow-x": ["hidden", "visible", "auto", "scroll"],
  "overflow-y": ["hidden", "visible", "auto", "scroll"],
  visibility: ["visible", "hidden", "collapse"],
  cursor: ["pointer", "default", "auto", "text", "move", "not-allowed"],
  "pointer-events": ["auto", "none"],
  "user-select": ["none", "auto", "text"],
  "font-style": ["normal", "italic"],
  "font-weight": ["normal", "bold", "300", "400", "500", "600", "700"],
  "text-overflow": ["ellipsis", "clip"],
  "object-fit": ["contain", "cover", "fill", "none"],
  "text-transform": ["none", "uppercase", "lowercase", "capitalize"],
  "text-decoration-line": ["none", "underline", "overline", "line-through"],
  "text-decoration-style": ["solid"],
  "text-decoration-thickness": ["auto"],
  "white-space-collapse": ["collapse", "preserve", "preserve-breaks", "break-spaces"],
  "text-wrap-mode": ["wrap", "nowrap"],
  "white-space-trim": ["none"],
  "text-align-all": ["left", "right", "center", "justify", "start", "end"],
  "text-align-last": ["auto"],
  "list-style-type": ["none", "disc"],
  "list-style-position": ["outside", "inside"],
  "list-style-image": ["none"],
  "baseline-source": ["auto"],
  "alignment-baseline": ["baseline", "middle", "text-top", "text-bottom"],
  "baseline-shift": ["0px", "top", "bottom", "sub", "super"],
  "background-image": ["none"],
  "background-attachment": ["scroll"],
  "background-origin": ["padding-box"],
  "background-clip": ["border-box"],
  "background-blend-mode": ["normal"],
  "background-repeat-x": ["repeat", "no-repeat"],
  "background-repeat-y": ["repeat", "no-repeat"],
};
const lengths = [
  "0",
  "1px",
  "8px",
  "0.5em",
  "1.5rem",
  "50%",
  "100vh",
  "-4px",
  "12.25px",
  ".5em",
  "0.875rem",
  "0.02857em",
  "-0.00938em",
  "1.4375rem",
  "1234.5px",
  // Negative zero: cssstyle drops the sign, so the lean path must decline it.
  "-0px",
  "-0em",
  "-0rem",
  "-0%",
  "-0vh",
  "-0.5px",
];
const lengthProperties = [
  "row-gap",
  "column-gap",
  "width",
  "min-width",
  "max-height",
  "margin-bottom",
  "padding-top",
  "right",
  "bottom",
  "max-width",
  "height",
  "min-height",
  "margin-top",
  "padding-left",
  "top",
  "left",
  "font-size",
  "line-height",
  "letter-spacing",
];
const others = [
  "border-top-left-radius: 4px",
  "border-bottom-right-radius: 50%",
  "border-top-right-radius: -2px",
  "transition-duration: 0.25s",
  "transition-duration: 250ms",
  "transition-duration: -1s",
  "transition-delay: -0.5s",
  "transition-delay: 0s",
  "transition-delay: -0s",
  "transition-delay: -0ms",
  "transition-property: default",
  "transition-property: background-color",
  "transition-property: all",
  "transition-property: none",
  "transition-property: inherit",
  "transition-property: revert-rule",
  "font-family: FirstName, LastName, revert-rule",
  'font-family: "revert-rule", serif',
  "transition-behavior: allow-discrete",
  "text-align: left",
  "display: table-cell",
  "overflow: clip",
  "width: auto",
  "max-width: none",
  "margin-left: auto",
  "line-height: 1.5",
  "line-height: -0",
  "z-index: 10",
  "z-index: -1",
  "color: #fff",
  "color: #1976d2",
  "color: rgba(0, 0, 0, 0.87)",
  "color: rgb(255,0,0)",
  "background-color: rgba(25, 118, 210, 0.04)",
  "background-color: transparent",
  "color: red",
  "padding: 0",
  "padding: 8px 16px",
  "padding: 6px 8px 4px",
  "padding: 1px 2px 1px",
  "padding: 1px 2px 3px 2px",
  "margin: 0 auto",
  "margin: -8px",
  "margin: -0px 1px",
  "margin: 1px -0%",
  "border-radius: 4px",
  "border-radius: 4px 8px",
  "border-radius: 50%",
  "transition: background-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms",
  "transition: opacity 200ms, transform 200ms",
  'font-family: "Roboto","Helvetica","Arial",sans-serif',
  "font-family: Inter, system-ui",
  "--gap: 8px",
  "--brand-color: #1976d2",
  "DISPLAY: flex",
  "display: FLEX",
  "display: flex !important",
  "width: 10000000px",
  "padding: -1px",
  // Shorthands CSS-in-JS emits whose stored longhands are their direct expansion.
  ...[
    "center",
    "left",
    "right",
    "justify",
    "start",
    "end",
    "match-parent",
    "CENTER",
    "inherit",
  ].map((value) => `text-align: ${value}`),
  ...[
    "1",
    "none",
    "auto",
    "0",
    "2",
    "1 1 auto",
    "1 0 auto",
    "0 0 auto",
    "0 1 auto",
    "1 1 0%",
    "1 1 0px",
    "1 100px",
    "100px",
    "1 1 0",
    "-1",
    "1 1 content",
    "1.123456",
    "initial",
  ].map((value) => `flex: ${value}`),
  ...["8px", "8px 16px", "0", "1rem", "-1px", "normal", "8px 8px"].map((value) => `gap: ${value}`),
  ...["nowrap", "normal", "pre", "pre-wrap", "pre-line", "break-spaces", "unset"].map(
    (value) => `white-space: ${value}`,
  ),
  ...["middle", "top", "bottom", "baseline", "sub", "text-top", "-2px", "10%", "0", "center"].map(
    (value) => `vertical-align: ${value}`,
  ),
  ...["none", "underline", "line-through", "underline red"].map(
    (value) => `text-decoration: ${value}`,
  ),
  "list-style: none",
  "list-style: disc",
  ...["0", "0 auto", "1px 2px 3px 4px", "auto", "-4px 0", "1px 2px 1px"].map(
    (value) => `inset: ${value}`,
  ),
  ...["''", '""', "none", "normal", "'a'", '"\\201C"', "attr(title)"].map(
    (value) => `content: ${value}`,
  ),
  ...[
    "#fff",
    "#1976D2",
    "#0000",
    "none",
    "transparent",
    "rgb(0, 0, 255)",
    "rgba(0, 0, 0, 0.5)",
    "rgba(0,0,0,0.04)",
    "red",
    "url(a.png) no-repeat",
    "inherit",
  ].map((value) => `background: ${value}`),
  "transition: all 0.2s ease",
  "transition: all 300ms",
  "transition: all",
  "transition: all 150ms cubic-bezier(0.4, 0, 0.2, 1)",
  "background-repeat: no-repeat",
  "background-position: 0% 0%",
  "font-style: italic",
  "background-size: cover",
  "list-style-image: none",
];
const declarations = [
  ...Object.entries(keywords).flatMap(([name, values]) => values.map((v) => `${name}: ${v}`)),
  ...lengthProperties.flatMap((name) => lengths.map((value) => `${name}: ${value}`)),
  ...others,
];
// Whole blocks as CSS-in-JS emits them, plus every declaration on its own.
const blocks = [
  ...declarations,
  'display: flex; align-items: center; padding: 8px 16px; color: rgba(0, 0, 0, 0.87); font-family: "Roboto","Helvetica","Arial",sans-serif; font-size: 0.875rem; border-radius: 4px; transition: background-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms',
  "position: relative; display: inline-flex; box-sizing: border-box; cursor: pointer; user-select: none; margin: 0; padding: 0",
  "display: flex; flex: 1; gap: 8px; text-align: center; white-space: nowrap; vertical-align: middle; background: #fff; text-decoration: none; list-style: none; inset: 0; content: ''",
  "flex: 1; flex-grow: 2",
  "background: #fff; background-color: red",
  "background-color: red; background: none",
  "text-align: center; text-align-last: right",
  "inset: 0; top: 4px",
  "gap: 8px; row-gap: 2px",
  "padding-top: 1px; padding: 2px",
  "padding: 2px; padding-top: 1px",
  "color: red; color: blue",
  "width: 1px; width: 2px !important; width: 3px",
];

/** Every name a block touches: its declared names plus the longhands the general path indexes. */
function touchedNames(window: JSDOM["window"], rule: StyleRule, block: string): string[] {
  const names = new Set(
    block
      .split(";")
      .map((part) => part.split(":")[0]!.trim().toLowerCase())
      .filter(Boolean),
  );
  for (let index = 0; index < rule.style.length; index++) names.add(rule.style.item(index));
  void window;
  return [...names];
}

describe("lean stylesheet declarations", () => {
  it("computes every block exactly as the cssstyle path computes it", () => {
    // Given: each block in a private sheet, once as is and once behind a declined declaration
    const rules = blocks.map((block, i) => `.l${i}{${block}}.f${i}{${decline}${block}}`).join("");
    const markup = blocks.map((_, i) => `<div class="l${i}"></div><div class="f${i}"></div>`);
    const { window } = new JSDOM(`<style>${rules}</style><main>${markup.join("")}</main>`);
    try {
      const computed = blocks.map((_, i) => [
        window.getComputedStyle(window.document.querySelector(`.l${i}`)!),
        window.getComputedStyle(window.document.querySelector(`.f${i}`)!),
      ]);
      // When: the computed values are read before the sheet is exposed, then the rules
      const reads = computed.map(([lean, general]) => ({ lean, general }));
      const cssRules = window.document.styleSheets[0]!.cssRules;
      for (const [i, block] of blocks.entries()) {
        const lean = cssRules[2 * i] as StyleRule;
        const general = cssRules[2 * i + 1] as StyleRule;
        // Then: computed values, public text, indices and per-name reads agree
        for (const name of touchedNames(window, general, block)) {
          expect(reads[i]!.lean!.getPropertyValue(name), `${block} computed ${name}`).toBe(
            reads[i]!.general!.getPropertyValue(name),
          );
          expect(lean.style.getPropertyValue(name), `${block} ${name}`).toBe(
            general.style.getPropertyValue(name),
          );
          expect(lean.style.getPropertyPriority(name), `${block} ${name}!`).toBe(
            general.style.getPropertyPriority(name),
          );
        }
        expect(lean.style.cssText, block).toBe(general.style.cssText);
        expect(lean.cssText.replace(/^\.l\d+/, ""), block).toBe(
          general.cssText.replace(/^\.f\d+/, ""),
        );
        expect([...lean.style], block).toEqual([...general.style]);
        expect(lean.style.length, block).toBe(general.style.length);
      }
    } finally {
      window.close();
    }
  }, 60_000);

  it("applies CSSOM mutations after a lean read as on the cssstyle path", () => {
    // Given: a Material UI rule read once through getComputedStyle in two documents, one lean
    const block = blocks.at(-6)!;
    const run = (prefix: string) => {
      const { window } = new JSDOM(
        `<style>.a{${prefix}${block}}.b{display:block}</style><div class="a b" id="x"></div>`,
      );
      const target = window.document.getElementById("x")!;
      const observed = ["display", "color", "padding", "margin", "border-radius", "transition"];
      const computedText = () => {
        const style = window.getComputedStyle(target);
        return observed.map((name) => style.getPropertyValue(name)).join("|");
      };
      const first = computedText();
      const sheet = window.document.styleSheets[0]!;
      const rule = sheet.cssRules[0] as StyleRule;
      // When: the rule is edited through every CSSOM entry point
      const steps: string[] = [first];
      const read = () => {
        steps.push(computedText(), rule.style.cssText, String(rule.style.length));
      };
      rule.style.setProperty("padding", "4px");
      read();
      rule.style.setProperty("color", "red", "important");
      read();
      rule.style.removeProperty("display");
      read();
      rule.style.cssText = "margin: 0 auto; border-radius: 2px";
      read();
      sheet.insertRule(`.a{${block}}`, 0);
      read();
      sheet.deleteRule(1);
      read();
      window.close();
      return steps.map((step) => step.replaceAll("rundom-decline", ""));
    };
    // Then: each step reads identically
    expect(run("")).toEqual(run(decline));
  }, 60_000);

  it("computes single declarations as jsdom computes them", () => {
    // Given: every single declaration in a sheet, in RunDOM and in jsdom 31.0.1
    // RunDOM already differed from jsdom on these before lean blocks existed; they take the
    // cssstyle path (or a computed path the lean blocks do not touch) either way.
    const knownDifferences = new Set([
      "line-height: 50%",
      "line-height: -0%",
      "transition-duration: -1s",
      "transition: opacity 200ms, transform 200ms",
      "text-decoration: underline red",
    ]);
    const single = declarations.filter(
      (text) => !/!important|^--|^[A-Z]/.test(text) && !knownDifferences.has(text),
    );
    const rules = single.map((text, i) => `.s${i}{${text}}`).join("");
    const markup = `<style>${rules}</style>${single.map((_, i) => `<p class="s${i}"></p>`).join("")}`;
    const ours = new JSDOM(markup).window;
    const theirs = new ReferenceJSDOM(markup).window;
    try {
      for (const [i, text] of single.entries()) {
        const name = text.split(":")[0]!.trim();
        // When: the declared property is read from getComputedStyle
        const read = (window: typeof ours | typeof theirs) =>
          window.getComputedStyle(window.document.querySelector(`.s${i}`)!).getPropertyValue(name);
        // Then: both report the same value
        expect(read(ours), text).toBe(read(theirs));
      }
    } finally {
      ours.close();
      theirs.close();
    }
  }, 60_000);
});

// Inline style attributes as markup and CSS-in-JS write them, including near misses the lean
// inline reader must leave to cssstyle.
const inlineTexts = [
  ...declarations,
  "color: red;",
  "color:red",
  " color : red ; ",
  "color: red;;",
  ";",
  "   ",
  "color:red;display:block",
  "display: flex; color: red; width: 10px; cursor: pointer",
  "cursor:pointer;user-select:none;box-sizing:border-box",
  "display: block; display: flex",
  "padding: 1px; padding-top: 2px",
  "margin-top: 1px; top: 2px",
  "transition: opacity 1s; transition-duration: 2s",
  "transition-duration: 1s; transition-delay: 2s",
  "color: var(--x)",
  "color: inherit",
  "display: initial",
  "width: unset",
  "visibility: revert",
  "font-family: inherit",
  "color: Red",
  "Color: red",
  "-webkit-user-select: none",
  "rundom-unknown: 1",
  "color: red !important",
  "color: red ! important",
  "color:  red",
  "width:\t10px",
  "width: 10px\n",
  "font-family: Inter,  system-ui",
  "font-family: Inter , system-ui",
  "font-family: 'Inter', serif",
  "color: rgb(0,  0, 0)",
  "color: rgb(0 0 0)",
  "color: rgba(0,0,0,.5)",
  "background-color: #FFF",
  "color: /* c */ red",
  "width: calc(1px + 2px)",
  "color: red; width: 10px; height: 10px; top: 0; left: 0; right: 0; bottom: 0; display: flex; cursor: pointer",
];
const camel = (name: string) =>
  name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
/** Every name a text declares, lowercased, plus a fixed set of names the cascade touches. */
function inlineNames(text: string): string[] {
  const declared = text.split(";").map((part) => (part.split(":")[0] ?? "").trim().toLowerCase());
  return [...new Set([...declared.filter(Boolean), "display", "color", "padding-top", "margin"])];
}
type ScriptWindow = JSDOM["window"];
/** The HTML element a fixture just created; anything else is a broken fixture. */
function present(window: ScriptWindow, value: unknown): ScriptElement {
  if (!(value instanceof window.HTMLElement)) throw new Error("fixture element is missing");
  return value;
}
type ScriptElement = InstanceType<ScriptWindow["HTMLElement"]>;
/** What script observes for an inline style after a computed read, in read order. */
function inlineObservations(window: ScriptWindow, element: ScriptElement, text: string): unknown[] {
  const computed = window.getComputedStyle(element);
  const names = inlineNames(text);
  const style = element.style;
  return [
    names.map((name) => computed.getPropertyValue(name)),
    style.cssText,
    style.length,
    Array.from({ length: style.length + 1 }, (_, index) => style.item(index)),
    names.map((name) => [style.getPropertyValue(name), Reflect.get(style, camel(name))]),
    element.getAttribute("style"),
  ];
}

describe("lean inline declarations", () => {
  it("computes and exposes every inline text exactly as the cssstyle path does", () => {
    // Given: each text on one element as is and on one behind a declaration cssstyle drops
    const markup = inlineTexts
      .map((text, i) => {
        const value = JSON.stringify(text).slice(1, -1).replaceAll('"', "&quot;");
        return `<div id="l${i}" style="${value}"></div><div id="f${i}" style="${decline}${value}"></div>`;
      })
      .join("");
    const { window } = new JSDOM(`<style>div{color:green}</style><main>${markup}</main>`);
    try {
      for (const [i, text] of inlineTexts.entries()) {
        const lean = present(window, window.document.getElementById(`l${i}`));
        const general = present(window, window.document.getElementById(`f${i}`));
        const values = (element: ScriptElement) => {
          const computed = window.getComputedStyle(element);
          return [...computed].map((name) => `${name}:${computed.getPropertyValue(name)}`);
        };
        // When: every computed value is read first, then the inline declaration
        // Then: both elements report the same computed values, text, indices and per-name reads
        expect(values(lean), text).toEqual(values(general));
        const general_ = inlineObservations(window, general, text);
        general_[5] = String(general_[5]).replace(decline, "");
        expect(inlineObservations(window, lean, text), text).toEqual(general_);
      }
    } finally {
      window.close();
    }
  }, 60_000);

  it("computes and exposes every inline text as jsdom does", () => {
    // Given: each text as an element's style attribute in RunDOM and in jsdom 31.0.1
    // RunDOM already differed from jsdom on these before lean inline reads; all take the cssstyle
    // path. The last two differ in el.style: longhand index order and the legacy alias's name.
    const knownDifferences = new Set([
      "line-height: 50%",
      "line-height: -0%",
      "transition-duration: -1s",
      "transition: opacity 200ms, transform 200ms",
      "text-decoration: underline red",
      "transition: opacity 1s; transition-duration: 2s",
      "-webkit-user-select: none",
    ]);
    const texts = inlineTexts.filter((text) => !knownDifferences.has(text));
    const ours = new JSDOM("<main></main>").window;
    const theirs = new ReferenceJSDOM("<main></main>").window;
    try {
      for (const text of texts) {
        // When: the attribute is set, the computed value is read, then the inline declaration
        const observe = (window: ScriptWindow) => {
          const element = present(window, window.document.createElement("div"));
          present(window, window.document.querySelector("main")).append(element);
          element.setAttribute("style", text);
          return inlineObservations(window, element, text);
        };
        // Then: both report the same values
        expect(observe(ours), text).toEqual(observe(theirs));
      }
    } finally {
      ours.close();
      theirs.close();
    }
  }, 60_000);

  it("keeps the cascade and its invalidation identical to jsdom", () => {
    // Given: inline blocks against author rules, inheritance, shadow DOM and every write path
    const scenario = (window: ScriptWindow): string[] => {
      const { document } = window;
      const root = document.createElement("main");
      document.body?.append(root);
      root.innerHTML =
        '<style>.a{color:blue;width:5px!important}.a>span{display:block}</style><div class="a" style="color: red; width: 10px; visibility: hidden; cursor: pointer"><span></span></div><p style="display:none"></p><section id="host"></section>';
      const div = present(window, document.querySelector("div"));
      const span = present(window, document.querySelector("span"));
      const p = present(window, document.querySelector("p"));
      const shadow = present(window, document.getElementById("host")).attachShadow({
        mode: "open",
      });
      shadow.innerHTML = '<style>b{color:blue}</style><b style="color: red; cursor: move"></b>';
      const read = (element: ScriptElement, names: readonly string[]) => {
        const computed = window.getComputedStyle(element);
        return names.map((name) => computed.getPropertyValue(name)).join("|");
      };
      const all = ["color", "width", "visibility", "cursor", "display"];
      const steps = [
        read(div, all),
        read(span, all),
        read(p, all),
        read(present(window, shadow.querySelector("b")), all),
      ];
      // When: the inline block changes after a computed read through each write path
      div.setAttribute("style", "color: green; cursor: move");
      steps.push(read(div, all), read(span, all));
      div.style.color = "black";
      steps.push(read(div, all), read(span, all));
      div.style.cssText = "visibility: collapse; display: flex";
      steps.push(read(div, all), read(span, all));
      div.removeAttribute("style");
      steps.push(read(div, all), read(span, all));
      p.style.display = "";
      steps.push(read(p, all), p.getAttribute("style") ?? "null");
      return steps;
    };
    const ours = new JSDOM("").window;
    const theirs = new ReferenceJSDOM("").window;
    try {
      const steps = scenario(ours);
      // Then: inline beats the author rule but loses to its !important, and children inherit
      expect(steps.slice(0, 4)).toEqual([
        "rgb(255, 0, 0)|5px|hidden|pointer|block",
        "rgb(255, 0, 0)|auto|hidden|pointer|block",
        "rgb(0, 0, 0)|auto|visible|auto|none",
        "rgb(255, 0, 0)|auto|visible|move|inline",
      ]);
      expect(steps).toEqual(scenario(theirs));
    } finally {
      ours.close();
      theirs.close();
    }
  });

  it("reads lean inline blocks without forking cssstyle's lexer, before and after a rewrite", () => {
    // Given: a fresh process counting cssstyle lexer forks and parser loads
    const runtime = fileURLToPath(new URL("../../dom/dist/css-runtime.cjs", import.meta.url));
    const entry = fileURLToPath(new URL("../dist/jsdom.cjs", import.meta.url));
    const output = execFileSync(
      process.execPath,
      [
        "--input-type=commonjs",
        "-e",
        `
        const runtime = require(${JSON.stringify(runtime)});
        const counts = { forks: 0, parsers: 0 };
        const tree = runtime.cssTree;
        const fork = tree.fork;
        tree.fork = function (...args) { counts.forks++; return fork.apply(this, args); };
        const parser = Object.getOwnPropertyDescriptor(runtime, "cssValueParser");
        Object.defineProperty(runtime, "cssValueParser", {
          get() { counts.parsers++; return parser.get.call(this); },
        });
        const { JSDOM } = require(${JSON.stringify(entry)});
        const { window } = new JSDOM(
          '<div id="a" style="cursor: pointer; width: 10px; box-sizing: border-box"></div><p id="b" style="color: red"></p>',
        );
        const a = window.document.getElementById("a");
        const b = window.document.getElementById("b");
        // When: computed values are read, the attribute is rewritten and read again
        const values = [window.getComputedStyle(a).cursor, window.getComputedStyle(b).color];
        b.setAttribute("style", "display: inline-block; font-weight: bold");
        values.push(window.getComputedStyle(b).display, window.getComputedStyle(b).fontWeight);
        process.stdout.write(JSON.stringify({ values, counts }));
        `,
      ],
      { encoding: "utf8", timeout: 30000 },
    );
    const { values, counts } = JSON.parse(output) as {
      values: string[];
      counts: { forks: number; parsers: number };
    };
    // Then: the values are jsdom's and cssstyle never forked its lexer or loaded its parser API
    expect(values).toEqual(["pointer", "rgb(255, 0, 0)", "inline-block", "700"]);
    expect(counts).toEqual({ forks: 0, parsers: 0 });
  });
});
