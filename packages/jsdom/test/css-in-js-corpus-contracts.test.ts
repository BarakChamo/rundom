// Pins that real Emotion, Material UI and Tailwind output computes and serializes exactly as jsdom 31.3.0 does.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const { JSDOM: ReferenceJSDOM }: { JSDOM: typeof JSDOM } = createRequire(import.meta.url)("jsdom");
type ScriptWindow = JSDOM["window"];

/** Checked-in generator output; see each file's first line for its source. */
const corpus = ["emotion", "mui", "mui-text-field", "tailwind"].map((name) => ({
  name,
  css: readFileSync(new URL(`./fixtures/css-in-js/${name}.css`, import.meta.url), "utf8"),
}));

// Longhands jest-dom (toBeVisible, toHaveStyle), Testing Library and user-event read, plus the
// longhands of the shorthands these sheets declare.
const longhands = [
  "display",
  "visibility",
  "opacity",
  "pointer-events",
  "color",
  "background-color",
  "cursor",
  "position",
  "z-index",
  "box-sizing",
  "width",
  "max-width",
  "margin-top",
  "padding-left",
  "border-top-width",
  "border-top-style",
  "font-size",
  "font-weight",
  "font-family",
  "line-height",
  "text-transform",
  "text-align-all",
  "white-space-collapse",
  "text-wrap-mode",
  "text-decoration-line",
  "vertical-align",
  "overflow-x",
  "flex-direction",
  "flex-grow",
  "flex-basis",
  "align-items",
  "justify-content",
  "justify-items",
  "row-gap",
  "top",
  "left",
  "list-style-type",
  "content",
  "transition-duration",
  "box-shadow",
  "background-image",
];
const shorthands = [
  "background",
  "flex",
  "gap",
  "inset",
  "text-align",
  "white-space",
  "vertical-align",
  "text-decoration",
  "list-style",
  "overflow",
  "place-items",
  "box-shadow",
  "transition",
  "padding",
  "margin",
  "border",
  "border-radius",
  "outline",
];

/** One element per class the sheet's selectors name, each with a child that inherits from it. */
function markup(css: string): string {
  const names = new Set<string>();
  for (const [, raw] of css.matchAll(/\.((?:\\.|[\w-])+)/g))
    names.add(raw!.replace(/\\(.)/g, "$1"));
  const elements = [...names].map(
    (name) => `<div class="${name}"><span>x</span><button>b</button></div>`,
  );
  return `<!doctype html><html><head><style>${css}</style></head><body>${elements.join("")}<ul><li>i</li></ul></body></html>`;
}

/** What test tools observe: every listed longhand of every element, in document order. */
function computedReads(window: ScriptWindow): string[] {
  return [...window.document.querySelectorAll("body *")].flatMap((element) => {
    const style = window.getComputedStyle(element);
    const label = `${element.localName}.${element.className}`;
    return longhands.map((name) => `${label} ${name}: ${style.getPropertyValue(name)}`);
  });
}

// RunDOM already differed from jsdom here before lean blocks covered these sheets (checked against
// the branch without them): computed multi-value durations stay in ms, outline serializes color
// first, color-adjust keeps its legacy name, padding-inline with calc(var()) computes 0px, an
// @supports condition keeps a doubled space and border-style: var() is dropped. Each entry is the
// first 80 characters of RunDOM's diverging read.
const knownDivergences: Record<string, readonly string[]> = {
  "emotion rules": [
    ".emotion-Button:focus-visible { outline: rgb(147, 197, 253) solid 2px; outline-o",
    "outline: rgb(147, 197, 253) solid 2px; outline-offset: 2px;",
    "outline: rgb(147, 197, 253) solid 2px",
  ],
  "mui computed": [
    "div.mui-Button transition-duration: 250ms, 250ms, 250ms, 250ms",
    "div.mui-Chip transition-duration: 300ms, 300ms",
  ],
  "mui rules": [
    "@media print {\n  .mui-ButtonBase { color-adjust: exact; }\n}",
    ".mui-ButtonBase { color-adjust: exact; }",
    "color-adjust: exact;",
  ],
  "mui-text-field computed": ["div.mui-InputLabel transition-duration: 200ms, 200ms, 200ms"],
  "tailwind computed": ["div.px-4 padding-left: 0px"],
  "tailwind rules": [
    "@layer base {\n  *, ::after, ::before, ::backdrop, ::file-selector-button { box-s",
    "@supports (not (-webkit-appearance: -apple-pay-button))  or (contain-intrinsic-s",
    "@layer utilities {\n  .pointer-events-none { pointer-events: none; }\n  .invisible",
    ".border { border-width: 1px; }",
    "border-width: 1px;",
  ],
};

/** RunDOM's reads that differ from jsdom's at the same position, cut to 80 characters. */
function divergences(ours: readonly string[], theirs: readonly string[]): string[] {
  expect(ours.length).toBe(theirs.length);
  return ours.flatMap((read, index) => (read === theirs[index] ? [] : [read.slice(0, 80)]));
}

/** Every rule's text, and every style rule's declaration text and shorthand values, depth first. */
function ruleReads(
  window: ScriptWindow,
  rules: ArrayLike<{ cssText: string } | undefined>,
): string[] {
  const out: string[] = [];
  for (const rule of Array.from(rules)) {
    if (rule === undefined) continue;
    out.push(rule.cssText);
    if (rule instanceof window.CSSStyleRule) {
      out.push(rule.style.cssText);
      for (const name of shorthands) out.push(`${name}: ${rule.style.getPropertyValue(name)}`);
    }
    if (rule instanceof window.CSSGroupingRule) out.push(...ruleReads(window, rule.cssRules));
  }
  return out;
}

describe("CSS-in-JS corpus", () => {
  for (const { name, css } of corpus) {
    it(`computes ${name} output as jsdom does for every longhand test tools read`, () => {
      // Given: the sheet with one element per class, in RunDOM and in jsdom 31.3.0
      const page = markup(css);
      const ours = new JSDOM(page).window;
      const theirs = new ReferenceJSDOM(page).window;
      try {
        // When: computed values are read before the sheet is exposed to script
        // Then: every element reports jsdom's values, apart from the known divergences
        expect(divergences(computedReads(ours), computedReads(theirs))).toEqual(
          knownDivergences[`${name} computed`] ?? [],
        );
      } finally {
        ours.close();
        theirs.close();
      }
    }, 60_000);

    it(`serializes ${name} rules, declarations and shorthands as jsdom does`, () => {
      // Given: the same sheet after a computed read, so lean blocks are restored on access
      const page = markup(css);
      const ours = new JSDOM(page).window;
      const theirs = new ReferenceJSDOM(page).window;
      try {
        computedReads(ours);
        // When: every rule, its cssText and its shorthand values are read
        const read = (window: ScriptWindow) =>
          ruleReads(window, window.document.styleSheets[0]!.cssRules);
        // Then: they equal jsdom's, apart from the known divergences
        expect(divergences(read(ours), read(theirs))).toEqual(
          knownDivergences[`${name} rules`] ?? [],
        );
      } finally {
        ours.close();
        theirs.close();
      }
    }, 60_000);
  }
});
